import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { bus, type StatusEvent } from './bus.js';
import { CaptureStore, type CaptureRecord, type Registration } from './captures.js';
import { startRecording, stopRecording, stopPreview, processPipeline, videosDir, isRecording } from './ffmpeg.js';
import { queueDelivery, startDeliveryWorker } from './delivery.js';
import { triggerRobot } from './osc.js';
import { restoreVideoShare } from './supabase.js';

const captures = new CaptureStore(path.join(config.tmpDir, 'captures.json'));
const unfinished = [...captures.all()].reverse().find(c => c.recorded && !c.registrationComplete);
type Phase = 'idle' | 'arming' | 'recording' | 'registering' | 'error';
let phase: Phase = unfinished ? 'registering' : 'idle';
let activeId: string | null = unfinished?.id ?? null;
let source: 'camera' | 'tablet' = unfinished?.source ?? 'tablet';
let countdownEndsAt: number | null = null;
let startedAt: number | null = null;
let error: string | null = null;
let stopTimer: NodeJS.Timeout | null = null;
let ending: Promise<void> | null = null;
let renders: Promise<void> = Promise.resolve();
let queued = 0;

export function getSession() {
  const record = activeId ? captures.get(activeId) : undefined;
  return { phase, captureId: activeId, filename: record?.filename ?? null, name: record?.name ?? '', source, countdownEndsAt, startedAt, recordSeconds: 8, error, serverNow: Date.now() };
}
export function getCapture(id: string) {
  const record = captures.get(id);
  return record ? { captureId: id, filename: record.filename, name: record.name, registrationComplete: record.registrationComplete, renderStatus: record.renderStatus } : null;
}
export function currentCaptureEvent(): StatusEvent | null {
  if (!activeId || phase === 'idle') return null;
  const stage = phase === 'arming' ? 'countdown' : phase === 'recording' ? 'recording' : phase === 'error' ? 'failed' : 'stopped';
  return { type: 'capture', captureId: activeId, source, stage, message: error || 'Capture status updated.', countdownEndsAt: countdownEndsAt ?? undefined, recording: phase === 'recording' };
}
function announce() { const event = currentCaptureEvent(); if (event) bus.status(event); }
function input(record: CaptureRecord) {
  return { captureId: record.id, filename: record.filename, name: record.name, email: record.email, phone: record.phone, city: record.city, age: record.age,
    registrationComplete: record.registrationComplete, readyForUpload: record.renderStatus === 'ready', style: record.style, createdAt: record.createdAt };
}

export async function startCapture(captureSource: 'camera' | 'tablet') {
  if (phase === 'error' && !isRecording()) resetCapture();
  if (phase !== 'idle') throw Object.assign(new Error('Finish this recording and registration before starting another capture.'), { code: 'BUSY' });
  const record = captures.create('single', captureSource);
  activeId = record.id; source = captureSource; phase = 'arming'; error = null;
  countdownEndsAt = Date.now() + 3000; startedAt = null; announce();
  try {
    stopPreview();
    await new Promise(resolve => setTimeout(resolve, 3000));
    await startRecording(record.id);
    phase = 'recording'; countdownEndsAt = null; startedAt = Date.now(); announce();
    void triggerRobot();
    stopTimer = setTimeout(() => void finishCapture().catch(err => console.error('[capture]', err.message)), 8000);
    return getSession();
  } catch (err) {
    phase = 'error'; error = (err as Error).message; countdownEndsAt = null; announce(); throw err;
  }
}

export async function finishCapture(): Promise<void> {
  if (ending) return ending;
  if (phase === 'registering') return;
  if (phase !== 'recording' || !activeId) throw new Error('No active recording to stop.');
  if (stopTimer) clearTimeout(stopTimer);
  stopTimer = null;
  const id = activeId;
  ending = (async () => {
    try {
      const { rawPath } = await stopRecording();
      const record = captures.captured(id, rawPath);
      queueDelivery(input(record));
      enqueue(record);
      phase = 'registering'; startedAt = null; announce();
    } catch (err) {
      phase = 'error'; error = (err as Error).message; announce(); throw err;
    } finally { ending = null; }
  })();
  return ending;
}

export function registerCapture(id: string, details: Registration) {
  const record = captures.get(id);
  if (!record) throw Object.assign(new Error('This recording was not found.'), { code: 'NOT_FOUND' });
  if (!record.recorded) throw Object.assign(new Error('Finish recording before registering.'), { code: 'BUSY' });
  captures.register(id, details);
  queueDelivery(input(record));
  if (id === activeId && phase === 'registering') { phase = 'idle'; activeId = null; }
  bus.status({ type: 'registered', captureId: id, name: record.name, filename: record.filename, message: 'Registration saved.' });
  return getSession();
}
export function resetCapture() {
  if (phase === 'arming' || phase === 'recording' || ending) throw Object.assign(new Error('Wait for recording to finish before going home.'), { code: 'BUSY' });
  phase = 'idle'; activeId = null; error = null; startedAt = null; countdownEndsAt = null;
  return getSession();
}
export function pendingRenders() { return queued; }

function enqueue(record: CaptureRecord) {
  queued++;
  renders = renders.then(async () => {
    try {
      captures.rendering(record.id);
      bus.processingCaptureId = record.id;
      await processPipeline(record.rawPath!, record.name, record.filename);
      captures.rendered(record.id);
      queueDelivery(input(record));
    } catch (err) {
      captures.failed(record.id);
      console.error(`[render] ${record.id}: ${(err as Error).message}; raw clip retained`);
    } finally { bus.processingCaptureId = undefined; queued--; }
  });
}
export function startSessionDelivery() {
  startDeliveryWorker(job => { if (job.shareUrl) restoreVideoShare(job.filename); }, []);
  for (const record of captures.all()) {
    if (!record.recorded) continue;
    if (fs.existsSync(path.join(videosDir(), record.filename))) captures.rendered(record.id);
    queueDelivery(input(record));
    if (['pending', 'rendering'].includes(record.renderStatus) && record.rawPath && fs.existsSync(record.rawPath)) enqueue(record);
  }
}
