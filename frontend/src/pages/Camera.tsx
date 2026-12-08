import { useEffect, useRef, useState } from 'react';
import { api } from '../api';

type Phase = 'idle' | 'starting' | 'recording' | 'stopping';

/** Recording auto-stops after this many seconds. */
const MAX_RECORD_SECONDS = 8;

/**
 * Live preview + Capture/End control.
 *
 * The preview is an MJPEG stream produced by FFmpeg on the BACKEND (shown in an
 * <img>). The browser never opens the capture device itself — that avoids the
 * "device busy" fight between the browser and FFmpeg over the exclusive HDMI
 * capture card.
 *
 * Flow:
 *   - Show the backend preview so the guest can frame themselves.
 *   - On "Capture": show a countdown, close the preview stream, then ask the
 *     backend to start FFmpeg recording. Button becomes "End".
 *   - On "End": ask the backend to stop; the render then runs in the background
 *     while the guest types their name (onCaptured advances to the name screen).
 *   - A start from /tab shows the same countdown and skips local controls; the
 *     backend owns the 8s stop timer.
 *
 * The name is collected AFTER capture, so recording starts without one — the
 * backend names the file "guest_<timestamp>"; the name is used for the greeting
 * and the personalized download.
 *
 * The browser does NOT record — FFmpeg does.
 */
