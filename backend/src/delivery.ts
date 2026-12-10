import path from 'node:path';
import { config } from './config.js';
import { DeliveryQueue, type DeliveryInput } from './delivery-queue.js';
import { publishToSupabase, recordGuest, supabaseEnabled } from './supabase.js';

let queue: DeliveryQueue | null = null;
let timer: NodeJS.Timeout | null = null;

export function startDeliveryWorker(notify: (job: DeliveryInput) => void, previous: DeliveryInput[]): void {
  if (timer || !supabaseEnabled()) return;
  queue = new DeliveryQueue(path.join(config.tmpDir, 'delivery-jobs.json'), {
    upload: async job => (await publishToSupabase(path.join(config.tmpDir, 'videos', job.filename), job.name, job.filename))?.videoUrl ?? null,
    sync: job => recordGuest({ ...job, shareUrl: job.shareUrl ?? null }),
    notify,
  });
  for (const entry of previous) queue.enqueue(entry);
  queue.replayReady();
  const tick = () => void queue!.tick().catch(error => console.error('[delivery] queue write failed:', error.message));
  timer = setInterval(tick, 5000);
  timer.unref();
  tick();
}

export function queueDelivery(input: DeliveryInput): void {
  if (!supabaseEnabled()) return;
  if (!queue) throw new Error('Delivery worker has not started');
  const { filename, ...metadata } = input;
  if (queue.jobs().some(job => job.filename === filename)) queue.update(filename, metadata);
  else queue.enqueue(input);
  void queue.tick().catch(error => console.error('[delivery] queue write failed:', error.message));
}

export function retryDelivery(filename: string): boolean {
  if (!queue?.retry(filename)) return false;
  void queue.tick().catch(error => console.error('[delivery] queue write failed:', error.message));
  return true;
}
