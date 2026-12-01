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
  assert.equal(normalizeDeviceStatus({ role: 'fan', phase: 'manual', updatedAt }).phaseEndsAt, null);
  const timed = normalizeDeviceStatus({
    role: 'fan', phase: 'manual', updatedAt, remainingMs: 7 * 60000,
    timedRunId: updatedAt - 1000, targetPwmPercent: 85, pwmPercent: 42,
  });
  assert.equal(timed.phase, 'timed');
  assert.equal(timed.phaseEndsAt, updatedAt + 7 * 60000);
  assert.equal(timed.timedRunId, updatedAt - 1000);
  assert.equal(timed.targetPwmPercent, 85);
  const deadline = updatedAt + 7 * 60000;
  assert.equal(normalizeDeviceStatus({
    role: 'fan', phase: 'manual', updatedAt: updatedAt + 5000, remainingMs: 7 * 60000,
    timedRunId: timed.timedRunId, timedEndsAt: deadline, targetPwmPercent: 65,
  }).phaseEndsAt, deadline);
  assert.equal(normalizeDeviceStatus({ role: 'fan', phase: 'unknown', updatedAt }), null);
  assert.equal(normalizeDeviceStatus(null), null);
});

test('a slowing fan exposes its planned stop time while a stopped fan waits for a sample', () => {
  const raw = { role: 'fan', phase: 'waiting', updatedAt, pwmReady: true, pwmPercent: 54 };
  const slowing = normalizeDeviceStatus({ ...raw, remainingMs: 900123 });
  assert.equal(slowing.phase, 'slowing');
  assert.equal(slowing.phaseEndsAt, updatedAt + 900123);
  assert.equal(normalizeDeviceStatus(raw).phase, 'slowing');
  assert.equal(normalizeDeviceStatus(raw).phaseEndsAt, null);
  assert.equal(normalizeDeviceStatus({ ...raw, remainingMs: 1800001 }).phaseEndsAt, null);
  const stopped = normalizeDeviceStatus({ ...raw, pwmPercent: 0 });
  assert.equal(stopped.phase, 'waiting');
  assert.equal(stopped.phaseEndsAt, null);
  const scheduled = normalizeDeviceStatus({ ...raw, pwmPercent: 0, remainingMs: 1200000 });
  assert.equal(scheduled.phase, 'waiting');
  assert.equal(scheduled.phaseEndsAt, updatedAt + 1200000);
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
  publish({ ...raw, phase: 'waiting', pwmReady: true, pwmPercent: 54, remainingMs: 900123 });
  const [, slowing] = (await events.next()).value;
  assert.equal(slowing.snapshot.phase, 'slowing');
  assert.equal(slowing.snapshot.phaseEndsAt, updatedAt + 900123);
  store.emit('reading', { device, fanRpm: 1450 });
  assert.deepEqual((await events.next()).value, ['reading', { device, fanRpm: 1450 }]);
  abort.abort();
  await unsubscribed;
  assert.equal(store.listenerCount('reading'), 0);
});
