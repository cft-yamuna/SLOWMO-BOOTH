import { useCallback, useEffect, useRef, useState } from 'react';
import { api, WS_URL } from '../api';
import type { SessionSnapshot, SocketEvent } from '../types';

/**
 * Subscribes this screen to the booth's session.
 *
 * Every screen (entry / camera / output) renders from one server-owned snapshot,
 * so this hook is the only place that talks to the WebSocket. It:
 *
 *   - fetches the current snapshot once on mount, so a screen that opens
 *     mid-take is correct before the socket even connects;
 *   - reconnects with backoff forever (a booth runs all evening, and tablets
 *     drop their wifi when they sleep), re-syncing on every reconnect;
 *   - measures the offset between this device's clock and the backend's, so
 *     countdowns and cues derived from `startedAt` line up across devices whose
 *     clocks disagree by seconds.
 */
export interface SessionView {
  session: SessionSnapshot | null;
  /** True while the WebSocket is open. */
  connected: boolean;
  /** clientNow − serverNow. Add it to a server timestamp to compare with Date.now(). */
  offset: number;
  /** Re-fetch the snapshot over HTTP (used after an action, as a belt-and-braces). */
  refresh: () => void;
}

/** Ignore sub-second disagreement: re-rendering for clock jitter is pointless. */
const OFFSET_EPSILON_MS = 400;
/** How far back a snapshot can be stamped and still count as merely late. */
const STALE_WINDOW_MS = 10_000;

export function useSession(): SessionView {
  const [session, setSession] = useState<SessionSnapshot | null>(null);
  const [connected, setConnected] = useState(false);
  const [offset, setOffset] = useState(0);

  const offsetRef = useRef(0);
  const closedRef = useRef(false);
  const wsRef = useRef<WebSocket | null>(null);
  const retryRef = useRef<number | null>(null);
  const attemptsRef = useRef(0);

  const apply = useCallback((snapshot: SessionSnapshot) => {
    if (typeof snapshot?.serverNow === 'number') {
      const next = Date.now() - snapshot.serverNow;
      if (Math.abs(next - offsetRef.current) > OFFSET_EPSILON_MS) {
        offsetRef.current = next;
        setOffset(next);
      }
    }
    // Snapshots can arrive out of order after a reconnect (an HTTP fetch racing
    // the socket), so drop a late one. Judged by its stamp rather than takeId:
    // takeId restarts with the backend, and a screen must not ignore the booth
    // because of that. A big step back means the server's clock was corrected.
    setSession((prev) => {
      const behind = prev ? prev.serverNow - snapshot.serverNow : 0;
      return behind > 0 && behind < STALE_WINDOW_MS ? prev : snapshot;
    });
  }, []);

  const refresh = useCallback(() => {
    api
      .fetchSession()
      .then(apply)
      .catch(() => {
        /* the socket is the primary channel; a failed poll is not fatal */
      });
  }, [apply]);

  useEffect(() => {
    closedRef.current = false;

    const connect = () => {
      if (closedRef.current) return;

      // Always re-sync over HTTP as well: if the socket is slow to open, the
      // screen is still correct within a few hundred milliseconds.
      refresh();

      let ws: WebSocket;
      try {
        ws = new WebSocket(WS_URL);
      } catch {
        scheduleRetry();
        return;
      }
      wsRef.current = ws;

      ws.onopen = () => {
        attemptsRef.current = 0;
        setConnected(true);
      };

      ws.onmessage = (evt) => {
        let data: SocketEvent;
        try {
          data = JSON.parse(evt.data as string);
        } catch {
          return;
        }
        if (data.type === 'session' && data.session) apply(data.session);
      };

      ws.onclose = () => {
        setConnected(false);
        wsRef.current = null;
        scheduleRetry();
      };

      // A socket error is always followed by close, which handles the retry.
      ws.onerror = () => setConnected(false);
    };

    const scheduleRetry = () => {
      if (closedRef.current || retryRef.current !== null) return;
      attemptsRef.current += 1;
      const wait = Math.min(5000, 800 * attemptsRef.current);
      retryRef.current = window.setTimeout(() => {
        retryRef.current = null;
        connect();
      }, wait);
    };

    connect();

    // A sleeping tablet keeps a dead socket open; waking it should re-sync now
    // rather than after the next broadcast (which may be minutes away).
    const onWake = () => {
      refresh();
      if (!wsRef.current || wsRef.current.readyState > WebSocket.OPEN) {
        if (retryRef.current !== null) {
          window.clearTimeout(retryRef.current);
          retryRef.current = null;
        }
        attemptsRef.current = 0;
        connect();
      }
    };
    window.addEventListener('focus', onWake);
    document.addEventListener('visibilitychange', onWake);

    return () => {
      closedRef.current = true;
      window.removeEventListener('focus', onWake);
      document.removeEventListener('visibilitychange', onWake);
      if (retryRef.current !== null) window.clearTimeout(retryRef.current);
      if (wsRef.current) {
        wsRef.current.onclose = null; // don't schedule a retry on our own close
        try {
          wsRef.current.close();
        } catch {
          /* ignore */
        }
        wsRef.current = null;
      }
    };
  }, [apply, refresh]);

  return { session, connected, offset, refresh };
}

/**
 * Re-renders on an interval — for anything that counts (the recording clock).
 * Returns `Date.now()`, so callers subtract the clock offset
 * themselves to work on the backend's timeline.
 */
export function useTick(intervalMs = 100, active = true): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs, active]);
  return now;
}

/**
 * Seconds elapsed on the backend's recording clock, corrected for this device's
 * clock offset. 0 before recording starts.
 */
export function recordingElapsed(
  session: SessionSnapshot | null,
  offset: number,
  now: number,
): number {
  if (!session?.startedAt) return 0;
  return Math.max(0, (now - offset - session.startedAt) / 1000);
}
