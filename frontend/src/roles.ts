/**
 * Which of the booth's three screens is this device?
 *
 * The same build runs on all three — the role just changes which screen renders:
 *
 *   ?role=entry    tablet by the queue: name, email, style, Start
 *   ?role=camera   laptop at the camera: live preview, countdown, cues
 *   ?role=output   tablet by the exit: finished video + QR + past takes
 *
 * The role is read from the URL (so you can bookmark one URL per device) and
 * remembered in localStorage, so a tablet that reloads — or is opened from the
 * home screen without the query string — comes back as the same screen. Without
 * either, App shows the picker.
 */
import type { Role } from './types';

const STORAGE_KEY = 'slowmo-booth:role';
const ROLES: Role[] = ['entry', 'camera', 'output'];

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as string[]).includes(value);
}

/** The role for this device, or null if it has never been chosen. */
export function resolveRole(): Role | null {
  // A role in the URL always wins (and is remembered), so re-pointing a device
  // is just a matter of opening the other link.
  const fromUrl = new URLSearchParams(window.location.search).get('role');
  if (isRole(fromUrl)) {
    try {
      localStorage.setItem(STORAGE_KEY, fromUrl);
    } catch {
      /* private browsing — the URL still carries the role */
    }
    return fromUrl;
  }

  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (isRole(saved)) return saved;
  } catch {
    /* no storage available */
  }
  return null;
}

export function rememberRole(role: Role): void {
  try {
    localStorage.setItem(STORAGE_KEY, role);
  } catch {
    /* ignore */
  }
}

export function forgetRole(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

/** The URL to open on a device to make it this screen. */
export function roleUrl(role: Role): string {
  return `${window.location.origin}${window.location.pathname}?role=${role}`;
}

export const ROLE_LABELS: Record<Role, { title: string; where: string; blurb: string; icon: string }> = {
  entry: {
    title: 'Entry',
    where: 'Tablet at the queue',
    blurb: 'Guests type their name and email, pick a motion style, and tap Start.',
    icon: '📝',
  },
  camera: {
    title: 'Camera',
    where: 'Laptop at the camera',
    blurb: 'Live DSLR preview, the 3-2-1 countdown, pose cues and render progress.',
    icon: '🎥',
  },
  output: {
    title: 'Output',
    where: 'Tablet at the exit',
    blurb: 'The finished video with its QR code, plus past takes scrolling by.',
    icon: '✨',
  },
};
