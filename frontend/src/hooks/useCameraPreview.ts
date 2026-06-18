/**
 * Browser camera PREVIEW only.
 *
 * IMPORTANT: this is purely for the live on-screen preview. The actual video is
 * recorded by FFmpeg on the backend (never MediaRecorder). Because most capture
 * devices are exclusive, we explicitly RELEASE this preview stream before
 * FFmpeg starts recording (see Camera page), then can resume it afterwards.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

const PREFERRED_LABEL = (import.meta.env.VITE_PREVIEW_DEVICE_LABEL as string | undefined)?.trim();

export function useCameraPreview() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);

  const stop = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setReady(false);
  }, []);

  const start = useCallback(async () => {
    setError(null);
    try {
      // If a preferred device label is configured, try to match it.
      let constraints: MediaStreamConstraints = {
        video: { width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      };

      if (PREFERRED_LABEL && navigator.mediaDevices.enumerateDevices) {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const match = devices.find(
          (d) => d.kind === 'videoinput' && d.label.toLowerCase().includes(PREFERRED_LABEL.toLowerCase()),
        );
        if (match) {
          constraints = { video: { deviceId: { exact: match.deviceId } }, audio: false };
        }
      }

      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => undefined);
      }
      setReady(true);
    } catch (err) {
      const e = err as DOMException;
      if (e.name === 'NotAllowedError') {
        setError('Camera permission was denied. Please allow camera access to continue.');
      } else if (e.name === 'NotFoundError') {
        setError('No camera was found for the preview. Check the connection.');
      } else if (e.name === 'NotReadableError') {
        setError('The camera is in use by another application. Close it and retry.');
      } else {
        setError('Unable to start the camera preview.');
      }
      setReady(false);
    }
  }, []);

  useEffect(() => {
    return () => stop();
  }, [stop]);

  return { videoRef, start, stop, ready, error };
}
