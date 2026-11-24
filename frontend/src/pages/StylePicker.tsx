import { useEffect, useState } from 'react';
import { api } from '../api';
import type { StyleInfo } from '../types';

/**
 * Page 2 — choose the motion style. Each style is a different robot sequence
 * and a different speed curve on the final video; the list (and its timings)
 * comes from the backend so there's one source of truth.
 */
export default function StylePicker({
  onSelect,
  onBack,
}: {
  onSelect: (style: StyleInfo) => void;
  onBack: () => void;
}) {
  const [styles, setStyles] = useState<StyleInfo[] | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setError(false);
    api
      .fetchStyles()
      .then((s) => !cancelled && setStyles(s))
      .catch(() => !cancelled && setError(true));
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  return (
    <div className="flex h-full w-full flex-col items-center justify-center px-6 py-8">
      <div className="animate-fade-up flex w-full max-w-4xl flex-col items-center">
        <span className="mb-4 text-xs uppercase tracking-[0.3em] text-gold-light">✦ Motion Style</span>
        <h2 className="heading-serif text-center text-4xl sm:text-5xl">Choose Your Moment</h2>
        <p className="mt-3 text-center text-white/55">Each style is a different robot move and cinematic effect.</p>

        {error && (
          <div className="mt-10 flex flex-col items-center gap-4 text-center">
            <p className="text-red-300">Couldn't reach the booth server.</p>
            <button onClick={() => setAttempt((a) => a + 1)} className="btn-ghost">
              Try again
            </button>
          </div>
        )}

        {!styles && !error && (
          <div className="mt-12 h-10 w-10 animate-slow-spin rounded-full border-2 border-white/20 border-t-gold" />
        )}

        {styles && (
          <div className="mt-10 grid w-full grid-cols-1 gap-4 sm:grid-cols-2">
            {styles.map((s, i) => (
              <button
                key={s.id}
                onClick={() => onSelect(s)}
                className="glass group flex items-start gap-5 p-6 text-left transition-[transform,border-color,background-color] duration-200 hover:border-gold/50 hover:bg-white/10 active:scale-[0.98]"
              >
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-gold/40 bg-gold/10 font-display text-lg text-gold-light transition-colors group-hover:bg-gold group-hover:text-[#1a1206]">
                  {i + 1}
                </span>
                <span className="flex flex-col">
                  <span className="heading-serif text-2xl">{s.name}</span>
                  <span className="mt-1.5 text-sm leading-relaxed text-white/60">{s.tagline}</span>
                  <span className="mt-3 text-xs uppercase tracking-[0.2em] text-white/35">
                    {s.countdown}s countdown · {s.recordSeconds - s.countdown}s take
                  </span>
                </span>
              </button>
            ))}
          </div>
        )}

        <button onClick={onBack} className="mt-8 text-sm text-white/40 transition-colors hover:text-white/70">
          ← Back
        </button>
      </div>
    </div>
  );
}
