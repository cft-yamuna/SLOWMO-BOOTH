/**
 * Tiny in-process event bus used to push processing status from the FFmpeg
 * layer to all connected WebSocket clients without tight coupling.
 *
 * Two channels:
 *   'status'  — low-level processing progress emitted by the FFmpeg pipeline.
 *   'session' — the whole booth session snapshot, broadcast to the three
 *               screens (entry tablet / camera laptop / output tablet) so they
 *               always agree on what the booth is doing. See session.ts.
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
  /** Broadcast a session snapshot. Typed as unknown here to keep this module
   *  dependency-free; session.ts owns the shape. */
  session(snapshot: unknown) {
    this.emit('session', snapshot);
  }
}

export const bus = new Bus();
