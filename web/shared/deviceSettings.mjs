export const PUSH_INTERVAL_SECONDS = { min: 1, max: 3600 };
export const SETTINGS_CHECK_INTERVAL_SECONDS = { min: 5, max: 300 };
export const LIGHT_THRESHOLD_LUX = { min: 0, max: 65535 };
export const FAN_DUTY_PERCENT = { min: 0, max: 100 };
export const FAN_PM25_THRESHOLD = { min: 5, max: 250 };
export const FAN_TRIAL_MINUTES = { min: 1, max: 60 };
export const DEVICE_NAME_MAX_LENGTH = 60;
export const SENSOR_SETTINGS_FIELDS = ['pushIntervalSeconds', 'rgbColor', 'lightThresholdLux'];
export const FAN_SETTINGS_FIELDS = ['fanMode', 'fanDustSource', 'fanPm25Threshold', 'fanTrialMinutes', 'fanStartMode'];
export const FAN_RUN_NOW_TTL_MS = 15000;
export const FAN_RUN_NOW_DUTY = { min: 5, max: 100 };
export const FAN_RUN_NOW_MINUTES = { min: 1, max: 60 };
export const isRunNowDuty = (value) => Number.isInteger(value) && value >= FAN_RUN_NOW_DUTY.min && value <= FAN_RUN_NOW_DUTY.max;
export const isRunNowDuration = (value) => Number.isInteger(value) && value >= FAN_RUN_NOW_MINUTES.min && value <= FAN_RUN_NOW_MINUTES.max;

export const DEFAULT_DEVICE_SETTINGS = Object.freeze({
  pushIntervalSeconds: 5,
  settingsCheckIntervalSeconds: 30,
  rgbColor: 'rainbow',
  lightThresholdLux: 100,
  role: 'sensor',
  fanDutyPercent: 0,
  fanMode: 'manual',
  fanStartMode: 'gentle',
  fanDustSource: 'local',
  fanPm25Threshold: 35,
  fanTrialMinutes: 10,
});

export const isDeviceMac = (value) => typeof value === 'string' && /^[0-9A-F]{2}(:[0-9A-F]{2}){5}$/.test(value);
export const isRgbColor = (value) => typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value);
export const isDeviceDisplayName = (value) => typeof value === 'string' &&
  value.length <= DEVICE_NAME_MAX_LENGTH && !/[\u0000-\u001f\u007f]/.test(value);
export const isPushInterval = (value) => Number.isInteger(value) &&
  value >= PUSH_INTERVAL_SECONDS.min && value <= PUSH_INTERVAL_SECONDS.max;

export function deviceSettingsErrors(settings, { requireSensorSettings = true } = {}) {
  const {
    pushIntervalSeconds,
    settingsCheckIntervalSeconds = DEFAULT_DEVICE_SETTINGS.settingsCheckIntervalSeconds,
    rgbColor,
    lightThresholdLux,
    role = DEFAULT_DEVICE_SETTINGS.role,
    fanDutyPercent = DEFAULT_DEVICE_SETTINGS.fanDutyPercent,
    fanMode = DEFAULT_DEVICE_SETTINGS.fanMode,
    fanStartMode = DEFAULT_DEVICE_SETTINGS.fanStartMode,
    fanDustSource = DEFAULT_DEVICE_SETTINGS.fanDustSource,
    fanPm25Threshold = DEFAULT_DEVICE_SETTINGS.fanPm25Threshold,
    fanTrialMinutes = DEFAULT_DEVICE_SETTINGS.fanTrialMinutes,
    displayName,
  } = settings ?? {};
  const errors = {};
  if (displayName !== undefined && !isDeviceDisplayName(displayName)) {
    errors.displayName = `Nhập tên thiết bị tối đa ${DEVICE_NAME_MAX_LENGTH} ký tự trên một dòng.`;
  }
  if ((requireSensorSettings || pushIntervalSeconds !== undefined) && !isPushInterval(pushIntervalSeconds)) {
    errors.pushIntervalSeconds = 'Nhập số nguyên từ 1 đến 3600 giây.';
  }
  if (!Number.isInteger(settingsCheckIntervalSeconds) ||
      settingsCheckIntervalSeconds < SETTINGS_CHECK_INTERVAL_SECONDS.min ||
      settingsCheckIntervalSeconds > SETTINGS_CHECK_INTERVAL_SECONDS.max) {
    errors.settingsCheckIntervalSeconds = 'Nhập số nguyên từ 5 đến 300 giây.';
  }
  if ((requireSensorSettings || rgbColor !== undefined) && rgbColor !== 'rainbow' && !isRgbColor(rgbColor)) {
    errors.rgbColor = 'Chọn một màu RGB hợp lệ.';
  }
  if ((requireSensorSettings || lightThresholdLux !== undefined) &&
      (!Number.isInteger(lightThresholdLux) || lightThresholdLux < LIGHT_THRESHOLD_LUX.min ||
      lightThresholdLux > LIGHT_THRESHOLD_LUX.max)) {
    errors.lightThresholdLux = 'Nhập số nguyên từ 0 đến 65535 lux.';
  }
  if (role !== 'sensor' && role !== 'fan') {
    errors.role = 'Chọn vai trò đọc cảm biến hoặc điều khiển quạt.';
  }
  if (!Number.isInteger(fanDutyPercent) || fanDutyPercent < FAN_DUTY_PERCENT.min ||
      fanDutyPercent > FAN_DUTY_PERCENT.max) {
    errors.fanDutyPercent = 'Nhập số nguyên từ 0 đến 100%.';
  }
  if (fanMode !== 'manual' && fanMode !== 'dust') {
    errors.fanMode = 'Chọn chế độ chỉnh tay hoặc tự động theo PM2.5.';
  }
  if (fanStartMode !== 'gentle' && fanStartMode !== 'fast') {
    errors.fanStartMode = 'Chọn kiểu khởi động Từ từ hoặc Gấp.';
  }
  if (fanDustSource !== 'local' && !isDeviceMac(fanDustSource)) {
    errors.fanDustSource = 'Chọn nguồn đo PM2.5 hợp lệ.';
  }
  if (!Number.isInteger(fanPm25Threshold) || fanPm25Threshold < FAN_PM25_THRESHOLD.min ||
      fanPm25Threshold > FAN_PM25_THRESHOLD.max) {
    errors.fanPm25Threshold = 'Nhập số nguyên từ 5 đến 250 µg/m³.';
  }
  if (!Number.isInteger(fanTrialMinutes) || fanTrialMinutes < FAN_TRIAL_MINUTES.min || fanTrialMinutes > FAN_TRIAL_MINUTES.max) {
    errors.fanTrialMinutes = 'Nhập số nguyên từ 1 đến 60 phút.';
  }
  return errors;
}
