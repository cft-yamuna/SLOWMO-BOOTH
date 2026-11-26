/**
 * Gallery index — the "previous videos" shown on the output screen.
 *
 * The booth's output tablet scrolls through past takes, so we need a little
 * metadata (guest name, email, style, share URL) that outlives a single take
 * and survives a backend restart. It lives in a plain JSON file next to the
 * videos (`tmp/gallery.json`), newest first and capped at GALLERY_LIMIT.
 *
 * The index is a cache, not the source of truth: the MP4s on disk are. If the
 * file is missing or incomplete we seed it by scanning `tmp/videos`, so videos
 * recorded before this module existed (or copied in by hand) still show up.
 *
 * Also owns the JPEG poster frames the scroller uses as thumbnails. Those are
 * generated lazily — on request, or right after a take finishes — so there's
 * never a pre-processing step to run.
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { runFfmpegSimple, videosDir } from './ffmpeg.js';

export interface GalleryEntry {
  /** Filename of the processed MP4 inside tmp/videos. */
  filename: string;
  /** Guest's display name (may be empty for videos seeded from disk). */
  name: string;
  /** Guest's email, as typed on the entry tablet. Never shown on screen. */
  email: string;
  /** Motion style id used for the take, when known. */
  style: string | null;
  createdAt: number;
  /** Public Supabase URL, once the background upload finished. */
  shareUrl?: string;
  shareStatus: 'off' | 'pending' | 'ready' | 'failed';
}

/** What the frontend is allowed to see — no email on the wire. */
export type PublicGalleryEntry = Omit<GalleryEntry, 'email'>;

function toPublic({ email: _email, ...rest }: GalleryEntry): PublicGalleryEntry {
  return rest;
}

function indexPath() {
  return path.join(config.tmpDir, 'gallery.json');
}
function thumbsDir() {
  return path.join(config.tmpDir, 'thumbs');
}

let entries: GalleryEntry[] | null = null;

// ---------------------------------------------------------------------------
// Load / save
// ---------------------------------------------------------------------------

