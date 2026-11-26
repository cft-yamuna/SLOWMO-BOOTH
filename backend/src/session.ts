/**
 * The booth session — single source of truth for all three screens.
 *
 * The booth runs on three devices at once:
 *
 *   ENTRY  (tablet)  name + email + style + Start   → starts the take
 *   CAMERA (laptop)  live DSLR/HDMI preview, countdown, cues
 *   OUTPUT (tablet)  the latest finished video + QR, plus a scrolling gallery
 *
 * None of them owns the flow: this module does. The Start tap is the ONLY input,
 * and from there the backend drives everything — arm, record, fire the robot,
 * auto-stop at the style's length. Every transition is broadcast as a snapshot
 * over the WebSocket, so each screen is a pure function of the snapshot and a
 * screen that joins (or reloads) mid-take catches up instantly.
 *
 * Nobody waits for the render. The moment capture stops, the clip joins a
 * background queue (one render at a time) and the booth is idle again: the entry
 * tablet takes the next guest and the camera laptop is back on its preview. The
 * output tablet keeps showing `latest` until a newer clip replaces it.
 *
 * Why server-owned: with the Start button on a different device, a browser timer
 * on a third screen can't be in charge of stopping the camera — a tablet going
 * to sleep would leave FFmpeg recording forever.
 *
 * Timing: snapshots carry `startedAt` (the recording clock's zero) and
 * `serverNow`, both on the SERVER clock. Screens derive their countdown and cues
 * from those, which keeps three devices with three slightly wrong clocks in
 * frame-accurate agreement.
 */
import fs from 'node:fs';
import { bus } from './bus.js';
import { config } from './config.js';
import { DEFAULT_STYLE, STYLES, type StyleId } from './styles.js';
import {
  isRecording,
  processPipeline,
  startRecording,
  stopPreview,
  stopRecording,
} from './ffmpeg.js';
import {
  addEntry,
  ensureThumb,
  getEntry,
  newestPlayable,
  patchEntry,
  type PublicGalleryEntry,
} from './gallery.js';
import { recordGuest, supabaseEnabled } from './supabase.js';
import { kukaCancel, kukaEnabled, kukaPrepare } from './kuka.js';

/**
 *  idle       waiting for a guest; the camera screen shows the live preview
 *  arming     Start tapped; KUKA moving to the shot's start pose (when
 *             enabled), then preview closing and capture device opening
 *  recording  FFmpeg is capturing; countdown then cues run off `startedAt`
 *  error      the take couldn't be captured; the message is in `error`
 */
export type SessionPhase = 'idle' | 'arming' | 'recording' | 'error';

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
  error: string | null;
  /** Short progress line for the arming phase (e.g. the robot moving into place). */
  status: string | null;
  /** A clip that failed to render in the background; shown on the entry tablet
   *  until the next take starts, so a lost clip is never silent. */
  notice: string | null;
  /** The newest finished clip. Stays put until a newer one replaces it. */
  latest: PublicGalleryEntry | null;
  /** SERVER epoch ms when this snapshot was built — lets screens correct for
   *  their own clock drift. */
  serverNow: number;
}

type TakeState = Omit<SessionSnapshot, 'serverNow' | 'latest' | 'notice'>;

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Give up waiting on a wedged render so it can't block the queue all night. */
const RENDER_TIMEOUT_MS = 15 * 60 * 1000;
/** After this long, stop waiting for the QR and log the guest without a link. */
const UPLOAD_TIMEOUT_MS = 2 * 60 * 1000;

function blank(): TakeState {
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
    error: null,
    status: null,
  };
}

let state = blank();
let takeCounter = 0;
let notice: string | null = null;
/** Restored from the gallery, so a backend restart doesn't blank the output. */
let latest: PublicGalleryEntry | null = newestPlayable();

/** Email of the guest being recorded. Never enters a snapshot — it only goes to
 *  the gallery index and Supabase. */
let guestEmail = '';

