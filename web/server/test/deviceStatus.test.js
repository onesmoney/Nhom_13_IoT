import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import test from 'node:test';
import { createApp } from '../src/app.js';
import { normalizeDeviceStatus } from '../src/domain/deviceStatus.js';

const device = 'AA:BB:CC:00:00:01';
const updatedAt = 1794531600000;

async function* readEvents(body) {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    let end;
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const [event, data] = buffer.slice(0, end).split('\n');
      buffer = buffer.slice(end + 2);
      if (event.startsWith('event: ')) yield [event.slice(7), JSON.parse(data.slice(6))];
    }
  }
}

test('status normalization preserves zero RPM and derives the countdown from the Firebase timestamp', () => {
  const state = normalizeDeviceStatus({ role: 'fan', phase: 'resting', updatedAt, remainingMs: 85000, rpm: 0, pwmPercent: 0 });
  assert.equal(state.phaseEndsAt, updatedAt + 85000);
  assert.equal(state.rpm, 0);
  assert.equal(state.pwmPercent, 0);
  assert.equal(normalizeDeviceStatus({ role: 'fan', phase: 'resting', updatedAt, remainingMs: 1800001 }).phaseEndsAt, null);
  assert.equal(normalizeDeviceStatus({ role: 'fan', phase: 'manual', updatedAt, remainingMs: 1000 }).phaseEndsAt, null);
  assert.equal(normalizeDeviceStatus({ role: 'fan', phase: 'unknown', updatedAt }), null);
  assert.equal(normalizeDeviceStatus(null), null);
});

test('SSE sends only the selected device status, retains readings events and unsubscribes on disconnect', { timeout: 5000 }, async (t) => {
  const store = Object.assign(new EventEmitter(), { status: () => ({ firebase: 'online' }) });
  const abort = new AbortController();
  let publish;
  let unsubscribe;
  const unsubscribed = new Promise((resolve) => { unsubscribe = resolve; });
  const app = createApp({ store, clientDist: null, watchDeviceStatus(selected, onStatus) {
    assert.equal(selected, device);
    publish = onStatus;
    onStatus(null);
    return unsubscribe;
  } });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { abort.abort(); server.closeAllConnections(); server.close(); });
  const url = `http://127.0.0.1:${server.address().port}/api/stream`;
  assert.equal((await fetch(`${url}?deviceStatus=invalid`)).status, 400);

  const response = await fetch(`${url}?deviceStatus=${encodeURIComponent(device)}`, { signal: abort.signal });
  const events = readEvents(response.body);
  assert.deepEqual((await events.next()).value, ['status', { firebase: 'online' }]);
  assert.deepEqual((await events.next()).value, ['device-status', { device, snapshot: null }]);
  const raw = { role: 'fan', phase: 'trial', updatedAt, remainingMs: 42000, rpm: 1450 };
  publish(raw);
  assert.deepEqual((await events.next()).value, ['device-status', { device, snapshot: normalizeDeviceStatus(raw) }]);
  store.emit('reading', { device, fanRpm: 1450 });
  assert.deepEqual((await events.next()).value, ['reading', { device, fanRpm: 1450 }]);
  abort.abort();
  await unsubscribed;
  assert.equal(store.listenerCount('reading'), 0);
});
