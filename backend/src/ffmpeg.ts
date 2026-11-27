/**
 * FFmpeg integration — the heart of SlowMo Booth.
 *
 *  1. Recording: FFmpeg captures directly from the configured device
 *     (laptop webcam in dev, HDMI capture card in prod). The browser NEVER
 *     records — it only tells us to start/stop.
 *  2. Processing: the raw clip is converted to portrait 1080x1920 and a
 *     Google-Photos / iPhone style partial slow-motion effect is applied to
 *     ONLY the middle section of the clip.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { config } from './config.js';
import { bus } from './bus.js';
import { publishToSupabase, supabaseEnabled } from './supabase.js';
import { triggerRobot } from './osc.js';
import { kukaGo } from './kuka.js';
import { STYLES, oscAddressFor, type StyleId } from './styles.js';
import { renderStyle } from './timeline.js';

// ---------------------------------------------------------------------------
// Paths & small helpers
// ---------------------------------------------------------------------------

/** Renders are written here and only moved to videos/ once complete, so a
 *  half-written or failed file can never show up in the gallery. */
function renderDir() {
  return path.join(config.tmpDir, 'render');
}
export function rawDir() {
  return path.join(config.tmpDir, 'raw');
}
export function videosDir() {
  return path.join(config.tmpDir, 'videos');
}

function ensureDirs() {
  for (const d of [config.tmpDir, rawDir(), videosDir(), renderDir()]) {
    fs.mkdirSync(d, { recursive: true });
  }
}
ensureDirs();

/** Make a filesystem-safe slug from the guest's name. */
export function sanitizeName(name: string): string {
  return (name || '')
    .trim()
    .replace(/[^a-zA-Z0-9-_ ]/g, '')
    .replace(/\s+/g, '_')
    .slice(0, 40);
}

