/** Receive the GoPro's Wi-Fi preview feed for the laptop preview and recording. */
import dgram from 'node:dgram';
import type { Writable } from 'node:stream';
import { config } from './config.js';

const UDP_BUFFER_BYTES = 4 * 1024 * 1024;
const INPUT_BUFFER_BYTES = { preview: 512 * 1024, recording: 4 * 1024 * 1024 };
type InputMode = keyof typeof INPUT_BUFFER_BYTES;

export class GoProBufferOverflowError extends Error {
  constructor() {
    super('The GoPro video buffer filled. Please try again.');
  }
}

let started = false;
let starting: Promise<void> | null = null;
let listening: Promise<void> | null = null;
let consumer: { stream: Writable; maxBytes: number } | null = null;
let lastPacketAt = 0;
let heartbeatTimer: NodeJS.Timeout | null = null;
const heartbeat = dgram.createSocket('udp4');
heartbeat.unref();

async function bindReceiver(): Promise<void> {
  const socket = dgram.createSocket('udp4');
  await new Promise<void>((resolve, reject) => {
    socket.once('error', reject);
    socket.bind(config.goproStreamPort, '0.0.0.0', () => {
      socket.off('error', reject);
      resolve();
    });
  });
  socket.unref();
  socket.on('error', (error) => console.error('[gopro] UDP receiver:', error));
  try {
    socket.setRecvBufferSize(UDP_BUFFER_BYTES);
  } catch (error) {
    console.warn('[gopro] Could not enlarge the UDP receive buffer:', error);
  }
  socket.on('message', (packet) => {
    if (packet[0] !== 0x47) return; // MPEG-TS packets start with a sync byte.
    lastPacketAt = Date.now();
    if (!consumer) return;
    const { stream, maxBytes } = consumer;
    if (stream.destroyed || stream.writableEnded) {
      detachGoProInput(stream);
      return;
    }
    // UDP keeps delivering packets while the writer drains. Use the writable's
    // FIFO to absorb short stalls and stop the consumer if its queue fills.
    if (stream.writableLength + packet.length > maxBytes) {
      detachGoProInput(stream);
      stream.destroy(new GoProBufferOverflowError());
      return;
    }
    stream.write(packet);
  });
}

/** Route the live MPEG-TS packets to FFmpeg preview or to a raw .ts recording. */
export function attachGoProInput(target: Writable, mode: InputMode): void {
  consumer = { stream: target, maxBytes: INPUT_BUFFER_BYTES[mode] };
  target.once('close', () => detachGoProInput(target));
}

export function detachGoProInput(target: Writable): void {
  if (consumer?.stream === target) consumer = null;
}

async function command(action: 'start' | 'stop'): Promise<Response> {
  return fetch(`http://${config.goproHost}:8080/gopro/camera/stream/${action}`, {
    signal: AbortSignal.timeout(5000),
  });
}

export function isGoProCapture(): boolean {
  return config.captureInputFormat === 'gopro';
}

export async function ensureGoProStream(): Promise<void> {
  if (!isGoProCapture()) return;
  listening ??= bindReceiver().catch((error) => {
    listening = null;
    throw error;
  });
  await listening;
  if (started && Date.now() - lastPacketAt < 10_000) return;
  if (starting) return starting;
  starting = (async () => {
    try {
      let response = await command('start');
      if (response.status === 409) {
        await command('stop');
        response = await command('start');
      }
      if (!response.ok) throw new Error(`GoPro rejected the stream request (${response.status}).`);
      started = true;
      lastPacketAt = Date.now();
      // Keep the camera's preview stream alive while guests use the booth.
      const pulse = () => heartbeat.send(
        Buffer.from('_GPHD_:0:0:2:0.000000\n'),
        config.goproStreamPort,
        config.goproHost,
        () => undefined,
      );
      pulse();
      if (!heartbeatTimer) {
        heartbeatTimer = setInterval(pulse, 2500);
        heartbeatTimer.unref();
      }
    } catch (error) {
      started = false;
      throw new Error(`Could not start the GoPro Wi-Fi video feed at ${config.goproHost}. ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      starting = null;
    }
  })();
  return starting;
}
