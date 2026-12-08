import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api, WS_URL } from '../api';
import type { StatusEvent } from '../types';
import Output from './Output';

type Phase = 'ready' | 'countdown' | 'recording' | 'processing' | 'finished';

export default function TabletRegistration() {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [phase, setPhase] = useState<Phase>('ready');
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [filename, setFilename] = useState<string | null>(null);
  const [countdownEndsAt, setCountdownEndsAt] = useState<number | null>(null);
  const [countdown, setCountdown] = useState<number | null>(null);
  const activeRef = useRef(false);
  const resetVersionRef = useRef<number | null>(null);
  const previousFilenameRef = useRef<string | null>(null);

  const clear = useCallback(() => {
    activeRef.current = false;
    previousFilenameRef.current = null;
    setName('');
    setEmail('');
    setPhone('');
    setFilename(null);
    setCountdownEndsAt(null);
    setError(null);
    setWarning(null);
    setPhase('ready');
  }, []);

  async function home() {
    await api.resetSession();
    clear();
  }

  useEffect(() => {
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
            if (data.type === 'reset' || (resetVersionRef.current !== null && version !== resetVersionRef.current)) clear();
            resetVersionRef.current = version;
            return;
          }
          if (!activeRef.current) return;
          if (data.type === 'capture' && data.source === 'tablet') {
            if (data.stage === 'countdown') {
              setCountdownEndsAt(data.countdownEndsAt ?? Date.now() + 3000);
              setPhase('countdown');
            } else if (data.stage === 'recording') {
              setCountdownEndsAt(null);
              setPhase('recording');
            } else if (data.stage === 'stopped') {
              setPhase('processing');
            } else if (data.stage === 'failed') {
              activeRef.current = false;
              setCountdownEndsAt(null);
              setError(data.message);
              setPhase('ready');
            }
          } else if (data.type === 'done' && data.filename) {
            setFilename(data.filename);
            setPhase('finished');
          } else if (data.type === 'error') {
            setError(data.message || 'Processing failed.');
            setPhase('finished');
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
  }, [clear]);

  useEffect(() => {
    if (countdownEndsAt === null) {
      setCountdown(null);
      return;
    }
    const tick = () => setCountdown(Math.max(0, Math.ceil((countdownEndsAt - Date.now()) / 1000)));
    tick();
    const timer = window.setInterval(tick, 100);
    return () => window.clearInterval(timer);
  }, [countdownEndsAt]);

  useEffect(() => {
    if (phase !== 'recording' && phase !== 'processing') return;
    const timer = window.setInterval(async () => {
      if (!activeRef.current) return;
      try {
        const latest = await api.fetchLatest();
        if (activeRef.current && latest.filename && latest.filename !== previousFilenameRef.current) {
          setFilename(latest.filename);
          setPhase('finished');
        }
      } catch { /* WebSocket remains the primary signal. */ }
    }, 3000);
    return () => window.clearInterval(timer);
  }, [phase]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (phase !== 'ready') return;
    setError(null);
    setWarning(null);
    try {
      previousFilenameRef.current = (await api.fetchLatest().catch(() => null))?.filename ?? null;
      activeRef.current = true;
      setCountdownEndsAt(Date.now() + 3000);
      setPhase('countdown');
      const result = await api.startRegisteredRecording({ name: name.trim(), email: email.trim(), phone: phone.trim() });
      setCountdownEndsAt(null);
      if (!result.registrationSaved) setWarning('Recording started, but guest details could not be saved on the laptop. Please note them down.');
      setPhase('recording');
    } catch (err) {
      activeRef.current = false;
      setCountdownEndsAt(null);
      setError(err instanceof Error ? err.message : 'Could not start recording.');
      setPhase('ready');
    }
  }

  return (
    <div className="flex min-h-full w-full items-center justify-center overflow-y-auto px-4 py-8 sm:px-8">
      {phase === 'finished' && filename ? (
        <Output name={name.trim()} filename={filename} onRestart={home} tablet />
      ) : (
      <div className="glass w-full max-w-lg p-6 sm:p-10">
        <span className="text-xs uppercase tracking-[0.3em] text-gold-light">SlowMo Booth</span>
        <h1 className="heading-serif mt-4 text-4xl sm:text-5xl">Guest registration</h1>
        <p className="mt-3 text-white/60">Enter your details, then tap Start to begin the recording on the laptop.</p>

        {phase === 'finished' ? (
          <div className="mt-10 text-center">
            <p className="text-xl">Recording complete</p>
            <p className="mt-2 text-white/60">{error ? 'Please check the laptop for details.' : `${name.trim()}'s video is ready on the laptop.`}</p>
            {error && <p role="alert" className="mt-4 text-sm text-red-200">{error}</p>}
            {warning && <p role="alert" className="mt-4 text-sm text-amber-200">{warning}</p>}
            <button type="button" onClick={() => void home().catch(() => setError('Could not reset both screens. Check the booth connection and try again.'))} className="btn-primary mt-8 w-full">Home</button>
          </div>
        ) : (
          <form onSubmit={submit} className="mt-8 space-y-5">
            <label className="block text-sm text-white/80">
              Name
              <input required maxLength={40} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} disabled={phase !== 'ready'} placeholder="Full name" className="mt-2 w-full rounded-2xl border border-white/15 bg-white/5 px-5 py-4 text-base text-white placeholder:text-white/30 outline-none focus:border-gold/60 disabled:opacity-50" />
            </label>
            <label className="block text-sm text-white/80">
              Email
              <input required type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} disabled={phase !== 'ready'} placeholder="you@example.com" className="mt-2 w-full rounded-2xl border border-white/15 bg-white/5 px-5 py-4 text-base text-white placeholder:text-white/30 outline-none focus:border-gold/60 disabled:opacity-50" />
            </label>
            <label className="block text-sm text-white/80">
              Phone number
              <input required type="tel" inputMode="tel" autoComplete="tel" minLength={7} maxLength={20} pattern="[+0-9 ()-]{7,20}" title="Enter a phone number with at least seven digits" value={phone} onChange={(e) => setPhone(e.target.value)} disabled={phase !== 'ready'} placeholder="+91 98765 43210" className="mt-2 w-full rounded-2xl border border-white/15 bg-white/5 px-5 py-4 text-base text-white placeholder:text-white/30 outline-none focus:border-gold/60 disabled:opacity-50" />
            </label>
            {error && <p role="alert" className="rounded-xl bg-red-950/80 px-4 py-3 text-sm text-red-200">{error}</p>}
            {warning && <p role="alert" className="text-sm text-amber-200">{warning}</p>}
            <button type="submit" disabled={phase !== 'ready'} className="btn-primary mt-3 w-full">
              {phase === 'countdown' ? `Starting in ${countdown && countdown > 0 ? countdown : 'a moment'}...` : phase === 'recording' ? 'Recording on laptop…' : phase === 'processing' ? 'Processing video…' : 'Start recording'}
            </button>
            {phase === 'countdown' && <p role="status" className="text-center text-5xl text-gold-light">{countdown && countdown > 0 ? countdown : 'Go!'}</p>}
            {phase === 'recording' && <p role="status" className="text-center text-sm text-white/60">Recording stops automatically after 8 seconds.</p>}
            {phase === 'processing' && <p role="status" className="text-center text-sm text-white/60">The laptop is preparing the video.</p>}
          </form>
        )}
      </div>
      )}
    </div>
  );
}