let autoStopTimer: NodeJS.Timeout | null = null;
let idleTimer: NodeJS.Timeout | null = null;
/** Set while a finished take's capture is being closed. */
let ending: Promise<void> | null = null;

function clearTimers() {
  if (autoStopTimer) clearTimeout(autoStopTimer);
  if (idleTimer) clearTimeout(idleTimer);
  autoStopTimer = idleTimer = null;
}

/** Current snapshot, stamped with the server clock. */
export function getSession(): SessionSnapshot {
  return { ...state, notice, latest, serverNow: Date.now() };
}

function publish() {
  bus.session(getSession());
}

function patch(next: Partial<TakeState>) {
  state = { ...state, ...next };
  publish();
}

function goIdle() {
  clearTimers();
  guestEmail = '';
  state = { ...blank(), takeId: takeCounter };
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
 * Throws if a take is already being captured, or if capture can't start — the
 * entry tablet surfaces that straight back to the guest. A render in the
 * background does not count as busy.
 */
export async function startSession(input: StartInput): Promise<SessionSnapshot> {
  if (state.phase !== 'idle') {
    throw Object.assign(new Error('A guest is already using the booth. Please wait a moment.'), {
      code: 'BUSY',
    });
  }

  const style = input.style ?? DEFAULT_STYLE;
  const def = STYLES[style];

  clearTimers();
  takeCounter += 1;
  const takeId = takeCounter;
  const superseded = () => state.takeId !== takeId || state.phase !== 'arming';

  guestEmail = input.email;
  notice = null;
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
  };
  publish();

  // KUKA: bring the camera arm round to this style's start pose before
  // anything is recorded. GO is sent at the end of the countdown (ffmpeg.ts).
  if (kukaEnabled()) {
    patch({ status: 'Camera moving into position…' });
    try {
      await kukaPrepare(style, superseded);
    } catch (err) {
      if (!superseded()) fail(err instanceof Error ? err.message : 'The robot is not ready.');
      throw err;
    }
    if (superseded()) {
      await kukaCancel();
      return getSession();
    }
    patch({ status: null });
  }

  // Close the camera screen's MJPEG preview and give it a beat to actually
  // disconnect: the capture device is exclusive, so FFmpeg can't open it for
  // recording while the preview still holds it.
  stopPreview();
  await delay(Math.max(0, config.armDelayMs));

  // The booth may have been reset during that beat.
  if (superseded()) {
    await kukaCancel();
    return getSession();
  }

  try {
    // The robot is fired server-side at the end of the countdown by startRecording.
    const { elapsedMs } = await startRecording(input.name, style);
    if (superseded()) {
      // Reset while the device was opening. Only stop the capture if no newer
      // take has begun since.
      if (state.takeId === takeId) await discardCapture();
      await kukaCancel();
      return getSession();
    }
    patch({ phase: 'recording', startedAt: Date.now() - elapsedMs });

    const remaining = def.recordSeconds * 1000 - elapsedMs;
    autoStopTimer = setTimeout(() => void endTake(takeId), Math.max(0, remaining));
  } catch (err) {
    if (!superseded()) {
      fail(err instanceof Error ? err.message : 'Could not start the camera.');
    }
    throw err;
  }

  return getSession();
}

// ---------------------------------------------------------------------------
// Finish a take: stop capture, queue the render, free the booth
// ---------------------------------------------------------------------------

/** Stop capture, queue the render and go idle. Safe to call twice. */
function endTake(takeId: number): Promise<void> {
  if (ending) return ending;
  if (state.takeId !== takeId || state.phase !== 'recording') return Promise.resolve();
  clearTimers();

  const email = guestEmail;
  ending = (async () => {
    try {
      // Stays in `recording` until FFmpeg has let go of the device: the camera
      // screen reopens its preview the instant the booth goes idle.
      const { rawPath, name, style } = await stopRecording();
      enqueueRender({ rawPath, name, email, style });
      goIdle();
    } catch (err) {
      fail(err instanceof Error ? err.message : 'Could not save the recording.');
    } finally {
      ending = null;
    }
  })();
  return ending;
}

