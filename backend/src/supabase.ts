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

export interface GuestRegistration {
  name: string;
  email: string;
  phone: string;
  registeredAt: string;
}

export type VideoShare =
  | { shareStatus: 'off' | 'failed' }
  | { shareStatus: 'pending'; uploadPercent?: number }
  | { shareStatus: 'ready'; shareUrl: string };

interface ShareJob {
  info: VideoShare;
  record?: { name: string; registration: GuestRegistration | null };
  recordWrite?: Promise<boolean>;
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

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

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
      stream.once('error', reject);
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
        onChunkComplete: (_chunkSize, accepted, total) => {
          if (total > 0) {
            job.info = { shareStatus: 'pending', uploadPercent: Math.min(99, Math.floor(accepted / total * 100)) };
          }
        },
        onShouldRetry: (error) => {
          const status = error.originalResponse?.getStatus();
          return !status || status >= 500 || [408, 409, 423, 429].includes(status);
        },
        onError: reject,
        onSuccess: () => resolve(),
      });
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

export function startVideoShare(filename: string, localMp4Path: string, record?: ShareJob['record']): VideoShare {
  if (!supabaseEnabled()) return { shareStatus: 'off' };
  const previous = shares.get(filename);
  if (previous && previous.info.shareStatus !== 'failed') return previous.info;

  const job: ShareJob = {
    info: { shareStatus: 'pending', uploadPercent: 0 },
    record: record ?? previous?.record,
    recordWrite: previous?.recordWrite,
    uploadUrl: previous?.uploadUrl,
  };
  shares.set(filename, job);
  void uploadVideoShare(filename, localMp4Path, job);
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
    console.warn('[supabase] Could not upload the video:', (error as Error).message);
    job.info = { shareStatus: 'failed' };
  }

  // Storage confirms whether the guest video is ready. The registration
  // uses separate database permissions and has its own retry policy.
  if (job.record) {
    const { name, registration } = job.record;
    if (links) job.record = undefined;
    job.recordWrite = Promise.resolve(job.recordWrite).then(() =>
      saveVideoRecord(filename, name, registration, links?.videoUrl ?? null, links?.shareUrl ?? null),
    );
    await job.recordWrite;
  }
}

/** Keep the registration and its finished video URL together in one row. */
async function saveVideoRecord(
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
        signal: AbortSignal.timeout(20_000),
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
