export type StyleId = 'slowmo-spin' | 'bullet-time' | 'freeze-frame' | 'speed-ramp';

/** A motion style as served by GET /api/styles. Times are seconds on the
 *  recording clock (0 = capture start). */
export interface StyleInfo {
  id: StyleId;
  name: string;
  tagline: string;
  countdown: number;
  recordSeconds: number;
  cues: Array<{ at: number; text: string }>;
}

/** Which of the booth's three screens this device is. See roles.ts. */
export type Role = 'entry' | 'camera' | 'output';

/** Lifecycle of a take, owned by the backend (see backend/src/session.ts). Renders
 *  happen in the background and are deliberately not a phase. */
export type SessionPhase = 'idle' | 'arming' | 'recording' | 'error';

export type ShareStatus = 'off' | 'pending' | 'ready' | 'failed';

/**
 * The whole booth state, broadcast over the WebSocket after every transition.
 * All three screens are a pure function of this snapshot, which is what keeps
 * the entry tablet, the camera laptop and the output tablet in agreement.
 *
 * `startedAt` and `serverNow` are both on the BACKEND's clock — see
 * useSession's clock-offset handling before doing arithmetic with them.
 */
export interface SessionSnapshot {
  takeId: number;
  phase: SessionPhase;
  guest: { name: string };
  style: StyleId | null;
  styleName: string | null;
  countdown: number;
  recordSeconds: number;
  cues: Array<{ at: number; text: string }>;
  startedAt: number | null;
  error: string | null;
  /** Short progress line while arming (e.g. the robot moving into place). */
  status: string | null;
  /** A clip that failed to render; shown on the entry tablet until the next take. */
  notice: string | null;
  /** The newest finished clip; stays until a newer one replaces it. */
  latest: GalleryItem | null;
  serverNow: number;
}

/** One past take, for the output screen's auto-scrolling gallery. */
export interface GalleryItem {
  filename: string;
  name: string;
  style: string | null;
  createdAt: number;
  shareUrl?: string;
  shareStatus: ShareStatus;
}

/** Messages pushed from the backend over the WebSocket. */
export type SocketEvent =
  | { type: 'hello'; message: string }
  | { type: 'session'; session: SessionSnapshot }
  | { type: 'status' | 'done' | 'error'; message: string; progress?: number; filename?: string };
