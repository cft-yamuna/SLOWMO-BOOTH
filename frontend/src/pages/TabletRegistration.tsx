import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, WS_URL } from '../api';
import type { SessionSnapshot } from '../types';

/** /tab controls Capture first and saves registration for that UUID afterwards. */
export default function TabletRegistration({ onRegistered }: { onRegistered?: (name: string) => void }) {
  const [session, setSession] = useState<SessionSnapshot | null>(null);
  const [fields, setFields] = useState({ name: '', email: '', phone: '', city: '', age: '' });
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const phase = session?.phase ?? 'idle';
  const refresh = useCallback(() => api.fetchSession().then(setSession).catch(() => {}), []);

  useEffect(() => {
    let closed = false, retry: number | undefined;
    let socket: WebSocket;
    const connect = () => {
      socket = new WebSocket(WS_URL);
      socket.onmessage = () => void refresh();
      socket.onclose = () => { if (!closed) retry = window.setTimeout(connect, 1500); };
    };
    void refresh(); connect();
    const poll = window.setInterval(() => { setNow(Date.now()); void refresh(); }, 1000);
    return () => { closed = true; window.clearInterval(poll); window.clearTimeout(retry); socket?.close(); };
  }, [refresh]);

  useEffect(() => { setFields({ name: '', email: '', phone: '', city: '', age: '' }); }, [session?.captureId]);

  async function capture() {
    if (busy || phase !== 'idle') return;
    setBusy(true); setError(null); setSaved(false);
    try { const result = await api.capture(); setSession(result.session); }
    catch (err) { setError(err instanceof Error ? err.message : 'Could not start recording.'); }
    finally { setBusy(false); void refresh(); }
  }
  async function register(event: FormEvent) {
    event.preventDefault();
    if (busy || !session?.captureId || phase !== 'registering') return;
    setBusy(true); setError(null);
    try {
      const result = await api.registerCapture(session.captureId, { ...fields, age: Number(fields.age) });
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
  return (
    <div className="theme-reg flex min-h-full w-full items-center justify-center overflow-y-auto px-4 py-8 sm:px-8">
      <div className="w-full max-w-lg rounded-xl border border-blue-100 bg-white p-6 sm:p-10">
        <p className="text-sm text-blue-600">SlowMo Booth</p>
        <h1 className="heading-serif mt-3 text-4xl text-slate-900">{phase === 'registering' ? 'Guest registration' : phase === 'arming' ? 'Get ready' : phase === 'recording' ? 'Recording' : 'Ready to capture'}</h1>
        <p className="mt-3 text-slate-500">{phase === 'registering' ? 'Your recording is saved. Enter your details while your video is prepared.' : 'Tap Capture to start recording. Registration comes afterwards.'}</p>
        {saved && <p role="status" className="mt-5 text-green-700">Registration saved. Your video link will be emailed when it is ready.</p>}
        {phase === 'registering' ? (
          <form onSubmit={register} className="mt-7 space-y-4">
            {definitions.map(field => <label key={field.key} className="block text-sm font-medium text-slate-700">{field.label}
              <input name={field.key} type={field.type} required autoComplete="off" maxLength={field.length}
                min={field.key === 'age' ? 1 : undefined} max={field.key === 'age' ? 120 : undefined} step={field.key === 'age' ? 1 : undefined}
                inputMode={field.key === 'age' ? 'numeric' : field.key === 'phone' ? 'tel' : field.key === 'email' ? 'email' : 'text'}
                value={fields[field.key]} onChange={e => setFields(current => ({ ...current, [field.key]: e.target.value }))}
                disabled={busy} className="reg-input mt-2" />
            </label>)}
            {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
            <button type="submit" disabled={busy} className="btn-blue w-full">{busy ? 'Saving...' : 'Register'}</button>
          </form>
        ) : <>
          {phase === 'arming' && <p role="status" className="mt-8 text-center text-5xl text-blue-600">{Math.max(1, Math.ceil(((session?.countdownEndsAt ?? now) - now) / 1000))}</p>}
          {phase === 'recording' && <p role="status" className="mt-6 text-slate-600">Recording stops automatically after 8 seconds.</p>}
          {error && <p role="alert" className="mt-5 text-sm text-red-600">{error}</p>}
          {phase === 'error' ? <button className="btn-blue mt-7 w-full" onClick={() => void api.resetSession().then(refresh)}>Try again</button>
            : <button type="button" onClick={() => void capture()} disabled={!session || busy || phase !== 'idle'} className="btn-blue mt-7 w-full">{phase === 'arming' ? 'Starting...' : phase === 'recording' ? 'Recording...' : 'Capture'}</button>}
        </>}
      </div>
    </div>
  );
}
