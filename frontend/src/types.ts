export type Step = 'welcome' | 'name' | 'camera' | 'processing' | 'output';

/** Status messages pushed from the backend over the WebSocket. */
export interface StatusEvent {
  type: 'status' | 'done' | 'error' | 'hello';
  message: string;
  progress?: number;
  filename?: string;
  name?: string;
}
