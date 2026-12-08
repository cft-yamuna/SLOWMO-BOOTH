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
import { bus, type StatusEvent } from './bus.js';
import { findVideoShare, startVideoShare, type GuestRegistration } from './supabase.js';

export const router = Router();
const TABLET_RECORD_SECONDS = 8;
let tabletStopTimer: ReturnType<typeof setTimeout> | null = null;
let tabletRecording = false;
let captureStarting = false;
let captureStopping = false;
let pendingRegistration: GuestRegistration | null = null;
let resetVersion = 0;
let tabletCaptureEvent: StatusEvent | null = null;

export function getResetVersion(): number {
  return resetVersion;
}

export function getTabletCaptureEvent(): StatusEvent | null {
  return tabletCaptureEvent;
}

function announceTabletCapture(event: StatusEvent): void {
  tabletCaptureEvent = event.stage === 'countdown' || event.stage === 'recording' ? event : null;
  bus.status(event);
}

async function finishRecording() {
  if (captureStopping) throw new Error('The recording is already stopping.');
  captureStopping = true;
  if (tabletStopTimer) {
    clearTimeout(tabletStopTimer);
    tabletStopTimer = null;
  }
  const fromTablet = tabletRecording;
  const registration = pendingRegistration;
  try {
    const { rawPath, name } = await stopRecording();
    if (fromTablet) {
      announceTabletCapture({ type: 'capture', message: 'Recording stopped.', recording: false, source: 'tablet', stage: 'stopped', name });
    }
    void processPipeline(rawPath, name, registration);
  } catch (error) {
    if (fromTablet) {
      const message = error instanceof Error ? error.message : 'Could not save the recording. Please try again.';
      announceTabletCapture({ type: 'capture', message, recording: false, source: 'tablet', stage: 'failed', name: registration?.name });
    }
    throw error;
  } finally {
    tabletRecording = false;
    pendingRegistration = null;
    captureStopping = false;
  }
}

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
  let fromTablet = false;
  let name = '';
  try {
    name = String(req.body?.name ?? '').trim();
    const email = String(req.body?.email ?? '').trim();
    const phone = String(req.body?.phone ?? '').trim();
    fromTablet = email !== '' || phone !== '';
    if (fromTablet && (!name || name.length > 40 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !/^\+?[\d\s()-]{7,20}$/.test(phone) || phone.replace(/\D/g, '').length < 7)) {
      res.status(400).json({ ok: false, error: 'Enter a name, valid email, and phone number.' });
      return;
    }
    if (captureStarting || isRecording()) {
      res.status(409).json({ ok: false, error: 'A recording is already starting or in progress.' });
      return;
    }
    captureStarting = true;
    bus.latestProcessingStatus = null;
    if (fromTablet) {
      announceTabletCapture({ type: 'capture', message: 'Get ready to record.', source: 'tablet', stage: 'countdown', countdownEndsAt: Date.now() + 3000, name });
    }
    await new Promise((resolve) => setTimeout(resolve, 3000));
    await startRecording(name);
    void triggerRobot();
    let registrationSaved = true;
    if (fromTablet) {
      tabletRecording = true;
      pendingRegistration = { name, email, phone, registeredAt: new Date().toISOString() };
      try {
        await fs.promises.mkdir(config.tmpDir, { recursive: true });
        await fs.promises.appendFile(path.join(config.tmpDir, 'registrations.jsonl'), JSON.stringify(pendingRegistration) + '\n');
      } catch (err) {
        registrationSaved = false;
        console.error('[registration] Could not save guest details:', err);
      }
      announceTabletCapture({ type: 'capture', message: 'Recording started.', recording: true, source: 'tablet', stage: 'recording', name });
      tabletStopTimer = setTimeout(() => {
        void finishRecording().catch((err) => console.error('[tablet recording] Auto-stop failed:', err));
      }, TABLET_RECORD_SECONDS * 1000);
    }
    // Recording is now live — fire the DOBOT robot from here so the trigger
    // doesn't need a second client round-trip (snappier on remote tablets over
    // WiFi). Fire-and-forget + best-effort: never delays the response or blocks
    // recording, and a robot offline is silently ignored.
    res.json({ ok: true, status: 'recording', registrationSaved });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to start recording.';
    if (fromTablet && captureStarting) {
      announceTabletCapture({ type: 'capture', message, recording: false, source: 'tablet', stage: 'failed', name });
    }
    res.status(500).json({ ok: false, error: message });
  } finally {
    captureStarting = false;
  }
});

// --- Return both booth screens to the beginning ----------------------------
router.post('/session/reset', (_req, res) => {
  if (captureStarting || isRecording()) {
    res.status(409).json({ ok: false, error: 'Wait for the recording to finish before going home.' });
    return;
  }
  resetVersion += 1;
  bus.latestProcessingStatus = null;
  bus.status({ type: 'reset', message: 'Start a new guest.', resetVersion });
  res.json({ ok: true });
});

// --- Stop recording + process (async) --------------------------------------
router.post('/record/stop', async (_req: Request, res: Response) => {
  try {
    await finishRecording();
    // Respond immediately; progress + completion arrive over WebSocket.
    res.json({ ok: true, status: 'processing' });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to stop recording.';
    res.status(500).json({ ok: false, error: message });
  }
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
    res.json(findVideoShare(req.params.filename, res.locals.videoPath));
  })
  .post((req, res) => {
    res.json(startVideoShare(req.params.filename, res.locals.videoPath));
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
