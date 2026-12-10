import test from 'node:test';
import assert from 'node:assert/strict';
import { emailContent, processBatch, verifyWebhook } from '../src/delivery.js';

const guest = { id: 'guest-1', name: '<Nevin & friends>', email: 'guest@example.com', video_url: 'https://example.supabase.co/storage/v1/object/public/booth/video.mp4' };
const settings = { from: 'Slowmo Booth <videos@craftech360.com>', event: '' };

test('email uses approved copy, escapes names, and ends with Cheers', () => {
  const email = emailContent(guest, settings);
  assert.match(email.html, /&lt;Nevin &amp; friends&gt;/);
  assert.match(email.text, /Thanks for joining us!/);
  assert.ok(email.text.endsWith('Cheers!'));
  assert.equal(email.to[0], guest.email);
  assert.match(email.html, /Watch &amp; Download Your Video/);
  assert.doesNotMatch(email.html, /\{\{|undefined/);
});

test('unsafe links and invalid addresses cannot be sent', () => {
  assert.throws(() => emailContent({ ...guest, video_url: 'javascript:alert(1)' }, settings));
  assert.throws(() => emailContent({ ...guest, email: 'bad\r\nBcc: victim@example.com' }, settings));
});

test('retry uses the saved batch payload and idempotency key', async () => {
  const payload = [emailContent(guest, settings)];
  const batch = { id: 'batch-1', payload, guest_ids: [guest.id] };
  const requests = [], completed = [];
  const db = { claim: async () => batch, complete: async (...v) => completed.push(v), fail: async () => assert.fail('unexpected failure') };
  const send = async (body, key) => { requests.push({ body, key }); return { data: [{ id: 'resend-1' }] }; };
  await processBatch(db, send, settings);
  await processBatch(db, send, { ...settings, event: 'Changed after initial attempt' });
  assert.deepEqual(requests[0], requests[1]);
  assert.deepEqual(requests[0], { body: payload, key: 'slowmo/batch-1' });
  assert.deepEqual(completed[0], ['batch-1', ['resend-1']]);
});

test('provider errors never mark rows sent and classify temporary errors', async () => {
  for (const status of [429, 500, 403]) {
    let failure;
    const db = { claim: async () => ({ id: 'batch-1', payload: [{}], guest_ids: ['1'] }), complete: async () => assert.fail('marked sent'), fail: async (...v) => { failure = v; } };
    await processBatch(db, async () => { throw Object.assign(new Error('Rejected'), { status }); }, settings);
    assert.equal(failure[0], 'batch-1');
    assert.equal(failure[2], status === 429 || status >= 500);
  }
});

test('unexpected or partial provider response is retried as an uncertain outcome', async () => {
  let failed = false;
  await processBatch({ claim: async () => ({ id: '1', payload: [{}, {}], guest_ids: ['a', 'b'] }), complete: async () => assert.fail(), fail: async (_id, _message, retry) => { failed = retry; } }, async () => ({ data: [{ id: 'one' }] }), settings);
  assert.equal(failed, true);
});

test('empty queue sends nothing', async () => {
  assert.deepEqual(await processBatch({ claim: async () => null }, () => assert.fail(), settings), { sent: 0 });
});

test('invalid saved video URLs fail permanently instead of retrying forever', async () => {
  let retry;
  await processBatch({
    claim: async () => ({ id: 'bad-link', guests: [{ ...guest, video_url: 'https://' }], settings }),
    prepare: async () => assert.fail('invalid email prepared'),
    fail: async (_id, _error, shouldRetry) => { retry = shouldRetry; },
  }, () => assert.fail('invalid email sent'), settings);
  assert.equal(retry, false);
});

test('signed webhook verifies the exact body and rejects stale/replaced signatures', async () => {
  const secret = btoa('this-is-a-test-secret');
  const timestamp = String(Math.floor(Date.now() / 1000));
  const payload = JSON.stringify({ type: 'email.delivered', data: { email_id: 'resend-1' } });
  const key = await crypto.subtle.importKey('raw', Uint8Array.from(atob(secret), c => c.charCodeAt(0)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`message-1.${timestamp}.${payload}`));
  const headers = new Headers({ 'svix-id': 'message-1', 'svix-timestamp': timestamp, 'svix-signature': 'v1,' + btoa(String.fromCharCode(...new Uint8Array(signature))) });
  assert.equal((await verifyWebhook(payload, headers, 'whsec_' + secret)).type, 'email.delivered');
  await assert.rejects(verifyWebhook(payload + ' ', headers, 'whsec_' + secret));
  headers.set('svix-timestamp', '1');
  await assert.rejects(verifyWebhook(payload, headers, 'whsec_' + secret));
});
