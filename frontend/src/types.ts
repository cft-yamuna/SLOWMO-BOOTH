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

/** Lifecycle of a take, owned by the backend (see backend/src/session.ts). */
export type SessionPhase = 'idle' | 'arming' | 'recording' | 'processing' | 'ready' | 'error';

export type ShareStatus = 'off' | 'pending' | 'ready' | 'failed';

/**
 * The whole booth state, broadcast over the WebSocket after every transition.
 * All three screens are a pure function of this snapshot, which is what keeps
 * the entry tablet, the camera laptop and the output tablet in agreement.
 *
 * `startedAt`, `readyAt` and `serverNow` are all on the BACKEND's clock — see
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
  message: string;
  progress: number;
  filename: string | null;
  shareUrl: string | null;
  shareStatus: ShareStatus;
  error: string | null;
  dwellSeconds: number;
  readyAt: number | null;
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
