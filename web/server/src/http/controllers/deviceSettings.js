import { randomUUID, timingSafeEqual } from 'node:crypto';
import express from 'express';
import {
  DEFAULT_DEVICE_SETTINGS, FAN_RUN_NOW_TTL_MS, FAN_SETTINGS_FIELDS, SENSOR_SETTINGS_FIELDS,
  deviceSettingsErrors, isDeviceDisplayName, isDeviceMac, isRunNowDuty, isRunNowDuration,
} from '../../../../shared/deviceSettings.mjs';
import { normalizeDeviceStatus } from '../../domain/deviceStatus.js';
import { digest, isLoopback } from '../access.js';

function requestError(status, message) {
  return Object.assign(new Error(message), { status });
}

export function registerDeviceSettingsRoutes(app, { store, deviceSettings, proxyToken }) {
  const router = express.Router();
  const expectedToken = proxyToken ? digest(proxyToken) : null;
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.method === 'PUT') res.set('X-Request-Id', randomUUID());
    next();
  });

  async function inventory() {
    const saved = await deviceSettings.readAll();
    const devices = new Map();
    for (const { device, location } of store.devices()) {
      if (isDeviceMac(device)) devices.set(device, { device, location });
    }
    for (const device of Object.keys(saved)) {
      if (isDeviceMac(device) && !devices.has(device)) devices.set(device, { device });
    }
    for (const entry of devices.values()) {
      entry.role = saved[entry.device]?.config?.role === 'fan' ? 'fan' : DEFAULT_DEVICE_SETTINGS.role;
    }
    return { saved, devices };
  }

  router.get('/names', async (_req, res) => {
    const displayNames = await deviceSettings.readNames();
    const names = Object.entries(displayNames)
      .filter(([device, name]) => isDeviceMac(device) && isDeviceDisplayName(name) && name.trim())
      .map(([device, name]) => [device, name.trim()]);
    res.json(Object.fromEntries(names));
  });

  router.get('/devices', async (_req, res) => {
    const { saved, devices } = await inventory();
    res.json([...devices.values()].map(({ device, role }) => {
      const name = saved.displayNames?.[device];
      return { device, role, displayName: isDeviceDisplayName(name) ? name.trim() : '' };
    }));
  });

  router.get('/', async (req, res) => {
    const { saved, devices } = await inventory();
    const device = devices.has(req.query.device) ? req.query.device : devices.keys().next().value;
    const config = device ? saved[device]?.config : null;
    if (config != null && Object.keys(deviceSettingsErrors(config)).length) {
      throw requestError(502, 'Cấu hình của thiết bị trên Firebase không hợp lệ.');
    }
    res.json({
      device: device ?? '',
      settings: { ...DEFAULT_DEVICE_SETTINGS, ...config },
      devices: [...devices.values()],
    });
  });

  function authorizeWrite(req, res, next) {
    const host = req.hostname?.toLowerCase().replace(/^\[|\]$/g, '');
    if (isLoopback(req.socket.remoteAddress) && (host === 'localhost' || isLoopback(host))) return next();
    const token = req.get('X-Device-Settings-Token');
    if (expectedToken && token && timingSafeEqual(expectedToken, digest(token))) return next();
    return res.status(403).json({ error: 'Hãy mở trang bằng localhost hoặc qua cổng quản trị để điều khiển thiết bị.' });
  }

  router.put('/:device/run-now', authorizeWrite, express.json({ limit: '1kb' }), async (req, res) => {
    const { device } = req.params;
    if (!isDeviceMac(device)) throw requestError(400, 'Thiết bị không hợp lệ.');
    const { dutyPercent, durationMinutes, runId, cancel } = req.body ?? {};
    const changing = runId !== undefined;
    if ((cancel !== undefined && (cancel !== true || !changing || dutyPercent !== undefined)) ||
        (changing && (!Number.isSafeInteger(runId) || runId < 1700000000000 || durationMinutes !== undefined))) {
      throw requestError(400, 'Mã lượt chạy hẹn giờ không hợp lệ.');
    }
    if (!cancel && (!isRunNowDuty(dutyPercent) || (!changing && !isRunNowDuration(durationMinutes)))) {
      throw requestError(400, 'Chọn PWM từ 5 đến 100% và thời gian chạy từ 1 đến 60 phút bằng số nguyên.');
    }

    res.locals.settingsPhase = 'read';
    const [telemetry, config] = await Promise.all([deviceSettings.readStatus(device), deviceSettings.readConfig(device)]);
    if (config.role !== 'fan' || config.fanMode !== 'dust') {
      throw requestError(409, 'Chạy hẹn giờ chỉ khả dụng khi quạt được cài chế độ Tự động theo PM2.5.');
    }
    const status = normalizeDeviceStatus(telemetry);
    const issuedAt = Date.now();
    const resting = status?.phase === 'resting' && status.phaseEndsAt > issuedAt;
    const waiting = status?.phase === 'waiting' && status.pwmPercent === 0;
    if (changing && (status?.phase !== 'timed' || status.timedRunId !== runId || status.phaseEndsAt <= issuedAt)) {
      throw requestError(409, 'Lượt chạy hẹn giờ đã kết thúc hoặc đã thay đổi.');
    }
    if (!changing && (status?.role !== 'fan' || (!resting && !waiting))) {
      throw requestError(409, 'Chỉ có thể chạy hẹn giờ khi quạt đang nghỉ hoặc đang dừng chờ PM2.5.');
    }
    if (!status.wifiConnected || !status.firebaseAuthenticated || !status.pwmReady || issuedAt - status.updatedAt > 90000) {
      throw requestError(409, 'Chưa thể gửi lệnh. Hãy kiểm tra kết nối và trạng thái PWM của quạt.');
    }
    res.locals.settingsPhase = 'write';
    if (changing) await deviceSettings.changeTimedRun(device, runId, cancel ? null : { issuedAt, dutyPercent, runId });
    else await deviceSettings.runFanNow(device, { issuedAt, dutyPercent, durationMinutes });
    res.status(202).json({ issuedAt, expiresAt: issuedAt + FAN_RUN_NOW_TTL_MS });
  });

  router.put('/:device', authorizeWrite, express.json({ limit: '2kb' }), async (req, res) => {
    const { device } = req.params;
    const { scope, targetDevice, settings } = req.body ?? {};
    const hasSensorSettings = SENSOR_SETTINGS_FIELDS.some((field) => settings?.[field] !== undefined);
    const fanSettings = Object.fromEntries(FAN_SETTINGS_FIELDS.filter((field) => settings?.[field] !== undefined)
      .map((field) => [field, settings[field]]));
    const hasFanSettings = Object.keys(fanSettings).length > 0;
    const errors = deviceSettingsErrors(settings, {
      requireSensorSettings: hasSensorSettings || settings?.settingsCheckIntervalSeconds === undefined,
    });
    if (Object.keys(errors).length) return res.status(400).json({ error: 'Kiểm tra lại thông số.', fields: errors });
    if (!isDeviceMac(device) || !['current', 'device', 'all'].includes(scope) ||
        (scope === 'device' && (!isDeviceMac(targetDevice) || targetDevice === device))) {
      throw requestError(400, 'Thiết bị hoặc phạm vi áp dụng không hợp lệ.');
    }
    if (scope !== 'current' && (settings.role !== undefined || settings.fanDutyPercent !== undefined || hasFanSettings)) {
      throw requestError(400, 'Vai trò và cấu hình quạt chỉ áp dụng cho thiết bị đang chỉnh.');
    }
    if (scope !== 'current' && settings.displayName !== undefined) {
      throw requestError(400, 'Tên chỉ áp dụng cho thiết bị đang chỉnh.');
    }

    res.locals.settingsPhase = 'read';
    const { saved, devices } = await inventory();
    if (!devices.has(device) || (scope === 'device' && !devices.has(targetDevice))) {
      throw requestError(404, 'Thiết bị chưa được ghi nhận trên hệ thống.');
    }
    if (hasFanSettings) {
      const next = { ...DEFAULT_DEVICE_SETTINGS, ...saved[device]?.config, ...settings };
      if (next.role !== 'fan') throw requestError(400, 'Chọn vai trò điều khiển quạt trước khi lưu chế độ quạt.');
      if (next.fanMode === 'dust' && next.fanDustSource !== 'local' &&
          (next.fanDustSource === device || devices.get(next.fanDustSource)?.role !== 'sensor')) {
        throw requestError(400, 'Chọn một ESP32 khác đang ở vai trò đọc cảm biến làm nguồn PM2.5.');
      }
    }
    const targets = scope === 'all' ? [...devices.keys()] : [scope === 'current' ? device : targetDevice];
    const value = {
      ...fanSettings,
      ...(settings.settingsCheckIntervalSeconds !== undefined && {
        settingsCheckIntervalSeconds: settings.settingsCheckIntervalSeconds,
      }),
      ...(settings.role !== undefined && { role: settings.role }),
      ...(settings.fanDutyPercent !== undefined && { fanDutyPercent: settings.fanDutyPercent }),
    };
    const sensorSettings = hasSensorSettings ? {
      pushIntervalSeconds: settings.pushIntervalSeconds,
      rgbColor: settings.rgbColor.toLowerCase(),
      lightThresholdLux: settings.lightThresholdLux,
    } : null;
    const updates = targets.map((target) => {
      if (sensorSettings && (scope === 'current' || devices.get(target).role !== 'fan')) {
        return [target, { ...value, ...sensorSettings }];
      }
      // A first save still needs a complete config for Firebase Rules and the ESP32.
      const previous = saved[target]?.config;
      const missing = SENSOR_SETTINGS_FIELDS.filter((field) => previous?.[field] === undefined);
      return [target, { ...value, ...Object.fromEntries(missing.map((field) => [field, DEFAULT_DEVICE_SETTINGS[field]])) }];
    });
    const rename = settings.displayName === undefined ? undefined : { device, displayName: settings.displayName.trim() };
    res.locals.settingsPhase = 'write';
    await deviceSettings.write(updates, rename);
    res.json({ appliedDevices: targets });
  });

  router.use((error, req, res, _next) => {
    if (error.type === 'entity.parse.failed' || error.type === 'entity.too.large') {
      return res.status(400).json({ error: 'Yêu cầu lưu cấu hình không hợp lệ.' });
    }
    const status = error.status || 502;
    if (req.method === 'PUT' && status >= 500) {
      console.warn('[DEVICE_SETTINGS] Luu cau hinh loi', {
        requestId: res.get('X-Request-Id'), phase: res.locals.settingsPhase, status,
        code: error.settingsCode ?? 'UNEXPECTED', firebaseStatus: error.firebaseStatus,
      });
    }
    return res.status(status).json({
      error: error.status ? error.message : 'Không thể kết nối Firebase để xử lý cấu hình.',
    });
  });

  app.use('/api/device-settings', router);
}
