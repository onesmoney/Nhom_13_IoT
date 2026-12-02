import { useEffect, useRef, useState } from 'react';
import { Button } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';
import { useNow } from '../../../hooks/useNow.js';
import {
  FAN_RUN_NOW_DUTY, FAN_RUN_NOW_MINUTES, isRunNowDuty, isRunNowDuration,
} from '../../../../../shared/deviceSettings.mjs';
import { runFanNow } from '../api.js';
import { formatDateTime, formatValue } from '../lib/format.js';
import { readFanRunOptions, saveFanRunOptions } from '../preferences.mjs';

const staleAfterMs = 150000;
const doubleClickWindowMs = 500;
const defaultRunOptions = { dutyPercent: 30, durationMinutes: 10 };
const phaseLabels = {
  settings: 'Chờ cấu hình', manual: 'Chỉnh tay', waiting: 'Chờ PM2.5',
  idle: 'Đang dừng', trial: 'Đang chạy thử', resting: 'Đang nghỉ', slowing: 'Đang giảm tốc',
  timed: 'Đang chạy hẹn giờ',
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
  const slowing = phase === 'slowing';
  const waiting = phase === 'waiting';
  if (trial || resting || slowing || waiting || phase === 'timed') {
    const title = {
      slowing: 'Dự kiến tắt quạt', trial: 'Đánh giá lần chạy thử',
      resting: 'Dự kiến chạy lại', waiting: 'Dự kiến tự chạy',
      timed: 'Quay về tự động',
    }[phase];
    const detail = {
      slowing: 'Mất dữ liệu từ cảm biến bụi. Quạt giảm tốc từ từ trong lúc chờ mẫu PM2.5 mới.',
      trial: sampleIntervalSeconds && `Xét đổi PWM khi có mẫu PM2.5 mới (khoảng ${sampleIntervalSeconds} giây).`,
      resting: 'Nếu PM2.5 còn cao, quạt chạy lại. Nếu vẫn thiếu mẫu, quạt chạy dự phòng 1 phút.',
      waiting: 'Nếu chưa có mẫu PM2.5 đến giờ này, quạt tự chạy dự phòng 1 phút ở mức 30% PWM.',
      timed: 'Quạt chạy theo tốc độ và thời lượng bạn đã chọn.',
    }[phase];
    return (
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg bg-page-bg px-3 py-2.5">
        <div>
          <p className={`text-sm font-medium ${slowing ? 'text-warning' : ''}`}>
            {title}
            {!trial && phaseEndsAt !== null && (
              <> lúc <time dateTime={new Date(phaseEndsAt).toISOString()} className="tabular-nums">{formatDateTime(phaseEndsAt)}</time></>
            )}
          </p>
          {detail && <p className="text-[13px] text-text-muted">{detail}</p>}
        </div>
        {seconds > 0
          ? <span role="timer" aria-label={`Thời gian còn lại đến ${title.toLowerCase()}`} className="text-2xl font-semibold tabular-nums">{formatCountdown(seconds)}</span>
          : <span className="text-sm text-text-muted">
            {slowing ? (seconds === null ? 'Chờ ESP32 gửi giờ tắt' : 'Chờ quạt xác nhận đã dừng') :
              waiting && seconds === null ? 'Chờ ESP32 gửi lịch chạy' : 'Chờ ESP32 cập nhật'}
          </span>}
      </div>
    );
  }

  const detail = {
    settings: 'Đang chờ ESP32 nhận cấu hình.',
    manual: settingsCheckSeconds && `ESP32 kiểm tra thay đổi cấu hình mỗi ${settingsCheckSeconds} giây.`,
    idle: pm25Threshold != null && `Quạt bật khi PM2.5 đạt ${pm25Threshold} µg/m³.`,
  }[phase];
  return detail && <p className="text-sm text-text-muted">{detail}</p>;
}