/** Stop the current take early (used by the legacy POST /api/record/stop). */
export async function endTakeEarly(): Promise<void> {
  if (state.phase !== 'recording') {
    throw new Error('No active recording to stop.');
  }
  await endTake(state.takeId);
}

function fail(message: string) {
  clearTimers();
  // A take that dies before GO sends the robot home; after GO this is a no-op.
  void kukaCancel();
  patch({ phase: 'error', error: message });
  // Clears itself, so an unattended booth never stays stuck on an error.
  idleTimer = setTimeout(goIdle, Math.max(1, config.errorDwellSeconds) * 1000);
}

// The camera died mid-take (cable pulled, feed dropped).
bus.onCaptureLost((message) => {
  if (state.phase === 'recording' && !ending) fail(message);
});

// ---------------------------------------------------------------------------
// Background renders — one at a time, oldest first
// ---------------------------------------------------------------------------

interface RenderJob {
  rawPath: string;
  name: string;
  email: string;
  style: StyleId | null;
}

let queue: Promise<void> = Promise.resolve();
let queued = 0;

/** Clips captured but not yet finished (for /api/health). */
export function pendingRenders(): number {
  return queued;
}

function enqueueRender(job: RenderJob) {
  queued += 1;
  queue = queue
    .then(() => render(job))
    .finally(() => {
      queued -= 1;
    });
}

/** Render one clip and put it on the output screen. Never rejects. */
async function render(job: RenderJob): Promise<void> {
  try {
    const { video, upload } = await withTimeout(
      processPipeline(job.rawPath, job.name, job.style),
      RENDER_TIMEOUT_MS,
      'the render took too long',
    );

    addEntry({
      filename: video.filename,
      name: job.name,
      email: job.email,
      style: job.style,
      createdAt: video.createdAt,
      shareStatus: video.shareStatus,
    });
    // Poster frame first, so the clip never joins the gallery without one.
    await ensureThumb(video.filename);

    latest = newestPlayable();
    publish();

    // Not awaited: a slow upload must not hold up the next guest's render.
    if (upload) void settleUpload(video.filename, upload);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[render] ${job.name || 'guest'}: ${message} (raw clip kept: ${job.rawPath})`);
    notice = `${job.name ? `${job.name}'s` : 'The last'} video couldn't be created. Please record it again.`;
    publish();
  }
}

/** Fill in the QR link once the background cloud upload resolves, log the guest. */
async function settleUpload(filename: string, upload: Promise<string | null>): Promise<void> {
  const apply = (shareUrl: string | null) => {
    patchEntry(filename, {
      shareUrl: shareUrl ?? undefined,
      shareStatus: shareUrl ? 'ready' : 'failed',
    });
    if (latest?.filename === filename) {
      latest = newestPlayable();
      publish();
    }
  };

  let timedOut = false;
  const url = await withTimeout(upload, UPLOAD_TIMEOUT_MS, 'upload timed out').catch(() => {
    timedOut = true;
    return null;
  });
  apply(url);
  await logGuest(filename);

  // Slow venue wifi: if it lands after all, the QR still appears.
  if (timedOut) {
    const late = await upload.catch(() => null);
    if (late) apply(late);
  }
}

function withTimeout<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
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

// ---------------------------------------------------------------------------
// Reset
// ---------------------------------------------------------------------------

/** Stop capture and throw the raw clip away. */
async function discardCapture() {
  if (!isRecording()) return;
  try {
    const { rawPath } = await stopRecording();
    await fs.promises.unlink(rawPath).catch(() => undefined);
  } catch {
    /* already stopped, or never really started */
  }
}

/**
 * Return the booth to idle. Also the escape hatch for a wedged take: if capture
 * is still running it is stopped and the raw clip discarded. Clips already
 * queued for rendering are left alone.
 */
export async function resetSession(): Promise<SessionSnapshot> {
  if (ending) {
    await ending; // the take had already finished — keep it
  } else {
    clearTimers();
    await discardCapture();
    await kukaCancel();
  }
  goIdle();
  return getSession();
}