function readIndex(): GalleryEntry[] {
  try {
    const raw = fs.readFileSync(indexPath(), 'utf8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((e): e is GalleryEntry => Boolean(e && typeof e.filename === 'string'))
      .map((e) => ({
        filename: e.filename,
        name: typeof e.name === 'string' ? e.name : '',
        email: typeof e.email === 'string' ? e.email : '',
        style: typeof e.style === 'string' ? e.style : null,
        createdAt: Number(e.createdAt) || 0,
        shareUrl: typeof e.shareUrl === 'string' ? e.shareUrl : undefined,
        // 'pending' on disk means the backend stopped mid-upload: nothing is
        // going to finish it, so don't leave that clip waiting for a QR forever.
        shareStatus: e.shareStatus === 'pending' ? 'failed' : e.shareStatus === 'ready' || e.shareStatus === 'failed' ? e.shareStatus : 'off',
      }));
  } catch {
    return []; // first run, or a corrupted file — rebuilt from disk below
  }
}

/** Write the index atomically so a crash mid-write can't corrupt it. */
function save() {
  if (!entries) return;
  try {
    fs.mkdirSync(config.tmpDir, { recursive: true });
    const tmp = `${indexPath()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(entries, null, 2), 'utf8');
    fs.renameSync(tmp, indexPath());
  } catch (err) {
    console.warn('[gallery] could not save the index:', (err as Error).message);
  }
}

/** Guess a display name from a generated filename ("Ayesha_20260615-130501.mp4"). */
function nameFromFilename(filename: string): string {
  const slug = filename.replace(/\.mp4$/i, '').replace(/_\d{8}-\d{6}$/, '');
  if (!slug || slug.toLowerCase() === 'guest') return '';
  return slug.replace(/_/g, ' ');
}

/**
 * Add any MP4 on disk that the index doesn't know about (and drop entries whose
 * file has gone, unless the clip still lives in the cloud).
 */
function reconcile(list: GalleryEntry[]): GalleryEntry[] {
  let files: string[] = [];
  try {
    files = fs.readdirSync(videosDir()).filter((f) => /\.mp4$/i.test(f));
  } catch {
    files = [];
  }
  const onDisk = new Set(files);
  const known = new Set(list.map((e) => e.filename));

  const seeded: GalleryEntry[] = [];
  for (const filename of files) {
    if (known.has(filename)) continue;
    let createdAt: number;
    try {
      const stat = fs.statSync(path.join(videosDir(), filename));
      if (stat.size === 0) continue; // left behind by a failed render
      createdAt = stat.mtimeMs;
    } catch {
      continue;
    }
    seeded.push({
      filename,
      name: nameFromFilename(filename),
      email: '',
      style: null,
      createdAt,
      shareStatus: 'off',
    });
  }

  // A clip is still showable if the local file exists OR we have a cloud URL.
  const kept = list.filter((e) => onDisk.has(e.filename) || Boolean(e.shareUrl));

  // One entry per file, newest wins. A hand-edited or half-written index could
  // otherwise repeat a filename, and the gallery keys its cards by filename.
  const unique = new Map<string, GalleryEntry>();
  for (const entry of [...kept, ...seeded].sort((a, b) => b.createdAt - a.createdAt)) {
    if (!unique.has(entry.filename)) unique.set(entry.filename, entry);
  }

  return [...unique.values()].slice(0, Math.max(1, config.galleryLimit));
}

function load(): GalleryEntry[] {
  if (!entries) {
    const before = readIndex();
    entries = reconcile(before);
    // Only rewrite when reconciling actually changed something.
    if (entries.length !== before.length) save();
  }
  return entries;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Record a finished take. Replaces any existing entry with the same filename. */
export function addEntry(entry: GalleryEntry): void {
  const list = load().filter((e) => e.filename !== entry.filename);
  list.unshift(entry);
  entries = list.slice(0, Math.max(1, config.galleryLimit));
  save();
}

/** Patch one entry in place (used when the cloud upload resolves). */
export function patchEntry(filename: string, patch: Partial<GalleryEntry>): void {
  const list = load();
  const i = list.findIndex((e) => e.filename === filename);
  if (i === -1) return;
  list[i] = { ...list[i], ...patch, filename };
  entries = list;
  save();
}

/** Newest-first entries for the output screen, with emails stripped. */
export function listPublic(limit = 40, excludeFilename?: string | null): PublicGalleryEntry[] {
  // Re-scan the videos directory so clips added while the booth was running
  // (or a video deleted by hand) are picked up without a restart.
  entries = reconcile(load());
  return entries
    .filter((e) => e.filename !== excludeFilename)
    .slice(0, Math.max(0, limit))
    .map(toPublic);
}

/** The newest clip that can be played from disk, or null if there are none. */
export function newestPlayable(): PublicGalleryEntry | null {
  entries = reconcile(load());
  const entry = entries.find((e) => fs.existsSync(path.join(videosDir(), e.filename)));
  return entry ? toPublic(entry) : null;
}

/** Full entry (including email) — for the Supabase guests insert. */
export function getEntry(filename: string): GalleryEntry | undefined {
  return load().find((e) => e.filename === filename);
}

// ---------------------------------------------------------------------------
// Thumbnails (poster frames for the scrolling gallery)
// ---------------------------------------------------------------------------

const pendingThumbs = new Map<string, Promise<string | null>>();

/**
 * Path to the JPEG poster frame for a video, generating it on first use.
 * Returns null if the video is missing or FFmpeg couldn't read a frame.
 */
export function ensureThumb(filename: string): Promise<string | null> {
  const existing = pendingThumbs.get(filename);
  if (existing) return existing;

  const job = (async (): Promise<string | null> => {
    const videoPath = path.join(videosDir(), filename);
    const thumbPath = path.join(thumbsDir(), `${filename.replace(/\.mp4$/i, '')}.jpg`);
    try {
      if (fs.existsSync(thumbPath)) return thumbPath;
      if (!fs.existsSync(videoPath)) return null;
      fs.mkdirSync(thumbsDir(), { recursive: true });
      // A frame from a little way in: the very first frame can be a fade-in.
      await runFfmpegSimple([
        '-y',
        '-ss', '0.4',
        '-i', videoPath,
        '-frames:v', '1',
        '-vf', 'scale=-2:480',
        '-q:v', '4',
        thumbPath,
      ]);
      return fs.existsSync(thumbPath) ? thumbPath : null;
    } catch (err) {
      console.warn(`[gallery] thumbnail failed for ${filename}:`, (err as Error).message);
      return null;
    } finally {
      // Clear the in-flight entry so a later retry can regenerate it.
      setTimeout(() => pendingThumbs.delete(filename), 1000);
    }
  })();

  pendingThumbs.set(filename, job);
  return job;
}
