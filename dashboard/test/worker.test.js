import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest } from '../src/worker.js';

const env = { SUPABASE_URL: 'https://test.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'test', EMAIL_WORKER_TOKEN: 'worker-token' };
const userHeaders = { 'oai-authenticated-user-id': 'operator' };

test('dashboard rejects anonymous requests and does not expose credentials', async () => {
  const response = await handleRequest(new Request('https://dashboard.example/api/overview'), env);
  assert.equal(response.status, 401);
  assert.doesNotMatch(await response.text(), /worker-token/);
});

test('pagination and status are validated before querying the database', async () => {
  for (const query of ['page=-1', 'page=1.5', 'status=unknown', 'page=Infinity']) {
    const response = await handleRequest(new Request('https://dashboard.example/api/overview?' + query, { headers: userHeaders }), env);
    assert.equal(response.status, 400);
  }
});

test('browser POST requests require the same origin', async () => {
  const response = await handleRequest(new Request('https://dashboard.example/api/process', { method: 'POST', headers: { ...userHeaders, Origin: 'https://attacker.example', 'Content-Type': 'application/json' }, body: '{}' }), env);
  assert.equal(response.status, 403);
});

