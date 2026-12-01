const phases = new Set(['sensor', 'settings', 'manual', 'waiting', 'idle', 'trial', 'resting']);
const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max ? value : null;

export function normalizeDeviceStatus(raw) {
  if (!raw || !['sensor', 'fan'].includes(raw.role) || !phases.has(raw.phase)) return null;
  const updatedAt = integer(raw.updatedAt, 1700000000000, 8.64e15 - 3600000);
  if (updatedAt === null) return null;
  const { role } = raw;
  const pwmPercent = integer(raw.pwmPercent, 0, 100);
  // A waiting fan with positive PWM is slowing down, including older firmware without a timer.
  const slowing = role === 'fan' && raw.phase === 'waiting' && raw.pwmReady === true && pwmPercent > 0;
  const timed = role === 'fan' && raw.phase === 'manual' && integer(raw.remainingMs, 0, 3600000) !== null;
  const phase = timed ? 'timed' : slowing ? 'slowing' : raw.phase;
  const remainingMs = raw.phase === 'waiting' || raw.phase === 'trial' || raw.phase === 'resting' || timed
    ? integer(raw.remainingMs, 0, timed || phase === 'trial' ? 3600000 : 1800000) : null;
  const timedEndsAt = timed ? integer(raw.timedEndsAt, updatedAt - 90000, updatedAt + 3610000) : null;
  return {
    role, phase, updatedAt,
    wifiConnected: raw.wifiConnected === true,
    firebaseAuthenticated: raw.firebaseAuthenticated === true,
    pwmReady: raw.pwmReady === true,
    rotatingAtStop: raw.rotatingAtStop === true,
    pwmPercent,
    timedRunId: timed ? integer(raw.timedRunId, 1700000000000, Number.MAX_SAFE_INTEGER) : null,
    targetPwmPercent: timed ? integer(raw.targetPwmPercent, 5, 100) : null,
    rpm: integer(raw.rpm, 0, 100000),
    pm25: integer(raw.pm25, 0, 65535),
    pm25Threshold: integer(raw.pm25Threshold, 5, 250),
    settingsCheckSeconds: integer(raw.settingsCheckSeconds, 5, 300),
    sampleIntervalSeconds: integer(raw.sampleIntervalSeconds, 1, 3600),
    phaseEndsAt: timedEndsAt ?? (remainingMs === null ? null : updatedAt + remainingMs),
  };
}
