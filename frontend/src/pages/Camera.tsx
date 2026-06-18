import { useEffect, useRef, useState } from 'react';
import { api } from '../api';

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
 *     the backend to start FFmpeg recording. Button becomes "End".
 *   - On "End": ask the backend to stop; move to the Processing screen.
 *
 * The browser does NOT record — FFmpeg does.
 */
export default function Camera({
  name,
  onProcessing,
}: {
  name: string;
  onProcessing: () => void;
}) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [error, setError] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState(false);
  const [previewSrc, setPreviewSrc] = useState('');
  const [elapsed, setElapsed] = useState(0);
  const timerRef = useRef<number | null>(null);
  const phaseRef = useRef<Phase>('idle');
  const previewRetries = useRef(0);

  const recording = phase === 'recording' || phase === 'stopping';

  // Keep a ref of the latest phase for use inside timeouts.
  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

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

  async function handleCapture() {
    if (phase !== 'idle') return; // disable repeated clicks
    setError(null);
    setPhase('starting');

    // Close the preview stream so FFmpeg can take the (exclusive) device.
    setPreviewSrc('');
    await new Promise((r) => setTimeout(r, 500));

    try {
      await api.startRecording(name);
      setElapsed(0);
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
      onProcessing();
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
              previewRetries.current = 0;
            }}
            className="h-full w-full object-cover"
          />
        )}

        {/* Preview connecting / unavailable */}
        {!recording && (!previewSrc || previewError) && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-white/50">
            <div className="h-10 w-10 animate-slow-spin rounded-full border-2 border-white/20 border-t-gold" />
            <span className="text-sm">
              {previewError ? 'Waiting for camera signal…' : 'Connecting to camera…'}
            </span>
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
          </div>
        )}

        {/* Name overlay (top) */}
        <div className="absolute left-0 right-0 top-0 flex items-center justify-between p-5">
          <span className="rounded-full bg-black/40 px-4 py-1.5 text-sm font-medium backdrop-blur-md">
            🎬 {name}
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
        </div>
      </div>
    </div>
  );
}
