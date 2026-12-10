import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

test('an expired resumable URL stays queued and restarts successfully on the next attempt', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slowmo-expired-upload-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'test.mp4'); fs.writeFileSync(file, 'retained-local-video');
  let creations = 0;
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      if (req.method === 'POST') {
        creations++;
        res.writeHead(201, { Location: `/files/${creations}`, 'Tus-Resumable': '1.0.0' });
      } else if (req.url === '/files/1') {
        res.writeHead(410, { 'Tus-Resumable': '1.0.0' });
      } else if (req.method === 'PATCH') {
        res.writeHead(204, { 'Tus-Resumable': '1.0.0', 'Upload-Offset': String(fs.statSync(file).size) });
      } else res.writeHead(404);
      res.end();
    });
  });
  server.listen(0, '127.0.0.1');
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  Object.assign(process.env, { TMP_DIR: dir, SUPABASE_URL: `http://127.0.0.1:${(server.address() as { port: number }).port}`, SUPABASE_KEY: 'local-test-key', SUPABASE_SERVICE_ROLE_KEY: '' });
  const { publishToSupabase, videoShareStatus } = await import('../src/supabase.js');
  assert.equal(await publishToSupabase(file, 'Test', 'test.mp4'), null);
  assert.equal(videoShareStatus('test.mp4')?.shareStatus, 'queued');
  assert.equal(fs.readFileSync(file, 'utf8'), 'retained-local-video');
  const result = await publishToSupabase(file, 'Test', 'test.mp4');
  assert.ok(result?.videoUrl);
  assert.equal(creations, 2);
  assert.equal(videoShareStatus('test.mp4')?.shareStatus, 'ready');
});
