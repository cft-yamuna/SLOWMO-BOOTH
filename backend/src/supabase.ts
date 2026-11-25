/**
 * Supabase Storage integration.
 *
 * After a video is processed, we upload it to a public storage bucket and also
 * upload a small self-contained "watch" page (HTML) that embeds the video with a
 * download button. The booth's QR code then points at that page, so a guest can
 * scan it and get their clip on any phone, on any network — no LAN, no app.
 *
 * Everything is best-effort: if Supabase isn't configured or an upload fails, we
 * log and return null so the booth keeps working (the QR falls back to the local
 * LAN download link). Uses Node's built-in fetch — no SDK dependency.
 */
import fs from 'node:fs';
import dns from 'node:dns';
import { config } from './config.js';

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

/**
 * Upload the finished MP4 to Supabase and return its public URL.
 *
 * The QR points straight at the video: on a phone it plays inline (preview) and
 * the browser's native controls allow save/share (download). We deliberately do
 * NOT host an HTML "watch page" in Storage — Supabase forces text/plain on HTML
 * objects (a security measure), so such a page would show as raw source, not a
 * rendered UI. (A branded page needs a real HTML host or a Supabase Edge Function.)
 *
 * Returns the public video URL (for the QR), or null if disabled/failed.
 */
export async function publishToSupabase(
  localMp4Path: string,
  _guestName: string,
  filename: string,
): Promise<{ shareUrl: string; videoUrl: string } | null> {
  if (!supabaseEnabled()) return null;
  try {
    const videoPath = `videos/${filename}`;
    const mp4 = await fs.promises.readFile(localMp4Path);
    await uploadObject(videoPath, mp4, 'video/mp4');

    const videoUrl = publicUrl(videoPath);
    return { shareUrl: videoUrl, videoUrl };
  } catch (err) {
    const e = err as Error & { cause?: unknown };
    console.warn(
      '[supabase] upload failed; QR will fall back to the local link.',
      e?.message ?? err,
      e?.cause ?? '',
    );
    return null;
  }
}

/**
 * Insert one guest's details into the Supabase `guests` table (configurable via
 * SUPABASE_GUESTS_TABLE), so the event's sign-ups can be exported from the
 * Supabase dashboard afterwards.
 *
 * Uses the PostgREST endpoint directly — same key as Storage. Best-effort by
 * design: a missing table, a row-level-security policy that blocks the insert,
 * or no internet all just log a warning. A guest's video must never be held up
 * by a failed database write.
 *
 * Expected table (see the README for the full SQL):
 *   create table public.guests (
 *     id bigint generated always as identity primary key,
 *     name text, email text, style text, filename text,
 *     share_url text, created_at timestamptz default now()
 *   );
 *
 * Returns true only when the row was accepted.
 */
export async function recordGuest(row: {
  name: string;
  email: string;
  style: string | null;
  filename: string;
  shareUrl: string | null;
  createdAt: number;
}): Promise<boolean> {
  if (!supabaseEnabled()) return false;
  const table = encodeURIComponent(config.supabaseGuestsTable);
  try {
    const res = await fetch(`${config.supabaseUrl}/rest/v1/${table}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.supabaseKey}`,
        apikey: config.supabaseKey,
        'Content-Type': 'application/json',
        Prefer: 'return=minimal',
      },
      body: JSON.stringify({
        name: row.name || null,
        email: row.email || null,
        style: row.style,
        filename: row.filename,
        share_url: row.shareUrl,
        created_at: new Date(row.createdAt).toISOString(),
      }),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      console.warn(
        `[supabase] guest insert ${res.status} into "${config.supabaseGuestsTable}": ${detail.slice(0, 300)}`,
      );
      return false;
    }
    console.log(`[supabase] logged guest "${row.name}" <${row.email}> for ${row.filename}`);
    return true;
  } catch (err) {
    const e = err as Error & { cause?: unknown };
    console.warn('[supabase] guest insert failed:', e?.message ?? err, e?.cause ?? '');
    return false;
  }
}
