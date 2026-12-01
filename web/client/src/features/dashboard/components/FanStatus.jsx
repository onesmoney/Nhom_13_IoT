import { useNow } from '../../../hooks/useNow.js';
import { formatDateTime, formatValue } from '../lib/format.js';

const staleAfterMs = 150000;
const phaseLabels = {
  settings: 'Chờ cấu hình', manual: 'Chỉnh tay', waiting: 'Chờ PM2.5',
  idle: 'Đang dừng', trial: 'Đang chạy thử', resting: 'Đang nghỉ',
};

function formatCountdown(seconds) {
  const minutes = String(Math.floor(seconds / 60)).padStart(2, '0');
  return `${minutes}:${String(seconds % 60).padStart(2, '0')}`;
}

function Metric({ label, value, unit }) {
  return (
    <div className="min-w-0 rounded-lg border border-line bg-page-bg px-3 py-2.5">
      <dt className="text-[13px] text-text-muted">{label}</dt>
      <dd className="text-lg font-semibold tabular-nums">
        {value == null ? '—' : typeof value === 'string' ? value : formatValue(value, 0)}
        {value != null && unit && <span className="ml-1 text-xs font-normal text-text-muted">{unit}</span>}
      </dd>
    </div>
  );
}

function NextAction({ snapshot, now }) {
  const { phase, phaseEndsAt, pm25Threshold, sampleIntervalSeconds, settingsCheckSeconds } = snapshot;
  const currentTime = Math.max(now, snapshot.updatedAt);
  const seconds = phaseEndsAt === null ? null : Math.max(0, Math.ceil((phaseEndsAt - currentTime) / 1000));
  const trial = phase === 'trial';
  const resting = phase === 'resting';
  if (trial || resting) {
    const title = trial ? 'Đánh giá lần chạy thử' : 'Lần thử tiếp theo';
    const detail = trial && sampleIntervalSeconds ? `Xét đổi PWM khi có mẫu PM2.5 mới (khoảng ${sampleIntervalSeconds} giây).` :
      resting && pm25Threshold != null ? `Quạt thử lại nếu PM2.5 còn từ ${pm25Threshold} µg/m³.` : '';
    return (
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg bg-page-bg px-3 py-2.5">
        <div>
          <p className="text-sm font-medium">{title}</p>
          {detail && <p className="text-[13px] text-text-muted">{detail}</p>}
        </div>
        {seconds > 0
          ? <span role="timer" aria-label={`Thời gian còn lại đến ${title.toLowerCase()}`} className="text-2xl font-semibold tabular-nums">{formatCountdown(seconds)}</span>
          : <span className="text-sm text-text-muted">Chờ ESP32 cập nhật</span>}
      </div>
    );
  }

  const detail = {
    settings: 'Đang chờ ESP32 nhận cấu hình.',
    manual: settingsCheckSeconds && `ESP32 kiểm tra thay đổi cấu hình mỗi ${settingsCheckSeconds} giây.`,
    waiting: 'Đang chờ mẫu PM2.5 hợp lệ để điều tốc.',
    idle: pm25Threshold != null && `Quạt bật khi PM2.5 đạt ${pm25Threshold} µg/m³.`,
  }[phase];
  return detail && <p className="text-sm text-text-muted">{detail}</p>;
}

export default function FanStatus({ deviceStatus, connected }) {
  const now = useNow(1000);
  const snapshot = deviceStatus?.snapshot?.role === 'fan' ? deviceStatus.snapshot : null;
  const error = deviceStatus?.error;
  const stale = snapshot && (!connected || Boolean(error) || now - snapshot.updatedAt > staleAfterMs);

  return (
    <section className="grid min-w-0 gap-3 rounded-xl border border-line bg-surface px-4 py-3.5" aria-label="Trạng thái quạt">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-bold">Trạng thái quạt</h2>
        {snapshot && <span className={`rounded-full border border-line px-2.5 py-1 text-[13px] ${stale ? 'text-warning' : 'text-text'}`} role="status">
          {stale ? 'Mất cập nhật' : phaseLabels[snapshot.phase] || 'Đang theo dõi'}
        </span>}
      </header>
      {error && <p className="text-sm text-danger" role="alert">{error}</p>}
      {snapshot ? (
        <>
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            <Metric label="PWM" value={snapshot.pwmReady ? snapshot.pwmPercent : 'Lỗi PWM'} unit={snapshot.pwmReady ? '%' : undefined} />
            <Metric label="Tốc độ đo được" value={snapshot.rpm} unit="RPM" />
            <Metric label="PM2.5 điều khiển" value={snapshot.pm25} unit="µg/m³" />
          </dl>
          {stale ? <p className="text-sm text-warning">Trạng thái gần nhất · {phaseLabels[snapshot.phase] || 'Đang theo dõi'}</p> :
            <NextAction snapshot={snapshot} now={now} />}
          {snapshot.rotatingAtStop && <p className="text-sm text-warning">Tach vẫn đo được vòng quay sau khi quạt nhận lệnh 0%.</p>}
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-text-muted">
            <span>ESP32 cập nhật lúc {formatDateTime(snapshot.updatedAt)}</span>
            <span>Wi‑Fi {snapshot.wifiConnected ? 'đã kết nối' : 'mất kết nối'}</span>
            <span>Firebase {snapshot.firebaseAuthenticated ? 'đã xác thực' : 'chờ xác thực'}</span>
          </div>
        </>
      ) : !error && <p className="text-sm text-text-muted" role="status">Đang chờ ESP32 gửi trạng thái quạt.</p>}
    </section>
  );
}
