/**
 * The booth session — single source of truth for all three screens.
 *
 * The booth runs on three devices at once:
 *
 *   ENTRY  (tablet)  name + email + style + Start   → starts the take
 *   CAMERA (laptop)  live DSLR/HDMI preview, countdown, cues, progress
 *   OUTPUT (tablet)  finished video + QR, plus a scrolling gallery of past takes
 *
 * None of them owns the flow: this module does. The Start tap is the ONLY input,
 * and from there the backend drives everything — arm, record, fire the robot,
 * auto-stop at the style's length, process, publish, then return to idle. Every
 * transition is broadcast as a snapshot over the WebSocket, so each screen is a
 * pure function of the snapshot and a screen that joins (or reloads) mid-take
 * catches up instantly.
 *
 * Why server-owned: the laptop used to run the countdown and call /record/stop.
 * With the Start button on a different device, a browser timer on a third screen
 * can no longer be in charge of stopping the camera — a tablet going to sleep
 * would leave FFmpeg recording forever.
 *
 * Timing: snapshots carry `startedAt` (the recording clock's zero) and
 * `serverNow`, both on the SERVER clock. Screens derive their countdown and cues
 * from those, which keeps three devices with three slightly wrong clocks in
 * frame-accurate agreement.
 */
import fs from 'node:fs';
import { bus, type StatusEvent } from './bus.js';
import { config } from './config.js';
import { DEFAULT_STYLE, STYLES, type StyleId } from './styles.js';
import {
  getLatest,
  isRecording,
  processPipeline,
  startRecording,
  stopPreview,
  stopRecording,
} from './ffmpeg.js';
import { addEntry, ensureThumb, getEntry, patchEntry } from './gallery.js';
import { recordGuest, supabaseEnabled } from './supabase.js';

/**
 *  idle       waiting for a guest; the camera screen shows the live preview
 *  arming     Start tapped; preview closing, capture device opening
 *  recording  FFmpeg is capturing; countdown then cues run off `startedAt`
 *  processing capture finished; slow-motion render in progress
 *  ready      video done; output screen shows it with the QR
 *  error      something failed; the message is in `error`
 */
export type SessionPhase = 'idle' | 'arming' | 'recording' | 'processing' | 'ready' | 'error';

export type ShareStatus = 'off' | 'pending' | 'ready' | 'failed';

