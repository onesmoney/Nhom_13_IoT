const phases = new Set(['sensor', 'settings', 'manual', 'waiting', 'idle', 'trial', 'resting']);
const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max ? value : null;

export function normalizeDeviceStatus(raw) {
  if (!raw || !['sensor', 'fan'].includes(raw.role) || !phases.has(raw.phase)) return null;
  const updatedAt = integer(raw.updatedAt, 1700000000000, 8.64e15 - 3600000);
  if (updatedAt === null) return null;
  const { role, phase } = raw;
  const remainingMs = phase === 'trial' || phase === 'resting'
    ? integer(raw.remainingMs, 0, phase === 'trial' ? 3600000 : 1800000) : null;
  return {
    role, phase, updatedAt,
    wifiConnected: raw.wifiConnected === true,
    firebaseAuthenticated: raw.firebaseAuthenticated === true,
    pwmReady: raw.pwmReady === true,
    rotatingAtStop: raw.rotatingAtStop === true,
    pwmPercent: integer(raw.pwmPercent, 0, 100),
    rpm: integer(raw.rpm, 0, 100000),
    pm25: integer(raw.pm25, 0, 65535),
    pm25Threshold: integer(raw.pm25Threshold, 5, 250),
    settingsCheckSeconds: integer(raw.settingsCheckSeconds, 5, 300),
    sampleIntervalSeconds: integer(raw.sampleIntervalSeconds, 1, 3600),
    phaseEndsAt: remainingMs === null ? null : updatedAt + remainingMs,
  };
}
