/**
 * OSC (Open Sound Control) sender — fires a UDP message to the DOBOT robot's
 * OSC_C listener so the arm runs its sequence when a guest captures.
 *
 * The browser cannot send UDP, so the frontend hits POST /api/osc/trigger and we
 * send the packet from here. Encoding is byte-identical to the DOBOT UI's
 * pack_osc_message (utf-8 strings, null-terminated + padded to 4 bytes; ints/
 * floats big-endian; booleans carry no payload). Best-effort: a send failure is
 * logged but never throws into the capture flow — a missing robot must not block
 * a recording.
 */
import dgram from 'node:dgram';
import { config } from './config.js';

/** Pad a buffer with zero bytes up to a multiple of 4 (OSC alignment). */
function oscPad(buf: Buffer): Buffer {
  const pad = (4 - (buf.length % 4)) % 4;
  return pad ? Buffer.concat([buf, Buffer.alloc(pad)]) : buf;
}

/** Encode an OSC string: utf-8 + null terminator, padded to a multiple of 4. */
function oscString(str: string): Buffer {
  return oscPad(Buffer.concat([Buffer.from(str, 'utf8'), Buffer.from([0])]));
}

export type OscArg = string | number | boolean;

/** Build a complete OSC message (address + type tags + payload). */
export function packOsc(address: string, args: OscArg[] = []): Buffer {
  if (!address.startsWith('/')) throw new Error('OSC address must start with /');
  let tags = ',';
  const payload: Buffer[] = [];
  for (const a of args) {
    if (typeof a === 'boolean') {
      tags += a ? 'T' : 'F'; // booleans encode in the tag string, no payload
    } else if (Number.isInteger(a)) {
      tags += 'i';
      const b = Buffer.alloc(4);
      b.writeInt32BE(a as number);
      payload.push(b); // big-endian int32
    } else if (typeof a === 'number') {
      tags += 'f';
      const b = Buffer.alloc(4);
      b.writeFloatBE(a);
      payload.push(b); // big-endian float32
    } else {
      tags += 's';
      payload.push(oscString(String(a)));
    }
  }
  return Buffer.concat([oscString(address), oscString(tags), ...payload]);
}

/** Send a single OSC message over UDP. Resolves once the datagram is flushed. */
export function sendOsc(host: string, port: number, address: string, args: OscArg[] = []): Promise<void> {
  return new Promise((resolve, reject) => {
    const msg = packOsc(address, args);
    const sock = dgram.createSocket('udp4');
    sock.send(msg, port, host, (err) => {
      sock.close();
      if (err) return reject(err);
      if (config.verboseFfmpeg) {
        console.log(`[osc] sent ${address} ${JSON.stringify(args)} -> ${host}:${port} (${msg.length} bytes)`);
      }
      resolve();
    });
  });
}

/**
 * Fire an OSC trigger at the configured robot host/port. `address` selects the
 * sequence (defaults to OSC_ADDRESS; each style can map to its own).
 * Returns true on success, false on any failure — never throws, so callers can
 * fire-and-forget without risking the capture flow.
 */
export async function triggerRobot(address: string = config.oscAddress): Promise<boolean> {
  if (!config.oscEnabled) {
    if (config.verboseFfmpeg) console.log('[osc] disabled (OSC_ENABLED=false) — skipping trigger.');
    return false;
  }
  try {
    await sendOsc(config.oscHost, config.oscPort, address);
    return true;
  } catch (err) {
    console.warn('[osc] trigger failed (robot offline or unreachable?):', (err as Error).message);
    return false;
  }
}