export interface SessionSnapshot {
  /** Increments once per take, so screens can tell a new take from an update. */
  takeId: number;
  phase: SessionPhase;
  guest: { name: string };
  style: StyleId | null;
  styleName: string | null;
  /** Seconds of 3-2-1 before the action (and the robot trigger). */
  countdown: number;
  /** Total take length in seconds, countdown included. */
  recordSeconds: number;
  /** On-screen prompts for the guest, keyed by recording time. */
  cues: Array<{ at: number; text: string }>;
  /** SERVER epoch ms of the recording clock's zero (null until recording). */
  startedAt: number | null;
  message: string;
  progress: number;
  filename: string | null;
  shareUrl: string | null;
  shareStatus: ShareStatus;
  error: string | null;
  /** Seconds the finished video stays up before the booth returns to idle. */
  dwellSeconds: number;
  /** SERVER epoch ms at which the video became ready (null until then). */
  readyAt: number | null;
  /** SERVER epoch ms when this snapshot was built — lets screens correct for
   *  their own clock drift. */
  serverNow: number;
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Guard against a render that never reports back, so the booth can't wedge. */
const PROCESSING_TIMEOUT_MS = 10 * 60 * 1000;
/** How long to keep watching for the background cloud upload to resolve. */
const SHARE_WATCH_MS = 2 * 60 * 1000;

function blank(): Omit<SessionSnapshot, 'serverNow'> {
  return {
    takeId: 0,
    phase: 'idle',
    guest: { name: '' },
    style: null,
    styleName: null,
    countdown: 0,
    recordSeconds: 0,
    cues: [],
    startedAt: null,
    message: '',
    progress: 0,
    filename: null,
    shareUrl: null,
    shareStatus: 'off',
    error: null,
    dwellSeconds: config.outputDwellSeconds,
    readyAt: null,
  };
}

let state = blank();
let takeCounter = 0;

/** Emails are kept out of the broadcast snapshot — they only go to Supabase. */
const guestEmails = new Map<number, string>();

let autoStopTimer: NodeJS.Timeout | null = null;
let idleTimer: NodeJS.Timeout | null = null;
let processingTimer: NodeJS.Timeout | null = null;
let shareTimer: NodeJS.Timeout | null = null;

function clearTimer(t: NodeJS.Timeout | null) {
  if (t) clearTimeout(t);
  return null;
}

function clearAllTimers() {
  autoStopTimer = clearTimer(autoStopTimer);
  idleTimer = clearTimer(idleTimer);
  processingTimer = clearTimer(processingTimer);
  shareTimer = clearTimer(shareTimer);
}

/** Current snapshot, stamped with the server clock. */
export function getSession(): SessionSnapshot {
  return { ...state, serverNow: Date.now() };
}

function publish() {
  bus.session(getSession());
}

function patch(next: Partial<Omit<SessionSnapshot, 'serverNow'>>) {
  state = { ...state, ...next };
  publish();
}

// ---------------------------------------------------------------------------
// Start a take
// ---------------------------------------------------------------------------

export interface StartInput {
  name: string;
  email: string;
  style?: StyleId | null;
}

/**
 * Begin a take: arm the camera, start capture, fire the robot at the end of the
 * countdown (handled inside startRecording), and schedule the auto-stop.
 *
 * Throws if a take is already running, or if capture can't start — the entry
 * tablet surfaces that straight back to the guest.
 */
export async function startSession(input: StartInput): Promise<SessionSnapshot> {
  if (state.phase !== 'idle') {
    throw Object.assign(new Error('A guest is already using the booth. Please wait a moment.'), {
      code: 'BUSY',
    });
  }

  const style = input.style ?? DEFAULT_STYLE;
  const def = STYLES[style];

  clearAllTimers();
  takeCounter += 1;
  const takeId = takeCounter;

  state = {
    ...blank(),
    takeId,
    phase: 'arming',
    guest: { name: input.name },
    style,
    styleName: def.name,
    countdown: def.countdown,
    recordSeconds: def.recordSeconds,
    cues: def.cues,
    message: 'Get ready…',
    progress: 0,
  };
  guestEmails.set(takeId, input.email);
  publish();

  // Close the camera screen's MJPEG preview and give it a beat to actually
  // disconnect: the capture device is exclusive, so FFmpeg can't open it for
  // recording while the preview still holds it.
  stopPreview();
  await delay(Math.max(0, config.armDelayMs));

  // The guest may have been cancelled (or the booth reset) during that beat.
  if (state.takeId !== takeId || state.phase !== 'arming') return getSession();

  try {
    // No email/name is needed by FFmpeg beyond the filename slug. The robot is
    // fired server-side at the end of the countdown by startRecording.
    const { elapsedMs } = await startRecording(input.name, style);
    patch({
      phase: 'recording',
      startedAt: Date.now() - elapsedMs,
      message: 'Recording…',
      progress: 0,
    });

    const remaining = def.recordSeconds * 1000 - elapsedMs;
    autoStopTimer = setTimeout(() => void endTake(takeId), Math.max(0, remaining));
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Could not start the camera.';
    fail(message, takeId);
    throw err;
  }

  return getSession();
}

// ---------------------------------------------------------------------------
// Finish a take: stop capture, then render
// ---------------------------------------------------------------------------

/** Stop capture and start the render. Safe to call twice. */
async function endTake(takeId: number): Promise<void> {
  if (state.takeId !== takeId || state.phase !== 'recording') return;
  autoStopTimer = clearTimer(autoStopTimer);

  patch({ phase: 'processing', message: 'Finalizing recording…', progress: 5 });

  // Never let a wedged render keep the booth locked for the rest of the event.
  processingTimer = setTimeout(() => {
    fail('The render took too long and was abandoned. Please try again.', takeId);
  }, PROCESSING_TIMEOUT_MS);

  try {
    const { rawPath, name, style } = await stopRecording();
    // processPipeline reports progress / done / error over the bus; the listener
    // at the bottom of this file turns those into session transitions.
    await processPipeline(rawPath, name, style);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Processing failed unexpectedly.';
    fail(message, takeId);
  }
}

/** Stop the current take early (used by the legacy POST /api/record/stop). */
export async function endTakeEarly(): Promise<void> {
  if (state.phase !== 'recording') {
    throw new Error('No active recording to stop.');
  }
  await endTake(state.takeId);
}

// ---------------------------------------------------------------------------
// Completion
// ---------------------------------------------------------------------------

function onProcessed(filename: string, takeId: number) {
  if (state.takeId !== takeId || state.phase !== 'processing') return;
  processingTimer = clearTimer(processingTimer);

  const latest = getLatest();
  const shareStatus: ShareStatus = latest?.filename === filename ? latest.shareStatus : 'off';
  const shareUrl = latest?.filename === filename ? latest.shareUrl ?? null : null;

  patch({
    phase: 'ready',
    filename,
    message: 'Your slow-motion memory is ready.',
    progress: 100,
    shareUrl,
    shareStatus,
    readyAt: Date.now(),
  });

  // Remember the take so the output screen's gallery can scroll back to it.
  addEntry({
    filename,
    name: state.guest.name,
    email: guestEmails.get(takeId) ?? '',
    style: state.style,
    createdAt: Date.now(),
    shareUrl: shareUrl ?? undefined,
    shareStatus,
  });
  // Poster frame for the gallery scroller (fire and forget).
  void ensureThumb(filename);

  if (shareStatus === 'pending') {
    watchShare(filename, takeId);
  } else {
    void logGuest(filename);
  }

  // Back to idle after the dwell: the output screen returns to the gallery and
  // the entry tablet unlocks for the next guest.
  idleTimer = setTimeout(() => void resetSession(), Math.max(1, config.outputDwellSeconds) * 1000);
}

/**
 * Watch the background Supabase upload and push the share URL to the screens the
 * moment it lands, so the output tablet's QR appears without polling.
 */
function watchShare(filename: string, takeId: number) {
  const until = Date.now() + SHARE_WATCH_MS;

  const tick = () => {
    shareTimer = null;
    const latest = getLatest();
    if (latest?.filename === filename && latest.shareStatus !== 'pending') {
      patchEntry(filename, { shareUrl: latest.shareUrl, shareStatus: latest.shareStatus });
      if (state.takeId === takeId && state.filename === filename) {
        patch({ shareUrl: latest.shareUrl ?? null, shareStatus: latest.shareStatus });
      }
      void logGuest(filename);
      return;
    }
    if (Date.now() >= until) {
      patchEntry(filename, { shareStatus: 'failed' });
      if (state.takeId === takeId && state.filename === filename) {
        patch({ shareStatus: 'failed' });
      }
      void logGuest(filename);
      return;
    }
    shareTimer = setTimeout(tick, 1500);
  };

  shareTimer = setTimeout(tick, 1500);
}

/** Insert the guest's details into the Supabase guests table (best-effort). */
async function logGuest(filename: string) {
  if (!supabaseEnabled()) return;
  const entry = getEntry(filename);
  if (!entry || !entry.email) return;
  await recordGuest({
    name: entry.name,
    email: entry.email,
    style: entry.style,
    filename: entry.filename,
    shareUrl: entry.shareUrl ?? null,
    createdAt: entry.createdAt,
  });
}

function fail(message: string, takeId: number) {
  if (state.takeId !== takeId) return;
  clearAllTimers();
  patch({ phase: 'error', error: message, message });
  // Clear the error after the dwell so the booth doesn't stay stuck on it.
  idleTimer = setTimeout(() => void resetSession(), Math.max(1, config.outputDwellSeconds) * 1000);
}

// ---------------------------------------------------------------------------
// Reset
// ---------------------------------------------------------------------------

/**
 * Return the booth to idle. Also the escape hatch for a wedged take: if capture
 * is still running it is stopped and the raw clip discarded (NOT processed).
 */
export async function resetSession(): Promise<SessionSnapshot> {
  clearAllTimers();

  if (isRecording()) {
    try {
      const { rawPath } = await stopRecording();
      await fs.promises.unlink(rawPath).catch(() => undefined);
    } catch {
      /* already stopped, or never really started */
    }
  }

  guestEmails.clear();
  state = { ...blank(), takeId: takeCounter };
  publish();
  return getSession();
}

// ---------------------------------------------------------------------------
// Bridge: FFmpeg pipeline status -> session transitions
// ---------------------------------------------------------------------------

bus.on('status', (event: StatusEvent) => {
  // Only a take that this module started is of interest; a direct call to the
  // FFmpeg layer (e.g. a debug script) must not move the booth's state.
  if (state.phase !== 'processing') return;
  const takeId = state.takeId;

  if (event.type === 'status') {
    patch({
      message: event.message || state.message,
      progress: typeof event.progress === 'number' ? event.progress : state.progress,
    });
  } else if (event.type === 'done' && event.filename) {
    onProcessed(event.filename, takeId);
  } else if (event.type === 'error') {
    fail(event.message || 'Something went wrong while processing.', takeId);
  }
});
