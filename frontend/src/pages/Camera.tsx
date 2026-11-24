import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import type { StyleInfo } from '../types';

type Phase = 'idle' | 'starting' | 'recording' | 'stopping';

/**
 * Page 3 — live preview + Capture/End control.
 *
 * The preview is an MJPEG stream produced by FFmpeg on the BACKEND (shown in an
 * <img>). The browser never opens the capture device itself — that avoids the
 * "device busy" fight between the browser and FFmpeg over the exclusive HDMI
 * capture card.
 *
 * Flow:
 *   - Show the backend preview so the guest can frame themselves.
 *   - On "Capture": close the preview stream (releasing the device), then ask
 *     the backend to start FFmpeg recording for the chosen style. A 3-2-1
 *     countdown runs on the recording clock (the backend fires the robot when it
 *     hits zero), then the style's cues prompt the guest. Auto-stops at the
 *     style's length; the button becomes "End" to stop early.
 *   - On "End": ask the backend to stop; the render then runs in the background
 *     while the guest types their name (onCaptured advances to the name screen).
 *
 * The name is collected AFTER capture, so recording starts without one — the
 * backend names the file "guest_<timestamp>"; the name is used for the greeting
 * and the personalized download.
 *
 * The browser does NOT record — FFmpeg does.
 */
export default function Camera({
  style,
  onCaptured,
  onChangeStyle,
}: {
  style: StyleInfo;
  onCaptured: () => void;
  onChangeStyle: () => void;
}) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [error, setError] = useState<string | null>(null);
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
  // Wall-clock ms at which the backend's capture started (the recording clock's
  // zero). The countdown, cues and auto-stop are all measured from here.
  const recStartRef = useRef(0);
  const phaseRef = useRef<Phase>('idle');
  const previewRetries = useRef(0);
  // Always points at the latest handleEnd so the auto-stop timer never calls a
  // stale closure.
  const endRef = useRef<() => void>(() => {});

  const recording = phase === 'recording' || phase === 'stopping';
  const inCountdown = elapsed < style.countdown;
  const countdownNum = Math.max(1, Math.ceil(style.countdown - elapsed));
  const cue = [...style.cues].reverse().find((c) => elapsed >= c.at)?.text ?? 'Action!';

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
    setPreviewSrc(api.previewUrl());
    return () => setPreviewSrc('');
  }, []);

  // Recording elapsed timer.
  useEffect(() => {
    if (phase === 'recording') {
      timerRef.current = window.setInterval(() => {
        setElapsed((Date.now() - recStartRef.current) / 1000);
      }, 50);
    } else if (timerRef.current) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
    };
  }, [phase]);

  // Auto-stop once the style's take is complete. Cleared if the guest ends
  // early or the phase changes.
  useEffect(() => {
    if (phase !== 'recording') return;
    const remaining = style.recordSeconds * 1000 - (Date.now() - recStartRef.current);
    const id = window.setTimeout(() => endRef.current(), Math.max(0, remaining));
    return () => window.clearTimeout(id);
  }, [phase, style.recordSeconds]);

  async function handleCapture() {
    if (phase !== 'idle') return; // disable repeated clicks
    setError(null);
    setPhase('starting');

    // Close the preview stream so FFmpeg can take the (exclusive) device. The
    // backend also stops the preview and waits for the device to free up, so we
    // only need a brief beat here for the <img> connection to start closing.
    setPreviewSrc('');
    await new Promise((r) => setTimeout(r, 120));

    try {
      // No name yet — it's collected after capture. Backend defaults to "guest".
      // The DOBOT robot is fired by the BACKEND the moment recording starts (see
      // /api/record/start) — keeping it server-side avoids a second client round-
      // trip, so it stays snappy on remote tablets over WiFi.
      const { elapsedMs } = await api.startRecording('', style.id);
      recStartRef.current = Date.now() - elapsedMs;
      setElapsed(elapsedMs / 1000);
      setPhase('recording');
    } catch (err) {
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
    const sent = await api.triggerOsc(style.id);
    setRobotMsg(sent ? 'Robot triggered ✓' : 'No response from robot');
    window.setTimeout(() => setRobotMsg(null), 2500);
  }

  return (
    <div className="flex h-full w-full items-center justify-center p-4 sm:p-8">
      {/* Portrait framing (9:16) to match the 1080x1920 capture, sized by the
          screen height so the tall preview fills the booth display. */}
      <div className="relative h-full max-h-[88vh] aspect-[9/16] overflow-hidden rounded-[2rem] border border-white/10 bg-black shadow-2xl">
        {/* Live preview (MJPEG from the backend). Hidden while recording. */}
        {previewSrc && !recording && (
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
        {!recording && (!previewSrc || !previewLoaded || previewError) && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-white/50">
            <div className="h-10 w-10 animate-slow-spin rounded-full border-2 border-white/20 border-t-gold" />
            <span className="text-sm">
              {previewError ? 'Waiting for camera signal…' : 'Connecting to camera…'}
            </span>
          </div>
        )}

        {/* Recording backdrop (device is busy recording, so no preview):
            3-2-1 countdown, then the style's cue for this moment of the take. */}
        {recording && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-gradient-to-b from-[#1a0b0b] to-black px-8 text-center">
            {inCountdown ? (
              <>
                <span
                  key={countdownNum}
                  className="heading-serif animate-fade-up text-[9rem] leading-none text-gold-light"
                >
                  {countdownNum}
                </span>
                <p className="mt-6 text-lg tracking-wide text-white/70">Get ready…</p>
              </>
            ) : (
              <>
                <div className="relative flex items-center justify-center">
                  <span className="absolute inline-flex h-24 w-24 animate-pulse-ring rounded-full bg-red-500/40" />
                  <span className="relative inline-flex h-5 w-5 rounded-full bg-red-500 shadow-[0_0_30px_8px_rgba(239,68,68,0.7)]" />
                </div>
                <p key={cue} className="heading-serif animate-fade-up mt-12 text-4xl leading-snug text-white">
                  {cue}
                </p>
              </>
            )}
            <div className="absolute inset-x-10 bottom-36 h-1 overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full rounded-full bg-gold"
                style={{ width: `${Math.min(100, (elapsed / style.recordSeconds) * 100)}%` }}
              />
            </div>
          </div>
        )}

        {/* Name overlay (top) */}
        <div className="absolute left-0 right-0 top-0 flex items-center justify-between p-5">
          <button
            onClick={onChangeStyle}
            disabled={phase !== 'idle'}
            className="rounded-full bg-black/40 px-4 py-1.5 text-sm font-medium backdrop-blur-md transition-colors enabled:hover:bg-black/60 disabled:cursor-default"
          >
            🎬 {style.name}
            {phase === 'idle' && <span className="ml-2 text-white/50">Change</span>}
          </button>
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
          {!recording && (
            <p className="text-center text-white/75">Press Capture when you're ready.</p>
          )}

          {error && (
            <p className="max-w-xs rounded-xl bg-red-950/80 px-4 py-2 text-center text-sm text-red-200">
              {error}
            </p>
          )}

          {phase === 'idle' || phase === 'starting' ? (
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
          {!recording && (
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
