import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CaptureStore, validateRegistration } from '../src/captures.js';

const details = { name: 'Nevin', email: 'guest@example.com', phone: '+91 98765 43210', city: 'Kochi', age: 28 };
function store(t: any) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slowmo-capture-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { file: path.join(dir, 'captures.json'), captures: new CaptureStore(path.join(dir, 'captures.json')) };
}

test('registration validates all five guest fields', () => {
  assert.deepEqual(validateRegistration({ ...details, name: ' Nevin ', age: '28' }), details);
  for (const changed of [{ name: '' }, { email: 'bad' }, { phone: '123' }, { city: '' }, { age: 0 }, { age: '28.5' }, { age: 121 }]) {
    assert.throws(() => validateRegistration({ ...details, ...changed }));
  }
});

test('captured video keeps its UUID and registration across a restart', t => {
  const { captures, file } = store(t);
  const capture = captures.create('slowmo-spin');
  assert.equal(capture.registrationComplete, false);
  assert.throws(() => captures.register(capture.id, details), /recording/i);
  captures.captured(capture.id, '/raw/take.mp4');
  captures.register(capture.id, details);
  const restored = new CaptureStore(file).get(capture.id)!;
  assert.equal(restored.phone, details.phone);
  assert.equal(restored.city, details.city);
  assert.equal(restored.age, 28);
  assert.equal(restored.registrationComplete, true);
  assert.equal(restored.filename, `capture_${capture.id}.mp4`);
});

test('registration before rendering and registration after rendering retain the same video', t => {
  const { captures } = store(t);
  for (const registerFirst of [true, false]) {
    const capture = captures.create('slowmo-spin');
    captures.captured(capture.id, '/raw/take.mp4');
    if (registerFirst) captures.register(capture.id, details);
    captures.rendered(capture.id);
    if (!registerFirst) captures.register(capture.id, details);
    const result = captures.get(capture.id)!;
    assert.equal(result.filename, capture.filename);
    assert.equal(result.email, details.email);
    assert.equal(result.renderStatus, 'ready');
  }
});

test('registration retries never change an already registered guest or another capture', t => {
  const { captures } = store(t);
  const first = captures.create('slowmo-spin'), second = captures.create('slowmo-spin');
  captures.captured(first.id, '/raw/first.mp4');
  captures.register(first.id, details);
  captures.register(first.id, { ...details, name: 'Different guest' });
  assert.equal(captures.get(first.id)!.name, 'Nevin');
  assert.equal(captures.get(second.id)!.registrationComplete, false);
});

test('raw clips waiting or processing remain recoverable after a restart', t => {
  const { captures, file } = store(t);
  const pending = captures.create('slowmo-spin'), processing = captures.create('slowmo-spin');
  captures.captured(pending.id, '/raw/pending.mp4');
  captures.captured(processing.id, '/raw/processing.mp4'); captures.rendering(processing.id);
  const restored = new CaptureStore(file);
  assert.equal(restored.get(pending.id)!.rawPath, '/raw/pending.mp4');
  assert.equal(restored.get(pending.id)!.renderStatus, 'pending');
  assert.equal(restored.get(processing.id)!.rawPath, '/raw/processing.mp4');
  assert.equal(restored.get(processing.id)!.renderStatus, 'rendering');
});