/** Timestamp suitable for filenames: 20260615-130501. */
export function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return (
    `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}` +
    `-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
  );
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Renders run in the background while the next guest is being recorded, so they
 * yield the CPU to the capture process (which must stay real-time).
 */
function lowPriority(proc: ChildProcess): void {
  try {
    if (proc.pid) os.setPriority(proc.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
  } catch {
    /* best effort */
  }
}

const usableCodecs = new Map<string, string>();

/**
 * The configured codec, or libx264 if this machine can't run it. A GPU encoder
 * on a PC without the NVIDIA driver fails at the very end of every render, after
 * all the slow work — so it's probed once (at startup) instead.
 */
export function usableCodec(codec: string): string {
  if (!/nvenc/.test(codec)) return codec;
  let usable = usableCodecs.get(codec);
  if (!usable) {
    const probe = spawnSync(
      config.ffmpegPath,
      ['-v', 'error', '-f', 'lavfi', '-i', 'color=black:s=256x256:d=0.1', '-c:v', codec, '-f', 'null', '-'],
      { timeout: 10_000, stdio: 'ignore' },
    );
    usable = probe.status === 0 ? codec : 'libx264';
    if (usable !== codec) {
      console.warn(`[ffmpeg] ${codec} is not available on this PC — using libx264 (CPU) instead.`);
    }
    usableCodecs.set(codec, usable);
  }
  return usable;
}

/**
 * Build the video-encode args for a stage, honoring the configured codec.
 *  - libx264      -> quality via CRF + preset (CPU).
 *  - h264/hevc_nvenc -> quality via CQ + nvenc preset (NVIDIA GPU): far faster,
 *    and offloads the CPU so the optical-flow pass runs unimpeded.
 */
export function videoEncodeArgs(role: 'record' | 'output'): string[] {
  const codec = usableCodec(role === 'record' ? config.recordVcodec : config.outputVcodec);

  if (/nvenc/.test(codec)) {
    const cq = role === 'record' ? config.recordCq : config.outputCq;
    // Recording must stay real-time -> fastest preset + low-latency tune.
    // The final encode favors quality.
    const preset = role === 'record' ? 'p1' : config.outputNvencPreset;
    const tune = role === 'record' ? 'll' : 'hq';
    return ['-c:v', codec, '-preset', preset, '-tune', tune, '-rc', 'vbr', '-cq', cq, '-b:v', '0'];
  }

  // Default: libx264 (CPU).
  const preset = role === 'record' ? config.recordPreset : config.outputPreset;
  const crf = role === 'record' ? config.recordCrf : config.outputCrf;
  return ['-c:v', 'libx264', '-preset', preset, '-crf', crf];
}

/**
 * FFmpeg transpose step for a physically portrait-mounted camera.
 * 'cw'  -> transpose=1 (rotate 90° clockwise)
 * 'ccw' -> transpose=2 (rotate 90° counter-clockwise)
 * Returns '' when no rotation is configured. Rotating is lossless — it turns a
 * sideways 1920x1080 signal into an upright 1080x1920 frame with no crop/upscale.
 */
function rotateFilter(): string {
  if (config.captureRotate === 'cw') return 'transpose=1';
  if (config.captureRotate === 'ccw') return 'transpose=2';
  return '';
}

// ---------------------------------------------------------------------------
// Recording state
// ---------------------------------------------------------------------------

interface RecordingState {
  active: boolean;
  proc: ChildProcess | null;
  rawPath: string | null;
  name: string;
  startedAt: number | null;
  // True between the user pressing End and ffmpeg closing, so the crash handler
  // can tell a graceful stop apart from an unexpected death.
  stopping: boolean;
  /** Motion style for this take; null = classic env-configured slow-mo. */
  style: StyleId | null;
  /** Pending robot trigger (fires at the end of the style's countdown). */
  robotTimer: NodeJS.Timeout | null;
}

const state: RecordingState = {
  active: false,
  proc: null,
  rawPath: null,
  name: '',
  startedAt: null,
  stopping: false,
  style: null,
  robotTimer: null,
};

export function isRecording() {
  return state.active;
}

// ---------------------------------------------------------------------------
// LIVE PREVIEW (MJPEG over HTTP)
//
// The browser does NOT open the capture device itself (that fights with FFmpeg
// for the exclusive device and causes "busy" errors). Instead the backend
// streams an MJPEG preview via FFmpeg, and the frontend shows it in an <img>.
// Only ONE preview runs at a time, and recording always takes the device.
// ---------------------------------------------------------------------------

/** Boundary used by FFmpeg's mpjpeg muxer (verified). */
export const PREVIEW_BOUNDARY = 'ffmpeg';

let previewProc: ChildProcess | null = null;

export function stopPreview(): void {
  if (previewProc) {
    const p = previewProc;
    previewProc = null;
    try { p.kill('SIGKILL'); } catch { /* ignore */ }
  }
}

export async function startPreview(req: IncomingMessage, res: ServerResponse): Promise<void> {
  // Recording owns the device — no preview while recording.
  if (state.active) {
    res.end();
    return;
  }

  // Replace any previous preview and give the device a moment to be released.
  stopPreview();
  await delay(250);

  // Rotate the preview too, so a portrait-mounted camera isn't shown sideways.
  // Scale by HEIGHT (1080) so portrait previews stay crisp on a tall display;
  // it's a local stream, so we can afford the extra resolution/quality.
  const rot = rotateFilter();

  // Drop the capture card's leading SMPTE color-bar ("no signal") frames so the
  // preview stays blank (showing the "Connecting…" state) until the real feed
  // locks, instead of flashing the bars. The bars are a fixed high-saturation
  // pattern (SATAVG ~107); real footage sits well below 90 — the very same
  // signal the processing pass uses to trim them. Gated on TRIM_COLOR_BARS so
  // it stays consistent with the final-render behaviour.
  const dropBars = config.trimColorBars
    ? 'signalstats,metadata=mode=select:key=lavfi.signalstats.SATAVG:value=90:function=less,'
    : '';
  const previewVf = dropBars + (rot ? `${rot},` : '') + 'scale=-2:1080';

  const args = [
    ...buildInputArgs(),
    '-an',
    '-r', '20', // light framerate for a smooth-enough preview
    '-vf', previewVf, // rotate (if configured) + scale to keep CPU/bandwidth reasonable
    '-q:v', '4', // lower = better JPEG quality
    '-f', 'mpjpeg',
    'pipe:1',
  ];
  if (config.verboseFfmpeg) console.log('[ffmpeg preview]', config.ffmpegPath, args.join(' '));

  const proc = spawn(config.ffmpegPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  previewProc = proc;

  proc.stdout.pipe(res);
  proc.stderr.on('data', () => undefined); // drain

  proc.on('error', () => {
    if (previewProc === proc) previewProc = null;
    try { res.end(); } catch { /* ignore */ }
  });
  proc.on('close', () => {
    if (previewProc === proc) previewProc = null;
    try { res.end(); } catch { /* ignore */ }
  });

  // When the browser closes the connection (navigates away / clears the <img>),
  // tear down this preview — but only if it's still the active one.
  req.on('close', () => {
    if (previewProc === proc) {
      previewProc = null;
      try { proc.kill('SIGKILL'); } catch { /* ignore */ }
    }
  });
}

// ---------------------------------------------------------------------------
// Build the FFmpeg INPUT arguments for the configured capture device.
// Format-specific because dshow / avfoundation / v4l2 all differ.
// ---------------------------------------------------------------------------

function buildInputArgs(): string[] {
  const fmt = config.captureInputFormat;
  const args: string[] = ['-f', fmt];

  // Input options must come BEFORE -i.
  // Selecting the device's MJPEG pin is what unlocks 60fps on most USB cards.
  if (config.captureVcodec) args.push('-vcodec', config.captureVcodec);
  if (config.captureFramerate) args.push('-framerate', config.captureFramerate);
  if (config.captureVideoSize) args.push('-video_size', config.captureVideoSize);

  if (fmt === 'dshow') {
    // Larger real-time buffer avoids "real-time buffer too full" frame drops.
    args.push('-rtbufsize', '256M');
    const input = config.captureAudioDevice
      ? `video=${config.captureDevice}:audio=${config.captureAudioDevice}`
      : `video=${config.captureDevice}`;
    args.push('-i', input);
  } else if (fmt === 'avfoundation') {
    // avfoundation input is "videoIndex:audioIndex"; ":none" = no audio.
    const input = config.captureAudioDevice
      ? `${config.captureDevice}:${config.captureAudioDevice}`
      : `${config.captureDevice}:none`;
    args.push('-i', input);
  } else {
    // v4l2 and everything else: device is a path.
    args.push('-i', config.captureDevice);
  }

  return args;
}

/** Try to turn a raw FFmpeg stderr dump into a friendly message. */
function describeDeviceError(stderr: string): string {
  const s = stderr.toLowerCase();
  if (s.includes('could not find video device') || s.includes('no such device') || s.includes('cannot find')) {
    return `Capture device "${config.captureDevice}" was not found. Check the connection and CAPTURE_DEVICE in your .env.`;
  }
  if (s.includes('i/o error') || s.includes('device or resource busy') || s.includes('busy')) {
    return `Capture device "${config.captureDevice}" is busy. Close any app (or browser preview) using the camera and try again.`;
  }
  if (s.includes('permission denied')) {
    return 'Permission denied accessing the capture device. Grant camera permission and retry.';
  }
  return 'Could not start the camera. Please check that the capture device is connected and configured correctly.';
}

// ---------------------------------------------------------------------------
// START recording
// ---------------------------------------------------------------------------

/**
 * Start capture. With a style, the robot fires at the end of the style's
 * countdown (measured from capture start); without one it fires immediately.
 * Returns `elapsedMs` — how long capture has already been running — so the UI
 * can sync its countdown and cues to the recording clock.
 */
export async function startRecording(
  name: string,
  style: StyleId | null = null,
): Promise<{ rawPath: string; elapsedMs: number }> {
  // Self-heal a stuck state: if we still think we're recording but the ffmpeg
  // process is already gone (crashed, or killed by a dev-server restart), clear
  // it so a fresh Capture works instead of being blocked forever.
  if (state.active && (!state.proc || state.proc.exitCode !== null || state.proc.killed)) {
    console.warn('[ffmpeg record] stale recording state detected — resetting.');
    resetRecording();
  }
  if (state.active) {
    throw new Error('A recording is already in progress.');
  }
  ensureDirs();

  // Make sure the live preview has released the exclusive capture device before
  // we try to record from it. Kept short so recording starts promptly after the
  // tap; if the device is still briefly busy, the retry loop below covers it.
  stopPreview();
  await delay(200);

  const safe = sanitizeName(name) || 'guest';
  const rawPath = path.join(rawDir(), `raw_${safe}_${stamp()}.mp4`);

  // Exclusive capture devices (HDMI cards / webcams) can briefly report "busy"
  // right after a browser preview releases them, so we retry a few times.
  const MAX_ATTEMPTS = 4;
  let lastError: Error | null = null;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      await attemptStart(rawPath, name);
      state.style = style;
      const startedAt = state.startedAt ?? Date.now();
      const robotDelay = style ? Math.max(0, STYLES[style].countdown * 1000 - (Date.now() - startedAt)) : 0;
      const address = style ? oscAddressFor(style) : config.oscAddress;
      state.robotTimer = setTimeout(() => {
        state.robotTimer = null;
        void triggerRobot(address);
        void kukaGo();
      }, robotDelay);
      return { rawPath, elapsedMs: Date.now() - startedAt };
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      // Only retry when the device is busy — other errors won't fix themselves.
      const busy = /busy/i.test(lastError.message);
      if (!busy || attempt === MAX_ATTEMPTS) break;
      if (config.verboseFfmpeg) console.log(`[ffmpeg record] device busy, retry ${attempt}/${MAX_ATTEMPTS}`);
      await delay(600);
    }
  }

  throw lastError ?? new Error('Could not start recording.');
}

/** Single attempt to open the device and begin recording. */
async function attemptStart(rawPath: string, name: string): Promise<void> {
  // Encode the live capture to a temporary, visually-lossless H.264 file. A fast
  // preset keeps us real-time; the low CRF preserves quality for processing.
  const args = [
    '-y',
    ...buildInputArgs(),
    ...videoEncodeArgs('record'),
    '-pix_fmt', 'yuv420p',
    '-an', // record video only; final output is muted anyway
    rawPath,
  ];

  if (config.verboseFfmpeg) console.log('[ffmpeg record]', config.ffmpegPath, args.join(' '));

  const proc = spawn(config.ffmpegPath, args, { stdio: ['pipe', 'pipe', 'pipe'] });

  state.proc = proc;
  state.active = true;
  state.rawPath = rawPath;
  state.name = name;
  state.startedAt = Date.now();

  let stderr = '';
  proc.stderr?.on('data', (d) => {
    stderr += d.toString();
    if (stderr.length > 16_000) stderr = stderr.slice(-16_000);
  });

  // If ffmpeg can't even be launched (binary missing).
  const spawnError = new Promise<Error>((resolve) => {
    proc.once('error', (e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') {
        resolve(new Error(`FFmpeg not found at "${config.ffmpegPath}". Install FFmpeg or set FFMPEG_PATH.`));
      } else {
        resolve(e);
      }
    });
  });

  // A bad/busy device makes ffmpeg exit almost immediately. Wait a short window
  // and, if the process already died, surface a friendly error. (Capture is
  // already live during this wait — it only gates how soon we confirm to the UI,
  // so it's kept brief; a later death is still caught by the close handler below.)
  const settled = await Promise.race([
    spawnError,
    delay(550).then(() => null),
  ]);

  if (settled instanceof Error) {
    resetRecording();
    throw settled;
  }
  if (proc.exitCode !== null) {
    resetRecording();
    throw new Error(describeDeviceError(stderr));
  }

  // Recording is now live. If ffmpeg dies on its own before the user presses End
  // (e.g. the capture feed drops or emits corrupt frames), reset the state and
  // tell the UI — otherwise the booth would stay "recording" forever and the End
  // button would hit a backend with nothing to stop.
  proc.on('close', () => {
    if (state.proc === proc && state.active && !state.stopping) {
      console.error('[ffmpeg record] capture process exited unexpectedly.', stderr.split('\n').slice(-3).join(' ').trim());
      resetRecording();
      bus.captureLost('The camera feed dropped during recording. Please try again.');
    }
  });
}

function resetRecording() {
  // A take that ends before its countdown finishes never fires the robot.
  if (state.robotTimer) clearTimeout(state.robotTimer);
  state.robotTimer = null;
  state.style = null;
  state.active = false;
  state.proc = null;
  state.rawPath = null;
  state.name = '';
  state.startedAt = null;
  state.stopping = false;
}

// ---------------------------------------------------------------------------
// STOP recording (gracefully) and return what we captured.
// ---------------------------------------------------------------------------

export async function stopRecording(): Promise<{ rawPath: string; name: string; style: StyleId | null }> {
  if (!state.active || !state.proc || !state.rawPath) {
    throw new Error('No active recording to stop.');
  }
  const proc = state.proc;
  const rawPath = state.rawPath;
  const name = state.name;
  const style = state.style;
  // Mark a graceful stop so the crash handler doesn't fire a spurious error.
  state.stopping = true;

  await new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };

    // If ffmpeg has already exited, there's nothing to wait for.
    if (proc.exitCode !== null || proc.killed) {
      finish();
      return;
    }
    proc.once('close', finish);

    // Sending "q" to ffmpeg's stdin makes it finalise the file cleanly
    // (writes the moov atom) — works on Windows, macOS and Linux.
    try {
      proc.stdin?.write('q');
      proc.stdin?.end();
    } catch {
      try { proc.kill('SIGINT'); } catch { /* ignore */ }
    }

    // Safety net: force-kill if it refuses to exit.
    setTimeout(() => {
      try { proc.kill('SIGKILL'); } catch { /* ignore */ }
      finish();
    }, 5000);
  });

  resetRecording();
  return { rawPath, name, style };
}

// ---------------------------------------------------------------------------
// ffprobe: read the duration of the raw clip.
// ---------------------------------------------------------------------------

function probeDuration(file: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const proc = spawn(config.ffprobePath, [
      '-v', 'error',
      '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1',
      file,
    ]);
    let out = '';
    let err = '';
    proc.stdout.on('data', (d) => (out += d.toString()));
    proc.stderr.on('data', (d) => (err += d.toString()));
    proc.on('error', (e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') reject(new Error(`ffprobe not found at "${config.ffprobePath}".`));
      else reject(e);
    });
    proc.on('close', () => {
      const d = parseFloat(out.trim());
      if (Number.isFinite(d)) resolve(d);
      else reject(new Error('Could not read recording duration. ' + err.trim()));
    });
  });
}

// ---------------------------------------------------------------------------
// Leading color-bar ("no signal") detection.
//
// USB capture cards emit a static, highly-saturated SMPTE color-bar pattern for
// up to a few seconds after the device is (re)opened, while the HDMI input
// re-locks. Those bars get baked into the start of the raw recording. We scan
// the first few seconds' average saturation (SATAVG): bars are a fixed, perfectly
// static pattern with high saturation (~107), whereas real footage is far lower.
// Returns the timestamp (seconds) where real footage begins — 0 when there are
// no bars. Best-effort: any failure resolves to 0 so it can never block a render.
// ---------------------------------------------------------------------------

function detectLeadInBars(file: string, duration: number): Promise<number> {
  return new Promise((resolve) => {
    if (!config.trimColorBars) return resolve(0);
    const scan = Math.min(6, duration);
    if (scan < 0.2) return resolve(0);

    const SAT_BARS = 90; // bars ~107; real footage well below this
    const MAX_TRIM = Math.min(5, duration * 0.6); // safety cap

    const proc = spawn(
      config.ffmpegPath,
      ['-hide_banner', '-t', String(scan), '-i', file, '-vf', 'signalstats,metadata=print:file=-', '-f', 'null', '-'],
      { stdio: ['ignore', 'pipe', 'ignore'] },
    );

    // Output interleaves "...pts_time:X..." then "lavfi.signalstats.SATAVG=Y".
    // Parsed as it streams so the scan stops at the first real frame instead of
    // always decoding the whole window (saves ~1.5s per take when there are few
    // or no bars). Only complete lines are parsed — a chunk can split a token.
    let pending = '';
    let t = 0;
    let firstReal = -1;
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      // No bars (real footage from the first frame), or bars filled the whole
      // scan window (treat as none rather than risk trimming real content).
      resolve(firstReal <= 0.05 ? 0 : Math.min(firstReal, MAX_TRIM));
    };
    proc.stdout.on('data', (d) => {
      if (firstReal >= 0) return;
      pending += d.toString();
      const lines = pending.split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) {
        const pts = line.match(/pts_time:([0-9.]+)/);
        if (pts) t = parseFloat(pts[1]);
        const sat = line.match(/SATAVG=([0-9.]+)/);
        if (sat && parseFloat(sat[1]) <= SAT_BARS) {
          firstReal = t;
          try { proc.kill('SIGKILL'); } catch { /* ignore */ }
          finish();
          return;
        }
      }
    });
    proc.on('error', () => {
      if (!settled) { settled = true; resolve(0); }
    });
    proc.on('close', finish);
  });
}

// ---------------------------------------------------------------------------
// Build the slow-motion filter_complex.
//
// We scale+crop the whole clip to portrait 1080x1920 ONCE, then split it into
// up to three time segments and re-time only the middle one:
//
//   [normal] [SLOW] [normal]
//      |        |       |
//   setpts    setpts  setpts
//   x1        x2      x1
//
// Finally we concat the segments back together. Empty leading/trailing
// segments (very short clips) are dropped so concat never breaks.
// ---------------------------------------------------------------------------

export function buildSlowMoFilter(duration: number): {
  filter: string;
  expectedDuration: number;
} {
  const {
    slowFactor,
    normalHead,
    slowDuration,
    outputWidth: W,
    outputHeight: H,
    outputFps,
    outputPortrait,
    slowmoStyle,
  } = config;

  // Slow window starts `normalHead` seconds into the ORIGINAL clip and lasts
  // `slowDuration` seconds; everything before and after plays normal. Clamped so
  // it stays valid on short clips (where the window would run past the end).
  const EPS = 0.1;
  const slowStart = Math.max(0, Math.min(normalHead, duration));
  const slowEnd = Math.min(duration, slowStart + slowDuration);

  // Segment list, in order. The slow segment is dropped if the clip is too short
  // to fit one (then it plays entirely at normal speed).
  const segments: Array<{ start: number; end: number; slow: boolean }> = [];
  if (slowStart > EPS) segments.push({ start: 0, end: slowStart, slow: false });
  if (slowEnd - slowStart > EPS) segments.push({ start: slowStart, end: slowEnd, slow: true });
  if (slowEnd < duration - EPS) segments.push({ start: slowEnd, end: duration, slow: false });

  const n = segments.length;

  // 1) Prep. Optionally rotate a portrait-mounted camera (lossless), then either
  //    fit to portrait 1080x1920 or keep the native frame.
  //    We deliberately do NOT change the framerate here — keeping every
  //    captured frame is what feeds smooth slow motion. Final fps is set once,
  //    at the output stage (-r outputFps).
  //
  //    With a portrait-mounted camera (captureRotate set), transpose turns the
  //    1920x1080 signal into an exact 1080x1920 frame, so the scale+crop below
  //    is an identity pass — full quality, nothing thrown away.
  const rot = rotateFilter();
  const rotStep = rot ? `${rot},` : '';
  const prep = outputPortrait
    ? `[0:v]${rotStep}scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},setsar=1[v]`
    : `[0:v]${rotStep}setsar=1[v]`;

  // 2) Split into the required number of identical streams.
  const splitLabels = segments.map((_, i) => `[v${i}]`).join('');
  const split = `[v]split=${n}${splitLabels}`;

  // We synthesise frames at NATURAL speed up to (outputFps * slowFactor), THEN
  // stretch — so the slowed section lands exactly at outputFps. The technique
  // depends on the chosen style:
  //   blend   - minterpolate mi_mode=blend: cheap, soft motion-blurred frames
  //             (dreamy, hides artifacts) — ideal for 30fps sources.
  //   optical - minterpolate mci: optical-flow, sharpest but can warp; slow.
  //   stretch - no synthesis, just re-time (choppy but instant).
  const interpFps = Math.round(outputFps * slowFactor);
  // When 'rife' is selected but unavailable we fall back here; treat it as
  // 'blend' so the slowed section is still smoothed rather than choppy.
  const effectiveStyle = slowmoStyle === 'rife' ? 'blend' : slowmoStyle;
  const synth =
    effectiveStyle === 'optical'
      ? `minterpolate=fps=${interpFps}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1`
      : effectiveStyle === 'blend'
        ? `minterpolate=fps=${interpFps}:mi_mode=blend`
        : '';

  const stretch = `setpts=${slowFactor.toFixed(3)}*(PTS-STARTPTS)`;

  // 3) Trim + re-time each segment.
  const parts = segments.map((s, i) => {
    const isLast = i === n - 1;
    const trim = isLast
      ? `trim=start=${s.start.toFixed(3)}`
      : `trim=start=${s.start.toFixed(3)}:end=${s.end.toFixed(3)}`;

    if (!s.slow) {
      return `[v${i}]${trim},setpts=PTS-STARTPTS[s${i}]`;
    }
    if (synth) {
      // reset PTS -> synthesise frames at natural speed -> stretch by slowFactor
      return `[v${i}]${trim},setpts=PTS-STARTPTS,${synth},${stretch}[s${i}]`;
    }
    // 'stretch' style: re-time only.
    return `[v${i}]${trim},${stretch}[s${i}]`;
  });

  // 4) Concat back to a single stream.
  const concatInputs = segments.map((_, i) => `[s${i}]`).join('');
  const concat = `${concatInputs}concat=n=${n}:v=1:a=0[out]`;

  const filter = [prep, split, ...parts, concat].join(';');

  // Expected output duration: the slowed section grows by (slowFactor-1)x.
  const slowLen = slowEnd - slowStart;
  const expectedDuration = duration + slowLen * (slowFactor - 1);

  return { filter, expectedDuration };
}

// ---------------------------------------------------------------------------
// Run the processing FFmpeg pass, reporting progress over the bus.
// ---------------------------------------------------------------------------

function runProcessing(
  rawPath: string,
  outPath: string,
  filter: string,
  expectedDuration: number,
  leadIn = 0,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const args = [
      '-y',
      // Skip any leading color-bar "no signal" frames before the real footage.
      ...(leadIn > 0 ? ['-ss', leadIn.toFixed(3)] : []),
      '-i', rawPath,
      '-filter_complex', filter,
      '-map', '[out]',
      '-r', String(config.outputFps),
      ...videoEncodeArgs('output'), // libx264 (CPU) or h264_nvenc (GPU)
      '-pix_fmt', 'yuv420p', // maximum player compatibility
      '-movflags', '+faststart', // enables instant web playback
      '-progress', 'pipe:1',
      '-nostats',
      outPath,
    ];

    if (config.verboseFfmpeg) console.log('[ffmpeg process]', config.ffmpegPath, args.join(' '));

    const proc = spawn(config.ffmpegPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    lowPriority(proc);

    let stderr = '';
    proc.stderr.on('data', (d) => {
      stderr += d.toString();
      if (stderr.length > 16_000) stderr = stderr.slice(-16_000);
    });

    // Parse the -progress key=value stream for a live percentage.
    let buf = '';
    proc.stdout.on('data', (chunk) => {
      buf += chunk.toString();
      const lines = buf.split('\n');
      buf = lines.pop() ?? '';
      for (const line of lines) {
        const [key, value] = line.split('=');
        if (key === 'out_time_us' || key === 'out_time_ms') {
          const micros = Number(value);
          if (Number.isFinite(micros)) {
            const seconds = micros / 1_000_000;
            const pct = Math.min(95, 20 + (seconds / expectedDuration) * 75);
            bus.status({
              type: 'status',
              message: 'Optimizing video quality...',
              progress: Math.round(pct),
            });
          }
        }
      }
    });

    proc.on('error', (e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') reject(new Error(`FFmpeg not found at "${config.ffmpegPath}".`));
      else reject(e);
    });

    proc.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error('FFmpeg processing failed. ' + stderr.split('\n').slice(-4).join(' ').trim()));
    });
  });
}

// ---------------------------------------------------------------------------
// RIFE (AI frame interpolation) slow-motion path.
//
// Only the SLOW window is interpolated — never the whole clip — which keeps
// processing time low. RIFE synthesises exactly as many frames as the slowed
// section needs, so it is completely source-fps-agnostic: 30, 50 or 60fps input
// all produce the same smooth result with no config changes. The normal-speed
// head/tail are taken straight from the source. Everything is stitched in a
// single final GPU encode.
// ---------------------------------------------------------------------------

/** True when the bundled (or configured) RIFE binary + model are present. */
export function rifeAvailable(): boolean {
  try {
    return fs.existsSync(config.rifeBin) && fs.existsSync(config.rifeModel);
  } catch {
    return false;
  }
}

/**
 * Frame prep is split in two so the expensive per-frame work (PNG extraction and
 * RIFE) runs at the camera's NATIVE resolution, and the upscale to the output
 * size happens once, in the final encode:
 *
 *   nativeVf()      rotate + centre-crop to the output aspect, at native size
 *                   (only ever scaled DOWN, if the source is larger than output)
 *   outputScaleVf() scale to exactly 1080x1920
 *
 * A 720p capture upscaled to 1080x1920 has no extra detail for RIFE to use, so
 * interpolating at native size and upscaling after gives the same picture
 * (measured: SSIM 0.996 vs. upscale-first) while RIFE and PNG I/O handle 2.25x
 * fewer pixels — roughly halving render time. The geometry (centre crop, then
 * bicubic scale) matches the old single-step prep.
 */
export function nativeVf(): string {
  const { outputWidth: W, outputHeight: H, outputPortrait } = config;
  const rot = rotateFilter();
  const rotStep = rot ? `${rot},` : '';
  if (!outputPortrait) return `${rotStep}setsar=1`;
  return (
    `${rotStep}crop=w='min(iw,ih*${W}/${H})':h='min(ih,iw*${H}/${W})',` +
    `scale=w='min(iw,${W})':h=-2,setsar=1`
  );
}

/** Upscale/fit native-prepped frames to the output size (see nativeVf). */
export function outputScaleVf(): string {
  const { outputWidth: W, outputHeight: H, outputPortrait } = config;
  return outputPortrait ? `scale=${W}:${H},setsar=1` : 'null';
}

/** Full prep (native + output scale) for frames that go straight to the encoder,
 *  so they line up pixel-for-pixel with RIFE frames scaled by outputScaleVf. */
export function prepVf(): string {
  return `${nativeVf()},${outputScaleVf()}`;
}

/** Lossless PNG with fast zlib: ~35% quicker to write than ffmpeg's default for
 *  a few % larger temp files. Pixels are identical — PNG is always lossless. */
export const PNG_FAST = ['-compression_level', '1'];

/** The true average framerate of a clip (frames ÷ duration from the container).
 *  Falls back to 30 if it can't be read. Informational — the RIFE math does not
 *  depend on it, which is exactly what makes the pipeline fps-agnostic. */
export function probeFps(file: string): Promise<number> {
  return new Promise((resolve) => {
    const proc = spawn(config.ffprobePath, [
      '-v', 'error',
      '-select_streams', 'v:0',
      '-show_entries', 'stream=avg_frame_rate',
      '-of', 'default=noprint_wrappers=1:nokey=1',
      file,
    ]);
    let out = '';
    proc.stdout.on('data', (d) => (out += d.toString()));
    proc.on('error', () => resolve(30));
    proc.on('close', () => {
      const m = out.trim().match(/^(\d+)\/(\d+)$/);
      if (m && Number(m[2]) > 0) return resolve(Number(m[1]) / Number(m[2]));
      const f = parseFloat(out.trim());
      resolve(Number.isFinite(f) && f > 0 ? f : 30);
    });
  });
}

/** Run FFmpeg with a fixed arg list, rejecting with a trimmed stderr on failure. */
export function runFfmpegSimple(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    if (config.verboseFfmpeg) console.log('[ffmpeg]', config.ffmpegPath, args.join(' '));
    const proc = spawn(config.ffmpegPath, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    lowPriority(proc);
    let err = '';
    proc.stderr.on('data', (d) => {
      err += d.toString();
      if (err.length > 16_000) err = err.slice(-16_000);
    });
    proc.on('error', (e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') reject(new Error(`FFmpeg not found at "${config.ffmpegPath}".`));
      else reject(e);
    });
    proc.on('close', (code) =>
      code === 0 ? resolve() : reject(new Error('FFmpeg failed. ' + err.split('\n').slice(-4).join(' ').trim())),
    );
  });
}

/** Interpolate the frames in `inDir` to exactly `targetFrames` PNGs in `outDir`
 *  using rife-ncnn-vulkan on the GPU. Reports coarse progress over the bus by
 *  polling the output directory. */
export function runRife(inDir: string, outDir: string, targetFrames: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const args = [
      '-i', inDir,
      '-o', outDir,
      '-m', config.rifeModel,
      '-n', String(targetFrames),
      '-f', '%08d.png',
    ];
    if (config.rifeGpuId) args.push('-g', config.rifeGpuId);
    if (config.rifeThreads) args.push('-j', config.rifeThreads);
    if (config.verboseFfmpeg) console.log('[rife]', config.rifeBin, args.join(' '));

    const proc = spawn(config.rifeBin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    lowPriority(proc);
    let err = '';
    proc.stderr.on('data', (d) => {
      err += d.toString();
      if (err.length > 16_000) err = err.slice(-16_000);
    });

    // Map produced-frame count onto a 25%→85% progress band.
    const timer = setInterval(() => {
      fs.readdir(outDir, (e, files) => {
        if (e) return;
        const pct = Math.min(85, 25 + Math.round((files.length / targetFrames) * 60));
        bus.status({ type: 'status', message: 'Smoothing slow-motion (AI)...', progress: pct });
      });
    }, 700);

    proc.on('error', (e: NodeJS.ErrnoException) => {
      clearInterval(timer);
      if (e.code === 'ENOENT') reject(new Error(`RIFE not found at "${config.rifeBin}".`));
      else reject(e);
    });
    proc.on('close', (code) => {
      clearInterval(timer);
      code === 0
        ? resolve()
        : reject(new Error('RIFE interpolation failed. ' + err.split('\n').slice(-3).join(' ').trim()));
    });
  });
}

/**
 * Full RIFE slow-mo render:
 *   1. extract the SLOW window's native frames to PNG (prepped to portrait),
 *   2. RIFE-interpolate them to the exact frame count the slowed section needs,
 *   3. concat [source head] + [interpolated slow] + [source tail] in one
 *      final GPU encode at outputFps.
 */
async function processWithRife(rawPath: string, outPath: string, duration: number, leadIn = 0): Promise<void> {
  const { slowFactor, normalHead, slowDuration, outputFps } = config;
  // Skip any leading color-bar "no signal" frames. Applied as an input seek to
  // every rawPath input below so the head/tail and the extracted slow window all
  // share the same (post-bars) timeline that `duration` describes.
  const seek = leadIn > 0 ? ['-ss', leadIn.toFixed(3)] : [];

  // Slow window starts `normalHead` seconds into the ORIGINAL clip and lasts
  // `slowDuration` seconds; everything before and after plays normal.
  const EPS = 0.1;
  const slowStart = Math.max(0, Math.min(normalHead, duration));
  const slowEnd = Math.min(duration, slowStart + slowDuration);
  const slowLen = slowEnd - slowStart;
  const hasHead = slowStart > EPS;
  const hasTail = slowEnd < duration - EPS;

  const prep = prepVf();

  // Clip too short to fit the slow window — just transcode it at normal speed
  // (no interpolation) so very short captures never fail.
  if (slowLen <= EPS) {
    await runFfmpegSimple([
      '-y',
      ...seek,
      '-i', rawPath,
      '-vf', prep,
      '-r', String(outputFps),
      ...videoEncodeArgs('output'),
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
      outPath,
    ]);
    return;
  }
  const jobDir = path.join(config.tmpDir, 'rife', `${stamp()}_${process.pid}`);
  const inDir = path.join(jobDir, 'in');
  const outDir = path.join(jobDir, 'out');
  fs.mkdirSync(inDir, { recursive: true });
  fs.mkdirSync(outDir, { recursive: true });

  try {
    // 1) Extract the slow window's real frames at native size (rotated/cropped,
    //    upscaled later in the final encode), keeping their native timing
    //    (-fps_mode passthrough = no dup/drop). Trim runs first so only the
    //    window's frames are converted.
    bus.status({ type: 'status', message: 'Preparing frames...', progress: 20 });
    await runFfmpegSimple([
      '-y',
      ...seek,
      '-i', rawPath,
      '-vf', `trim=start=${slowStart.toFixed(3)}:end=${slowEnd.toFixed(3)},setpts=PTS-STARTPTS,${nativeVf()}`,
      '-fps_mode', 'passthrough',
      ...PNG_FAST,
      path.join(inDir, '%08d.png'),
    ]);

    // 2) Interpolate to exactly the number of frames the slowed section needs.
    //    frames = slowLen * slowFactor * outputFps — independent of source fps.
    const targetFrames = Math.max(2, Math.round(slowLen * slowFactor * outputFps));
    await runRife(inDir, outDir, targetFrames);

    // 3) Stitch head + interpolated slow + tail in one final encode.
    bus.status({ type: 'status', message: 'Optimizing video quality...', progress: 90 });

    const slowImgs = path.join(outDir, '%08d.png');
    const finalArgs = [
      '-y',
      ...seek,
      '-i', rawPath,
      '-framerate', String(outputFps),
      '-start_number', '1',
      '-i', slowImgs,
    ];

    if (!hasHead && !hasTail) {
      // Whole clip is the slow window: just encode the interpolated frames.
      finalArgs.push(
        '-map', '1:v',
        '-vf', outputScaleVf(),
        '-r', String(outputFps),
        ...videoEncodeArgs('output'),
        '-pix_fmt', 'yuv420p',
        '-movflags', '+faststart',
        outPath,
      );
    } else {
      const rawSegs: string[] = [];
      if (hasHead) rawSegs.push('head');
      if (hasTail) rawSegs.push('tail');

      const parts: string[] = [];
      const splitLabels = rawSegs.map((s) => `[${s}0]`).join('');
      parts.push(`[0:v]${prep},split=${rawSegs.length}${splitLabels}`);
      if (hasHead) parts.push(`[head0]trim=start=0:end=${slowStart.toFixed(3)},setpts=PTS-STARTPTS[head]`);
      if (hasTail) parts.push(`[tail0]trim=start=${slowEnd.toFixed(3)},setpts=PTS-STARTPTS[tail]`);
      parts.push(`[1:v]setpts=PTS-STARTPTS,${outputScaleVf()}[slow]`);

      const order: string[] = [];
      if (hasHead) order.push('[head]');
      order.push('[slow]');
      if (hasTail) order.push('[tail]');
      parts.push(`${order.join('')}concat=n=${order.length}:v=1:a=0[out]`);

      finalArgs.push(
        '-filter_complex', parts.join(';'),
        '-map', '[out]',
        '-r', String(outputFps),
        ...videoEncodeArgs('output'),
        '-pix_fmt', 'yuv420p',
        '-movflags', '+faststart',
        outPath,
      );
    }

    await runFfmpegSimple(finalArgs);
  } finally {
    // Always clean up the (potentially large) extracted/interpolated frames.
    fs.promises.rm(jobDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

// ---------------------------------------------------------------------------
// Full pipeline: probe -> build filter -> process -> announce. Emits status
// updates over the bus the whole way through, and rejects if the render fails.
// ---------------------------------------------------------------------------

export interface ProcessedVideo {
  filename: string;
  name: string;
  createdAt: number;
  /** Public Supabase video URL, when cloud sharing is enabled and the upload
   *  has finished. */
  shareUrl?: string;
  /** Cloud-share lifecycle:
   *   'off'     - Supabase not configured.
   *   'pending' - upload in progress; the QR appears when it lands.
   *   'ready'   - shareUrl is set; show the cloud QR.
   *   'failed'  - upload failed. */
  shareStatus: 'off' | 'pending' | 'ready' | 'failed';
}

let latest: ProcessedVideo | null = null;
export function getLatest(): ProcessedVideo | null {
  return latest;
}

/**
 * Background Supabase upload. Resolves to the public URL (null on failure) so
 * each take can settle its own QR even when a newer take has already finished,
 * and patches `latest` if it is still the same video.
 */
async function uploadToCloud(outPath: string, name: string, outName: string): Promise<string | null> {
  const published = await publishToSupabase(outPath, name, outName);
  if (latest && latest.filename === outName) {
    latest = {
      ...latest,
      shareUrl: published?.shareUrl,
      shareStatus: published?.shareUrl ? 'ready' : 'failed',
    };
  }
  return published?.shareUrl ?? null;
}

export interface PipelineResult {
  video: ProcessedVideo;
  /** The cloud upload in flight, or null when cloud sharing is off. */
  upload: Promise<string | null> | null;
}

export async function processPipeline(
  rawPath: string,
  name: string,
  style: StyleId | null = null,
): Promise<PipelineResult> {
  const safe = sanitizeName(name) || 'guest';
  const outName = `${safe}_${stamp()}.mp4`;
  const finalPath = path.join(videosDir(), outName);
  const outPath = path.join(renderDir(), outName);
  ensureDirs();

  try {
    bus.status({ type: 'status', message: 'Finalizing recording...', progress: 5 });

    const duration = await probeDuration(rawPath);
    if (!Number.isFinite(duration) || duration < 0.4) {
      throw new Error('The recording was too short. Please try again.');
    }

    // Skip any leading color-bar "no signal" frames the capture card baked in
    // while the HDMI input re-locked, so they never reach the final video.
    const leadIn = await detectLeadInBars(rawPath, duration);
    const effDuration = duration - leadIn;
    if (effDuration < 0.4) {
      throw new Error('The recording had no usable footage (camera signal never locked). Please try again.');
    }
    if (leadIn > 0.05) {
      console.log(`[process] trimming ${leadIn.toFixed(2)}s of leading color bars (no-signal); ${effDuration.toFixed(2)}s of footage remains.`);
    }

    bus.status({ type: 'status', message: 'Applying slow-motion effect...', progress: 15 });

    // Motion styles have their own speed curve; otherwise the classic
    // env-configured normal -> slow -> normal. Classic prefers the AI (RIFE)
    // path when selected and available, else FFmpeg minterpolate/stretch.
    if (style) {
      console.log(`[process] style "${STYLES[style].name}"`);
      await renderStyle(rawPath, outPath, STYLES[style], effDuration, leadIn);
    } else if (config.slowmoStyle === 'rife' && rifeAvailable()) {
      const fps = await probeFps(rawPath);
      console.log(`[process] RIFE slow-mo — source ~${fps.toFixed(1)}fps, target output ${config.outputFps}fps`);
      await processWithRife(rawPath, outPath, effDuration, leadIn);
    } else {
      if (config.slowmoStyle === 'rife') {
        console.warn(`[process] RIFE selected but not found at "${config.rifeBin}" — falling back to blended slow-mo.`);
      }
      const { filter, expectedDuration } = buildSlowMoFilter(effDuration);
      await runProcessing(rawPath, outPath, filter, expectedDuration, leadIn);
    }

    bus.status({ type: 'status', message: 'Preparing your masterpiece...', progress: 98 });

    // Publish the finished file, then let the cloud upload run in the background
    // so it never delays the clip appearing on the output screen.
    await fs.promises.rename(outPath, finalPath);
    const video: ProcessedVideo = {
      filename: outName,
      name,
      createdAt: Date.now(),
      shareStatus: supabaseEnabled() ? 'pending' : 'off',
    };
    latest = video;

    bus.status({
      type: 'done',
      message: 'Your slow-motion memory is ready.',
      progress: 100,
      filename: outName,
      name,
    });

    // The raw capture is only deleted once its video exists — after a failed
    // render it's the guest's only copy.
    if (!config.keepRaw) {
      fs.promises.unlink(rawPath).catch(() => undefined);
    }

    return {
      video,
      upload: supabaseEnabled() ? uploadToCloud(finalPath, name, outName) : null,
    };
  } catch (err) {
    fs.promises.unlink(outPath).catch(() => undefined);
    const message = err instanceof Error ? err.message : 'Processing failed unexpectedly.';
    bus.status({ type: 'error', message });
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Device discovery (Windows/dshow) — handy for first-time setup.
// ---------------------------------------------------------------------------

export function listDshowDevices(): Promise<{ video: string[]; audio: string[] }> {
  return new Promise((resolve) => {
    const proc = spawn(config.ffmpegPath, ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy']);
    let err = '';
    proc.stderr.on('data', (d) => (err += d.toString()));
    proc.on('error', () => resolve({ video: [], audio: [] }));
    proc.on('close', () => {
      const video: string[] = [];
      const audio: string[] = [];
      let section: 'video' | 'audio' | null = null;
      for (const line of err.split('\n')) {
        if (/DirectShow video devices/i.test(line)) section = 'video';
        else if (/DirectShow audio devices/i.test(line)) section = 'audio';
        const m = line.match(/"([^"]+)"/);
        if (m && section && !/Alternative name/i.test(line)) {
          (section === 'video' ? video : audio).push(m[1]);
        }
      }
      resolve({ video, audio });
    });
  });
}
