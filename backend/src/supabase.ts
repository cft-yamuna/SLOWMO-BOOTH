/**
 * Supabase Storage integration.
 *
 * Upload finished videos to public storage and link the booth QR to the
 * separately hosted guest player and download page.
 */
import fs from 'node:fs';
import dns from 'node:dns';
import { Upload } from 'tus-js-client';
import { config } from './config.js';

export type VideoShare =
  | { shareStatus: 'off' | 'failed' | 'queued' }
  | { shareStatus: 'pending'; uploadPercent?: number }
  | { shareStatus: 'ready'; shareUrl: string };

interface ShareJob {
  info: VideoShare;
  upload?: Promise<void>;
  uploadUrl?: string;
}

const shares = new Map<string, ShareJob>();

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
  const encodedPath = remotePath.split('/').map(encodeURIComponent).join('/');
  return `${config.supabaseUrl}/storage/v1/object/public/${encodeURIComponent(config.supabaseBucket)}/${encodedPath}`;
}

function resumableEndpoint(): string {
  const endpoint = new URL(config.supabaseUrl + '/storage/v1/upload/resumable');
  if (/^[a-z0-9]+\.supabase\.co$/i.test(endpoint.hostname)) {
    endpoint.hostname = endpoint.hostname.replace('.supabase.co', '.storage.supabase.co');
  }
  return endpoint.href;
}

async function uploadObject(file: string, remotePath: string, job: ShareJob): Promise<void> {
  const endpoint = resumableEndpoint();
  const stream = fs.createReadStream(file);
  try {
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let progressTimer: NodeJS.Timeout | undefined;
      let lastProgress = -1;
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(progressTimer);
        if (error) reject(error); else resolve();
      };
      const armDeadline = () => {
        if (settled) return;
        clearTimeout(progressTimer);
        progressTimer = setTimeout(() => {
          if (settled) return;
          settled = true;
          // Stop the old request before the durable worker retries this file.
          const error = new Error('Upload stalled for two minutes; retained for retry.');
          void upload.abort(false).then(() => reject(error), () => reject(error));
        }, 120_000);
      };
      stream.once('error', finish);
      // The Node client reads and resumes fs.ReadStream byte ranges. Its shared
      // constructor declaration omits this Node-specific input type.
      const source = stream as unknown as ConstructorParameters<typeof Upload>[0];
      const upload = new Upload(source, {
        endpoint,
        uploadUrl: job.uploadUrl,
        chunkSize: 6 * 1024 * 1024, // Supabase requires 6 MiB per resumable chunk.
        retryDelays: [0, 3_000, 5_000, 10_000, 20_000, 30_000, 60_000, 60_000],
        storeFingerprintForResuming: false,
        headers: {
          Authorization: 'Bearer ' + config.supabaseKey,
          apikey: config.supabaseKey,
          'x-upsert': 'true',
        },
        metadata: {
          bucketName: config.supabaseBucket,
          objectName: remotePath,
          contentType: 'video/mp4',
          cacheControl: '3600',
        },
        onUploadUrlAvailable: () => { job.uploadUrl = upload.url ?? undefined; },
        onBeforeRequest: armDeadline,
        onProgress: accepted => {
          if (accepted !== lastProgress) { lastProgress = accepted; armDeadline(); }
        },
        onChunkComplete: (_chunkSize, accepted, total) => {
          armDeadline();
          if (total > 0) {
            job.info = { shareStatus: 'pending', uploadPercent: Math.min(99, Math.floor(accepted / total * 100)) };
          }
        },
        onShouldRetry: (error) => {
          const status = error.originalResponse?.getStatus();
          return !status || status >= 500 || [408, 409, 423, 429].includes(status);
        },
        onError: finish,
        onSuccess: () => finish(),
      });
      armDeadline();
      upload.start();
    });
  } finally {
    stream.destroy();
  }
}

function videoLinks(filename: string) {
  const videoUrl = publicUrl('videos/' + filename);
  const shareUrl = new URL(config.guestWatchUrl);
  shareUrl.searchParams.set('player', '2');
  shareUrl.hash = new URLSearchParams({ video: videoUrl }).toString();
  return { shareUrl: shareUrl.href, videoUrl };
}

/** Keep upload state per clip, even after the next guest's video is ready. */
export function videoShareStatus(filename: string): VideoShare | undefined {
  return shares.get(filename)?.info;
}

