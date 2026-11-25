import { useEffect, useState } from 'react';
import { rememberRole, resolveRole } from './roles';
import { useSession } from './hooks/useSession';
import RolePicker from './screens/RolePicker';
import EntryScreen from './screens/EntryScreen';
import CameraScreen from './screens/CameraScreen';
import OutputScreen from './screens/OutputScreen';
import type { Role } from './types';

/**
 * The booth is one app running on three screens at once:
 *
 *   ?role=entry    tablet at the queue   name + email + style + Start
 *   ?role=camera   laptop at the camera  live preview, countdown, cues, progress
 *   ?role=output   tablet at the exit    finished video + QR + past takes
 *
 * There is no client-side state machine any more. The backend owns the take from
 * the Start tap through to the finished file (see backend/src/session.ts) and
 * broadcasts a snapshot after every transition; each screen is a pure function
 * of that snapshot. So the three devices can never disagree, and any of them can
 * be reloaded mid-take without disturbing the others.
 */
export default function App() {
  const [role, setRole] = useState<Role | null>(() => resolveRole());
  const view = useSession();

  function pick(next: Role) {
    rememberRole(next);
    setRole(next);
  }

  // Keep the role in the URL so a reload (or a bookmark made later) lands on the
  // same screen, without adding a history entry on every change.
  useEffect(() => {
    if (!role) return;
    const url = new URL(window.location.href);
    if (url.searchParams.get('role') !== role) {
      url.searchParams.set('role', role);
      window.history.replaceState(null, '', url);
    }
  }, [role]);

  // A booth screen runs unattended for hours: stop the device dimming mid-take
  // if the browser supports a wake lock (Chrome/Edge over https or localhost).
  useWakeLock(Boolean(role));

  return (
    <div className="booth-bg h-full w-full overflow-hidden">
      {!role && <RolePicker onPick={pick} />}
      {role === 'entry' && <EntryScreen view={view} />}
      {role === 'camera' && <CameraScreen view={view} />}
      {role === 'output' && <OutputScreen view={view} />}
    </div>
  );
}

/**
 * Hold a screen wake lock while the booth is running, re-acquiring it when the
 * tab comes back to the foreground (the browser drops the lock on hide).
 * Silently does nothing where it isn't supported — it's a nicety, not a feature.
 */
function useWakeLock(active: boolean) {
  useEffect(() => {
    if (!active) return;
    const wakeLock = (navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<WakeLockSentinelLike> } }).wakeLock;
    if (!wakeLock) return;

    let sentinel: WakeLockSentinelLike | null = null;
    let cancelled = false;

    const acquire = async () => {
      if (cancelled || document.visibilityState !== 'visible' || sentinel) return;
      try {
        sentinel = await wakeLock.request('screen');
        sentinel.addEventListener('release', () => {
          sentinel = null;
        });
      } catch {
        /* denied or unsupported — nothing to do */
      }
    };

    const onVisible = () => {
      if (document.visibilityState === 'visible') void acquire();
    };

    void acquire();
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisible);
      void sentinel?.release().catch(() => undefined);
      sentinel = null;
    };
  }, [active]);
}

/** Minimal shape of a WakeLockSentinel (not in all TS DOM libs yet). */
interface WakeLockSentinelLike {
  release: () => Promise<void>;
  addEventListener: (type: 'release', listener: () => void) => void;
}
