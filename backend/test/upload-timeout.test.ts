import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DeliveryQueue } from '../src/delivery-queue.js';

test('a stalled resumable upload is aborted so it cannot hold the offline queue forever', async t => {
  const realSetTimeout = globalThis.setTimeout;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slowmo-stalled-upload-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'test.mp4'); fs.writeFileSync(file, 'local-test-video');
  let received!: () => void;
  const started = new Promise<void>(resolve => { received = resolve; });
  const server = http.createServer((req, _res) => { req.resume(); received(); });
  server.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  Object.assign(process.env, { SUPABASE_URL: `http://127.0.0.1:${(server.address() as { port: number }).port}`, SUPABASE_KEY: 'local-test-key', SUPABASE_SERVICE_ROLE_KEY: '', TMP_DIR: dir });
  const { publishToSupabase, videoShareStatus } = await import('../src/supabase.js');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const upload = publishToSupabase(file, 'Test', 'test.mp4');
  await started;
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(120_001);
  const cutoff = new Promise(resolve => realSetTimeout(() => resolve('still blocked'), 250));
  const result = await Promise.race([upload, cutoff]);
  assert.equal(result, null);
  assert.equal(fs.existsSync(file), true);
  assert.equal(videoShareStatus('test.mp4')?.shareStatus, 'queued');
});

test('persisted completed uploads restore the QR after an offline share check failed', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slowmo-restored-share-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'jobs.json');
  const effects = { upload: async () => assert.fail('completed video uploaded again'), sync: async () => true, notify: () => {} };
  const queue = new DeliveryQueue(file, effects);
  queue.enqueue({ filename: 'restored.mp4', name: 'Test', email: 'qa@example.com', style: null, createdAt: 1, shareUrl: 'https://example.com/restored.mp4' });
  await queue.tick(1000);
  const { findVideoShare, videoShareStatus, restoreVideoShare } = await import('../src/supabase.js');
  findVideoShare('restored.mp4', path.join(dir, 'missing.mp4'));
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(videoShareStatus('restored.mp4')?.shareStatus, 'failed');
  const restored = new DeliveryQueue(file, { ...effects, notify: job => restoreVideoShare(job.filename) });
  restored.replayReady();
  assert.equal(videoShareStatus('restored.mp4')?.shareStatus, 'ready');
});
