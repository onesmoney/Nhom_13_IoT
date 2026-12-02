import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import test from 'node:test';
import { createApp } from '../src/app.js';
import { createDeviceSettingsRepository } from '../src/infrastructure/firebase/deviceSettings.js';
import { DEFAULT_DEVICE_SETTINGS, FAN_RUN_NOW_TTL_MS } from '../../shared/deviceSettings.mjs';
import { normalizeReading, toChartPoints } from '../src/domain/readings.js';
import { hydrateReading } from '../src/infrastructure/cache/fileCache.js';

const first = 'AA:BB:CC:00:00:01';
const second = 'AA:BB:CC:00:00:02';
const offline = 'AA:BB:CC:00:00:03';
const unknown = 'AA:BB:CC:00:00:04';
const config = { pushIntervalSeconds: 20, settingsCheckIntervalSeconds: 5, rgbColor: '#00a0ff', lightThresholdLux: 75 };
const fanConfig = { role: 'fan', fanDutyPercent: 65 };
const configPatch = (device, settings) => Object.fromEntries(
  Object.entries(settings).map(([field, value]) => [`${device}/config/${field}`, value]),
);

async function fixture(t, { password } = {}) {
  const records = { [offline]: { registered: true } };
  const names = {};
  const statuses = {};
  const writes = [];
  let rejectWrite = false;
  let interruptedWrite = false;
  let beforeTimedWrite;
  const repository = createDeviceSettingsRepository({
    databaseURL: 'https://test.firebaseio.com',
    getUser: () => ({ getIdToken: async () => 'id-token' }),
    bounded: (load) => load(),
    async fetchImpl(url, options) {
      assert.equal(url.searchParams.get('auth'), 'id-token');
      if (url.pathname === '/deviceSettings/displayNames.json') {
        assert.equal(options.method, undefined);
        return Response.json(names);
      }
      if (url.pathname.startsWith('/deviceStatus/')) {
        assert.equal(options.method, undefined);
        const device = decodeURIComponent(url.pathname.slice('/deviceStatus/'.length, -5));
        return Response.json(statuses[device] ?? null);
      }
      if (url.pathname.startsWith('/deviceSettings/') && url.pathname.endsWith('/config.json')) {
        assert.equal(options.method, undefined);
        const device = decodeURIComponent(url.pathname.slice('/deviceSettings/'.length, -'/config.json'.length));
        return Response.json(records[device]?.config ?? null);
      }
      if (url.pathname.endsWith('/fanRunNow.json')) {
        const device = decodeURIComponent(url.pathname.split('/')[2]);
        if (!options.method) {
          assert.equal(options.headers['X-Firebase-ETag'], 'true');
          const command = records[device]?.fanRunNow ?? null;
          return Response.json(command, { headers: { ETag: JSON.stringify(command) } });
        }
        beforeTimedWrite?.();
        beforeTimedWrite = undefined;
        if (options.headers['If-Match'] !== JSON.stringify(records[device]?.fanRunNow ?? null)) {
          return new Response(null, { status: 412 });
        }
        assert.equal(url.searchParams.get('print'), null);
        assert.ok(['PUT', 'DELETE'].includes(options.method));
        const value = options.method === 'DELETE' ? null : JSON.parse(options.body);
        writes.push({ [`${device}/fanRunNow`]: value });
        if (value === null) delete records[device].fanRunNow;
        else records[device].fanRunNow = value;
        return Response.json(value);
      }
      assert.equal(url.pathname, '/deviceSettings.json');
      if (!options.method) return Response.json({ ...records, displayNames: names });
      assert.equal(options.method, 'PATCH');
      assert.equal(url.searchParams.get('print'), 'silent');
      if (rejectWrite) return new Response('', { status: 403 });
      if (interruptedWrite) throw Object.assign(new Error('Transport interrupted'), { code: 'CONNECTION_CHANGED' });
      const updates = JSON.parse(options.body);
      writes.push(updates);
      for (const [path, value] of Object.entries(updates)) {
        if (path.startsWith('displayNames/')) {
          const device = path.split('/')[1];
          if (value === null) delete names[device];
          else names[device] = value;
          continue;
        }
        const [device, child, field] = path.split('/');
        records[device] ??= {};
        if (child === 'fanRunNow') {
          if (value === null) delete records[device].fanRunNow;
          else records[device].fanRunNow = value;
          continue;
        }
        assert.equal(child, 'config');
        assert.ok(field);
        records[device].config ??= {};
        records[device].config[field] = value;
      }
      return new Response(null, { status: 204 });
    },
  });
  const store = { devices: () => [{ device: first, location: 'Lab IoT' }, { device: second }, { device: 'Legacy' }] };
  const app = createApp({
    store, deviceSettings: repository, clientDist: null,
    config: { deviceSettingsProxyToken: 'test-proxy', deviceSettingsPassword: password },
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/api/device-settings`;
  function send(path, method, body, headers = {}) {
    return new Promise((resolve, reject) => {
      const req = request(`${url}/${path}`, {
        method, headers: { 'Content-Type': 'application/json', ...headers },
      }, (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('error', reject);
        response.on('end', () => resolve(new Response(chunks.length ? Buffer.concat(chunks) : null, {
          status: response.statusCode, headers: response.headers,
        })));
      });
      req.on('error', reject);
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  }
  return {
    records, statuses, writes,
    raceTimedWrite: (callback) => { beforeTimedWrite = callback; },
    denyWrites: () => { rejectWrite = true; },
    interruptWrites: () => { interruptedWrite = true; },
    read: async (device) => (await fetch(`${url}?device=${encodeURIComponent(device)}`)).json(),
    readNames: async () => (await fetch(`${url}/names`)).json(),
    readDevices: async () => (await fetch(`${url}/devices`)).json(),
    access: (headers) => send('access', 'POST', undefined, headers),
    runNow: (device, values = { dutyPercent: 42, durationMinutes: 7 }, headers) =>
      send(`${encodeURIComponent(device)}/run-now`, 'PUT', values, headers),
    write: (body, { device = first, headers } = {}) => send(encodeURIComponent(device), 'PUT', body, headers),
  };
}

test('the HTTPS dashboard requires the password for both settings and fan commands', async (t) => {
  const password = 'Mật khẩu #1?';
  const { access, write, runNow, writes } = await fixture(t, { password });
  const https = { Host: 'public.example', 'X-Forwarded-Proto': 'https', 'X-Real-IP': '192.0.2.8' };
  const authorized = { ...https, 'X-Device-Settings-Password': encodeURIComponent(password) };
  const change = { scope: 'current', settings: config };

  const missing = await access(https);
  assert.equal(missing.status, 401);
  assert.equal((await missing.json()).code, 'DEVICE_SETTINGS_PASSWORD_REQUIRED');
  assert.equal((await write(change, { headers: https })).status, 401);
  assert.equal((await runNow(first, undefined, https)).status, 401);
  assert.equal((await access({ ...authorized, 'X-Device-Settings-Password': 'wrong' })).status, 401);
  assert.equal((await access({ ...authorized, 'X-Forwarded-Proto': 'http' })).status, 403);
  assert.deepEqual(writes, []);

  const verified = await access(authorized);
  assert.equal(verified.status, 204);
  assert.equal(verified.headers.get('cache-control'), 'no-store');
  assert.equal((await write(change, { headers: authorized })).status, 200);
  assert.deepEqual(writes, [configPatch(first, config)]);
  assert.equal((await runNow(first, undefined, authorized)).status, 409);
  assert.equal((await access()).status, 204);
  assert.equal((await access({ Host: 'public.example', 'X-Device-Settings-Token': 'test-proxy' })).status, 204);
});

test('repeated wrong passwords trigger a per-client cooldown', async (t) => {
  const { access } = await fixture(t, { password: 'valid-test-password' });
  const headers = { Host: 'public.example', 'X-Forwarded-Proto': 'https', 'X-Real-IP': '192.0.2.8' };
  for (let index = 0; index < 8; index++) {
    assert.equal((await access({ ...headers, 'X-Device-Settings-Password': 'wrong' })).status, 401);
  }
  const rejected = await access({ ...headers, 'X-Device-Settings-Password': 'wrong' });
  assert.equal(rejected.status, 429);
  assert.ok(Number(rejected.headers.get('retry-after')) > 0);
  assert.equal((await access({
    ...headers, 'X-Real-IP': '192.0.2.9', 'X-Device-Settings-Password': 'valid-test-password',
  })).status, 204);
});

test('run now queues a short-lived command for an online fan resting or waiting for a sample', async (t) => {
  const { records, statuses, runNow, writes, write } = await fixture(t);
  records[first] = { config: { ...config, role: 'fan', fanMode: 'dust' } };
  assert.equal((await runNow('bad')).status, 400);
  assert.equal((await runNow(first)).status, 409);
  assert.equal((await runNow(first, { dutyPercent: 4, durationMinutes: 7 })).status, 400);
  assert.equal((await runNow(first, { dutyPercent: 42, durationMinutes: 61 })).status, 400);
  assert.equal((await runNow(first, {})).status, 400);
  const resting = {
    role: 'fan', phase: 'resting', updatedAt: Date.now(), remainingMs: 1000000,
    pwmReady: true, wifiConnected: true, firebaseAuthenticated: true,
  };
  statuses[first] = { ...resting, updatedAt: Date.now() - 100000 };
  assert.equal((await runNow(first)).status, 409);
  statuses[first] = { ...resting, remainingMs: 0 };
  assert.equal((await runNow(first)).status, 409);
  assert.equal(writes.length, 0);

  statuses[first] = resting;
  const response = await runNow(first);
  assert.equal(response.status, 202);
  const { issuedAt, expiresAt } = await response.json();
  assert.equal(expiresAt - issuedAt, FAN_RUN_NOW_TTL_MS);
  assert.deepEqual(writes, [{ [`${first}/fanRunNow`]: { issuedAt, dutyPercent: 42, durationMinutes: 7 } }]);

  statuses[first] = { ...resting, phase: 'waiting', pwmPercent: 54 };
  assert.equal((await runNow(first)).status, 409);
  statuses[first] = { ...resting, phase: 'waiting', pwmPercent: 0 };
  const waiting = await runNow(first, { dutyPercent: 70, durationMinutes: 15 });
  assert.equal(waiting.status, 202);
  const { issuedAt: runId } = await waiting.json();
  assert.deepEqual(writes[1], { [`${first}/fanRunNow`]: { issuedAt: runId, dutyPercent: 70, durationMinutes: 15 } });
  statuses[first] = {
    ...resting, phase: 'manual', timedRunId: runId, pwmPercent: 21, targetPwmPercent: 70, remainingMs: 420000,
  };
  assert.equal((await runNow(first, { dutyPercent: 85, runId: runId - 1 })).status, 409);
  assert.equal((await runNow(first, { dutyPercent: 85, runId, durationMinutes: 15 })).status, 400);
  const speed = await runNow(first, { dutyPercent: 85, runId });
  assert.equal(speed.status, 202);
  assert.deepEqual(writes[2], { [`${first}/fanRunNow`]: { issuedAt: (await speed.json()).issuedAt, dutyPercent: 85, runId } });
  statuses[first].remainingMs = 0;
  assert.equal((await runNow(first, { dutyPercent: 85, runId })).status, 409);
  assert.equal(writes.length, 3);
  statuses[first].remainingMs = 420000;

  const manual = { fanMode: 'manual', fanDutyPercent: 50, settingsCheckIntervalSeconds: 5 };
  assert.equal((await write({ scope: 'current', settings: manual })).status, 200);
  assert.deepEqual(writes[3], { ...configPatch(first, manual), [`${first}/fanRunNow`]: null });
  assert.equal(records[first].fanRunNow, undefined);
  assert.equal((await runNow(first, { dutyPercent: 85, runId })).status, 409);
  assert.equal(writes.length, 4);
});

test('cancel only removes the active timed run and a late speed change cannot restore it', async (t) => {
  const { records, statuses, runNow, writes, raceTimedWrite } = await fixture(t);
  const runId = Date.now() - 1000;
  const start = { issuedAt: runId, dutyPercent: 70, durationMinutes: 10 };
  records[first] = { config: { role: 'fan', fanMode: 'dust' }, fanRunNow: start };
  statuses[first] = {
    role: 'fan', phase: 'manual', updatedAt: Date.now(), remainingMs: 420000,
    timedRunId: runId, pwmReady: true, wifiConnected: true, firebaseAuthenticated: true,
  };
  assert.equal((await runNow(first, { cancel: true })).status, 400);
  assert.equal((await runNow(first, { cancel: true, runId, dutyPercent: 85 })).status, 400);
  assert.equal((await runNow(first, { cancel: true, runId: runId - 1 })).status, 409);
  assert.equal(writes.length, 0);

  raceTimedWrite(() => { records[first].fanRunNow = { issuedAt: runId + 1, runId, dutyPercent: 85 }; });
  const cancelled = await runNow(first, { cancel: true, runId });
  assert.equal(cancelled.status, 202);
  const { issuedAt, expiresAt } = await cancelled.json();
  assert.equal(expiresAt - issuedAt, FAN_RUN_NOW_TTL_MS);
  assert.deepEqual(writes, [{ [`${first}/fanRunNow`]: null }]);
  assert.equal(records[first].fanRunNow, undefined);
  assert.equal((await runNow(first, { dutyPercent: 90, runId })).status, 409);
  assert.equal((await runNow(first, { cancel: true, runId })).status, 202);
  assert.equal(writes.length, 1);

  records[first].fanRunNow = start;
  const laterStart = { ...start, issuedAt };
  raceTimedWrite(() => { records[first].fanRunNow = laterStart; });
  assert.equal((await runNow(first, { cancel: true, runId })).status, 409);
  assert.equal(records[first].fanRunNow, laterStart);
  assert.equal(writes.length, 1);
});

test('fan startup mode defaults to gentle and can be changed on one fan', async (t) => {
  const { read, write, writes, records } = await fixture(t);
  records[first] = { config: { ...config, ...fanConfig } };
  assert.equal((await read(first)).settings.fanStartMode, 'gentle');
  const patch = { settingsCheckIntervalSeconds: 5, fanStartMode: 'fast' };
  assert.equal((await write({ scope: 'current', settings: { ...patch, fanStartMode: 'invalid' } })).status, 400);
  assert.equal((await write({ scope: 'all', settings: patch })).status, 400);
  assert.equal((await write({ scope: 'current', settings: patch })).status, 200);
  assert.deepEqual(writes, [configPatch(first, patch)]);
  assert.equal((await read(first)).settings.fanStartMode, 'fast');
});

test('display names are saved with settings, stay per device and can be cleared', async (t) => {
  const { read, readNames, write, writes } = await fixture(t);
  const namePath = `displayNames/${first}`;
  assert.deepEqual(await readNames(), {});
  const rename = await write({ scope: 'current', settings: { ...config, displayName: '  Máy đo phòng Lab  ' } });
  assert.equal(rename.status, 200);
  assert.deepEqual(writes[0], { ...configPatch(first, config), [namePath]: 'Máy đo phòng Lab' });
  assert.deepEqual(await readNames(), { [first]: 'Máy đo phòng Lab' });
  assert.deepEqual((await read(first)).settings, { ...DEFAULT_DEVICE_SETTINGS, ...config });

  const bulk = await write({ scope: 'all', settings: { ...config, displayName: 'Tên chung' } });
  assert.equal(bulk.status, 400);
  const invalid = await write({ scope: 'current', settings: { ...config, displayName: 'A'.repeat(61) } });
  assert.equal(invalid.status, 400);
  assert.ok((await invalid.json()).fields.displayName);
  assert.equal(writes.length, 1);

  assert.equal((await write({ scope: 'all', settings: config })).status, 200);
  assert.deepEqual(await readNames(), { [first]: 'Máy đo phòng Lab' });
  assert.equal((await write({ scope: 'current', settings: { ...config, displayName: ' ' } })).status, 200);
  assert.equal(writes[2][namePath], null);
  assert.deepEqual(await readNames(), {});
});

test('bulk settings include registered offline devices and preserve the fan sensor settings', async (t) => {
  const { read, write, writes, records } = await fixture(t);
  const initial = await read(first);
  assert.equal(initial.device, first);
  assert.deepEqual(initial.settings, DEFAULT_DEVICE_SETTINGS);
  assert.deepEqual(initial.devices.map(({ device }) => device), [first, second, offline]);

  const current = await write({ scope: 'current', settings: { ...config, ...fanConfig, rgbColor: '#00A0FF' } });
  assert.deepEqual(await current.json(), { appliedDevices: [first] });
  assert.deepEqual((await read(first)).settings, { ...DEFAULT_DEVICE_SETTINGS, ...config, ...fanConfig });
  assert.deepEqual(writes[0], configPatch(first, { ...config, ...fanConfig }));

  const copied = { ...config, lightThresholdLux: 0, pushIntervalSeconds: 3600, settingsCheckIntervalSeconds: 300 };
  const single = await write({ scope: 'device', targetDevice: offline, settings: copied });
  assert.deepEqual(await single.json(), { appliedDevices: [offline] });
  assert.deepEqual((await read(first)).settings, { ...DEFAULT_DEVICE_SETTINGS, ...config, ...fanConfig });
  assert.deepEqual((await read(offline)).settings, { ...DEFAULT_DEVICE_SETTINGS, ...copied });
  assert.equal(records[offline].registered, true);

  const bulk = { ...config, settingsCheckIntervalSeconds: 25, lightThresholdLux: 150, rgbColor: 'rainbow' };
  const all = await write({ scope: 'all', settings: bulk });
  assert.deepEqual(await all.json(), { appliedDevices: [first, second, offline] });
  assert.deepEqual(writes[2], {
    ...configPatch(first, { settingsCheckIntervalSeconds: 25 }),
    ...configPatch(second, bulk), ...configPatch(offline, bulk),
  });
  assert.deepEqual((await read(first)).settings, { ...DEFAULT_DEVICE_SETTINGS, ...config, ...fanConfig, settingsCheckIntervalSeconds: 25 });
  assert.deepEqual((await read(second)).settings, { ...DEFAULT_DEVICE_SETTINGS, ...bulk });
});

test('fan settings save without sensor fields and identify fans without sensor history', async (t) => {
  const { read, readDevices, write, writes, records } = await fixture(t);
  records[first] = { config: { ...config } };
  const fan = { ...fanConfig, settingsCheckIntervalSeconds: 15 };

  for (const device of [first, offline]) {
    const response = await write({ scope: 'current', settings: { ...fan, displayName: 'Quạt' } }, { device });
    assert.equal(response.status, 200);
  }
  assert.deepEqual(writes[0], { ...configPatch(first, fan), [`displayNames/${first}`]: 'Quạt' });
  assert.deepEqual((await read(offline)).settings, { ...DEFAULT_DEVICE_SETTINGS, ...fan });
  assert.deepEqual(await readDevices(), [
    { device: first, role: 'fan', displayName: 'Quạt' },
    { device: second, role: 'sensor', displayName: '' },
    { device: offline, role: 'fan', displayName: 'Quạt' },
  ]);
  assert.equal((await write({ scope: 'current', settings: { ...config, role: 'sensor' } })).status, 200);
  assert.equal((await readDevices())[0].role, 'sensor');
});

test('invalid settings and unknown targets never write; Firebase denial is reported', async (t) => {
  const { write, writes, denyWrites } = await fixture(t);
  const invalid = await write({ scope: 'all', settings: {
    pushIntervalSeconds: 0, settingsCheckIntervalSeconds: 4, rgbColor: 'red', lightThresholdLux: 1.5,
  } });
  assert.equal(invalid.status, 400);
  assert.deepEqual(Object.keys((await invalid.json()).fields), [
    'pushIntervalSeconds', 'settingsCheckIntervalSeconds', 'rgbColor', 'lightThresholdLux',
  ]);
  assert.equal((await write({ scope: 'current', settings: { ...config, settingsCheckIntervalSeconds: 301 } })).status, 400);
  const invalidFan = await write({ scope: 'current', settings: { ...config, role: 'pump', fanDutyPercent: 101 } });
  assert.equal(invalidFan.status, 400);
  assert.deepEqual(Object.keys((await invalidFan.json()).fields), ['role', 'fanDutyPercent']);
  assert.equal((await write({ scope: 'all', settings: { ...config, ...fanConfig } })).status, 400);
  assert.equal((await write({ scope: 'device', targetDevice: unknown, settings: config })).status, 404);
  assert.equal((await write({ scope: 'current', settings: config }, { device: unknown })).status, 404);
  assert.equal((await write({ scope: 'current', settings: config }, { headers: { Host: 'public.example' } })).status, 403);
  denyWrites();
  const denied = await write({ scope: 'all', settings: config }, {
    headers: { Host: 'public.example', 'X-Device-Settings-Token': 'test-proxy' },
  });
  assert.equal(denied.status, 502);
  assert.match((await denied.json()).error, /Firebase từ chối ghi cấu hình/);
  assert.match(denied.headers.get('x-request-id'), /^[0-9a-f-]{36}$/);
  assert.deepEqual(writes, []);
});

test('an interrupted settings write reports that Firebase may already have saved it', async (t) => {
  const { write, interruptWrites, writes } = await fixture(t);
  interruptWrites();
  const result = await write({ scope: 'current', settings: config });
  assert.equal(result.status, 503);
  assert.match((await result.json()).error, /Firebase chưa xác nhận đã lưu/);
  assert.match(result.headers.get('x-request-id'), /^[0-9a-f-]{36}$/);
  assert.deepEqual(writes, []);
});

test('automatic fan settings use a local or sensor source and stay on the selected fan', async (t) => {
  const { read, write, writes, records } = await fixture(t);
  records[first] = { config: { ...config, ...fanConfig } };
  records[offline].config = { ...config, ...fanConfig };
  const automatic = {
    fanMode: 'dust', fanDustSource: second, fanPm25Threshold: 25, fanTrialMinutes: 12,
    settingsCheckIntervalSeconds: 15,
  };
  const save = (settings, options) => write({ scope: 'current', settings }, options);
  assert.equal((await save(automatic)).status, 200);
  assert.deepEqual(writes[0], configPatch(first, automatic));
  assert.deepEqual((await read(first)).settings, { ...DEFAULT_DEVICE_SETTINGS, ...config, ...fanConfig, ...automatic });
  for (const fanDustSource of [first, offline, unknown, 'invalid']) {
    assert.equal((await save({ ...automatic, fanDustSource })).status, 400);
  }
  assert.equal((await save({ ...automatic, fanDustSource: 'local' }, { device: second })).status, 400);
  assert.equal((await save({ ...automatic, fanTrialMinutes: 0 })).status, 400);
  assert.equal((await save({ ...automatic, fanPm25Threshold: 251 })).status, 400);
  assert.equal((await write({ scope: 'all', settings: { ...config, ...automatic } })).status, 400);
  assert.equal(writes.length, 1);

  assert.equal((await save({ ...automatic, fanDustSource: 'local' })).status, 200);
  assert.equal((await save({ settingsCheckIntervalSeconds: 15, fanMode: 'manual', fanDutyPercent: 20 })).status, 200);
  assert.equal(records[first].config.fanDutyPercent, 20);
  assert.equal(records[first].config.fanTrialMinutes, 12);
  assert.equal(records[offline].config.fanDutyPercent, fanConfig.fanDutyPercent);
});

test('legacy settings default to 30 seconds and older bulk saves preserve individual check intervals', async (t) => {
  const { read, write, writes, records } = await fixture(t);
  const { settingsCheckIntervalSeconds: _, ...legacy } = config;
  records[first] = { config: legacy };
  records[second] = { config: { ...config, settingsCheckIntervalSeconds: 45 } };
  records[offline].config = { ...config, settingsCheckIntervalSeconds: 10 };
  assert.deepEqual((await read(first)).settings, { ...DEFAULT_DEVICE_SETTINGS, ...legacy });

  const response = await write({ scope: 'all', settings: { ...legacy, rgbColor: '#ff8800' } });
  assert.deepEqual(await response.json(), { appliedDevices: [first, second, offline] });
  assert.equal(writes.length, 1);
  assert.equal(Object.keys(writes[0]).length, 9);
  for (const [device, interval] of [[first, 30], [second, 45], [offline, 10]]) {
    assert.deepEqual((await read(device)).settings, {
      ...DEFAULT_DEVICE_SETTINGS, ...legacy, rgbColor: '#ff8800', settingsCheckIntervalSeconds: interval,
    });
  }
});

test('reported intervals survive cache reload and distinguish slow reporting from a gap', () => {
  const base = 1_800_000_000;
  const samples = [0, 60, 180].map((offset, index) => hydrateReading(normalizeReading(`-0123456789ABCDEFGH${index}`, {
    timestamp: base + offset, pushIntervalSeconds: 60, sensors: { BH1750: { lux: 20, ok: true } },
  })));
  assert.equal(samples[0].pushIntervalSeconds, 60);
  assert.deepEqual(toChartPoints(samples, 400, 30000).map((sample) => sample.lux), [20, 20, null, 20]);
});
