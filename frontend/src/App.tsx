import { useCallback, useEffect, useRef, useState } from 'react';
import type { Step } from './types';
import Camera from './pages/Camera';
import Processing from './pages/Processing';
import Output from './pages/Output';
import TabletRegistration from './pages/TabletRegistration';
import { useProcessing } from './hooks/useProcessing';
import { api, WS_URL } from './api';
import type { StatusEvent } from './types';

/**
 * The booth state machine. The recording is processed in the BACKGROUND while
 * the guest types their name, so the wait is hidden:
 *
 *   camera -> name -> [processing] -> output
 *                  └ render starts here ──┘
 *
 * After the name screen we jump straight to the output if the render already
 * finished; otherwise we show the processing screen until it does.
 */
export default function App() {
  const isTablet = window.location.pathname.replace(/\/$/, '') === '/tab';
  const [step, setStep] = useState<Step>('camera');
  const [name, setName] = useState('');
  const [registered, setRegistered] = useState(false);
  const [captureId, setCaptureId] = useState<string | null>(null);
  const captureIdRef = useRef(captureId);
  captureIdRef.current = captureId;
  const [remoteStage, setRemoteStage] = useState<'countdown' | 'recording' | null>(null);
  const [countdownEndsAt, setCountdownEndsAt] = useState<number | null>(null);
  const [remoteError, setRemoteError] = useState<string | null>(null);
  const resetVersionRef = useRef<number | null>(null);
  const proc = useProcessing(captureId);

  const restart = useCallback(() => {
    proc.reset();
    setName('');
    setRegistered(false);
    setCaptureId(null);
    captureIdRef.current = null;
    setRemoteStage(null);
    setCountdownEndsAt(null);
    setRemoteError(null);
    setStep('camera');
  }, [proc.reset]);

  const home = async () => {
    await api.resetSession();
    restart();
  };

  useEffect(() => {
    if (isTablet) return;
    let ws: WebSocket;
    let retry: number | undefined;
    let closed = false;
    const connect = () => {
      ws = new WebSocket(WS_URL);
      ws.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data) as StatusEvent;
          if (data.type === 'hello' || data.type === 'reset') {
            const version = data.resetVersion ?? 0;
            if (data.type === 'reset' || (resetVersionRef.current !== null && version !== resetVersionRef.current)) restart();
            resetVersionRef.current = version;
            return;
          }
          if (data.type === 'registered') {
            if (data.captureId === captureIdRef.current) { setName(data.name || 'Guest'); setRegistered(true); }
            return;
          }
          if (data.type !== 'capture') return;
          if (data.captureId) { captureIdRef.current = data.captureId; setCaptureId(data.captureId); }
          if (data.stage === 'countdown') {
            setRegistered(false);
            proc.reset();
            setName(data.name || 'Guest');
            setRemoteError(null);
            setCountdownEndsAt(data.countdownEndsAt ?? Date.now() + 3000);
            setRemoteStage('countdown');
            setStep('camera');
          } else if (data.stage === 'recording') {
            proc.reset();
            setName(data.name || 'Guest');
            setRemoteError(null);
            setRemoteStage('recording');
            setStep('camera');
          } else if (data.stage === 'stopped') {
            setRemoteStage(null);
            proc.start(data.captureId);
            setStep(data.source === 'camera' ? 'name' : 'processing');
          } else if (data.stage === 'failed') {
            setRemoteStage(null);
            setCountdownEndsAt(null);
            setRemoteError(data.message);
            setStep('camera');
          }
        } catch { /* ignore malformed events */ }
      };
      ws.onclose = () => {
        if (!closed) retry = window.setTimeout(connect, 1500);
      };
    };
    connect();
    return () => {
      closed = true;
      if (retry !== undefined) window.clearTimeout(retry);
      ws.close();
    };
  }, [isTablet, proc.reset, proc.start, restart]);

  // If the background render finishes (or fails) while we're waiting on the
  // processing screen, move on: done -> output, error stays to show the message.
  useEffect(() => {
    if (step === 'processing' && proc.status === 'done' && proc.filename) {
      setStep('output');
    }
  }, [step, proc.status, proc.filename]);

  return (
    <div className={`h-full w-full ${isTablet ? 'reg-bg text-slate-900 overflow-y-auto' : 'booth-bg overflow-hidden'}`}>
      {isTablet ? <TabletRegistration /> : <>
      {step === 'camera' && (
        <Camera
          remoteStage={remoteStage}
          countdownEndsAt={countdownEndsAt}
          remoteError={remoteError}
          onCaptured={() => {
            proc.start(captureId ?? undefined);
            setStep('name'); // ...and let the guest type while it runs
          }}
        />
      )}

      {step === 'name' && (
        <TabletRegistration
          onRegistered={(value) => {
            if (captureIdRef.current !== captureId) return;
            setName(value);
            setRegistered(true);
            // Skip the wait entirely if the render already finished.
            setStep(proc.status === 'done' && proc.filename ? 'output' : 'processing');
          }}
        />
      )}

      {step === 'processing' && (
        <Processing
          name={name}
          message={proc.message}
          progress={proc.progress}
          elapsed={proc.elapsed}
          done={proc.status === 'done'}
          error={proc.error}
        />
      )}

      {step === 'output' && proc.filename && (
        <Output name={name} filename={proc.filename} onRestart={home} emailFallback={registered} />
      )}
      </>}
    </div>
  );
}
