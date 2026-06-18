/**
 * Tiny in-process event bus used to push processing status from the FFmpeg
 * layer to all connected WebSocket clients without tight coupling.
 */
import { EventEmitter } from 'node:events';

export interface StatusEvent {
  type: 'status' | 'done' | 'error';
  message: string;
  /** 0–100 progress for the processing screen. */
  progress?: number;
  /** Present on `done`. */
  filename?: string;
  name?: string;
}

class Bus extends EventEmitter {
  status(event: StatusEvent) {
    this.emit('status', event);
  }
}

export const bus = new Bus();
