export type Step = 'welcome' | 'style' | 'name' | 'camera' | 'processing' | 'output';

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

/** Status messages pushed from the backend over the WebSocket. */
export interface StatusEvent {
  type: 'status' | 'done' | 'error' | 'hello';
  message: string;
  progress?: number;
  filename?: string;
  name?: string;
}
