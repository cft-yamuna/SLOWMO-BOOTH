export type Step = 'name' | 'camera' | 'processing' | 'output';

/** Status messages pushed from the backend over the WebSocket. */
export interface StatusEvent {
  type: 'status' | 'done' | 'error' | 'hello' | 'capture' | 'reset';
  message: string;
  progress?: number;
  filename?: string;
  name?: string;
  recording?: boolean;
  source?: 'tablet';
  stage?: 'countdown' | 'recording' | 'stopped' | 'failed';
  countdownEndsAt?: number;
  resetVersion?: number;
}
