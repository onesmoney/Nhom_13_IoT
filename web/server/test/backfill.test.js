import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SensorStore } from '../src/services/sensorStore.js';
import { HistoryArchive } from '../src/infrastructure/cache/historyArchive.js';
import { normalizeReading, timeToPushPrefix } from '../src/domain/readings.js';
import { validateBackfill } from '../src/domain/backfill.js';
import { bucketOf, buildSummary, validateSummary } from '../src/domain/compaction.js';
import { hydrateReading } from '../src/infrastructure/cache/fileCache.js';
import { validateManifest } from '../src/infrastructure/cache/mixedCache.js';
import { createReadingsResponse } from '../src/services/readingsResponse.js';

const now = 1794531600000;
const id = (time, suffix = 'AAAAAAAAAAAA') => timeToPushPrefix(time) + suffix;
const raw = (time) => ({ deviceName: 'ESP32', location: 'Lab', timestamp: time / 1000,
  sensors: { DHT11: { ok: true, temperature: 25, humidity: 60 } } });
const marker = (time, suffix = 'AAAAAAAAAAAA') => ({ revision: id(time, suffix), from: time, to: now, updatedAt: now });

test('registry and permanently unclocked readings do not appear as measurements', () => {
  assert.equal(normalizeReading('_backfills', { ESP32: marker(now) }), null);
  assert.equal(normalizeReading(id(now), { ...raw(now), timestamp: 0, timeQuality: 'unknown' }), null);
  assert.equal(normalizeReading(id(now), raw(now)).temperature, 25);
  assert.throws(() => validateBackfill('ESP32', { ...marker(now), from: -1 }));
  assert.throws(() => validateBackfill('ESP32', { ...marker(now), revision: '../invalid' }));
});

test('fan charts include valid RPM and zero, independently of sensor readings', async () => {
  const sensor = normalizeReading(id(now), raw(now));
  const rpm = (value, time) => normalizeReading(id(time), { deviceName: 'ESP32', timestamp: time / 1000, fanRpm: value });
  const stopped = rpm(0, now + 5000);
  const spinning = rpm(1200, now + 10000);
  assert.equal(rpm(-1, now).fanRpm, null);
  assert.equal(rpm('1200', now).fanRpm, null);
  const rows = [sensor, stopped, spinning];
  const store = { range: () => rows, recent: () => [spinning], selectedHistory: () => [rows] };
  const period = { from: now, to: now + 15000, historical: false };
  const fan = await createReadingsResponse(store, { period, device: 'ESP32', kind: 'fan' });
  assert.deepEqual(fan.points.map((row) => row.fanRpm), [0, 1200]);
  assert.deepEqual(fan.stats.fanRpm, { min: 0, max: 1200, avg: 600 });
  const latestSensor = await createReadingsResponse(store, { period, device: 'ESP32' });
  assert.equal(latestSensor.count, 1);
  assert.deepEqual(latestSensor.liveLatest, sensor);
  const history = await createReadingsResponse(store, {
    period: { ...period, historical: true, dates: ['2026-11-13'] }, device: 'ESP32', kind: 'fan',
  });
  assert.deepEqual(history.points.map((row) => row.fanRpm), [0, 1200]);
});

test('RPM survives compaction and cache reload alongside pre-RPM records', async () => {
  const base = bucketOf(now);
  const sensor = { id: id(base), value: raw(base) };
  const fan = { id: id(base + 5000), value: { deviceName: 'ESP32', timestamp: (base + 5000) / 1000, fanRpm: 1240 } };
  const total = buildSummary([sensor, fan], 'ESP32', base);
  const { row, sources } = validateSummary(total.id, total.value);
  assert.equal(row.fanRpm, 1240);
  assert.equal(row.aggregation.metrics.fanRpm.count, 1);
  assert.equal(validateManifest({ summary: row, sources }).summary.fanRpm, 1240);
  const store = { range: () => [row], recent: () => [row] };
  const period = { from: base, to: base + 300000, historical: false };
  for (const kind of ['sensor', 'fan']) {
    assert.equal((await createReadingsResponse(store, { period, kind })).count, 1);
  }

  const legacy = buildSummary([sensor], 'ESP32', base);
  delete legacy.value.aggregation.metrics.fanRpm;
  assert.equal(validateSummary(legacy.id, legacy.value).row.fanRpm, null);
  const cached = normalizeReading(sensor.id, sensor.value);
  delete cached.fanRpm;
  assert.equal(hydrateReading(cached).fanRpm, null);
});

test('backfill re-reads rows behind the warm cursor and deduplicates replay markers', async (t) => {
  const rows = new Map([[id(now - 5000), raw(now - 5000)]]);
  const adapter = {
    rawPageQuery: (_ref, args) => args,
    readSnapshot: async ({ from = 0, to = Infinity, after }) => ({
      forEach(callback) {
        for (const [key, value] of [...rows].sort(([a], [b]) => a.localeCompare(b))) {
          if (key >= timeToPushPrefix(from) && key < timeToPushPrefix(to) && (!after || key > after))
            callback({ key, val: () => value });
        }
      },
    }),
  };
  const store = new SensorStore({ firebase: { databaseURL: 'https://example.invalid' }, aggregatePath: 'sensorData5m' },
    { now: () => now, adapter, summaryInventory: async () => [] });
  t.after(() => store.stop());
  store.dataRef = {}; store.aggregateRef = {}; store.connected = true;
  store.onDeviceBackfill('ESP32', marker(now - 5000)); clearTimeout(store.deviceBackfillTimer);
  await store.reconcileDeviceBackfill();
  assert.equal(store.readings.length, 1);
  const delayedTime = now - 20 * 60000;
  rows.set(id(delayedTime), raw(delayedTime));
  store.onDeviceBackfill('ESP32', marker(delayedTime)); clearTimeout(store.deviceBackfillTimer);
  await store.reconcileDeviceBackfill();
  assert.deepEqual(store.readings.map((r) => r.time), [delayedTime, now - 5000]);
  assert.equal(store.syncStatus.phase, 'complete');
  store.onDeviceBackfill('ESP32', marker(delayedTime));
  assert.equal(store.deviceBackfillFrom, null);
});

test('explicit replay invalidation removes archived days on disk, including racing old writes', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'iot-history-'));
  t.after(async () => {
    assert.ok(directory.startsWith(join(tmpdir(), 'iot-history-')));
    await rm(directory, { recursive: true, force: true });
  });
  const cachePath = join(directory, 'cache.json');
  const target = { databaseURL: 'https://example.invalid', dataPath: 'sensorData', aggregatePath: 'sensorData5m' };
  const archive = new HistoryArchive(cachePath, target, { now: () => now });
  t.after(() => archive.stop());
  const options = { from: now - 100000, to: now, device: 'ESP32' };
  let release;
  const old = archive.getOrLoad(options, () => new Promise((resolve) => { release = resolve; }));
  while (!release) await new Promise((resolve) => setImmediate(resolve));
  const invalidation = archive.invalidate();
  const row = normalizeReading(id(now - 5000), raw(now - 5000));
  const fresh = archive.getOrLoad(options, async () => [row]);
  release([]); await old; await invalidation;
  assert.deepEqual(await fresh, [row]);
  await archive.stop();
  const reboot = new HistoryArchive(cachePath, target, { now: () => now });
  t.after(() => reboot.stop());
  assert.deepEqual(await reboot.getOrLoad(options, () => { throw Error('Should load refreshed disk snapshot'); }), [row]);
});
