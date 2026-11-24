/**
 * Thin client for the SlowMo Booth backend.
 *
 * BACKEND defaults to the page host on port 4000 so the booth works when opened
 * from another device on the LAN, but can be overridden with VITE_BACKEND_URL.
 */
import type { StyleId, StyleInfo } from './types';

const envUrl = import.meta.env.VITE_BACKEND_URL as string | undefined;

export const BACKEND =
  envUrl && envUrl.trim() !== ''
    ? envUrl.trim().replace(/\/$/, '')
    : `${window.location.protocol}//${window.location.hostname}:4000`;

export const WS_URL = BACKEND.replace(/^http/, 'ws') + '/ws';

async function postJson(path: string, body?: unknown) {
  // Never let a request hang the UI forever (e.g. if the backend is wedged or
  // was restarted). 15s comfortably covers start/stop, which respond in <5s.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  let res: Response;
  try {
    res = await fetch(`${BACKEND}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') {
      throw new Error('The booth server did not respond. Please try again.');
    }
    throw new Error('Could not reach the booth server.');
  } finally {
    clearTimeout(timer);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

/** Cloud-share status for the latest processed video. */
export interface LatestInfo {
  ok: boolean;
  filename?: string;
  name?: string;
  shareUrl?: string;
  shareStatus?: 'off' | 'pending' | 'ready' | 'failed';
}

export const api = {
  /** Starts capture; the backend fires the robot after the style's countdown.
   *  `elapsedMs` = how long capture had been running when it replied, so the
   *  UI can sync its countdown/cues to the recording clock. */
  async startRecording(name: string, style: StyleId): Promise<{ elapsedMs: number }> {
    const res = await postJson('/api/record/start', { name, style });
    return { elapsedMs: Number(res.elapsedMs) || 0 };
  },
  async fetchStyles(): Promise<StyleInfo[]> {
    const res = await fetch(`${BACKEND}/api/styles`);
    if (!res.ok) throw new Error(`styles failed (${res.status})`);
    const data = await res.json();
    return data.styles as StyleInfo[];
  },
  stopRecording() {
    return postJson('/api/record/stop');
  },
  /** Fire the DOBOT robot's OSC sequence. Best-effort — never throws so it can't
   *  disrupt the capture flow; resolves to false if the robot is unreachable. */
  async triggerOsc(style?: StyleId): Promise<boolean> {
    try {
      const res = await postJson('/api/osc/trigger', style ? { style } : undefined);
      return res?.sent === true;
    } catch {
      return false;
    }
  },
  /** Metadata for the most recent processed video (includes cloud-share state). */
  async fetchLatest(): Promise<LatestInfo> {
    const res = await fetch(`${BACKEND}/api/video/latest`);
    if (!res.ok) throw new Error(`latest failed (${res.status})`);
    return res.json();
  },
  previewUrl() {
    // Cache-buster forces a fresh MJPEG connection each time we show it.
    return `${BACKEND}/api/preview?t=${Date.now()}`;
  },
  videoFileUrl(filename: string) {
    return `${BACKEND}/api/video/file/${encodeURIComponent(filename)}`;
  },
  downloadUrl(filename: string) {
    return `${BACKEND}/api/download/${encodeURIComponent(filename)}`;
  },
};
