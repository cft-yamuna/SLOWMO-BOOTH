/**
 * Central configuration.
 *
 * Everything that changes between development (laptop webcam) and production
 * (HDMI capture card) lives here and is driven by environment variables, so the
 * rest of the application never needs to change.
 */
import dotenv from 'dotenv';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

dotenv.config();
dotenv.config({ path: fileURLToPath(new URL('../../.env', import.meta.url)) });

const platform = process.platform;

function mediaToolPath(tool: 'ffmpeg' | 'ffprobe', override?: string): string {
  const executable = platform === 'win32' ? `${tool}.exe` : tool;
  if (override && override !== tool && override !== executable) return override;

  const ffmpeg = process.env.FFMPEG_PATH;
  if (tool === 'ffprobe' && ffmpeg && path.dirname(ffmpeg) !== '.') {
    const sibling = path.resolve(path.dirname(ffmpeg), executable);
    if (existsSync(sibling)) return sibling;
  }
  if (platform === 'win32' && process.env.LOCALAPPDATA) {
    const installed = path.join(process.env.LOCALAPPDATA, 'SlowMoBooth', 'ffmpeg', executable);
    if (existsSync(installed)) return installed;
  }
  return override || tool;
}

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
  ffmpegPath: mediaToolPath('ffmpeg', process.env.FFMPEG_PATH),
  ffprobePath: mediaToolPath('ffprobe', process.env.FFPROBE_PATH),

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
  // HERO13 Black Wi-Fi preview stream (used when CAPTURE_INPUT_FORMAT=gopro).
  goproHost: process.env.GOPRO_HOST || '10.5.5.9',
  goproStreamPort: Number(process.env.GOPRO_STREAM_PORT || 8554),

  // Slow window timing in the usable source footage.
  slowStart: Number(process.env.SLOW_START ?? 3),
  slowDuration: Number(process.env.SLOW_DURATION ?? 1),
  slowFactor: Number(process.env.SLOW_FACTOR ?? 2), // 2 = half speed
  soundtrackPath: process.env.SOUNDTRACK_PATH?.trim() || '',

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

  // Keep the raw capture after processing (useful for debugging). Off by default.
  keepRaw: bool(process.env.KEEP_RAW, false),

  // --- Supabase (cloud upload + QR share page) ------------------------------
  // When SUPABASE_URL + SUPABASE_KEY are set, finished videos are uploaded and
  // the booth QR opens a public guest page with playback and download.
  //   - The bucket must be PUBLIC (so the public file URLs resolve).
  //   - Use a server-only service_role key for the dedicated delivery table.
  supabaseUrl: (process.env.SUPABASE_URL || '').replace(/\/$/, ''),
  supabaseKey: process.env.SUPABASE_KEY || process.env.SUPABASE_ANON_KEY || '',
  supabaseServiceKey: process.env.SUPABASE_SERVICE_ROLE_KEY || '',
  supabaseBucket: process.env.SUPABASE_BUCKET || 'SLOWMO-BOOTH',
  guestWatchUrl: process.env.GUEST_WATCH_URL || 'https://slowmo-booth-guest-video.vercel.app/watch.html',

  tmpDir,

  // --- OSC (DOBOT robot trigger) --------------------------------------------
  // When a guest taps Capture, the booth fires an OSC message over UDP to the
  // DOBOT PC's OSC_C listener so the arm runs its sequence. Browsers can't send
  // UDP, so the frontend hits POST /api/osc/trigger and the backend sends it.
  oscEnabled: bool(process.env.OSC_ENABLED, true),
  oscHost: process.env.OSC_HOST || '192.168.0.50', // DOBOT PC LAN IP (ipconfig on that PC)
  oscPort: Number(process.env.OSC_PORT ?? 9012), // OSC_C "Listen Port"
  oscAddress: process.env.OSC_ADDRESS || '/robot/sequence1/run',

  isWindows: platform === 'win32',
  verboseFfmpeg: bool(process.env.VERBOSE_FFMPEG, false),
};

export type AppConfig = typeof config;
