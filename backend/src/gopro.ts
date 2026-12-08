/** Receive the GoPro's Wi-Fi preview feed for the laptop preview and recording. */
import dgram from 'node:dgram';
import type { Writable } from 'node:stream';
import { config } from './config.js';

let started = false;
let starting: Promise<void> | null = null;
let receiver: dgram.Socket | null = null;
let consumer: Writable | null = null;
let canWrite = true;
let lastPacketAt = 0;
let heartbeatTimer: NodeJS.Timeout | null = null;
const heartbeat = dgram.createSocket('udp4');
heartbeat.unref();

async function listen(): Promise<void> {
  if (receiver) return;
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
  socket.on('message', (packet) => {
    if (packet[0] !== 0x47) return; // MPEG-TS packets start with a sync byte.
    lastPacketAt = Date.now();
    if (!consumer || !canWrite) return;
    const target = consumer;
    canWrite = target.write(packet);
    if (!canWrite) target.once('drain', () => { if (consumer === target) canWrite = true; });
  });
  receiver = socket;
}

/** Route the live MPEG-TS packets to FFmpeg preview or to a raw .ts recording. */
export function attachGoProInput(target: Writable): void {
  consumer = target;
  canWrite = true;
  target.once('close', () => detachGoProInput(target));
}

export function detachGoProInput(target: Writable): void {
  if (consumer === target) consumer = null;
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
  await listen();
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
