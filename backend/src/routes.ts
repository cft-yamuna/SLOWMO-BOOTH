/**
 * REST API routes.
 *
 *   POST /api/record/start     start FFmpeg capture
 *   POST /api/record/stop      stop capture and kick off processing
 *   GET  /api/video/latest     metadata for the most recent processed video
 *   GET  /api/video/file/:name stream a video for in-browser playback (range)
 *   GET  /api/download/:name   download the final MP4
 *   GET  /api/devices          (Windows) list dshow capture devices
 *   GET  /api/health           health + current config snapshot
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
import { bus, type StatusEvent } from './bus.js';
import { findVideoShare, supabaseEnabled } from './supabase.js';
import { currentCaptureEvent, finishCapture, getCapture, getSession, pendingRenders, registerCapture, resetCapture, startCapture } from './single-session.js';
import { validateRegistration } from './captures.js';
import { deliveryShare, queueDelivery, retryDelivery } from './delivery.js';

export const router = Router();
let resetVersion = 0;
export function getResetVersion(): number { return resetVersion; }
export function getTabletCaptureEvent(): StatusEvent | null { return currentCaptureEvent(); }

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

// Capture and registration are separate actions tied to one durable UUID.
router.get('/session', (_req, res) => res.json({ ok: true, session: getSession() }));
router.get('/captures/:id', (req, res) => {
  const capture = getCapture(req.params.id);
  if (!capture) { res.status(404).json({ ok: false, error: 'Recording not found.' }); return; }
  res.json({ ok: true, capture });
});
router.post('/record/start', async (req, res) => {
  try {
    const session = await startCapture(req.body?.source === 'tablet' ? 'tablet' : 'camera');
    res.json({ ok: true, status: 'recording', session });
  } catch (err) {
    res.status((err as { code?: string }).code === 'BUSY' ? 409 : 500).json({ ok: false, error: (err as Error).message });
  }
});
router.post('/session/:captureId/register', (req, res) => {
  try {
    const details = validateRegistration(req.body ?? {});
    const session = registerCapture(req.params.captureId, details);
    res.json({ ok: true, session });
  } catch (err) {
    const code = (err as { code?: string }).code;
    res.status(code === 'NOT_FOUND' ? 404 : code === 'BUSY' ? 409 : 400).json({ ok: false, error: (err as Error).message });
  }
});
router.post('/session/reset', (_req, res) => {
  try {
    const session = resetCapture();
    resetVersion++;
    bus.latestProcessingStatus = null;
    bus.status({ type: 'reset', message: 'Start a new guest.', resetVersion });
    res.json({ ok: true, session });
  } catch (err) { res.status(409).json({ ok: false, error: (err as Error).message }); }
});
router.post('/record/stop', async (_req, res) => {
  try { await finishCapture(); res.json({ ok: true, status: 'processing', session: getSession() }); }
  catch (err) { res.status(500).json({ ok: false, error: (err as Error).message }); }
});

// --- OSC trigger (fire the DOBOT robot sequence over UDP) ------------------
// Best-effort: always responds 200 with whether the packet was sent, so a robot
// being offline never surfaces as an error in the capture flow.
router.post('/osc/trigger', async (_req: Request, res: Response) => {
  const sent = await triggerRobot();
  res.json({ ok: true, sent });
});

// --- Latest processed video metadata ---------------------------------------
router.get('/video/latest', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  const latest = getLatest();
  if (!latest) {
    res.status(404).json({ ok: false, error: 'No processed video yet.' });
    return;
  }
  res.json({ ok: true, ...latest });
});

router.route('/video/share/:filename')
  .all((req, res, next) => {
    const filePath = safeVideoPath(req.params.filename);
    res.set('Cache-Control', 'no-store');
    if (!filePath || !fs.statSync(filePath, { throwIfNoEntry: false })?.isFile()) {
      res.status(404).json({ ok: false, error: 'Video not found.' });
      return;
    }
    res.locals.videoPath = filePath;
    next();
  })
  .get((req, res) => {
    res.json(deliveryShare(req.params.filename) ?? findVideoShare(req.params.filename, res.locals.videoPath));
  })
  .post((req, res) => {
    if (!supabaseEnabled()) { res.json({ shareStatus: 'off' }); return; }
    if (!retryDelivery(req.params.filename)) {
      // Legacy local clips join the same queue instead of creating parallel uploads.
      queueDelivery({ filename: req.params.filename, name: '', email: '', style: 'single', createdAt: Date.now(), registrationComplete: false });
    }
    res.json(deliveryShare(req.params.filename) ?? { shareStatus: 'queued' });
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
