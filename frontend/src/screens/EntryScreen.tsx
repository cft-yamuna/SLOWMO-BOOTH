import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api } from '../api';
import { recordingElapsed, useTick, type SessionView } from '../hooks/useSession';
import type { StyleId, StyleInfo } from '../types';

/**
 * SCREEN 1 — the entry tablet.
 *
 * The only screen a guest touches: name, email, motion style, Start. Tapping
 * Start hands everything to the backend, which then runs the whole take; this
 * screen switches to a live status panel so the queue can see what's happening,
 * and unlocks itself for the next guest when the booth returns to idle.
 *
 * The form is deliberately locked while a take is running — two guests starting
 * at once would fight over a single camera.
 */
export default function EntryScreen({ view }: { view: SessionView }) {
  const { session, connected } = view;

  const [styles, setStyles] = useState<StyleInfo[] | null>(null);
  const [stylesError, setStylesError] = useState(false);
  const [stylesAttempt, setStylesAttempt] = useState(0);

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [styleId, setStyleId] = useState<StyleId | null>(null);
  const [touched, setTouched] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const phase = session?.phase ?? 'idle';
  const busy = phase !== 'idle';

  useEffect(() => {
    let cancelled = false;
    setStylesError(false);
    api
      .fetchStyles()
      .then((list) => {
        if (cancelled) return;
        setStyles(list);
        // Preselect the first style so Start is one tap away for a guest who
        // doesn't care which effect they get.
        setStyleId((current) => current ?? list[0]?.id ?? null);
      })
      .catch(() => !cancelled && setStylesError(true));
    return () => {
      cancelled = true;
    };
  }, [stylesAttempt]);

  // Clear the form once the booth goes back to idle, so the next guest starts
  // from a blank slate without anyone having to tidy up.
  const prevBusy = useRef(false);
  useEffect(() => {
    if (prevBusy.current && !busy) {
      setName('');
      setEmail('');
      setTouched(false);
      setSubmitError(null);
      setStyleId(styles?.[0]?.id ?? null);
    }
    prevBusy.current = busy;
  }, [busy, styles]);

  const trimmedName = name.trim();
  const trimmedEmail = email.trim();
  const nameOk = trimmedName.length > 0;
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmedEmail);
  const canStart = nameOk && emailOk && Boolean(styleId) && !submitting && !busy && connected;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (!nameOk || !emailOk || !styleId || submitting || busy) return;

    setSubmitting(true);
    setSubmitError(null);
    try {
      await api.startSession({ name: trimmedName, email: trimmedEmail, style: styleId });
      // The session broadcast flips this screen to the status panel; nothing
      // else to do here.
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Could not start the booth.');
    } finally {
      setSubmitting(false);
    }
  }

  if (busy && session) {
    return <LiveStatus view={view} />;
  }

  return (
    <div className="h-full w-full overflow-y-auto">
      <form onSubmit={submit} className="mx-auto flex min-h-full w-full max-w-3xl flex-col justify-center px-6 py-10">
        <div className="animate-fade-up">
          <header className="text-center">
            <span className="mb-4 inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/5 px-4 py-1.5 text-xs uppercase tracking-[0.3em] text-gold-light">
              ✦ Cinematic Photo Booth
            </span>
            <h1 className="heading-serif text-5xl sm:text-6xl">
              <span className="shimmer-text">SlowMo Booth</span>
            </h1>
            <p className="mt-3 text-white/60">
              Your details, your style — then step in front of the camera.
            </p>
          </header>

          {!connected && (
            <p className="mt-6 rounded-2xl border border-amber-400/30 bg-amber-500/10 px-5 py-3 text-center text-sm text-amber-200">
              Reconnecting to the booth server… Start will light up in a moment.
            </p>
          )}

          {/* --- Guest details --- */}
          <div className="mt-8 grid gap-4 sm:grid-cols-2">
            <label className="flex flex-col gap-2">
              <span className="text-xs uppercase tracking-[0.2em] text-white/45">Your name</span>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                onBlur={() => setTouched(true)}
                placeholder="Ayesha"
                maxLength={60}
                autoComplete="name"
                enterKeyHint="next"
                className="w-full rounded-2xl border border-white/15 bg-white/5 px-5 py-4 text-lg text-white placeholder:text-white/25 outline-none transition focus:border-gold/60 focus:bg-white/10"
              />
            </label>

            <label className="flex flex-col gap-2">
              <span className="text-xs uppercase tracking-[0.2em] text-white/45">Email</span>
              <input
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                onBlur={() => setTouched(true)}
                placeholder="you@example.com"
                type="email"
                inputMode="email"
                autoComplete="email"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                maxLength={254}
                enterKeyHint="done"
                className="w-full rounded-2xl border border-white/15 bg-white/5 px-5 py-4 text-lg text-white placeholder:text-white/25 outline-none transition focus:border-gold/60 focus:bg-white/10"
              />
            </label>
          </div>

          {touched && (!nameOk || !emailOk) && (
            <p className="mt-3 text-sm text-red-300">
              {!nameOk ? 'Please enter your name.' : 'Please enter a valid email address.'}
            </p>
          )}

          {/* --- Motion style --- */}
          <div className="mt-8">
            <span className="text-xs uppercase tracking-[0.2em] text-white/45">Motion style</span>

            {stylesError && (
              <div className="mt-4 flex items-center gap-4">
                <p className="text-sm text-red-300">Couldn't load the styles.</p>
                <button
                  type="button"
                  onClick={() => setStylesAttempt((a) => a + 1)}
                  className="rounded-full border border-white/20 px-4 py-1.5 text-sm text-white/80 transition hover:bg-white/10"
                >
                  Try again
                </button>
              </div>
            )}

            {!styles && !stylesError && (
              <div className="mt-6 h-8 w-8 animate-slow-spin rounded-full border-2 border-white/20 border-t-gold" />
            )}

            {styles && (
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                {styles.map((s) => {
                  const selected = styleId === s.id;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => setStyleId(s.id)}
                      aria-pressed={selected}
                      className={`glass flex items-start gap-4 p-5 text-left transition-[border-color,background-color,transform] duration-200 active:scale-[0.98] ${
                        selected
                          ? 'border-gold/70 bg-gold/10'
                          : 'hover:border-white/25 hover:bg-white/[0.07]'
                      }`}
                    >
                      <span
                        className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border text-xs ${
                          selected
                            ? 'border-gold bg-gold text-[#1a1206]'
                            : 'border-white/25 text-transparent'
                        }`}
                      >
                        ✓
                      </span>
                      <span className="flex flex-col">
                        <span className="heading-serif text-xl">{s.name}</span>
                        <span className="mt-1 text-sm leading-snug text-white/55">{s.tagline}</span>
                        <span className="mt-2 text-[11px] uppercase tracking-[0.2em] text-white/30">
                          {s.countdown}s countdown · {s.recordSeconds - s.countdown}s take
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {submitError && (
            <p className="mt-6 rounded-2xl bg-red-950/70 px-5 py-3 text-center text-sm text-red-200">
              {submitError}
            </p>
          )}

          <button type="submit" disabled={!canStart} className="btn-primary mt-8 w-full">
            {submitting ? 'Starting…' : 'Start Experience'}
            {!submitting && <span aria-hidden>→</span>}
          </button>

          <p className="mt-4 text-center text-xs text-white/35">
            Your email is saved with your clip. Head to the camera screen next.
          </p>
        </div>
      </form>
    </div>
  );
}

/**
 * What the entry tablet shows while a take is running — the same information the
 * guest is seeing on the camera screen, so the queue knows how long is left.
 */
function LiveStatus({ view }: { view: SessionView }) {
  const { session, offset } = view;
  const phase = session?.phase ?? 'idle';
  const ticking = phase === 'recording' || phase === 'ready';
  const now = useTick(ticking ? 100 : 500, true);
  const [resetting, setResetting] = useState(false);

  if (!session) return null;

  const elapsed = recordingElapsed(session, offset, now);
  const inCountdown = phase === 'recording' && elapsed < session.countdown;
  const countdownNum = Math.max(1, Math.ceil(session.countdown - elapsed));
  const takeLeft = Math.max(0, session.recordSeconds - elapsed);

  // Seconds until the booth frees itself (so the next guest isn't left guessing).
  const dwellLeft =
    session.readyAt && (phase === 'ready' || phase === 'error')
      ? Math.max(0, session.dwellSeconds - (now - offset - session.readyAt) / 1000)
      : null;

  async function next() {
    setResetting(true);
    try {
      await api.resetSession();
    } catch {
      /* the dwell timer will free the booth anyway */
    } finally {
      setResetting(false);
    }
  }

  const headline =
    phase === 'arming'
      ? 'Get ready…'
      : phase === 'recording'
        ? inCountdown
          ? 'Starting in…'
          : 'Recording!'
        : phase === 'processing'
          ? 'Creating your slow-motion…'
          : phase === 'ready'
            ? 'All done!'
            : 'Something went wrong';

  return (
    <div className="flex h-full w-full items-center justify-center px-6">
      <div className="glass animate-fade-up w-full max-w-md p-10 text-center">
        <p className="text-xs uppercase tracking-[0.3em] text-gold-light">
          {session.styleName ?? 'Booth'}
        </p>
        <h2 className="heading-serif mt-3 text-4xl">{headline}</h2>

        {session.guest.name && (
          <p className="mt-2 text-white/55">
            {phase === 'ready' ? 'Thank you, ' : ''}
            <span className="text-white/80">{session.guest.name}</span>
          </p>
        )}

        {/* Countdown / remaining take time */}
        {phase === 'recording' && (
          <>
            <p className="heading-serif mt-6 text-7xl tabular-nums text-gold-light">
              {inCountdown ? countdownNum : takeLeft.toFixed(1)}
            </p>
            <p className="mt-2 text-sm text-white/45">
              {inCountdown ? 'Look at the camera' : 'seconds left'}
            </p>
          </>
        )}

        {phase === 'arming' && (
          <div className="mx-auto mt-8 h-12 w-12 animate-slow-spin rounded-full border-2 border-white/15 border-t-gold" />
        )}

        {/* Render progress */}
        {phase === 'processing' && (
          <>
            <div className="mx-auto mt-8 h-2 w-full max-w-xs overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full rounded-full bg-gradient-to-r from-gold to-gold-light transition-all duration-500"
                style={{ width: `${Math.max(5, Math.min(100, session.progress))}%` }}
              />
            </div>
            <p className="mt-3 text-sm text-gold-light/80">{session.message}</p>
          </>
        )}

        {phase === 'ready' && (
          <p className="mt-6 text-lg text-white/70">
            Your video is on the screen by the exit — scan the QR code to take it home.
          </p>
        )}

        {phase === 'error' && (
          <p className="mt-6 rounded-2xl bg-red-950/70 px-5 py-3 text-sm text-red-200">
            {session.error ?? 'Please try again.'}
          </p>
        )}

        {(phase === 'ready' || phase === 'error') && (
          <>
            <button onClick={next} disabled={resetting} className="btn-primary mt-8 w-full">
              {resetting ? 'One moment…' : 'Next guest'}
            </button>
            {dwellLeft !== null && (
              <p className="mt-3 text-xs text-white/30">
                Ready for the next guest automatically in {Math.ceil(dwellLeft)}s
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
