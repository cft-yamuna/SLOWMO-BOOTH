/**
 * Supabase Storage integration.
 *
 * Upload finished videos to public storage and link the booth QR to the
 * separately hosted guest player and download page.
 */
import fs from 'node:fs';
import dns from 'node:dns';
import { config } from './config.js';

export interface GuestRegistration {
  name: string;
  email: string;
  phone: string;
  registeredAt: string;
}

// Prefer IPv4 when resolving hostnames. On networks doing NAT64/DNS64 (where the
// booth PC was seen returning IPv6 `64:ff9b::` addresses), Node/undici can stall
// on a dead IPv6 path and time out (UND_ERR_CONNECT_TIMEOUT) before falling back
// to IPv4 — which showed up as a generic "fetch failed" on uploads.
dns.setDefaultResultOrder('ipv4first');

/** True when both a project URL and a key are configured. */
export function supabaseEnabled(): boolean {
  return Boolean(config.supabaseUrl && config.supabaseKey);
}

/** Public URL for an object in the configured bucket (bucket must be public). */
function publicUrl(remotePath: string): string {
  return `${config.supabaseUrl}/storage/v1/object/public/${config.supabaseBucket}/${remotePath}`;
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One upload attempt. Throws on a non-OK HTTP response (with `.status` set). */
async function uploadOnce(remotePath: string, body: Uint8Array | string, contentType: string): Promise<void> {
  const url = `${config.supabaseUrl}/storage/v1/object/${config.supabaseBucket}/${remotePath}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.supabaseKey}`,
      apikey: config.supabaseKey,
      'Content-Type': contentType,
      'x-upsert': 'true', // replace if a file with this name already exists
    },
    body,
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    const err = new Error(`Supabase upload ${res.status} for "${remotePath}": ${detail.slice(0, 300)}`);
    (err as Error & { status?: number }).status = res.status;
    throw err;
  }
}

/**
 * Upload bytes (or a string) to `remotePath`, retrying transient failures.
 * "fetch failed" (connection drop / DNS blip) and 5xx/429 are worth retrying;
 * clear client errors (4xx) are not — they won't fix themselves.
 */
async function uploadObject(remotePath: string, body: Buffer | string, contentType: string): Promise<void> {
  const payload = typeof body === 'string' ? body : new Uint8Array(body);
  // The booth's internet can be flaky (NAT64 / intermittent wifi), so retry a
  // few times with backoff to ride out transient connect timeouts.
  const MAX = 5;
  let lastErr: unknown;
  for (let attempt = 1; attempt <= MAX; attempt++) {
    try {
      await uploadOnce(remotePath, payload, contentType);
      return;
    } catch (err) {
      lastErr = err;
      const status = (err as { status?: number }).status;
      // Don't retry definitive client errors (e.g. 401/403/404), but do retry
      // network failures (no status) and 5xx/429.
      if (status && status < 500 && status !== 429) break;
      if (attempt < MAX) {
        const cause = (err as { cause?: unknown }).cause;
        console.warn(`[supabase] upload attempt ${attempt}/${MAX} failed, retrying:`, (err as Error).message, cause ?? '');
        await delay(1000 * attempt);
      }
    }
  }
  throw lastErr;
}

/** Upload the MP4 and return both the guest page and public video URLs. */
export async function publishToSupabase(
  localMp4Path: string,
  _guestName: string,
  filename: string,
): Promise<{ shareUrl: string; videoUrl: string } | null> {
  if (!supabaseEnabled()) return null;
  try {
    const videoPath = `videos/${encodeURIComponent(filename)}`;
    const mp4 = await fs.promises.readFile(localMp4Path);
    await uploadObject(videoPath, mp4, 'video/mp4');

    const videoUrl = publicUrl(videoPath);
    const shareUrl = new URL(config.guestWatchUrl);
    shareUrl.searchParams.set('player', '2');
    shareUrl.hash = new URLSearchParams({ video: videoUrl }).toString();
    return { shareUrl: shareUrl.href, videoUrl };
  } catch (err) {
    const e = err as Error & { cause?: unknown };
    console.warn(
      '[supabase] could not prepare the guest share link.',
      e?.message ?? err,
      e?.cause ?? '',
    );
    return null;
  }
}

/** Keep the registration and its finished video URL together in one row. */
export async function saveVideoRecord(
  filename: string,
  name: string,
  registration: GuestRegistration | null,
  videoUrl: string | null,
  shareUrl: string | null,
): Promise<boolean> {
  if (!supabaseEnabled()) return false;
  const url = `${config.supabaseUrl}/rest/v1/booth_videos`;
  const row = {
    filename,
    name: registration?.name || name || 'Guest',
    email: registration?.email ?? null,
    phone: registration?.phone ?? null,
    registered_at: registration?.registeredAt ?? null,
    video_url: videoUrl,
    share_url: shareUrl,
  };
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.supabaseKey}`,
          apikey: config.supabaseKey,
          'Content-Type': 'application/json',
          Prefer: 'resolution=merge-duplicates,return=minimal',
        },
        body: JSON.stringify(row),
      });
      if (res.ok) return true;
      const detail = (await res.text()).slice(0, 300);
      if (res.status < 500 && res.status !== 429) {
        console.error(`[supabase] Table write ${res.status}: ${detail}`);
        return false;
      }
      console.warn(`[supabase] Table write attempt ${attempt}/3 failed: ${res.status} ${detail}`);
    } catch (err) {
      console.warn(`[supabase] Table write attempt ${attempt}/3 failed:`, err);
    }
    if (attempt < 3) await delay(1000 * attempt);
  }
  return false;
}
