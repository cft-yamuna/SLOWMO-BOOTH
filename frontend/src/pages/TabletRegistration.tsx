import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api, WS_URL } from '../api';
import type { SessionSnapshot } from '../types';
import { useProcessing } from '../hooks/useProcessing';
import Output from './Output';

/** /tab controls Capture first and saves registration for that UUID afterwards. */
export default function TabletRegistration({ onRegistered }: { onRegistered?: (name: string) => void }) {
  const [session, setSession] = useState<SessionSnapshot | null>(null);
  const [fields, setFields] = useState({ name: '', email: '', phone: '', city: '', age: '' });
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [savedCapture, setSavedCapture] = useState<{ id: string; name: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const sessionRevision = useRef(0);
  const phase = session?.phase ?? 'idle';
  const proc = useProcessing(savedCapture?.id ?? null);
  const refresh = useCallback(async () => {
    const revision = sessionRevision.current;
    try {
      const next = await api.fetchSession();
      if (revision === sessionRevision.current) {
        setSession(current => current && next.serverNow < current.serverNow ? current : next);
      }
    } catch { /* Retry on the next poll. */ }
  }, []);

  useEffect(() => {
    let closed = false, retry: number | undefined;
    let socket: WebSocket;
    const connect = () => {
      socket = new WebSocket(WS_URL);
      socket.onmessage = event => {
        try {
          if (JSON.parse(event.data).type === 'reset') { sessionRevision.current++; setSavedCapture(null); setSaved(false); }
        } catch { /* Ignore malformed events. */ }
        void refresh();
      };
      socket.onclose = () => { if (!closed) retry = window.setTimeout(connect, 1500); };
    };
    void refresh(); connect();
    const poll = window.setInterval(() => { setNow(Date.now()); void refresh(); }, 1000);
    return () => { closed = true; window.clearInterval(poll); window.clearTimeout(retry); socket?.close(); };
  }, [refresh]);

  useEffect(() => { setFields({ name: '', email: '', phone: '', city: '', age: '' }); }, [session?.captureId]);

  useEffect(() => {
    if (savedCapture) proc.start(savedCapture.id);
    else proc.reset();
  }, [savedCapture, proc.start, proc.reset]);

  useEffect(() => {
    if (savedCapture && session?.captureId && session.captureId !== savedCapture.id) {
      setSavedCapture(null); setSaved(false);
    }
  }, [savedCapture, session?.captureId]);

  async function capture() {
    if (busy || phase !== 'idle') return;
    const revision = sessionRevision.current;
    setBusy(true); setError(null); setSaved(false); setSavedCapture(null);
    try {
      const result = await api.capture();
      if (revision !== sessionRevision.current) return;
      sessionRevision.current++; setSession(result.session);
    }
    catch (err) { setError(err instanceof Error ? err.message : 'Could not start recording.'); }
    finally { setBusy(false); void refresh(); }
  }
  async function register(event: FormEvent) {
    event.preventDefault();
    if (busy || !session?.captureId || phase !== 'registering') return;
    const revision = sessionRevision.current;
    setBusy(true); setError(null);
    try {
      const id = session.captureId;
      const guestName = fields.name.trim();
      const result = await api.registerCapture(id, { ...fields, age: Number(fields.age) });
      if (revision !== sessionRevision.current) return;
      sessionRevision.current++;
      if (!onRegistered) setSavedCapture({ id, name: guestName });
      setSaved(true); setSession(result.session); onRegistered?.(fields.name.trim());
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not save registration.'); }
    finally { setBusy(false); }
  }
  const definitions = [
    { key: 'name', label: 'Name', type: 'text', length: 60 },
    { key: 'email', label: 'Email', type: 'email', length: 254 },
    { key: 'phone', label: 'Phone number', type: 'tel', length: 32 },
    { key: 'city', label: 'City', type: 'text', length: 80 },
    { key: 'age', label: 'Age', type: 'number', length: 3 },
  ] as const;
  if (savedCapture && phase === 'idle' && proc.status === 'done' && proc.filename) {
    return <div className="theme-reg min-h-full w-full"><Output tablet emailFallback name={savedCapture.name} filename={proc.filename} onRestart={async () => {
      await api.resetSession();
      setSavedCapture(null); setSaved(false); setError(null);
      await refresh();
    }} /></div>;
  }
  return (
    <div className="theme-reg flex h-full w-full items-start justify-center overflow-y-auto px-4 py-8 text-lg sm:px-8 sm:text-xl">
      <div className="my-auto w-full max-w-2xl shrink-0 rounded-xl border border-blue-100 bg-white p-8 sm:p-12">
        <p className="text-lg text-blue-600 sm:text-xl">SlowMo Booth</p>
        <h1 className="heading-serif mt-4 text-[2.5rem] text-slate-900 sm:text-5xl">{phase === 'registering' ? 'Guest registration' : phase === 'arming' ? 'Get ready' : phase === 'recording' ? 'Recording' : savedCapture ? 'Preparing your video' : 'Ready to capture'}</h1>
        <p className="mt-4 text-slate-500">{phase === 'registering' ? 'Your recording is saved. Enter your details while your video is prepared.' : savedCapture ? 'Your video will appear here as soon as processing finishes.' : 'Tap Capture to start recording. Registration comes afterwards.'}</p>
        {saved && <p role="status" className="mt-6 text-green-700">Registration saved. Your video link will be emailed when it is ready.</p>}
        {savedCapture && <p role="status" className="mt-6 text-slate-600">{proc.error || proc.message}</p>}
        {phase === 'registering' ? (
          <form onSubmit={register} className="mt-8 space-y-6">
            {definitions.map(field => <label key={field.key} className="block text-lg font-medium text-slate-700 sm:text-xl">{field.label}
              <input name={field.key} type={field.type} required autoComplete="off" maxLength={field.length}
                min={field.key === 'age' ? 1 : undefined} max={field.key === 'age' ? 120 : undefined} step={field.key === 'age' ? 1 : undefined}
                inputMode={field.key === 'age' ? 'numeric' : field.key === 'phone' ? 'tel' : field.key === 'email' ? 'email' : 'text'}
                value={fields[field.key]} onChange={e => setFields(current => ({ ...current, [field.key]: e.target.value }))}
                disabled={busy} className="reg-input mt-3" />
            </label>)}
            {error && <p role="alert" className="text-red-600">{error}</p>}
            <button type="submit" disabled={busy} className="btn-blue min-h-16 w-full py-5 text-xl sm:text-2xl">{busy ? 'Saving...' : 'Register'}</button>
          </form>
        ) : <>
          {phase === 'arming' && <p role="status" className="mt-8 text-center text-6xl text-blue-600 sm:text-7xl">{Math.max(1, Math.ceil(((session?.countdownEndsAt ?? now) - now) / 1000))}</p>}
          {phase === 'recording' && <p role="status" className="mt-6 text-slate-600">Recording stops automatically after 8 seconds.</p>}
          {error && <p role="alert" className="mt-6 text-red-600">{error}</p>}
          {phase === 'error' ? <button className="btn-blue mt-8 min-h-16 w-full py-5 text-xl sm:text-2xl" onClick={() => void api.resetSession().then(refresh)}>Try again</button>
            : <button type="button" onClick={() => void capture()} disabled={!session || busy || phase !== 'idle'} className="btn-blue mt-8 min-h-16 w-full py-5 text-xl sm:text-2xl">{phase === 'arming' ? 'Starting...' : phase === 'recording' ? 'Recording...' : savedCapture ? 'Capture next video' : 'Capture'}</button>}
        </>}
      </div>
    </div>
  );
}
