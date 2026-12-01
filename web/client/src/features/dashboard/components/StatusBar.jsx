import { formatAgo, formatDateTime } from '../lib/format.js';
import { useNow } from '../../../hooks/useNow.js';

const MIN_DEVICE_TIMEOUT_MS = 30 * 1000;
export const statusPill = 'inline-flex min-h-9 items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-[5px] text-[13px] leading-5';
const states = { ok: 'text-success', warn: 'text-warning', err: 'text-danger' };
const dot = 'size-2 shrink-0 rounded-full bg-current';

export function DeviceState({ latest, stale = false }) {
  const now = useNow(1000);
  if (!latest) return null;
  // Allow a missed sample at long intervals and leave room for network delay.
  const timeout = Math.max(MIN_DEVICE_TIMEOUT_MS, (latest.pushIntervalSeconds ?? 0) * 2000 + 5000);
  const online = !stale && now - latest.time < timeout;
  return (
    <span className={`${statusPill} ${online ? states.ok : states.warn}`} title={`Cập nhật lần cuối: ${formatDateTime(latest.time)}`}>
      <span className={`${dot} ${online ? 'motion-safe:animate-pulse' : ''}`} />
      {stale ? 'Chưa xác nhận' : online ? 'Đang gửi' : 'Offline'} · {formatAgo(latest.time)}
    </span>
  );
}

export function ConnectionState({ connected, status }) {
  let cls = 'warn';
  let text = 'Mất kết nối server';
  if (connected && status) {
    if (status.firebase === 'online') {
      cls = 'ok';
      text = 'Firebase realtime';
    } else if (status.firebase === 'connecting') {
      text = 'Đang kết nối Firebase…';
    } else if (status.firebase === 'offline') {
      text = 'Firebase mất kết nối, đang thử lại…';
    } else {
      cls = 'err';
      text = 'Lỗi Firebase';
    }
  }
  return (
    <span className={`${statusPill} ${states[cls]}`}>
      <span className={`${dot} ${cls === 'ok' ? 'motion-safe:animate-pulse' : ''}`} />
      {text}
    </span>
  );
}
