/**
 * REST API routes.
 *
 *   GET  /api/session          current booth session snapshot (all 3 screens)
 *   POST /api/session/start    entry tablet: name + email + style -> run a take
 *   POST /api/session/reset    return the booth to idle (cancels a stuck take)
 *   GET  /api/videos           gallery of past takes (output screen scroller)
 *   GET  /api/thumb/:name      JPEG poster frame for a gallery item
 *   POST /api/record/start     (legacy) start a take without an email
 *   POST /api/record/stop      (legacy) stop the current take early
 *   GET  /api/video/latest     metadata for the most recent processed video
 *   GET  /api/video/file/:name stream a video for in-browser playback (range)
 *   GET  /api/download/:name   download the final MP4
 *   GET  /api/devices          (Windows) list dshow capture devices
 *   GET  /api/health           health + current config snapshot
 *   GET  /api/styles           the motion styles (timeline cues, record length)
 *   GET  /api/kuka/state       KUKA status as reported by the booth-bridge
 */
import { Router, type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import {
  getLatest,
  isRecording,
  listDshowDevices,
  videosDir,
  startPreview,
  PREVIEW_BOUNDARY,
} from './ffmpeg.js';
import { triggerRobot } from './osc.js';
import { kukaEnabled, kukaState } from './kuka.js';
import { isStyleId, oscAddressFor, publicStyles } from './styles.js';
import { endTakeEarly, getSession, pendingRenders, resetSession, startSession } from './session.js';
import { ensureThumb, listPublic } from './gallery.js';

export const router = Router();

/** Reject path traversal and only allow our generated filenames. */
function safeVideoPath(filename: string): string | null {
  if (!filename || filename.includes('..') || filename.includes('/') || filename.includes('\\')) {
    return null;
  }
  if (!/\.mp4$/i.test(filename)) return null;
  return path.join(videosDir(), filename);
}

router.get('/health', (_req, res) => {
  res.json({
    ok: true,
    recording: isRecording(),
    phase: getSession().phase,
    pendingRenders: pendingRenders(),
    capture: {
      inputFormat: config.captureInputFormat,
      device: config.captureDevice,
    },
  });
});

// --- Motion styles ------------------------------------------------------------
router.get('/styles', (_req, res) => {
  res.json({ ok: true, styles: publicStyles() });
});

// --- Live MJPEG preview (FFmpeg owns the device, not the browser) ----------
router.get('/preview', (req, res) => {
  res.writeHead(200, {
    'Content-Type': `multipart/x-mixed-replace; boundary=${PREVIEW_BOUNDARY}`,
    'Cache-Control': 'no-cache, no-store, must-revalidate',
    'Pragma': 'no-cache',
  });
  // Streams until the client disconnects; teardown is handled inside.
  void startPreview(req, res);
});

// --- Booth session (the three screens all follow this) ---------------------
// A take is owned by the backend end to end: the entry tablet's Start tap is the
// only input, and every screen renders from the broadcast snapshot.

/** Good-enough email check for a kiosk: catches typos, rejects nothing valid. */
function looksLikeEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value) && value.length <= 254;
}

router.get('/session', (_req, res) => {
  res.json({ ok: true, session: getSession() });
});

// --- Entry tablet: collect the guest and run the whole take ----------------
router.post('/session/start', async (req: Request, res: Response) => {
  const name = String(req.body?.name ?? '').trim().slice(0, 60);
  const email = String(req.body?.email ?? '').trim().slice(0, 254);
  const rawStyle = req.body?.style;

  if (!name) {
    res.status(400).json({ ok: false, error: 'Please enter your name.' });
    return;
  }
  if (!looksLikeEmail(email)) {
    res.status(400).json({ ok: false, error: 'Please enter a valid email address.' });
    return;
  }
  if (rawStyle !== undefined && rawStyle !== null && !isStyleId(rawStyle)) {
    res.status(400).json({ ok: false, error: `Unknown style "${String(rawStyle)}".` });
    return;
  }

  try {
    const session = await startSession({ name, email, style: rawStyle ?? null });
    res.json({ ok: true, session });
  } catch (err) {
    // 409 when another guest is being recorded, so the tablet can say "please wait"
    // rather than showing a scary failure.
    const busy = (err as { code?: string })?.code === 'BUSY';
    const message = err instanceof Error ? err.message : 'Failed to start the booth.';
    res.status(busy ? 409 : 500).json({ ok: false, error: message, session: getSession() });
  }
});

// --- Back to idle / unstick the booth --------------------------------------
router.post('/session/reset', async (_req: Request, res: Response) => {
  const session = await resetSession();
  res.json({ ok: true, session });
});

// --- Gallery for the output screen's auto-scrolling strip -------------------
router.get('/videos', (req, res) => {
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 40));
  const exclude = typeof req.query.exclude === 'string' ? req.query.exclude : null;
  res.json({ ok: true, videos: listPublic(limit, exclude) });
});

