/**
 * Tiny in-process event bus used to push processing status from the FFmpeg
 * layer to all connected WebSocket clients without tight coupling.
 */
import { EventEmitter } from 'node:events';

export interface StatusEvent {
  type: 'status' | 'done' | 'error' | 'capture' | 'reset' | 'registered';
  captureId?: string;
  message: string;
  /** 0–100 progress for the processing screen. */
  progress?: number;
  /** Present on `done`. */
  filename?: string;
  name?: string;
  recording?: boolean;
  source?: 'tablet' | 'camera';
  stage?: 'countdown' | 'recording' | 'stopped' | 'failed';
  countdownEndsAt?: number;
  resetVersion?: number;
}

class Bus extends EventEmitter {
  processingCaptureId?: string;
  latestProcessingStatus: StatusEvent | null = null;

  status(event: StatusEvent) {
    this.emit('status', event);
  }

  processing(event: StatusEvent) {
    event = { ...event, captureId: event.captureId ?? this.processingCaptureId };
    this.latestProcessingStatus = event;
    this.status(event);
  }
}

export const bus = new Bus();