export default function Camera({
  onCaptured,
  remoteStage = null,
  countdownEndsAt = null,
  remoteError = null,
}: {
  onCaptured: () => void;
  remoteStage?: 'countdown' | 'recording' | null;
  countdownEndsAt?: number | null;
  remoteError?: string | null;
}) {
  const [phase, setPhase] = useState<Phase>(remoteStage ? 'starting' : 'idle');
  const [error, setError] = useState<string | null>(null);
  const [countdownUntil, setCountdownUntil] = useState<number | null>(countdownEndsAt);
  const [countdown, setCountdown] = useState<number | null>(null);
  const [previewError, setPreviewError] = useState(false);
  const [previewSrc, setPreviewSrc] = useState('');
  // False until the FIRST real frame loads. The backend drops the capture card's
  // leading color-bar frames, so this stays false (showing "Connecting…") until
  // the genuine feed arrives — no color-bar flash, no black gap.
  const [previewLoaded, setPreviewLoaded] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  // Transient feedback for the manual robot-trigger button.
  const [robotMsg, setRobotMsg] = useState<string | null>(null);
  const timerRef = useRef<number | null>(null);
  const phaseRef = useRef<Phase>('idle');
  const previewRetries = useRef(0);
  // Always points at the latest handleEnd so the auto-stop timer never calls a
  // stale closure.
  const endRef = useRef<() => void>(() => {});

  const recording = phase === 'recording' || phase === 'stopping';

  // Keep a ref of the latest phase for use inside timeouts.
  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  // Whenever the preview source changes (new connection / retry), we haven't
  // received a frame yet — reset so the "Connecting…" overlay shows again.
  useEffect(() => {
    setPreviewLoaded(false);
  }, [previewSrc]);

  // Reconnect the preview if the device wasn't ready yet (e.g. just released).
  function retryPreview() {
    if (phaseRef.current !== 'idle' || previewRetries.current >= 15) return;
    previewRetries.current += 1;
    window.setTimeout(() => {
      if (phaseRef.current === 'idle') setPreviewSrc(api.previewUrl());
    }, 1500);
  }

  // Start the backend preview on mount; stop it on unmount (clearing the src
  // closes the HTTP stream, which tells the backend to release the device).
  useEffect(() => {
    setPreviewError(false);
    if (!remoteStage) setPreviewSrc(api.previewUrl());
    return () => setPreviewSrc('');
  }, []);

  useEffect(() => {
    if (remoteStage === 'countdown') {
      setError(null);
      setPreviewSrc('');
      setCountdownUntil(countdownEndsAt ?? Date.now() + 3000);
      setPhase('starting');
    } else if (remoteStage === 'recording') {
      setCountdownUntil(null);
      setElapsed(0);
      setPhase('recording');
    } else if (remoteError) {
      setCountdownUntil(null);
      setPhase('idle');
      setError(remoteError);
      setPreviewSrc(api.previewUrl());
    }
  }, [remoteStage, countdownEndsAt, remoteError]);

  useEffect(() => {
    if (countdownUntil === null) {
      setCountdown(null);
      return;
    }
    const tick = () => setCountdown(Math.max(0, Math.ceil((countdownUntil - Date.now()) / 1000)));
    tick();
    const id = window.setInterval(tick, 100);
    return () => window.clearInterval(id);
  }, [countdownUntil]);

  // Recording elapsed timer.
  useEffect(() => {
    if (phase === 'recording') {
      const startedAt = Date.now();
      timerRef.current = window.setInterval(() => {
        setElapsed((Date.now() - startedAt) / 1000);
      }, 100);
    } else if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
    };
  }, [phase]);

  // Auto-stop the recording after MAX_RECORD_SECONDS. Cleared if the guest ends
  // early or the phase changes.
  useEffect(() => {
    if (phase !== 'recording' || remoteStage) return;
    const id = window.setTimeout(() => endRef.current(), MAX_RECORD_SECONDS * 1000);
    return () => window.clearTimeout(id);
  }, [phase]);

  async function handleCapture() {
    if (phase !== 'idle') return; // disable repeated clicks
    setError(null);
    setPhase('starting');
    setCountdownUntil(Date.now() + 3000);

    // Close the preview stream so FFmpeg can take the (exclusive) device. The
    // backend also stops the preview and waits for the device to free up, so we
    // only need a brief beat here for the <img> connection to start closing.
    setPreviewSrc('');
    try {
      // No name yet — it's collected after capture. Backend defaults to "guest".
      // The DOBOT robot is fired by the BACKEND the moment recording starts (see
      // /api/record/start) — keeping it server-side avoids a second client round-
      // trip, so it stays snappy on remote tablets over WiFi.
      await api.startRecording('');
      setCountdownUntil(null);
      setElapsed(0);
      setPhase('recording');
    } catch (err) {
      setCountdownUntil(null);
      setError(err instanceof Error ? err.message : 'Could not start recording.');
      setPhase('idle');
      setPreviewError(false);
      setPreviewSrc(api.previewUrl()); // bring the preview back so they can retry
    }
  }

  async function handleEnd() {
    if (phase !== 'recording') return; // disable repeated clicks
    setPhase('stopping');
    try {
      await api.stopRecording();
      onCaptured();
    } catch (err) {
      // The stop failed — most often the backend is no longer recording (it was
      // restarted, or the feed dropped). Don't trap on "Ending…": reset to the
      // start state and bring the preview back so they can simply record again.
      setError(err instanceof Error ? err.message : 'Could not stop recording. Please try again.');
      setPhase('idle');
      setPreviewError(false);
      previewRetries.current = 0;
      setPreviewSrc(api.previewUrl());
    }
  }

  // Keep the auto-stop timer pointed at the current handleEnd.
  endRef.current = handleEnd;

  // Manually fire the DOBOT robot (for testing/lining up the move). Shows brief
  // feedback so the operator knows whether the packet reached the robot.
  async function handleRobotTest() {
    setRobotMsg('Sending…');
    const sent = await api.triggerOsc();
    setRobotMsg(sent ? 'Robot triggered ✓' : 'No response from robot');
    window.setTimeout(() => setRobotMsg(null), 2500);
  }

  return (
    <div className="flex h-full w-full items-center justify-center p-4 sm:p-8">
      {/* Portrait framing (9:16) to match the 1080x1920 capture, sized by the
          screen height so the tall preview fills the booth display. */}
      <div className="relative h-full max-h-[88vh] aspect-[9/16] overflow-hidden rounded-[2rem] border border-white/10 bg-black shadow-2xl">
        {/* Live preview (MJPEG from the backend). Hidden while recording. */}
        {previewSrc && phase === 'idle' && (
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
              previewRetries.current = 0;
            }}
            className="h-full w-full object-cover"
          />
        )}

        {/* Preview connecting / unavailable. Stays up until the first real frame
            loads (color-bar frames are dropped by the backend), so there's no
            bar flash and no black gap during the HDMI re-lock. */}
        {phase === 'idle' && (!previewSrc || !previewLoaded || previewError) && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-white/50">
            <div className="h-10 w-10 animate-slow-spin rounded-full border-2 border-white/20 border-t-gold" />
            <span className="text-sm">
              {previewError ? 'Waiting for camera signal…' : 'Connecting to camera…'}
            </span>
          </div>
        )}

        {phase === 'starting' && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/90">
            <span role="status" className="heading-serif text-8xl text-gold-light">
              {countdown && countdown > 0 ? countdown : 'Go!'}
            </span>
            <p className="mt-5 text-white/70">Get ready to record</p>
          </div>
        )}

        {/* Recording backdrop (device is busy recording, so no preview) */}
        {recording && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-gradient-to-b from-[#1a0b0b] to-black">
            <div className="relative flex items-center justify-center">
              <span className="absolute inline-flex h-24 w-24 animate-pulse-ring rounded-full bg-red-500/40" />
              <span className="relative inline-flex h-5 w-5 rounded-full bg-red-500 shadow-[0_0_30px_8px_rgba(239,68,68,0.7)]" />
            </div>
            <p className="mt-10 text-lg font-medium tracking-wide text-white/80">
              Recording in progress…
            </p>
            <p className="mt-2 text-sm text-white/40">Stops automatically at {MAX_RECORD_SECONDS}s</p>
          </div>
        )}

        {/* Name overlay (top) */}
        <div className="absolute left-0 right-0 top-0 flex items-center justify-between p-5">
          <span className="rounded-full bg-black/40 px-4 py-1.5 text-sm font-medium backdrop-blur-md">
            🎬 Strike a pose
          </span>
          {recording && (
            <span className="flex items-center gap-2 rounded-full bg-red-600/90 px-4 py-1.5 text-sm font-semibold">
              <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-white" />
              REC {elapsed.toFixed(1)}s
            </span>
          )}
        </div>

        {/* Cinematic letterbox hint */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-40 bg-gradient-to-t from-black/80 to-transparent" />

        {/* Instructions + control (bottom) */}
        <div className="absolute inset-x-0 bottom-0 flex flex-col items-center gap-4 p-6">
          {phase === 'idle' && (
            <p className="text-center text-white/75">Press Capture when you're ready.</p>
          )}

          {error && (
            <p className="max-w-xs rounded-xl bg-red-950/80 px-4 py-2 text-center text-sm text-red-200">
              {error}
            </p>
          )}

          {remoteStage ? (
            <p role="status" className="text-center text-sm text-white/75">
              {remoteStage === 'countdown' ? 'Starting from the registration tablet' : 'Started from the registration tablet'}
            </p>
          ) : phase === 'idle' || phase === 'starting' ? (
            <button
              onClick={handleCapture}
              disabled={phase === 'starting'}
              className="btn-primary w-full max-w-xs"
            >
              {phase === 'starting' ? 'Starting…' : '● Capture'}
            </button>
          ) : (
            <button
              onClick={handleEnd}
              disabled={phase === 'stopping'}
              className="w-full max-w-xs rounded-full bg-red-600 px-10 py-4 text-lg font-semibold text-white shadow-[0_10px_40px_-10px_rgba(239,68,68,0.8)] transition-transform duration-200 hover:scale-[1.03] active:scale-[0.98] disabled:opacity-60"
            >
              {phase === 'stopping' ? 'Ending…' : '■ End'}
            </button>
          )}

          {/* Small manual robot trigger (testing / lining up the arm move). */}
          {phase === 'idle' && (
            <button
              onClick={handleRobotTest}
              className="rounded-full border border-white/20 bg-black/30 px-4 py-1.5 text-xs text-white/70 backdrop-blur-md transition-colors hover:bg-white/10 hover:text-white"
            >
              {robotMsg ?? '🤖 Trigger Robot'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
