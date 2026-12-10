import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DeliveryQueue } from '../src/delivery-queue.js';

const guest = { filename: 'take.mp4', name: 'Nevin', email: 'guest@example.com', style: null, createdAt: 1000 };
function workspace(t: any) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slowmo-delivery-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'jobs.json');
}

test('offline jobs survive restart and upload when a connection returns', async t => {
  const file = workspace(t);
  let online = false, uploads = 0;
  const effects = { upload: async () => { uploads++; return online ? 'https://example.com/take.mp4' : null; }, sync: async () => online, notify: () => {} };
  const first = new DeliveryQueue(file, effects);
  first.enqueue(guest);
  await first.tick(1000);
  assert.equal(uploads, 1);
  online = true;
  const restored = new DeliveryQueue(file, effects);
  await restored.tick(1_000_000);
  assert.equal(restored.jobs()[0].done, true);
  assert.equal(restored.jobs()[0].shareUrl, 'https://example.com/take.mp4');
});

test('database failure retains the uploaded URL and does not upload twice', async t => {
  let uploads = 0, syncs = 0;
  const synced: any[] = [];
  const queue = new DeliveryQueue(workspace(t), {
    upload: async () => { uploads++; return 'https://example.com/take.mp4'; },
    sync: async row => { synced.push(row); return ++syncs > 1; }, notify: () => {},
  });
  queue.enqueue(guest);
  await queue.tick(1000);
  await queue.tick(1_000_000);
  assert.equal(uploads, 1);
  assert.equal(queue.jobs()[0].done, true);
  assert.equal(synced.at(-1).shareUrl, 'https://example.com/take.mp4');
  assert.equal('email_status' in synced.at(-1), false);
});

test('concurrent ticks do not upload a job twice and completed jobs stay completed', async t => {
  let uploads = 0;
  const queue = new DeliveryQueue(workspace(t), {
    upload: async () => { uploads++; await new Promise(r => setTimeout(r, 20)); return 'https://example.com/take.mp4'; },
    sync: async () => true, notify: () => {},
  });
  queue.enqueue(guest);
  await Promise.all([queue.tick(1000), queue.tick(1000)]);
  queue.enqueue(guest);
  await queue.tick(1_000_000);
  assert.equal(uploads, 1);
});

test('ready gallery imports sync metadata without another upload', async t => {
  const queue = new DeliveryQueue(workspace(t), { upload: async () => assert.fail('re-upload'), sync: async () => true, notify: () => {} });
  queue.enqueue({ ...guest, shareUrl: 'https://example.com/take.mp4' });
  await queue.tick(1000);
  assert.equal(queue.jobs()[0].done, true);
});

test('restored completed jobs replay their URL to repair a missed gallery update', async t => {
  const file = workspace(t);
  const effects = { upload: async () => 'https://example.com/take.mp4', sync: async () => true, notify: () => {} };
  const queue = new DeliveryQueue(file, effects);
  queue.enqueue(guest);
  await queue.tick(1000);
  const notified: any[] = [];
  const restored = new DeliveryQueue(file, { ...effects, notify: job => notified.push(job) });
  restored.replayReady();
  assert.equal(notified.length, 1);
  assert.equal(notified[0].shareUrl, 'https://example.com/take.mp4');
});

test('registration after an upload reopens metadata sync without re-uploading', async t => {
  let uploads = 0;
  const saved: any[] = [];
  const queue = new DeliveryQueue(workspace(t), { upload: async () => { uploads++; return 'https://example.com/take.mp4'; }, sync: async row => { saved.push({ ...row }); return true; }, notify: () => {} });
  queue.enqueue({ ...guest, name: '', email: '', registrationComplete: false });
  await queue.tick(1000);
  queue.update(guest.filename, { ...guest, phone: '+919876543210', city: 'Kochi', age: 28, registrationComplete: true });
  await queue.tick(2000);
  assert.equal(uploads, 1);
  assert.equal(saved.at(-1).registrationComplete, true);
  assert.equal(saved.at(-1).city, 'Kochi');
});

test('registration arriving during a sync cannot be marked done before the new details sync', async t => {
  let release!: () => void, syncing!: () => void;
  const started = new Promise<void>(resolve => { syncing = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  let syncCount = 0;
  const queue = new DeliveryQueue(workspace(t), { upload: async () => assert.fail(), sync: async () => { if (++syncCount === 1) { syncing(); await held; } return true; }, notify: () => {} });
  queue.enqueue({ ...guest, email: '', registrationComplete: false, shareUrl: 'https://example.com/take.mp4' });
  const tick = queue.tick(1000); await started;
  queue.update(guest.filename, { email: guest.email, registrationComplete: true }); release(); await tick;
  assert.equal(queue.jobs()[0].done, false);
  await queue.tick(2000);
  assert.equal(syncCount, 2);
  assert.equal(queue.jobs()[0].done, true);
});

test('unrendered takes can sync registration but cannot upload a partial video', async t => {
  let uploads = 0;
  const queue = new DeliveryQueue(workspace(t), { upload: async () => { uploads++; return 'https://example.com/take.mp4'; }, sync: async () => true, notify: () => {} });
  queue.enqueue({ ...guest, readyForUpload: false });
  await queue.tick(1000);
  assert.equal(uploads, 0);
  queue.update(guest.filename, { readyForUpload: true });
  await queue.tick(2000);
  assert.equal(uploads, 1);
});

test('100 offline videos survive restart and all drain after reconnect without duplicates', async t => {
  const file = workspace(t);
  const filenames = new Set<string>();
  let online = false;
  const effects = { upload: async (row: any) => { if (!online) return null; assert.equal(filenames.has(row.filename), false); filenames.add(row.filename); return `https://example.com/${row.filename}`; }, sync: async () => online, notify: () => {} };
  const offline = new DeliveryQueue(file, effects);
  for (let i = 0; i < 100; i++) offline.enqueue({ ...guest, filename: `take-${i}.mp4` });
  await offline.tick(1000);
  online = true;
  const restored = new DeliveryQueue(file, effects);
  for (let i = 0; i < 100; i++) await restored.tick(1_000_000);
  assert.equal(restored.jobs().length, 100);
  assert.equal(restored.jobs().every(job => job.done), true);
  assert.equal(filenames.size, 100);
});

test('manual retry stays behind the active upload instead of starting a parallel upload', async t => {
  let release!: () => void, started!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const uploading = new Promise<void>(resolve => { started = resolve; });
  const files: string[] = [];
  const queue = new DeliveryQueue(workspace(t), { upload: async row => {
    files.push(row.filename);
    if (row.filename === 'first.mp4') { started(); await held; }
    return `https://example.com/${row.filename}`;
  }, sync: async () => true, notify: () => {} });
  queue.enqueue({ ...guest, filename: 'first.mp4' });
  queue.enqueue({ ...guest, filename: 'second.mp4' });
  const first = queue.tick(1000); await uploading;
  assert.equal(queue.retry('second.mp4'), true);
  await queue.tick(2000);
  assert.deepEqual(files, ['first.mp4']);
  release(); await first; await queue.tick(3000);
  assert.deepEqual(files, ['first.mp4', 'second.mp4']);
});
