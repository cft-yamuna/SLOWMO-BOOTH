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
 *   GET  /api/styles           the motion styles (timeline cues, record length)
 */
import { Router, type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import {
  startRecording,
  stopRecording,
  processPipeline,
  getLatest,
  isRecording,
  listDshowDevices,
  videosDir,
  startPreview,
  PREVIEW_BOUNDARY,
} from './ffmpeg.js';
import { triggerRobot } from './osc.js';
import { isStyleId, oscAddressFor, publicStyles } from './styles.js';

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

// --- Start recording -------------------------------------------------------
router.post('/record/start', async (req: Request, res: Response) => {
  try {
    const name = String(req.body?.name ?? '').trim();
    const rawStyle = req.body?.style;
    if (rawStyle !== undefined && !isStyleId(rawStyle)) {
      res.status(400).json({ ok: false, error: `Unknown style "${String(rawStyle)}".` });
      return;
    }
    const style = rawStyle ?? null;
    // The robot is fired server-side by startRecording (at the end of the
    // style's countdown), so there's no second client round-trip to delay it.
    const { elapsedMs } = await startRecording(name, style);
    res.json({ ok: true, status: 'recording', elapsedMs });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to start recording.';
    res.status(500).json({ ok: false, error: message });
  }
});

// --- Stop recording + process (async) --------------------------------------
router.post('/record/stop', async (_req: Request, res: Response) => {
  try {
    const { rawPath, name, style } = await stopRecording();
    // Respond immediately; progress + completion arrive over WebSocket.
    res.json({ ok: true, status: 'processing' });
    // Fire-and-forget; processPipeline reports its own errors over the bus.
    void processPipeline(rawPath, name, style);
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