function RunNowDialog({ options, canRun, sending, error, onStart, onClose }) {
  const dialog = useRef(null);
  const editing = Boolean(options.runId);
  const [duty, setDuty] = useState(String(options.dutyPercent));
  const [minutes, setMinutes] = useState(String(options.durationMinutes ?? ''));
  const validRun = isRunNowDuty(Number(duty)) &&
    (editing ? Number(duty) !== options.dutyPercent : isRunNowDuration(Number(minutes)));

  useEffect(() => {
    const popup = dialog.current;
    if (!popup.open) popup.showModal();

    function adjustWithWheel(event) {
      const input = event.target;
      if (event.ctrlKey || event.deltaY === 0 || !(input instanceof HTMLInputElement) || input.matches(':disabled')) return;
      if (input.name !== 'dutyPercent' && input.name !== 'durationMinutes') return;

      event.preventDefault();
      const isDuty = input.name === 'dutyPercent';
      const { min, max } = isDuty ? FAN_RUN_NOW_DUTY : FAN_RUN_NOW_MINUTES;
      const update = isDuty ? setDuty : setMinutes;
      const step = event.deltaY < 0 ? 1 : -1;
      update((value) => {
        const next = value === '' ? min : Math.round(Number(value)) + step;
        return String(Math.max(min, Math.min(max, next)));
      });
    }

    popup.addEventListener('wheel', adjustWithWheel, { passive: false });
    return () => popup.removeEventListener('wheel', adjustWithWheel);
  }, []);

  async function submit(event) {
    event.preventDefault();
    if (!validRun) return;
    const command = editing ? { runId: options.runId, dutyPercent: Number(duty) } :
      { dutyPercent: Number(duty), durationMinutes: Number(minutes) };
    const accepted = await onStart(command);
    if (accepted) dialog.current?.close();
  }

  return (
    <dialog ref={dialog} aria-labelledby="fan-run-title" onClose={onClose}
      onCancel={(event) => { if (sending) event.preventDefault(); }}
      className="fixed inset-0 m-auto max-h-[calc(100dvh_-_2rem)] w-[calc(100%_-_2rem)] max-w-md overflow-y-auto rounded-xl border border-line bg-surface p-0 text-text shadow-2xl backdrop:bg-black/55">
      <form onSubmit={submit} className="grid gap-4 p-4 sm:p-5">
        <h3 id="fan-run-title" className="text-lg font-semibold">{editing ? 'Chỉnh tốc độ quạt' : 'Chạy quạt hẹn giờ'}</h3>
        <fieldset disabled={!canRun || sending} className={`grid gap-3 ${editing ? '' : 'sm:grid-cols-2'}`}>
          <label className="grid gap-1.5 text-sm font-medium">
            Tốc độ quạt (PWM %)
            <Input autoFocus name="dutyPercent" type="number" className="min-h-11" required inputMode="numeric"
              min={FAN_RUN_NOW_DUTY.min} max={FAN_RUN_NOW_DUTY.max}
              value={duty} onChange={(event) => setDuty(event.target.value)} />
          </label>
          {!editing && <label className="grid gap-1.5 text-sm font-medium">
            Thời gian chạy (phút)
            <Input name="durationMinutes" type="number" className="min-h-11" required inputMode="numeric"
              min={FAN_RUN_NOW_MINUTES.min} max={FAN_RUN_NOW_MINUTES.max}
              value={minutes} onChange={(event) => setMinutes(event.target.value)} />
          </label>}
        </fieldset>
        <p className="text-sm text-text-muted">
          {editing ? 'Giữ nguyên giờ quay về chế độ tự động.' : 'Hết giờ, quạt quay về chế độ tự động.'}
        </p>
        {error && <p className="text-sm text-danger" role="alert">{error}</p>}
        {!canRun && !sending && <p className="text-sm text-warning" role="status">Quạt hiện chưa sẵn sàng để nhận lệnh.</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" className="min-h-11" disabled={sending}
            onClick={() => dialog.current.close()}>Hủy</Button>
          <Button type="submit" className="min-h-11" aria-busy={sending} disabled={!canRun || !validRun || sending}>
            {sending ? 'Đang gửi…' : editing ? 'Áp dụng' : 'Bắt đầu chạy'}
          </Button>
        </div>
      </form>
    </dialog>
  );
}

export default function FanStatus({ device, deviceStatus, connected, withDeviceSettingsAccess }) {
  const now = useNow(1000);
  const [request, setRequest] = useState(null);
  const [dialogOptions, setDialogOptions] = useState(null);
  const [lastRun, setLastRun] = useState(() => readFanRunOptions(device));
  const clickTimer = useRef(0);
  const sending = useRef(false);
  const snapshot = deviceStatus?.snapshot?.role === 'fan' ? deviceStatus.snapshot : null;
  const error = deviceStatus?.error;
  const stale = snapshot && (!connected || Boolean(error) || now - snapshot.updatedAt > staleAfterMs);
  const warning = stale || snapshot?.phase === 'slowing';
  const resting = !stale && snapshot?.phase === 'resting';
  const waiting = !stale && snapshot?.phase === 'waiting';
  const timed = !stale && snapshot?.phase === 'timed';
  const confirmed = snapshot && !stale && request?.issuedAt && snapshot.updatedAt >= request.issuedAt &&
    (request.cancel ? (!timed || snapshot.timedRunId !== request.runId) :
      timed && (request.runId ? snapshot.timedRunId === request.runId && snapshot.targetPwmPercent === request.dutyPercent : snapshot.pwmPercent > 0));
  const applied = request?.applied || confirmed;
  const awaiting = request?.sending || (request?.expiresAt > now && !applied);
  const ready = !stale && snapshot?.pwmReady && snapshot.wifiConnected && snapshot.firebaseAuthenticated;
  const canRun = ready && (waiting && snapshot.pwmPercent === 0 || resting && snapshot.phaseEndsAt > now);
  const canChangeTimedRun = ready && timed && Boolean(snapshot.timedRunId) && snapshot.phaseEndsAt > now;
  const canAdjust = canChangeTimedRun && Boolean(snapshot.targetPwmPercent);
  const canCancel = canChangeTimedRun && !request?.sending && !(request?.cancel && awaiting);

  useEffect(() => () => window.clearTimeout(clickTimer.current), [canRun, awaiting]);
  useEffect(() => {
    if (!confirmed || request.applied) return;
    setRequest((current) => current === request ? { ...current, applied: true } : current);
  }, [confirmed, request]);

  function openRunDialog() {
    setRequest(null);
    setDialogOptions(readFanRunOptions(device) ?? lastRun ?? defaultRunOptions);
  }

  function openSpeedDialog() {
    setRequest(null);
    setDialogOptions({ runId: snapshot.timedRunId, dutyPercent: snapshot.targetPwmPercent });
  }

  function handleRunClick(event) {
    window.clearTimeout(clickTimer.current);
    if (event.detail === 0) openRunDialog();
    if (event.detail === 1) clickTimer.current = window.setTimeout(openRunDialog, doubleClickWindowMs);
  }

  function handleRunDoubleClick() {
    window.clearTimeout(clickTimer.current);
    const options = readFanRunOptions(device) ?? lastRun;
    if (options) void start(options);
    else openRunDialog();
  }

  async function start(options) {
    const available = options.cancel ? canCancel :
      !awaiting && (options.runId ? canAdjust && options.runId === snapshot.timedRunId : canRun);
    if (!available || sending.current) return false;
    sending.current = true;
    setRequest({ ...options, sending: true });
    try {
      const result = await withDeviceSettingsAccess((password) => runFanNow(device, options, password));
      if (!options.runId) {
        saveFanRunOptions(device, options);
        setLastRun(options);
      }
      setRequest({ ...options, ...result });
      return true;
    } catch (error) {
      setRequest(error.code === 'DEVICE_SETTINGS_PASSWORD_CANCELLED' ? null : { error: error.message });
      return false;
    } finally {
      sending.current = false;
    }
  }

  return (
    <section className="grid min-w-0 gap-3 rounded-xl border border-line bg-surface px-4 py-3.5" aria-label="Trạng thái quạt">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-bold">Trạng thái quạt</h2>
        {snapshot && <span className={`rounded-full border border-line px-2.5 py-1 text-[13px] ${warning ? 'text-warning' : 'text-text'}`} role="status">
          {stale ? 'Mất cập nhật' : phaseLabels[snapshot.phase] || 'Đang theo dõi'}
        </span>}
      </header>
      {error && <p className="text-sm text-danger" role="alert">{error}</p>}
      {snapshot ? (
        <>
          <dl className={`grid grid-cols-2 gap-2 ${snapshot.targetPwmPercent ? 'sm:grid-cols-4' : 'sm:grid-cols-3'}`}>
            {snapshot.targetPwmPercent && <Metric label="PWM mục tiêu" value={snapshot.targetPwmPercent} unit="%" />}
            <Metric label="PWM ESP32" value={snapshot.pwmReady ? snapshot.pwmPercent : 'Lỗi PWM'} unit={snapshot.pwmReady ? '%' : undefined} />
            <Metric label="Tốc độ đo qua Tach" value={snapshot.rpm} unit="RPM" />
            <Metric label="PM2.5 điều khiển" value={snapshot.pm25} unit="µg/m³" />
          </dl>
          {stale ? <p className="text-sm text-warning">Trạng thái gần nhất · {phaseLabels[snapshot.phase] || 'Đang theo dõi'}</p> :
            <NextAction snapshot={snapshot} now={now} />}
          {(resting || waiting) && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <Button type="button" className="min-h-11 px-3" aria-haspopup="dialog"
                onClick={handleRunClick} onDoubleClick={handleRunDoubleClick} disabled={!canRun || awaiting}>
                Chạy ngay
              </Button>
              {lastRun && <p className="text-sm text-text-muted">
                Bấm đúp để chạy với {lastRun.dutyPercent}% PWM trong {lastRun.durationMinutes} phút.
              </p>}
            </div>
          )}
          {timed && (
            <div className="flex flex-wrap gap-2">
              <Button type="button" className="min-h-11 px-3" aria-haspopup="dialog"
                onClick={openSpeedDialog} disabled={!canAdjust || awaiting}>Chỉnh tốc độ</Button>
              <Button type="button" variant="destructive" className="min-h-11 px-3"
                onClick={() => void start({ runId: snapshot.timedRunId, cancel: true })} disabled={!canCancel}>
                Hủy hẹn giờ
              </Button>
            </div>
          )}
          {awaiting && <p className="text-sm text-text-muted" role="status">
            {request.sending ? (request.cancel ? 'Đang gửi lệnh hủy…' : 'Đang gửi lệnh…') :
              request.cancel ? 'Đang chờ quạt xác nhận đã hủy hẹn giờ…' : request.runId ? 'Đang chờ quạt xác nhận tốc độ mới…' :
              'Đã gửi lệnh. Đang chờ quạt bắt đầu chạy…'}
          </p>}
          {applied && request.expiresAt > now && <p className="text-sm text-success" role="status">
            {request.cancel ? 'Lượt chạy hẹn giờ đã kết thúc.' :
              request.runId ? 'Quạt đã nhận tốc độ mới.' : 'Quạt đã bắt đầu chạy hẹn giờ.'}
          </p>}
          {!dialogOptions && (request?.error || (!applied && (resting || waiting || timed) && request?.expiresAt <= now)) && (
            <p className="text-sm text-warning" role="alert">{request.error || 'Quạt chưa xác nhận lệnh. Bạn có thể thử lại.'}</p>
          )}
          {snapshot.rotatingAtStop && <p className="text-sm text-warning">Tach vẫn đo được vòng quay sau khi quạt nhận lệnh 0%.</p>}
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-text-muted">
            <span>ESP32 cập nhật lúc {formatDateTime(snapshot.updatedAt)}</span>
            <span>Wi‑Fi {snapshot.wifiConnected ? 'đã kết nối' : 'mất kết nối'}</span>
            <span>Firebase {snapshot.firebaseAuthenticated ? 'đã xác thực' : 'chờ xác thực'}</span>
          </div>
        </>
      ) : !error && <p className="text-sm text-text-muted" role="status">Đang chờ ESP32 gửi trạng thái quạt.</p>}
      {dialogOptions && <RunNowDialog options={dialogOptions}
        canRun={(dialogOptions.runId ? canAdjust && dialogOptions.runId === snapshot.timedRunId : canRun) && !awaiting}
        sending={Boolean(request?.sending)} error={request?.error} onStart={start} onClose={() => setDialogOptions(null)} />}
    </section>
  );
}
