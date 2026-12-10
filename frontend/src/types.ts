export type Step = 'name' | 'camera' | 'processing' | 'output';

/** Status messages pushed from the backend over the WebSocket. */
export interface StatusEvent {
  type: 'status' | 'done' | 'error' | 'hello' | 'capture' | 'reset' | 'registered';
  captureId?: string;
  message: string;
  progress?: number;
  filename?: string;
  name?: string;
  recording?: boolean;
  source?: 'tablet' | 'camera';
  stage?: 'countdown' | 'recording' | 'stopped' | 'failed';
  countdownEndsAt?: number;
  resetVersion?: number;
}

export interface SessionSnapshot {
  phase: 'idle' | 'arming' | 'recording' | 'registering' | 'error';
  captureId: string | null;
  filename: string | null;
  name: string;
  source: 'camera' | 'tablet';
  countdownEndsAt: number | null;
  startedAt: number | null;
  recordSeconds: number;
  error: string | null;
  serverNow: number;
}
