import { useEffect, useRef, useState } from 'react';
import { WS_URL } from '../api';
import type { StatusEvent } from '../types';

const FALLBACK_STEPS = [
  'Finalizing recording...',
  'Applying slow-motion effect...',
  'Optimizing video quality...',
  'Preparing your masterpiece...',
];

/**
 * Processing screen — large loader + live status from the backend over
 * WebSocket. Navigation is intentionally locked (no back button + a
 * beforeunload guard) so the guest can't interrupt the FFmpeg render.
 */
export default function Processing({
  name,
  onDone,
}: {
  name: string;
  onDone: (filename: string) => void;
}) {
  const [message, setMessage] = useState(FALLBACK_STEPS[0]);
  const [progress, setProgress] = useState(5);
  const [error, setError] = useState<string | null>(null);
  const wsRef = useRef<WebSocket | null>(null);

  useEffect(() => {
    // Prevent accidental navigation/refresh while rendering.
    const guard = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', guard);

    const ws = new WebSocket(WS_URL);
    wsRef.current = ws;

    ws.onmessage = (evt) => {
      let data: StatusEvent;
      try {
        data = JSON.parse(evt.data);
      } catch {
        return;
      }

      if (data.type === 'status') {
        if (data.message) setMessage(data.message);
        if (typeof data.progress === 'number') setProgress(data.progress);
      } else if (data.type === 'done' && data.filename) {
        setProgress(100);
        setMessage('Your slow-motion memory is ready.');
        // Brief beat so the bar visibly fills before transitioning.
        window.setTimeout(() => onDone(data.filename as string), 600);
      } else if (data.type === 'error') {
        setError(data.message || 'Something went wrong while processing.');
      }
    };

    ws.onerror = () => {
      setError('Lost connection to the processing server.');
    };

    return () => {
      window.removeEventListener('beforeunload', guard);
      ws.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (error) {
    return (
      <div className="flex h-full w-full items-center justify-center px-6">
        <div className="glass animate-fade-up max-w-md p-10 text-center">
          <div className="mx-auto mb-5 flex h-14 w-14 items-center justify-center rounded-full bg-red-500/15 text-3xl">
            ⚠️
          </div>
          <h2 className="heading-serif text-3xl">Processing failed</h2>
          <p className="mt-3 text-white/60">{error}</p>
          <button onClick={() => window.location.reload()} className="btn-primary mt-8">
            Start Over
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full w-full flex-col items-center justify-center px-6 text-center">
      {/* Large loading animation */}
      <div className="relative mb-12 h-32 w-32">
        <div className="absolute inset-0 rounded-full border-4 border-white/10" />
        <div className="absolute inset-0 animate-slow-spin rounded-full border-4 border-transparent border-t-gold border-r-gold/40" />
        <div className="absolute inset-3 animate-pulse rounded-full bg-gold/5" />
        <div className="absolute inset-0 flex items-center justify-center text-3xl">🎞️</div>
      </div>

      <h2 className="heading-serif max-w-xl text-3xl sm:text-4xl">
        Creating your cinematic slow-motion moment…
      </h2>

      <p className="mt-4 h-6 text-lg text-gold-light transition-all">{message}</p>

      {/* Progress bar */}
      <div className="mt-8 h-2 w-72 max-w-[80vw] overflow-hidden rounded-full bg-white/10">
        <div
          className="h-full rounded-full bg-gradient-to-r from-gold to-gold-light transition-all duration-500"
          style={{ width: `${Math.max(5, Math.min(100, progress))}%` }}
        />
      </div>

      <p className="mt-6 text-sm text-white/40">Hang tight, {name} — please don't close this window.</p>
    </div>
  );
}
