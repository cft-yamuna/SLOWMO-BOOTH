/**
 * Central configuration.
 *
 * Everything that changes between development (laptop webcam) and production
 * (HDMI capture card) lives here and is driven by environment variables, so the
 * rest of the application never needs to change.
 */
import dotenv from 'dotenv';
import path from 'node:path';

dotenv.config();

const platform = process.platform;

/** Pick a reasonable default capture backend for the host OS. */
function defaultInputFormat(): string {
  if (platform === 'win32') return 'dshow';
  if (platform === 'darwin') return 'avfoundation';
  return 'v4l2';
}

/** Pick a reasonable default device for the host OS (overridden via .env). */
function defaultDevice(): string {
  if (platform === 'win32') return 'Integrated Camera';
  if (platform === 'darwin') return '0';
  return '/dev/video0';
}

function bool(v: string | undefined, fallback: boolean): boolean {
  if (v === undefined || v === '') return fallback;
  return v === '1' || v.toLowerCase() === 'true';
}

export type SlowmoStyle = 'blend' | 'optical' | 'stretch' | 'rife';
function slowmoStyleOf(v: string | undefined): SlowmoStyle {
  const s = (v || '').toLowerCase();
  return s === 'optical' || s === 'stretch' || s === 'rife' ? s : 'blend';
}

// When the camera is physically mounted in portrait, the HDMI/capture signal is
// still landscape (e.g. 1920x1080) but the image inside it is rotated 90°. We
// rotate it back in software, which is lossless (no crop, no upscale) — far
// better quality than scaling+cropping a landscape frame to portrait.
export type CaptureRotate = 'none' | 'cw' | 'ccw';
function rotateOf(v: string | undefined): CaptureRotate {
  const s = (v || '').toLowerCase();
  if (s === 'cw' || s === '90' || s === 'right' || s === 'clockwise') return 'cw';
  if (s === 'ccw' || s === '270' || s === 'left' || s === 'counterclockwise') return 'ccw';
  return 'none';
}

const tmpDirRaw = process.env.TMP_DIR ?? 'tmp';
const tmpDir = path.isAbsolute(tmpDirRaw)
  ? tmpDirRaw
  : path.join(process.cwd(), tmpDirRaw);

// Bundled RIFE (rife-ncnn-vulkan) — AI frame interpolation for the smoothest
// slow-motion. Self-contained under backend/vendor; overridable via env.
const rifeVendorDir = path.join(
  process.cwd(),
  'vendor',
  'rife-ncnn-vulkan-20221029-windows',
);

