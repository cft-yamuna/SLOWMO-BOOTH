import { useEffect } from 'react';

/**
 * Processing screen — large loader + live status. The actual processing state is
 * owned by the App-level useProcessing hook (so it can run in the background
 * while the guest types their name); this component just renders it. Navigation
 * is intentionally locked (beforeunload guard) so the render can't be interrupted.
 */
export default function Processing({
  name,
  message,
  progress,
  elapsed,
  done,
  error,
}: {
  name: string;
  message: string;
  progress: number;
  elapsed: number;
  done: boolean;
  error: string | null;
}) {
  // Prevent accidental navigation/refresh while rendering.
  useEffect(() => {
    const guard = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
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

      {/* Elapsed processing time */}
      <p className="mt-4 font-mono text-sm tabular-nums text-gold-light/80">
        {done ? `Done in ${elapsed.toFixed(1)}s` : `${elapsed.toFixed(1)}s`}
      </p>

      <p className="mt-3 text-sm text-white/40">Hang tight, {name} — please don't close this window.</p>
    </div>
  );
}
