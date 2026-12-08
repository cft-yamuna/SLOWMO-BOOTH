/**
 * Tiny in-process event bus used to push processing status from the FFmpeg
 * layer to all connected WebSocket clients without tight coupling.
 */
import { EventEmitter } from 'node:events';

export interface StatusEvent {
  type: 'status' | 'done' | 'error' | 'capture' | 'reset';
  message: string;
  /** 0–100 progress for the processing screen. */
  progress?: number;
  /** Present on `done`. */
  filename?: string;
  name?: string;
  recording?: boolean;
  source?: 'tablet';
  stage?: 'countdown' | 'recording' | 'stopped' | 'failed';
  countdownEndsAt?: number;
  resetVersion?: number;
}

class Bus extends EventEmitter {
  latestProcessingStatus: StatusEvent | null = null;

  status(event: StatusEvent) {
    this.emit('status', event);
  }

  processing(event: StatusEvent) {
    this.latestProcessingStatus = event;
    this.status(event);
  }
}

export const bus = new Bus();