/** A persisted successful upload can restore its QR without another network check. */
export function restoreVideoShare(filename: string): void {
  shares.set(filename, { ...shares.get(filename), info: { shareStatus: 'ready', shareUrl: videoLinks(filename).shareUrl } });
}

/** Recover the link for an earlier recording after the booth restarts. */
export function findVideoShare(filename: string, localMp4Path: string): VideoShare {
  if (!supabaseEnabled()) return { shareStatus: 'off' };
  const existing = shares.get(filename);
  if (existing) return existing.info;

  const job: ShareJob = { info: { shareStatus: 'pending' } };
  shares.set(filename, job);
  void (async () => {
    try {
      const { shareUrl, videoUrl } = videoLinks(filename);
      const file = await fs.promises.stat(localMp4Path);
      const res = await fetch(videoUrl, { method: 'HEAD', signal: AbortSignal.timeout(20_000) });
      if (res.ok && Number(res.headers.get('content-length')) === file.size) {
        job.info = { shareStatus: 'ready', shareUrl };
        return;
      }
    } catch (error) {
      console.warn('[supabase] Could not check the existing video:', (error as Error).message);
    }
    job.info = { shareStatus: 'failed' };
  })();
  return job.info;
}

export function startVideoShare(filename: string, localMp4Path: string): VideoShare {
  if (!supabaseEnabled()) return { shareStatus: 'off' };
  const previous = shares.get(filename);
  if (previous && (previous.info.shareStatus === 'ready' || (previous.info.shareStatus === 'pending' && previous.upload))) return previous.info;

  const job: ShareJob = {
    info: { shareStatus: 'pending', uploadPercent: 0 },
    uploadUrl: previous?.uploadUrl,
  };
  shares.set(filename, job);
  job.upload = uploadVideoShare(filename, localMp4Path, job);
  return job.info;
}

async function uploadVideoShare(filename: string, localMp4Path: string, job: ShareJob): Promise<void> {
  let links: ReturnType<typeof videoLinks> | undefined;
  try {
    const guestLinks = videoLinks(filename);
    await uploadObject(localMp4Path, 'videos/' + filename, job);
    links = guestLinks;
    job.uploadUrl = undefined;
    job.info = { shareStatus: 'ready', shareUrl: links.shareUrl };
  } catch (error) {
    const status = (error as { originalResponse?: { getStatus(): number } }).originalResponse?.getStatus();
    // A resumable URL can expire during a long outage. Start a fresh upload next time.
    if (status === 404 || status === 410) job.uploadUrl = undefined;
    console.warn('[supabase] Upload attempt stopped; video remains queued locally:', (error as Error).message);
    job.info = { shareStatus: 'queued' };
  }

}

/** Await the resumable upload owned by the durable local delivery queue. */
export async function publishToSupabase(localMp4Path: string, _name: string, filename: string): Promise<{ shareUrl: string; videoUrl: string } | null> {
  if (!supabaseEnabled()) return null;
  startVideoShare(filename, localMp4Path);
  const job = shares.get(filename)!;
  await job.upload;
  return job.info.shareStatus === 'ready' ? videoLinks(filename) : null;
}

/** Upsert booth metadata in the dedicated delivery table; preserve email state. */
export async function recordGuest(row: {
  captureId?: string;
  phone?: string;
  city?: string;
  age?: number | null;
  registrationComplete?: boolean;
  name: string;
  email: string;
  style: string | null;
  filename: string;
  shareUrl: string | null;
  createdAt: number;
}): Promise<boolean> {
  if (!config.supabaseServiceKey) return false;
  try {
    const res = await fetch(`${config.supabaseUrl}/rest/v1/rpc/${row.captureId ? 'slowmo_sync_capture' : 'slowmo_sync_video'}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.supabaseServiceKey}`,
        apikey: config.supabaseServiceKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        ...(row.captureId ? { p_capture_id: row.captureId, p_phone: row.phone ?? '', p_city: row.city ?? '', p_age: row.age ?? null, p_registration_complete: row.registrationComplete ?? false } : {}),
        p_name: row.name,
        p_email: row.email,
        p_style: row.style,
        p_filename: row.filename,
        p_video_url: row.shareUrl,
        p_created_at: new Date(row.createdAt).toISOString(),
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) console.warn(`[delivery] metadata sync failed (${res.status}); retained for retry`);
    return res.ok;
  } catch {
    return false;
  }
}
