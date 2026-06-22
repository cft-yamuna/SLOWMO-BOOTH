import { useCallback, useEffect, useRef, useState } from 'react';
import { api, WS_URL } from '../api';
import type { StatusEvent } from '../types';

export type ProcStatus = 'idle' | 'processing' | 'done' | 'error';

const FIRST_MESSAGE = 'Finalizing recording...';

/**
 * Drives a single video's background processing, decoupled from any one screen.
 *
 * The booth starts processing the instant the guest stops recording — while they
 * type their name — so this state lives at the App level and survives the name
 * screen. It listens on the WebSocket for live status plus the 'done'/'error'
 * events, with a /video/latest poll as a safety net in case the socket misses
 * 'done'. The elapsed timer measures the REAL processing time: from capture end
 * to ready (it keeps counting even while the guest is on the name screen).
 */
export function useProcessing() {
  const [status, setStatus] = useState<ProcStatus>('idle');
  const [message, setMessage] = useState(FIRST_MESSAGE);
  const [progress, setProgress] = useState(5);
  const [filename, setFilename] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(0);

  const wsRef = useRef<WebSocket | null>(null);
  const pollRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const finishedRef = useRef(false);
  const startedRef = useRef(false);

  const teardown = useCallback(() => {
    if (wsRef.current) {
      try { wsRef.current.close(); } catch { /* ignore */ }
      wsRef.current = null;
    }
    if (pollRef.current !== null) { window.clearTimeout(pollRef.current); pollRef.current = null; }
    if (timerRef.current !== null) { window.clearInterval(timerRef.current); timerRef.current = null; }
  }, []);

  const reset = useCallback(() => {
    teardown();
    finishedRef.current = false;
    startedRef.current = false;
    setStatus('idle');
    setMessage(FIRST_MESSAGE);
    setProgress(5);
    setFilename(null);
    setError(null);
    setElapsed(0);
  }, [teardown]);

  const start = useCallback(() => {
    if (startedRef.current) return; // already running or finished for this clip
    startedRef.current = true;
    finishedRef.current = false;
    setStatus('processing');
    setError(null);
    setProgress(5);
    setMessage(FIRST_MESSAGE);
    setElapsed(0);

    const startedAt = Date.now();
    timerRef.current = window.setInterval(() => {
      setElapsed((Date.now() - startedAt) / 1000);
    }, 100);

    const stopTimer = () => {
      if (timerRef.current !== null) { window.clearInterval(timerRef.current); timerRef.current = null; }
    };

    const finish = (file: string) => {
      if (finishedRef.current) return;
      finishedRef.current = true;
      stopTimer();
      setProgress(100);
      setMessage('Your slow-motion memory is ready.');
      setFilename(file);
      setStatus('done');
    };

    const fail = (msg: string) => {
      if (finishedRef.current) return;
      finishedRef.current = true;
      stopTimer();
      setError(msg);
      setStatus('error');
    };

    // --- WebSocket: primary signal + live status -----------------------------
    const ws = new WebSocket(WS_URL);
    wsRef.current = ws;
    ws.onmessage = (evt) => {
      let data: StatusEvent;
      try { data = JSON.parse(evt.data); } catch { return; }
      if (data.type === 'status') {
        if (data.message) setMessage(data.message);
        if (typeof data.progress === 'number') setProgress(data.progress);
      } else if (data.type === 'done' && data.filename) {
        finish(data.filename);
      } else if (data.type === 'error') {
        fail(data.message || 'Something went wrong while processing.');
      }
    };
    // A transient socket error isn't fatal on its own — the poll below can still
    // detect completion. We only surface an error via the explicit 'error' event.

    // --- Poll fallback: catch a missed 'done' --------------------------------
    // Record the latest filename that existed at capture time; once a NEWER one
    // appears, the render is finished. Guarantees we never hang if the socket
    // dropped the 'done' event.
    let baseline: string | null | undefined; // undefined until the first read
    void (async () => {
      try {
        const info = await api.fetchLatest();
        baseline = info.ok ? info.filename ?? null : null;
      } catch {
        baseline = null;
      }
    })();

    let polls = 0;
    const pollLatest = async () => {
      pollRef.current = null;
      if (finishedRef.current) return;
      if (baseline !== undefined) {
        try {
          const info = await api.fetchLatest();
          const current = info.ok ? info.filename ?? null : null;
          if (current && current !== baseline) { finish(current); return; }
        } catch { /* keep polling */ }
      }
      // Give up after ~5 min so we never poll the booth forever.
      if (++polls < 100) pollRef.current = window.setTimeout(pollLatest, 3000);
    };
    pollRef.current = window.setTimeout(pollLatest, 3000);
  }, []);

  // Tear everything down if the app unmounts mid-render.
  useEffect(() => () => teardown(), [teardown]);

  return { status, message, progress, filename, error, elapsed, start, reset };
}