export const config = {
  port: Number(process.env.PORT ?? 4000),

  // FFmpeg binaries (override if not on PATH).
  ffmpegPath: process.env.FFMPEG_PATH || 'ffmpeg',
  ffprobePath: process.env.FFPROBE_PATH || 'ffprobe',

  // Capture device — the only thing that differs dev vs prod.
  captureInputFormat: process.env.CAPTURE_INPUT_FORMAT || defaultInputFormat(),
  captureDevice: process.env.CAPTURE_DEVICE || defaultDevice(),
  captureAudioDevice: process.env.CAPTURE_AUDIO_DEVICE || '',
  // Capture high (60) so the slowed section stays smooth: 60fps slowed 2x =
  // a full 30 unique fps. Capturing at 30 would give choppy 15fps slow-mo.
  captureFramerate: process.env.CAPTURE_FRAMERATE || '60',
  captureVideoSize: process.env.CAPTURE_VIDEO_SIZE || '',
  // Many USB capture cards only reach high framerates on their MJPEG pin (the
  // uncompressed pin is bandwidth-limited to ~5fps at 1080p). Set to "mjpeg"
  // for capture cards; leave blank for ordinary webcams.
  captureVcodec: process.env.CAPTURE_INPUT_VCODEC || '',

  // Slow-motion behaviour. The clip plays normal -> slow -> normal, with all
  // times measured on the ORIGINAL recording (not the slowed output): the first
  // `normalHead` seconds stay at normal speed, then a `slowDuration`-second
  // window is slowed by `slowFactor`, then the rest plays at normal speed.
  normalHead: Number(process.env.NORMAL_HEAD ?? 0.6), // normal seconds before the slow window
  slowDuration: Number(process.env.SLOW_DURATION ?? 0.5), // length of the slowed window
  slowFactor: Number(process.env.SLOW_FACTOR ?? 2), // 2 = half speed

  // --- Video encoder --------------------------------------------------------
  // 'libx264'    = CPU software encode; quality controlled by CRF + preset.
  // 'h264_nvenc' = NVIDIA GPU encode; quality controlled by CQ + nvenc preset.
  //                Far faster and frees the CPU for the optical-flow pass.
  // 'hevc_nvenc' = same on the GPU but H.265 (smaller files, less compatible).
  recordVcodec: process.env.RECORD_VCODEC || 'libx264',
  outputVcodec: process.env.OUTPUT_VCODEC || 'libx264',

  // --- Encoding quality -----------------------------------------------------
  // Recording: visually-lossless capture so almost nothing is lost before
  // processing. Must stay real-time, so we keep the ultrafast preset but use a
  // very low CRF (lower = higher quality / bigger temp file).
  recordCrf: process.env.RECORD_CRF || '15',
  recordPreset: process.env.RECORD_PRESET || 'ultrafast',
  // Final output: high quality. 'slow' preset + low CRF squeezes the most out
  // of the 1080p feed. Render is still only a few seconds.
  outputCrf: process.env.OUTPUT_CRF || '16',
  outputPreset: process.env.OUTPUT_PRESET || 'slow',

  // NVENC constant-quality (lower = better; ~19-23 looks great). Used only when
  // the matching *_VCODEC is an nvenc encoder. CRF/preset above are ignored then.
  recordCq: process.env.RECORD_CQ || '23',
  outputCq: process.env.OUTPUT_CQ || '20',
  // NVENC quality preset for the final encode: p1 (fastest) .. p7 (best).
  outputNvencPreset: process.env.OUTPUT_NVENC_PRESET || 'p6',

  // Portrait target size (used only when OUTPUT_PORTRAIT is true).
  outputWidth: 1080,
  outputHeight: 1920,
  outputFps: Number(process.env.OUTPUT_FPS ?? 30),

  // When false, keep the native captured frame (e.g. 1920x1080 landscape)
  // instead of producing portrait 1080x1920.
  outputPortrait: bool(process.env.OUTPUT_PORTRAIT, true),

  // Rotate the capture for a portrait-mounted camera ('cw', 'ccw', or 'none').
  // With a portrait-mounted camera + 'cw'/'ccw', a 1920x1080 signal becomes a
  // full-quality 1080x1920 frame with NO cropping or upscaling.
  captureRotate: rotateOf(process.env.CAPTURE_ROTATE),

  // Slow-motion rendering style:
  //   'blend'   - soft, dreamy motion-blurred slow-mo. Best for 30fps sources:
  //               hides the lack of real frames, no warping, renders fast.
  //   'optical' - optical-flow interpolation (minterpolate mci). Sharpest, but
  //               can warp on fast motion; slow to render (~45-60s).
  //   'stretch' - plain frame-stretch. Instant, but choppy.
  //   'rife'    - AI optical-flow interpolation (rife-ncnn-vulkan on the GPU).
  //               Smoothest by far and source-fps-agnostic: it synthesises
  //               exactly as many frames as the slowed section needs, so it
  //               works whether the camera feeds 30, 50 or 60fps. Falls back to
  //               'blend' automatically if the RIFE binary/model is missing.
  slowmoStyle: slowmoStyleOf(process.env.SLOWMO_STYLE),

  // --- RIFE (AI frame interpolation) ----------------------------------------
  // Only used when slowmoStyle === 'rife'. Defaults point at the bundled copy
  // under backend/vendor; override RIFE_BIN / RIFE_MODEL to relocate.
  rifeBin: process.env.RIFE_BIN || path.join(rifeVendorDir, 'rife-ncnn-vulkan.exe'),
  rifeModel: process.env.RIFE_MODEL || path.join(rifeVendorDir, 'rife-v4.6'),
  rifeGpuId: process.env.RIFE_GPU_ID || '', // '' = auto-select; '-1' = CPU; '0','1' = specific GPU
  rifeThreads: process.env.RIFE_THREADS || '', // '' = rife default (1:2:2); e.g. '2:2:2'

  // Many USB capture cards emit a static SMPTE color-bar "no signal" pattern for
  // up to a few seconds after the device is (re)opened, while the HDMI input
  // re-locks — and those bars get baked into the start of the recording. When
  // true (default), processing auto-detects and skips that leading bar segment.
  trimColorBars: bool(process.env.TRIM_COLOR_BARS, true),

  // --- Motion styles (see styles.ts) ---------------------------------------
  // Seconds added to every style timestamp to line the robot's move up with the
  // footage. The recording's t=0 lands a little after "record start" (device
  // open latency), so if the slow-mo kicks in too EARLY relative to the move,
  // raise this (e.g. 0.3); too LATE, lower it (negative is fine).
  timelineOffset: Number(process.env.TIMELINE_OFFSET ?? 0),
  // Optional PNG (with transparency) overlaid on hold frames of styles that ask
  // for branding (Bullet Time's end frame). Blank = no logo.
  brandLogo: process.env.BRAND_LOGO || '',

  // Keep the raw capture after processing (useful for debugging). Off by default.
  keepRaw: bool(process.env.KEEP_RAW, false),

  // --- Three-screen booth flow ---------------------------------------------
  // The booth runs across three synchronized screens (entry tablet, camera
  // laptop, output tablet) driven by one server-owned session; see session.ts.
  //
  // Milliseconds between the entry tablet's Start tap and FFmpeg opening the
  // capture device. The gap lets the camera screen close its MJPEG preview so
  // the exclusive device is free. Raise it if recording occasionally fails to
  // start with a "device busy" error.
  armDelayMs: Number(process.env.ARM_DELAY_MS ?? 400),
  // How long a capture error stays on screen before the booth returns to idle.
  errorDwellSeconds: Number(process.env.ERROR_DWELL_SECONDS ?? 10),
  // Most recent videos kept in the gallery index (tmp/gallery.json).
  galleryLimit: Number(process.env.GALLERY_LIMIT ?? 200),

  // --- Supabase (cloud upload + QR share page) ------------------------------
  // When SUPABASE_URL + SUPABASE_KEY are set, every finished video is uploaded to
  // the storage bucket and a small public "watch" page (video preview + download
  // button) is generated; the booth's QR then points at that page so guests can
  // grab their clip from any phone, on any network. Leave blank to keep things
  // local (the QR falls back to the LAN download link).
  //   - The bucket must be PUBLIC (so the public file URLs resolve).
  //   - The key must be allowed to WRITE to it: use the service_role key, or the
  //     anon key together with a Storage policy that allows anonymous inserts.
  supabaseUrl: (process.env.SUPABASE_URL || '').replace(/\/$/, ''),
  supabaseKey: process.env.SUPABASE_KEY || process.env.SUPABASE_ANON_KEY || '',
  supabaseBucket: process.env.SUPABASE_BUCKET || 'SLOWMO-BOOTH',
  // Optional Supabase table that each guest's details are inserted into (name,
  // email, style, filename, share_url). Best-effort: a missing table or a failed
  // insert is logged and never interrupts the booth. See the README for the SQL.
  supabaseGuestsTable: process.env.SUPABASE_GUESTS_TABLE || 'guests',

  tmpDir,

  // --- OSC (DOBOT robot trigger) --------------------------------------------
  // When a guest taps Capture, the booth fires an OSC message over UDP to the
  // DOBOT PC's OSC_C listener so the arm runs its sequence. Browsers can't send
  // UDP, so the frontend hits POST /api/osc/trigger and the backend sends it.
  oscEnabled: bool(process.env.OSC_ENABLED, true),
  oscHost: process.env.OSC_HOST || '192.168.0.50', // DOBOT PC LAN IP (ipconfig on that PC)
  oscPort: Number(process.env.OSC_PORT ?? 9012), // OSC_C "Listen Port"
  oscAddress: process.env.OSC_ADDRESS || '/robot/sequence1/run',

  // --- KUKA (via BoothControl's booth-bridge.js) -----------------------------
  // When enabled, Start first brings the KUKA to the chosen style's start pose
  // (shot 1 Speed Ramp, 2 Freeze Frame, 3 Bullet Time, 4 Slow-Mo Spin), then
  // records, and sends GO at the end of the 3-2-1. See kuka.ts.
  kukaEnabled: bool(process.env.KUKA_ENABLED, false),
  kukaBridgeUrl: (process.env.KUKA_BRIDGE_URL || 'http://127.0.0.1:8080').replace(/\/$/, ''),
  // Longest wait for the robot to get home (from a previous take) and then
  // reach the start pose, before the take is abandoned.
  kukaReadyTimeoutMs: Number(process.env.KUKA_READY_TIMEOUT_MS ?? 45000),

  isWindows: platform === 'win32',
  verboseFfmpeg: bool(process.env.VERBOSE_FFMPEG, false),
};

export type AppConfig = typeof config;
