/**
 * Thin client for the SlowMo Booth backend.
 *
 * BACKEND defaults to the page host on port 4000 so the booth works when opened
 * from another device on the LAN, but can be overridden with VITE_BACKEND_URL.
 */
import type { SessionSnapshot } from './types';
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
  shareStatus?: 'off' | 'pending' | 'queued' | 'ready' | 'failed';
}

export type VideoShareInfo =
  | { shareStatus: 'off' | 'failed' | 'queued' }
  | { shareStatus: 'pending'; uploadPercent?: number }
  | { shareStatus: 'ready'; shareUrl: string };

export const api = {
  startRecording() {
    return postJson('/api/record/start', { source: 'camera' });
  },
  capture(): Promise<{ session: SessionSnapshot }> {
    return postJson('/api/record/start', { source: 'tablet' });
  },
  async fetchSession(): Promise<SessionSnapshot> {
    const response = await fetch(`${BACKEND}/api/session`, { cache: 'no-store' });
    if (!response.ok) throw new Error('Could not reach the booth.');
    return (await response.json()).session;
  },
  registerCapture(id: string, details: { name: string; email: string; phone: string; city: string; age: number }) {
    return postJson(`/api/session/${encodeURIComponent(id)}/register`, details);
  },
  async fetchCapture(id: string): Promise<{ filename: string; renderStatus: string }> {
    const response = await fetch(`${BACKEND}/api/captures/${encodeURIComponent(id)}`, { cache: 'no-store' });
    if (!response.ok) throw new Error('Could not read this recording.');
    return (await response.json()).capture;
  },
  stopRecording() {
    return postJson('/api/record/stop');
  },
  resetSession() {
    return postJson('/api/session/reset');
  },
  /** Fire the DOBOT robot's OSC sequence. Best-effort — never throws so it can't
   *  disrupt the capture flow; resolves to false if the robot is unreachable. */
  async triggerOsc(): Promise<boolean> {
    try {
      const res = await postJson('/api/osc/trigger');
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
  async fetchVideoShare(filename: string, signal: AbortSignal): Promise<VideoShareInfo> {
    const res = await fetch(`${BACKEND}/api/video/share/${encodeURIComponent(filename)}`, { signal, cache: 'no-store' });
    if (!res.ok) throw new Error(`Share status failed (${res.status})`);
    return res.json();
  },
  retryVideoShare(filename: string): Promise<VideoShareInfo> {
    return postJson(`/api/video/share/${encodeURIComponent(filename)}`);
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
