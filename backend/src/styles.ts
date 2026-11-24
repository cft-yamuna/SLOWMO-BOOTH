/**
 * Motion styles — one per KUKA/DOBOT robot sequence.
 *
 * Each style describes its motion timeline exactly as on the event's motion
 * sheets. All times are seconds on the RECORDING timeline, where 0 is the moment
 * recording starts:
 *
 *   0 ─ countdown ─ 3 ─────── action ─────── end
 *   (recorded, never shown)   (speed-curved into the final video)
 *
 * Recording starts when the guest taps Capture; the on-screen 3-2-1 runs while
 * the capture card warms up (its color-bar "no signal" frames land here and are
 * cut), and the robot is fired at the end of the countdown.
 *
 * `speed` is PLAYBACK speed: 1 = real time, 2 = twice as fast, 0.25 = 4x slow.
 * A segment with `to` ramps linearly from `from` to `to`. Segments must be
 * contiguous. Anything slower than real time is AI-interpolated (RIFE).
 */
import { config } from './config.js';

export type StyleId = 'slowmo-spin' | 'bullet-time' | 'freeze-frame' | 'speed-ramp';

export interface SpeedSegment {
  start: number;
  end: number;
  from: number;
  to?: number;
}

export interface StyleDef {
  id: StyleId;
  name: string;
  tagline: string;
  /** Seconds of 3-2-1 before the action (and the robot trigger). */
  countdown: number;
  /** Total recording length, countdown included; the booth auto-stops here. */
  recordSeconds: number;
  /** On-screen prompts for the guest, keyed by recording time. */
  cues: Array<{ at: number; text: string }>;
  segments: SpeedSegment[];
  /** Freeze the last frame and hold it, with a flash + grade (and optional logo). */
  hold?: { seconds: number; flash: boolean; brand: boolean };
}

export const STYLES: Record<StyleId, StyleDef> = {
  // Countdown 0–3 · Initiate turn 3–4 · Orbit + spin 4–7 · Final pose 7–8
  'slowmo-spin': {
    id: 'slowmo-spin',
    name: 'Slow-Mo Spin',
    tagline: 'Smooth 180° orbit while you turn, in cinematic slow motion.',
    countdown: 3,
    recordSeconds: 8,
    cues: [
      { at: 3, text: 'Start turning…' },
      { at: 4, text: 'Spin!' },
      { at: 7, text: 'Face the camera & hold' },
    ],
    segments: [
      { start: 3.0, end: 4.0, from: 1 },
      { start: 4.0, end: 4.3, from: 1, to: 0.4 },
      { start: 4.3, end: 6.7, from: 0.4 },
      { start: 6.7, end: 7.0, from: 0.4, to: 1 },
      { start: 7.0, end: 8.0, from: 1 },
    ],
  },

  // Countdown 0–3 · Orbit accelerates 3–4 · Bullet-time orbit 4–6.5 · Freeze & hold 6.5–8
  'bullet-time': {
    id: 'bullet-time',
    name: 'Bullet Time',
    tagline: 'Time freezes as the camera orbits you. Ends on a hero frame.',
    countdown: 3,
    recordSeconds: 7,
    cues: [
      { at: 3, text: 'Strike a dynamic pose!' },
      { at: 4, text: 'Hold it… you’re frozen in time' },
    ],
    segments: [
      { start: 3.0, end: 3.6, from: 1 },
      { start: 3.6, end: 4.0, from: 1, to: 0.3 },
      { start: 4.0, end: 6.5, from: 0.3 },
    ],
    hold: { seconds: 1.5, flash: true, brand: true },
  },

  // Countdown 0–3 · Push-in 1x→2x 3–4 · Sweep & build 4–5.5 · Freeze & hold 5.5–7
  'freeze-frame': {
    id: 'freeze-frame',
    name: 'Freeze Frame',
    tagline: 'High-energy move that snaps to a crisp, stylised freeze.',
    countdown: 3,
    recordSeconds: 6,
    cues: [
      { at: 3, text: 'Move! Bring the energy' },
      { at: 4.5, text: 'Hit your hero pose!' },
    ],
    segments: [
      { start: 3.0, end: 4.0, from: 1, to: 2 },
      { start: 4.0, end: 4.4, from: 2, to: 1 },
      { start: 4.4, end: 5.5, from: 1 },
    ],
    hold: { seconds: 2, flash: true, brand: false },
  },

  // Countdown 0–3 · Fast push 1x→2.5x 3–4 · Ramp down to 0.25x 4–5 · Slow-mo orbit 5–7 · Final pose 7–8
  'speed-ramp': {
    id: 'speed-ramp',
    name: 'Speed Ramp',
    tagline: 'Fast, punchy start that glides into a dramatic slow-mo reveal.',
    countdown: 3,
    recordSeconds: 8,
    cues: [
      { at: 3, text: 'Walk in / make your move!' },
      { at: 5, text: 'Slow it down… look at the camera' },
      { at: 7, text: 'Hold your pose' },
    ],
    segments: [
      { start: 3.0, end: 4.0, from: 1, to: 2.5 },
      { start: 4.0, end: 5.0, from: 2.5, to: 0.25 },
      { start: 5.0, end: 7.0, from: 0.25 },
      { start: 7.0, end: 7.3, from: 0.25, to: 1 },
      { start: 7.3, end: 8.0, from: 1 },
    ],
  },
};

export const DEFAULT_STYLE: StyleId = 'slowmo-spin';

export function isStyleId(v: unknown): v is StyleId {
  return typeof v === 'string' && v in STYLES;
}

/** OSC address that runs this style's robot sequence. Per-style override via
 *  OSC_ADDRESS_SLOWMO_SPIN / _BULLET_TIME / _FREEZE_FRAME / _SPEED_RAMP,
 *  otherwise the shared OSC_ADDRESS. */
export function oscAddressFor(style: StyleId): string {
  const key = `OSC_ADDRESS_${style.toUpperCase().replace(/-/g, '_')}`;
  return process.env[key] || config.oscAddress;
}

/** Public, UI-facing view of a style (served at GET /api/styles). */
export function publicStyles() {
  return Object.values(STYLES).map(({ id, name, tagline, countdown, recordSeconds, cues }) => ({
    id,
    name,
    tagline,
    countdown,
    recordSeconds,
    cues,
  }));
}
