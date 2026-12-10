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
export function useProcessing(captureId: string | null) {
  const captureIdRef = useRef(captureId);
  captureIdRef.current = captureId;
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
  const activeIdRef = useRef<string | null>(null);
  const generationRef = useRef(0);

  const teardown = useCallback(() => {
    generationRef.current++;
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
    activeIdRef.current = null;
    setStatus('idle');
    setMessage(FIRST_MESSAGE);
    setProgress(5);
    setFilename(null);
    setError(null);
    setElapsed(0);
  }, [teardown]);

  const start = useCallback((id?: string) => {
    const targetId = id ?? captureIdRef.current;
    if (!targetId) return;
    if (startedRef.current && activeIdRef.current === targetId) return;
    teardown();
    activeIdRef.current = targetId;
    const generation = generationRef.current;
    const current = () => generationRef.current === generation && activeIdRef.current === targetId;
    startedRef.current = true;
    finishedRef.current = false;
    setStatus('processing');
    setFilename(null);
    setError(null);
    setProgress(5);
    setMessage(FIRST_MESSAGE);
    setElapsed(0);

    const startedAt = Date.now();
    timerRef.current = window.setInterval(() => {
      if (current()) setElapsed((Date.now() - startedAt) / 1000);
    }, 100);

    const stopTimer = () => {
      if (timerRef.current !== null) { window.clearInterval(timerRef.current); timerRef.current = null; }
    };

    const finish = (file: string) => {
      if (!current() || finishedRef.current) return;
      finishedRef.current = true;
      stopTimer();
      setProgress(100);
      setMessage('Your slow-motion memory is ready.');
      setFilename(file);
      setStatus('done');
    };

    const fail = (msg: string) => {
      if (!current() || finishedRef.current) return;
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
      if (!current()) return;
      if (data.captureId !== targetId) return;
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

    // Poll this UUID, never the latest global file from another queued guest.
    const pollLatest = async () => {
      if (!current()) return;
      pollRef.current = null;
      if (finishedRef.current) return;
      try {
        const capture = await api.fetchCapture(targetId);
        if (!current()) return;
        if (capture.renderStatus === 'ready') { finish(capture.filename); return; }
        if (capture.renderStatus === 'failed') { fail('Your video could not be processed. Please ask the host.'); return; }
      } catch { /* Retry on local connection recovery. */ }
      if (current() && !finishedRef.current) pollRef.current = window.setTimeout(pollLatest, 3000);
    };
    pollRef.current = window.setTimeout(pollLatest, 3000);
  }, [teardown]);

  // Tear everything down if the app unmounts mid-render.
  useEffect(() => () => teardown(), [teardown]);

  return { status, message, progress, filename, error, elapsed, start, reset };
}
