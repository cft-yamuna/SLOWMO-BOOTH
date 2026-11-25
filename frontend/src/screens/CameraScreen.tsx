import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { recordingElapsed, useTick, type SessionView } from '../hooks/useSession';

/**
 * SCREEN 2 — the camera laptop. Display only: no buttons, nothing to tap.
 *
 * The live preview is an MJPEG stream produced by FFmpeg on the BACKEND (shown
 * in an <img>). The browser never opens the capture device itself — that avoids
 * the "device busy" fight between the browser and FFmpeg over the exclusive
 * HDMI capture card.
 *
 * Everything this screen shows comes from the session snapshot:
 *   idle       live preview + "waiting for the next guest"
 *   arming     preview released so FFmpeg can take the device
 *   recording  3-2-1 on the backend's recording clock, then the style's cues
 *   processing render progress
 *   ready/err  a short card, then back to the preview when the booth goes idle
 *
 * The preview is dropped the instant the booth leaves idle, because the capture
 * device can only be held by one process at a time.
 */
export default function CameraScreen({ view }: { view: SessionView }) {
  const { session, connected, offset } = view;
  const phase = session?.phase ?? 'idle';
  const showPreview = phase === 'idle';

  const [previewSrc, setPreviewSrc] = useState('');
  const [previewError, setPreviewError] = useState(false);
  // False until the FIRST real frame loads. The backend drops the capture card's
  // leading color-bar frames, so this stays false (showing "Connecting…") until
  // the genuine feed arrives — no color-bar flash, no black gap.
  const [previewLoaded, setPreviewLoaded] = useState(false);
  const retriesRef = useRef(0);
  const retryTimerRef = useRef<number | null>(null);

  const now = useTick(phase === 'recording' ? 50 : 500, true);
  const elapsed = recordingElapsed(session, offset, now);

  // Open the preview whenever the booth is idle; drop it (which closes the HTTP
  // stream and frees the device) as soon as a take starts.
  useEffect(() => {
    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }

    if (showPreview) {
      retriesRef.current = 0;
      setPreviewError(false);
      setPreviewSrc(api.previewUrl());
    } else {
      setPreviewSrc('');
      setPreviewLoaded(false);
    }
  }, [showPreview]);

  // A new preview connection means no frame has arrived yet.
  useEffect(() => {
    setPreviewLoaded(false);
  }, [previewSrc]);

  useEffect(
    () => () => {
      if (retryTimerRef.current !== null) window.clearTimeout(retryTimerRef.current);
    },
    [],
  );

  /** Reconnect the preview if the device wasn't ready yet (e.g. just released). */
  function retryPreview() {
    if (!showPreview || retriesRef.current >= 30) return;
    retriesRef.current += 1;
    if (retryTimerRef.current !== null) window.clearTimeout(retryTimerRef.current);
    retryTimerRef.current = window.setTimeout(() => {
      retryTimerRef.current = null;
      setPreviewSrc(api.previewUrl());
    }, 1500);
  }

  const inCountdown = phase === 'recording' && session ? elapsed < session.countdown : false;
  const countdownNum = session ? Math.max(1, Math.ceil(session.countdown - elapsed)) : 3;
  const cue = session
    ? ([...session.cues].reverse().find((c) => elapsed >= c.at)?.text ?? 'Action!')
    : 'Action!';
  const takeProgress = session?.recordSeconds
    ? Math.min(100, (elapsed / session.recordSeconds) * 100)
    : 0;

  return (
    <div className="flex h-full w-full items-center justify-center p-4 sm:p-8">
      {/* Portrait framing (9:16) to match the 1080x1920 capture, sized by the
          screen height so the tall preview fills the booth display. */}
      <div className="relative h-full max-h-[92vh] aspect-[9/16] overflow-hidden rounded-[2rem] border border-white/10 bg-black shadow-2xl">
        {/* --- Live preview (idle only) --- */}
        {showPreview && previewSrc && (
          <img
            src={previewSrc}
            alt="Live preview"
            onError={() => {
              setPreviewError(true);
              retryPreview();
            }}
            onLoad={() => {
              setPreviewError(false);
              setPreviewLoaded(true);
              retriesRef.current = 0;
            }}
            className="h-full w-full object-cover"
          />
        )}

        {/* Preview connecting / unavailable. Stays up until the first real frame
            loads (color-bar frames are dropped by the backend), so there's no
            bar flash and no black gap during the HDMI re-lock. */}
        {showPreview && (!previewSrc || !previewLoaded || previewError) && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-white/50">
            <div className="h-10 w-10 animate-slow-spin rounded-full border-2 border-white/20 border-t-gold" />
            <span className="text-sm">
              {previewError ? 'Waiting for camera signal…' : 'Connecting to camera…'}
            </span>
          </div>
        )}

        {/* --- Arming: the preview has just let go of the device --- */}
        {phase === 'arming' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-5 bg-gradient-to-b from-[#1a0b0b] to-black text-center">
            <div className="h-14 w-14 animate-slow-spin rounded-full border-2 border-white/15 border-t-gold" />
            <p className="heading-serif text-3xl text-white/90">Get into position…</p>
          </div>
        )}

        {/* --- Recording: countdown, then the style's cue for this moment --- */}
        {phase === 'recording' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-gradient-to-b from-[#1a0b0b] to-black px-8 text-center">
            {inCountdown ? (
              <>
                <span
                  key={countdownNum}
                  className="heading-serif animate-fade-up text-[11rem] leading-none text-gold-light"
                >
                  {countdownNum}
                </span>
                <p className="mt-6 text-xl tracking-wide text-white/70">Get ready…</p>
              </>
            ) : (
              <>
                <div className="relative flex items-center justify-center">
                  <span className="absolute inline-flex h-24 w-24 animate-pulse-ring rounded-full bg-red-500/40" />
                  <span className="relative inline-flex h-5 w-5 rounded-full bg-red-500 shadow-[0_0_30px_8px_rgba(239,68,68,0.7)]" />
                </div>
                <p key={cue} className="heading-serif animate-fade-up mt-12 text-5xl leading-snug text-white">
                  {cue}
                </p>
              </>
            )}
            <div className="absolute inset-x-10 bottom-24 h-1.5 overflow-hidden rounded-full bg-white/10">
              <div className="h-full rounded-full bg-gold" style={{ width: `${takeProgress}%` }} />
            </div>
          </div>
        )}

        {/* --- Processing --- */}
        {phase === 'processing' && session && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-gradient-to-b from-[#0f0f1a] to-black px-10 text-center">
            <div className="relative mb-10 h-28 w-28">
              <div className="absolute inset-0 rounded-full border-4 border-white/10" />
              <div className="absolute inset-0 animate-slow-spin rounded-full border-4 border-transparent border-t-gold border-r-gold/40" />
              <div className="absolute inset-0 flex items-center justify-center text-3xl">🎞️</div>
            </div>
            <h2 className="heading-serif text-3xl leading-snug">
              Creating your cinematic slow-motion…
            </h2>
            <p className="mt-4 h-6 text-gold-light">{session.message}</p>
            <div className="mt-8 h-2 w-64 overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full rounded-full bg-gradient-to-r from-gold to-gold-light transition-all duration-500"
                style={{ width: `${Math.max(5, Math.min(100, session.progress))}%` }}
              />
            </div>
          </div>
        )}

        {/* --- Ready --- */}
        {phase === 'ready' && session && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-gradient-to-b from-[#12121c] to-black px-10 text-center">
            <span className="text-5xl">✨</span>
            <h2 className="heading-serif text-4xl">
              {session.guest.name ? `Nice one, ${session.guest.name}!` : 'Nice one!'}
            </h2>
            <p className="text-lg text-white/60">
              Your video is ready on the screen by the exit — scan the QR code there.
            </p>
          </div>
        )}

        {/* --- Error --- */}
        {phase === 'error' && session && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 bg-gradient-to-b from-[#1a0b0b] to-black px-10 text-center">
            <span className="text-5xl">⚠️</span>
            <h2 className="heading-serif text-3xl">That take didn't work out</h2>
            <p className="text-white/60">{session.error ?? 'Please try again from the tablet.'}</p>
          </div>
        )}

        {/* --- Top bar: style + REC indicator --- */}
        <div className="absolute left-0 right-0 top-0 flex items-start justify-between p-5">
          <span className="rounded-full bg-black/45 px-4 py-1.5 text-sm font-medium backdrop-blur-md">
            🎬 {session?.styleName ?? 'SlowMo Booth'}
          </span>
          {phase === 'recording' && (
            <span className="flex items-center gap-2 rounded-full bg-red-600/90 px-4 py-1.5 text-sm font-semibold">
              <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-white" />
              REC {elapsed.toFixed(1)}s
            </span>
          )}
        </div>

        {/* Cinematic letterbox hint */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-40 bg-gradient-to-t from-black/80 to-transparent" />

        {/* --- Bottom hint (idle only) --- */}
        {showPreview && (
          <div className="absolute inset-x-0 bottom-0 flex flex-col items-center gap-2 p-8 text-center">
            <p className="heading-serif text-2xl text-white/90">Waiting for the next guest</p>
            <p className="text-sm text-white/50">Enter your details on the tablet to begin.</p>
          </div>
        )}

        {/* Connection warning — the only thing this screen says about itself. */}
        {!connected && (
          <div className="absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full bg-amber-500/15 px-4 py-1.5 text-xs text-amber-200 backdrop-blur-md">
            Reconnecting to the booth server…
          </div>
        )}
      </div>
    </div>
  );
}
