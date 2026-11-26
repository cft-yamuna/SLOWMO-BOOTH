/**
 * KUKA robot trigger — talks to the booth-bridge (BoothControl/booth-bridge.js),
 * the small Node program that sits between a browser and the KUKA controller's
 * C3 Bridge / KUKAVARPROXY on TCP 7000/7001.
 *
 * The bridge exposes the same HTTP API the operator's control page uses:
 *
 *   GET  /api/state            { connected, sim, state, sel, count, axis }
 *   POST /api/select?shot=1..4 writes BOOTH_SEL — only when home (state 0, sel 0)
 *   POST /api/go               writes BOOTH_GO   — only at the start pose (state 1)
 *   POST /api/abort            writes BOOTH_ABORT
 *
 * BOOTH_STATE on the controller (BOOTH_MAIN):
 *   0 home · 1 at start pose, ready · 2 running the take · 3 returning home
 *   9 stopped mid-shot (needs a manual jog home in T1)
 *
 * The booth drives it exactly like the control page does:
 *   Start tapped → wait until home → select the style's shot → wait for state 1
 *   → record + 3-2-1 → GO at the end of the countdown → robot returns home itself.
 *
 * Going through the bridge (rather than opening our own TCP link to the
 * controller) keeps its live-state safety checks in one place, and lets the
 * operator keep control.html open for monitoring and ABORT at the same time.
 */
import { config } from './config.js';
import type { StyleId } from './styles.js';

/** Shot numbers as defined in the bridge's control page and BOOTH_MAIN. */
const SHOT_FOR_STYLE: Record<StyleId, number> = {
  'speed-ramp': 1,
  'freeze-frame': 2,
  'bullet-time': 3,
  'slowmo-spin': 4,
};

export function shotFor(style: StyleId): number {
  const key = `KUKA_SHOT_${style.toUpperCase().replace(/-/g, '_')}`;
  const override = Number(process.env[key]);
  return override >= 1 && override <= 4 ? override : SHOT_FOR_STYLE[style];
}

export interface KukaState {
  connected: boolean;
  sim?: boolean;
  state: number | null;
  sel: number | null;
  count: number | null;
  axis?: string;
  error?: string;
}

export function kukaEnabled(): boolean {
  return config.kukaEnabled;
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function call(method: 'GET' | 'POST', pathAndQuery: string): Promise<any> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 3000);
  try {
    const res = await fetch(config.kukaBridgeUrl + pathAndQuery, { method, signal: ctrl.signal });
    const body: any = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body?.error || `bridge answered ${res.status}`);
    return body;
  } catch (err) {
    const e = err as Error;
    if (e.name === 'AbortError') throw new Error('robot bridge did not answer');
    if (/fetch failed|ECONNREFUSED/i.test(e.message)) {
      throw new Error(`robot bridge not running at ${config.kukaBridgeUrl}`);
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

export async function kukaState(): Promise<KukaState> {
  return call('GET', '/api/state');
}

/**
 * A shot has been selected and GO not yet sent: the robot is approaching or
 * sitting at its start pose. ABORT then simply arcs it back home. After GO an
 * abort brakes it mid-move (state 9, manual recovery), so we never send one
 * automatically past that point.
 */
let armed = false;

/**
 * Bring the robot to the start pose of `style`'s shot. Resolves once it reports
 * state 1 (ready). Rejects with a guest-safe message on timeout or fault.
 * `cancelled` is polled so a booth reset stops the wait promptly.
 */
export async function kukaPrepare(style: StyleId, cancelled: () => boolean): Promise<void> {
  const shot = shotFor(style);
  const deadline = Date.now() + config.kukaReadyTimeoutMs;
  const log = (m: string) => console.log(`[kuka] ${m}`);

  // 1. Wait until home and idle — the previous take may still be returning.
  for (;;) {
    if (cancelled()) return;
    const s = await kukaState();
    if (!s.connected) throw new Error('The robot is not connected.');
    if (s.state === 9) throw new Error('The robot stopped mid-shot. Ask staff to bring it home.');
    if (s.state === 0 && s.sel === 0) break;
    if (Date.now() > deadline) throw new Error('The robot is still busy. Please try again.');
    await delay(250);
  }

  // 2. Select the shot; the robot moves slowly round to its start pose.
  if (cancelled()) return;
  await call('POST', `/api/select?shot=${shot}`);
  armed = true;
  log(`shot ${shot} selected for ${style}, moving to start pose`);

  // 3. Wait for "at start pose, ready".
  for (;;) {
    if (cancelled()) return;
    const s = await kukaState().catch(() => null);
    if (s?.connected && s.state === 1) {
      log('at start pose, ready');
      return;
    }
    if (s?.state === 9) {
      armed = false;
      throw new Error('The robot stopped. Ask staff to bring it home.');
    }
    if (Date.now() > deadline) {
      await kukaCancel();
      throw new Error('The robot did not reach its start position in time.');
    }
    await delay(200);
  }
}

/** Start the robot's move (end of the countdown). Never throws. */
export async function kukaGo(): Promise<boolean> {
  if (!armed) return false;
  armed = false;
  try {
    await call('POST', '/api/go');
    console.log('[kuka] GO');
    return true;
  } catch (err) {
    console.warn('[kuka] GO failed:', (err as Error).message);
    return false;
  }
}

/**
 * Send the robot back home if a shot was selected but never started. Does
 * nothing after GO (see `armed`). Never throws.
 */
export async function kukaCancel(): Promise<void> {
  if (!armed) return;
  armed = false;
  try {
    await call('POST', '/api/abort');
    console.log('[kuka] take cancelled before GO, robot returning home');
  } catch (err) {
    console.warn('[kuka] abort failed:', (err as Error).message);
  }
}