// --- Poster frame for a gallery item (generated on first request) -----------
router.get('/thumb/:filename', async (req, res) => {
  const filename = req.params.filename;
  // Reuse the same traversal guard: the thumb is derived from the video name.
  if (!safeVideoPath(filename)) {
    res.status(400).json({ ok: false, error: 'Bad filename.' });
    return;
  }
  const thumbPath = await ensureThumb(filename);
  if (!thumbPath) {
    res.status(404).json({ ok: false, error: 'No thumbnail available.' });
    return;
  }
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.sendFile(thumbPath, (err) => {
    if (err && !res.headersSent) res.status(404).end();
  });
});

// --- Legacy record endpoints (kept for scripts and manual testing) ---------
// They now delegate to the session so there is exactly one code path driving
// the camera — two owners would double-process a clip.
router.post('/record/start', async (req: Request, res: Response) => {
  try {
    const name = String(req.body?.name ?? '').trim();
    const rawStyle = req.body?.style;
    if (rawStyle !== undefined && rawStyle !== null && !isStyleId(rawStyle)) {
      res.status(400).json({ ok: false, error: `Unknown style "${String(rawStyle)}".` });
      return;
    }
    const session = await startSession({ name, email: '', style: rawStyle ?? null });
    const elapsedMs = session.startedAt ? Date.now() - session.startedAt : 0;
    res.json({ ok: true, status: 'recording', elapsedMs, session });
  } catch (err) {
    const busy = (err as { code?: string })?.code === 'BUSY';
    const message = err instanceof Error ? err.message : 'Failed to start recording.';
    res.status(busy ? 409 : 500).json({ ok: false, error: message });
  }
});

router.post('/record/stop', async (_req: Request, res: Response) => {
  try {
    await endTakeEarly();
    res.json({ ok: true, status: 'processing', session: getSession() });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to stop recording.';
    res.status(500).json({ ok: false, error: message });
  }
});

// --- OSC trigger (fire the DOBOT robot sequence over UDP) ------------------
// Best-effort: always responds 200 with whether the packet was sent, so a robot
// being offline never surfaces as an error in the capture flow.
router.post('/osc/trigger', async (req: Request, res: Response) => {
  const style = req.body?.style;
  const sent = await triggerRobot(isStyleId(style) ? oscAddressFor(style) : undefined);
  res.json({ ok: true, sent });
});

// --- KUKA robot (through BoothControl's booth-bridge) ----------------------
// What the bridge reports right now — handy for checking the link before a show.
router.get('/kuka/state', async (_req: Request, res: Response) => {
  if (!kukaEnabled()) {
    res.json({ ok: true, enabled: false });
    return;
  }
  try {
    res.json({ ok: true, enabled: true, ...(await kukaState()) });
  } catch (err) {
    res.json({ ok: false, enabled: true, error: (err as Error).message });
  }
});

// --- Latest processed video metadata ---------------------------------------
router.get('/video/latest', (_req, res) => {
  const latest = getLatest();
  if (!latest) {
    res.status(404).json({ ok: false, error: 'No processed video yet.' });
    return;
  }
  res.json({ ok: true, ...latest });
});

// --- Stream for playback (supports HTTP range requests for seeking) ---------
router.get('/video/file/:filename', (req, res) => {
  const filePath = safeVideoPath(req.params.filename);
  if (!filePath || !fs.existsSync(filePath)) {
    res.status(404).json({ ok: false, error: 'Video not found.' });
    return;
  }

  const stat = fs.statSync(filePath);
  const range = req.headers.range;

  if (range) {
    const match = /bytes=(\d+)-(\d*)/.exec(range);
    const start = match ? parseInt(match[1], 10) : 0;
    const end = match && match[2] ? parseInt(match[2], 10) : stat.size - 1;
    if (start >= stat.size || end >= stat.size) {
      res.status(416).set('Content-Range', `bytes */${stat.size}`).end();
      return;
    }
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${stat.size}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': end - start + 1,
      'Content-Type': 'video/mp4',
    });
    fs.createReadStream(filePath, { start, end }).pipe(res);
  } else {
    res.writeHead(200, {
      'Content-Length': stat.size,
      'Content-Type': 'video/mp4',
      'Accept-Ranges': 'bytes',
    });
    fs.createReadStream(filePath).pipe(res);
  }
});

// --- Download --------------------------------------------------------------
router.get('/download/:filename', (req, res) => {
  const filePath = safeVideoPath(req.params.filename);
  if (!filePath || !fs.existsSync(filePath)) {
    res.status(404).json({ ok: false, error: 'Video not found.' });
    return;
  }
  res.download(filePath, req.params.filename, (err) => {
    if (err && !res.headersSent) {
      res.status(500).json({ ok: false, error: 'Download failed.' });
    }
  });
});

// --- Device discovery (Windows / dshow) ------------------------------------
router.get('/devices', async (_req, res) => {
  if (config.captureInputFormat !== 'dshow') {
    res.json({
      ok: true,
      note: 'Device listing is only implemented for dshow (Windows). Use the CLI commands in the README for macOS/Linux.',
      video: [],
      audio: [],
    });
    return;
  }
  const devices = await listDshowDevices();
  res.json({ ok: true, ...devices });
});
