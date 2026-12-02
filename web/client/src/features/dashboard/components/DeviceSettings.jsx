import { useEffect, useRef, useState } from 'react';
import { CircleAlert, X } from 'lucide-react';
import { Button } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';
import {
  DEFAULT_DEVICE_SETTINGS, DEVICE_NAME_MAX_LENGTH, deviceSettingsErrors, isDeviceMac, isRgbColor,
  FAN_DUTY_PERCENT, FAN_PM25_THRESHOLD, FAN_TRIAL_MINUTES, LIGHT_THRESHOLD_LUX, PUSH_INTERVAL_SECONDS,
  SETTINGS_CHECK_INTERVAL_SECONDS,
} from '../../../../../shared/deviceSettings.mjs';
import { fetchDeviceSettings, saveDeviceSettings } from '../api.js';

const selectClass = 'h-11 w-full rounded-lg border border-input bg-background px-2.5 text-base text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus md:text-sm';
const inputClass = 'h-11 text-foreground motion-reduce:transition-none';
const fieldClass = 'flex min-w-0 flex-col gap-1.5 text-sm font-medium';
const muted = 'text-sm text-muted-foreground';
const errorClass = 'text-sm text-error-text';

function DeviceOption({ device, displayName }) {
  return <option value={device}>{displayName ? `${displayName} · ${device}` : device}</option>;
}

function NumberField({ label, name, limits, value, onChange, onBlur, error, hint }) {
  const labelId = `settings-${name}-label`;
  const detailId = `settings-${name}-detail`;
  return (
    <label className={fieldClass}>
      <span id={labelId}>{label}</span>
      <Input name={name} type="number" inputMode="numeric" className={inputClass} required
        min={limits.min} max={limits.max} value={value} onChange={(event) => onChange(event.target.value)}
        onBlur={onBlur} aria-labelledby={labelId} aria-invalid={Boolean(error)}
        aria-describedby={error || hint ? detailId : undefined} />
      {(error || hint) && <span className={error ? errorClass : muted} id={detailId}>{error || hint}</span>}
    </label>
  );
}

const numberValue = (value) => value === '' ? NaN : Number(value);

function SaveErrorNotice({ feedback, onDismiss }) {
  return (
    <div className="fixed top-4 right-4 z-30 flex w-[calc(100%_-_2rem)] max-w-sm gap-3 rounded-xl border border-error-line bg-error-bg p-3 text-error-text shadow-lg dark:border-[#9f4b5e] dark:bg-[#3f202c] dark:text-[#fecaca]">
      <CircleAlert size={20} className="mt-0.5 shrink-0" aria-hidden="true" />
      <div role="alert" className="min-w-0 flex-1 wrap-anywhere text-sm">
        <p className="font-semibold">Không lưu được cấu hình</p>
        <p className="mt-1">{feedback.message}</p>
        {feedback.requestId && <p className="mt-1 text-xs">Mã yêu cầu {feedback.requestId}</p>}
      </div>
      <Button type="button" variant="ghost" size="icon" className="size-10 shrink-0 text-inherit"
        aria-label="Đóng thông báo lỗi" onClick={onDismiss}>
        <X aria-hidden="true" />
      </Button>
    </div>
  );
}

function SettingsForm({ data, deviceNames, onDeviceSettingsSaved, withDeviceSettingsAccess, saving, setSaving }) {
  const { device, devices, settings } = data;
  const [nameDraft, setNameDraft] = useState(null);
  const [savedRole, setSavedRole] = useState(settings.role ?? DEFAULT_DEVICE_SETTINGS.role);
  const [role, setRole] = useState(savedRole);
  const [fanDuty, setFanDuty] = useState(String(settings.role === 'fan' ? settings.fanDutyPercent : 0));
  const [fanMode, setFanMode] = useState(settings.fanMode ?? DEFAULT_DEVICE_SETTINGS.fanMode);
  const [savedFanStartMode, setSavedFanStartMode] = useState(settings.fanStartMode ?? DEFAULT_DEVICE_SETTINGS.fanStartMode);
  const [fanStartMode, setFanStartMode] = useState(savedFanStartMode);
  const [dustSource, setDustSource] = useState(settings.fanDustSource ?? DEFAULT_DEVICE_SETTINGS.fanDustSource);
  const [pm25Threshold, setPm25Threshold] = useState(String(settings.fanPm25Threshold ?? DEFAULT_DEVICE_SETTINGS.fanPm25Threshold));
  const [trialMinutes, setTrialMinutes] = useState(String(settings.fanTrialMinutes ?? DEFAULT_DEVICE_SETTINGS.fanTrialMinutes));
  const [interval, setPushInterval] = useState(String(settings.pushIntervalSeconds));
  const [checkInterval, setCheckInterval] = useState(String(
    settings.settingsCheckIntervalSeconds ?? DEFAULT_DEVICE_SETTINGS.settingsCheckIntervalSeconds,
  ));
  const [threshold, setThreshold] = useState(String(settings.lightThresholdLux));
  const [rainbow, setRainbow] = useState(settings.rgbColor === 'rainbow');
  const [color, setColor] = useState(isRgbColor(settings.rgbColor) ? settings.rgbColor : '#ffffff');
  const [scope, setScope] = useState('current');
  const [targetDevice, setTargetDevice] = useState('');
  const [touched, setTouched] = useState({});
  const [feedback, setFeedback] = useState(null);
  const otherDevices = devices.filter((entry) => entry.device !== device);
  const editingCurrent = scope === 'current';
  const showFanSettings = editingCurrent && role === 'fan';
  const showDustSettings = showFanSettings && fanMode === 'dust';
  const dustDevices = otherDevices.filter((entry) => entry.role === 'sensor');
  const missingDustSource = dustSource !== 'local' && !dustDevices.some((entry) => entry.device === dustSource);
  const targetRole = otherDevices.find((entry) => entry.device === targetDevice)?.role;
  const showSensorSettings = (editingCurrent ? role : savedRole) !== 'fan' &&
    (scope !== 'device' || targetRole !== 'fan');
  const displayName = nameDraft ?? deviceNames.get(device) ?? '';
  const values = {
    settingsCheckIntervalSeconds: numberValue(checkInterval),
    ...(showSensorSettings && {
      pushIntervalSeconds: numberValue(interval),
      rgbColor: rainbow ? 'rainbow' : color,
      lightThresholdLux: numberValue(threshold),
    }),
    ...(editingCurrent && { role }),
    ...(editingCurrent && !showDustSettings && { fanDutyPercent: showFanSettings ? numberValue(fanDuty) : 0 }),
    ...(showFanSettings && { fanMode }),
    ...(showFanSettings && fanStartMode !== savedFanStartMode && { fanStartMode }),
    ...(showDustSettings && {
      fanDustSource: dustSource,
      fanPm25Threshold: numberValue(pm25Threshold),
      fanTrialMinutes: numberValue(trialMinutes),
    }),
    ...(editingCurrent && nameDraft !== null && { displayName }),
  };
  const errors = deviceSettingsErrors(values, { requireSensorSettings: showSensorSettings });
  if (showDustSettings && missingDustSource) errors.fanDustSource = 'Chọn một nguồn PM2.5 đang sẵn sàng.';

  function markTouched(field) {
    setTouched((previous) => ({ ...previous, [field]: true }));
  }

  async function submit(event) {
    event.preventDefault();
    setFeedback(null);
    const [firstError] = Object.keys(errors);
    if (firstError) {
      setTouched(Object.fromEntries(Object.keys(errors).map((field) => [field, true])));
      event.currentTarget.elements.namedItem(firstError)?.focus();
      setFeedback({ error: true, message: errors[firstError] });
      return;
    }
    setSaving(true);
    try {
      const { appliedDevices } = await withDeviceSettingsAccess((password) =>
        saveDeviceSettings(device, { scope, targetDevice, settings: values }, password));
      const savedName = values.displayName?.trim();
      if (editingCurrent) {
        setSavedRole(role);
        if (showFanSettings) {
          setSavedFanStartMode(fanStartMode);
        }
        onDeviceSettingsSaved(device, { role, ...(savedName !== undefined && { displayName: savedName }) });
        setNameDraft(null);
      }
      const [destinationId] = appliedDevices;
      const destinationName = savedName ?? deviceNames.get(destinationId);
      const destination = appliedDevices.length === 1 ? (destinationName || destinationId) : `${appliedDevices.length} thiết bị`;
      setFeedback({ message: `Đã lưu cấu hình cho ${destination}. ESP32 sẽ cập nhật khi kết nối Firebase.` });
    } catch (error) {
      if (error.code !== 'DEVICE_SETTINGS_PASSWORD_CANCELLED') {
        setFeedback({ error: true, message: error.message, requestId: error.requestId });
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={submit} noValidate>
      <fieldset disabled={saving} className="flex flex-col gap-4">
        <div className="grid gap-3 border-b border-border pb-4 sm:grid-cols-2 sm:gap-4">
          <label className={fieldClass}>
            <span>Tên thiết bị</span>
            <Input name="displayName" className={inputClass} value={displayName}
              maxLength={DEVICE_NAME_MAX_LENGTH} disabled={!editingCurrent}
              aria-invalid={Boolean(touched.displayName && errors.displayName)} aria-describedby="settings-display-name-detail"
              onBlur={() => markTouched('displayName')}
              onChange={(event) => { setNameDraft(event.target.value); setFeedback(null); }} />
            <span id="settings-display-name-detail" className={touched.displayName && errors.displayName ? errorClass : muted}>
              {(touched.displayName && errors.displayName) || (editingCurrent
                ? 'Để trống để hiển thị địa chỉ MAC.'
                : 'Tên lưu riêng cho thiết bị đang chỉnh.')}
            </span>
          </label>
          <label className={fieldClass}>
            <span>Vai trò của ESP32</span>
            <select className={selectClass} name="role" value={role} disabled={!editingCurrent}
              aria-describedby={!editingCurrent ? 'settings-role-hint' : undefined}
              onChange={(event) => { setRole(event.target.value); setFeedback(null); }}>
              <option value="sensor">Đọc cảm biến</option>
              <option value="fan">Điều khiển quạt</option>
            </select>
            {!editingCurrent && <span className={muted} id="settings-role-hint">Vai trò và cấu hình quạt lưu riêng cho từng thiết bị.</span>}
          </label>
          {showFanSettings && (
            <label className={fieldClass}>
              <span id="settings-fan-mode-label">Chế độ tốc độ quạt</span>
              <select className={selectClass} name="fanMode" value={fanMode} aria-labelledby="settings-fan-mode-label"
                aria-describedby={fanMode === 'manual' ? 'settings-fan-mode-hint' : undefined}
                onChange={(event) => { setFanMode(event.target.value); setFeedback(null); }}>
                <option value="manual">Chỉnh tay</option>
                <option value="dust">Tự động theo PM2.5</option>
              </select>
              {fanMode === 'manual' && <span id="settings-fan-mode-hint" className={muted}>
                Khi ESP32 nhận cấu hình, chế độ Chỉnh tay sẽ kết thúc lượt Chạy ngay đang chạy.
              </span>}
            </label>
          )}
          {showFanSettings && !showDustSettings && (
            <NumberField label="Mức PWM quạt (%)" name="fanDutyPercent" limits={FAN_DUTY_PERCENT}
              value={fanDuty} onChange={(value) => { setFanDuty(value); setFeedback(null); }}
              onBlur={() => markTouched('fanDutyPercent')}
              error={touched.fanDutyPercent && errors.fanDutyPercent}
              hint="0% để tắt. P14 Pro dừng ở mức dưới 5%." />
          )}
          {showFanSettings && (
            <label className={fieldClass}>
              <span>Kiểu khởi động quạt</span>
              <select className={selectClass} name="fanStartMode" value={fanStartMode}
                aria-describedby="settings-fan-start-hint"
                onChange={(event) => { setFanStartMode(event.target.value); setFeedback(null); }}>
                <option value="gentle">Từ từ</option>
                <option value="fast">Gấp</option>
              </select>
              <span className={muted} id="settings-fan-start-hint">
                {fanStartMode === 'gentle' ? 'Tăng dần từ tối đa 20% PWM lên mức cần chạy trong khoảng 8 giây.' :
                  'Chuyển ngay đến mức PWM cần chạy khi quạt bắt đầu quay.'}
              </span>
            </label>
          )}
          {showDustSettings && (
            <>
              <label className={fieldClass}>
                <span id="settings-dust-source-label">Nguồn đo PM2.5</span>
                <select className={selectClass} name="fanDustSource" value={dustSource}
                  aria-labelledby="settings-dust-source-label" aria-describedby="settings-dust-source-hint"
                  aria-invalid={missingDustSource}
                  onChange={(event) => { setDustSource(event.target.value); setFeedback(null); }}>
                  <option value="local">PMS7003 gắn trên bo quạt</option>
                  {missingDustSource && <option value={dustSource} disabled>{dustSource} · Nguồn không sẵn sàng</option>}
                  {dustDevices.map(({ device }) => <DeviceOption key={device} device={device} displayName={deviceNames.get(device)} />)}
                </select>
                <span id="settings-dust-source-hint" className={missingDustSource ? errorClass : muted}>
                  {errors.fanDustSource || 'Chọn cảm biến đặt trong cùng phòng.'}
                </span>
              </label>
              <NumberField label="Ngưỡng bật quạt (µg/m³)" name="fanPm25Threshold" limits={FAN_PM25_THRESHOLD}
                value={pm25Threshold} onChange={setPm25Threshold} onBlur={() => markTouched('fanPm25Threshold')}
                error={touched.fanPm25Threshold && errors.fanPm25Threshold}
                hint="Tốc độ tăng theo nồng độ PM2.5." />
              <NumberField label="Thời gian chạy thử (phút)" name="fanTrialMinutes" limits={FAN_TRIAL_MINUTES}
                value={trialMinutes} onChange={setTrialMinutes} onBlur={() => markTouched('fanTrialMinutes')}
                error={touched.fanTrialMinutes && errors.fanTrialMinutes}
                hint="Nếu bụi giảm quá ít, quạt nghỉ 30 phút. Quạt thử lại nếu PM2.5 còn cao." />
            </>
          )}
        </div>
        <div className="grid gap-3 sm:grid-cols-2 sm:gap-4">
          {showSensorSettings && (
            <NumberField label="Chu kỳ gửi dữ liệu (giây)" name="pushIntervalSeconds" limits={PUSH_INTERVAL_SECONDS}
              value={interval} onChange={setPushInterval} onBlur={() => markTouched('pushIntervalSeconds')}
              error={touched.pushIntervalSeconds && errors.pushIntervalSeconds} />
          )}
          <NumberField label="Chu kỳ kiểm tra cấu hình (giây)" name="settingsCheckIntervalSeconds" limits={SETTINGS_CHECK_INTERVAL_SECONDS}
            value={checkInterval} onChange={setCheckInterval} onBlur={() => markTouched('settingsCheckIntervalSeconds')}
            error={touched.settingsCheckIntervalSeconds && errors.settingsCheckIntervalSeconds}
            hint="Thiết bị nhận thay đổi ở lần kiểm tra tiếp theo." />
          {showSensorSettings && (
            <>
              <NumberField label="Ngưỡng bật đèn (lux)" name="lightThresholdLux" limits={LIGHT_THRESHOLD_LUX}
                value={threshold} onChange={setThreshold} onBlur={() => markTouched('lightThresholdLux')}
                error={touched.lightThresholdLux && errors.lightThresholdLux}
                hint="Đèn bật khi ánh sáng thấp hơn ngưỡng." />
              <div className="flex min-w-0 flex-col gap-1.5 text-sm">
                <label htmlFor="settings-rgb-color" className="font-medium">Màu đèn RGB</label>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
                  <div className="flex items-center gap-2">
                    <Input id="settings-rgb-color" type="color" className="h-11 w-16 cursor-pointer p-1 motion-reduce:transition-none"
                      value={color} disabled={rainbow}
                      onChange={(event) => setColor(event.target.value)} />
                    {!rainbow && <span className={muted}>{color.toUpperCase()}</span>}
                  </div>
                  <label className="flex min-h-11 w-fit cursor-pointer items-center gap-2">
                    <input type="checkbox" checked={rainbow} onChange={(event) => setRainbow(event.target.checked)}
                      className="size-4 accent-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus" />
                    Tự chuyển màu
                  </label>
                </div>
              </div>
            </>
          )}
        </div>

        <div className="grid items-end gap-3 border-t border-border pt-4 sm:grid-cols-2 sm:gap-4">
          <label className={fieldClass}>
            <span id="settings-scope-label">Áp dụng cho</span>
            <select aria-labelledby="settings-scope-label" className={selectClass} value={scope}
              onChange={(event) => { setScope(event.target.value); setFeedback(null); }}>
              <option value="current">Thiết bị đang chỉnh</option>
              <option value="device" disabled={!otherDevices.length}>Một thiết bị khác</option>
              <option value="all">Tất cả thiết bị</option>
            </select>
          </label>
          {scope === 'device' && (
            <label className={fieldClass}>
              <span id="settings-target-label">Thiết bị đích</span>
              <select aria-labelledby="settings-target-label" className={selectClass} value={targetDevice}
                onChange={(event) => { setTargetDevice(event.target.value); setFeedback(null); }}>
                <option value="" disabled>Chọn thiết bị</option>
                {otherDevices.map(({ device }) => <DeviceOption key={device} device={device} displayName={deviceNames.get(device)} />)}
              </select>
            </label>
          )}
          <Button type="submit" className="h-11 w-full px-4 motion-reduce:transition-none sm:col-start-2 sm:w-fit sm:justify-self-end"
            disabled={saving || (scope === 'device' && !targetDevice)}>
            {saving ? 'Đang lưu…' : scope === 'all' ? 'Lưu cho tất cả' : 'Lưu cấu hình'}
          </Button>
        </div>
        {scope === 'all' && (
          <p className={muted}>
            Áp dụng chu kỳ kiểm tra cấu hình cho tất cả thiết bị đã đăng ký.
            {showSensorSettings && ' Chu kỳ gửi dữ liệu và cài đặt đèn chỉ áp dụng cho thiết bị đọc cảm biến.'}
          </p>
        )}
      </fieldset>
      {feedback?.error && <SaveErrorNotice feedback={feedback} onDismiss={() => setFeedback(null)} />}
      {feedback && !feedback.error && <p className={`mt-3 ${muted}`} role="status">{feedback.message}</p>}
    </form>
  );
}

export default function DeviceSettings({ defaultDevice, deviceNames, onDeviceSettingsSaved, withDeviceSettingsAccess, onClose }) {
  const dialog = useRef(null);
  const [saving, setSaving] = useState(false);
  const [target, setTarget] = useState(isDeviceMac(defaultDevice) ? defaultDevice : '');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    if (!dialog.current.open) dialog.current.showModal();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetchDeviceSettings(target, controller.signal).then((result) => {
      if (!controller.signal.aborted) setData(result);
    }).catch((failure) => {
      if (!controller.signal.aborted) setError(failure.message);
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [target, retry]);

  function loadDevice(device) {
    setLoading(true);
    setError('');
    setTarget(device);
    setRetry((previous) => previous + 1);
  }

  return (
    <dialog id="device-settings" ref={dialog} aria-labelledby="settings-title" onClose={onClose}
      onCancel={(event) => { if (saving) event.preventDefault(); }}
      className="fixed inset-0 m-auto max-h-[calc(100dvh_-_2rem)] w-[calc(100%_-_2rem)] max-w-2xl overflow-y-auto overscroll-contain scroll-pt-16 rounded-xl border border-border bg-card p-0 text-card-foreground shadow-2xl backdrop:bg-black/55">
      <header className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-border bg-card px-4 py-2 sm:px-6">
        <h2 id="settings-title" className="text-lg font-semibold">Cấu hình thiết bị</h2>
        <Button type="button" variant="ghost" size="icon" className="size-11" aria-label="Đóng cấu hình"
          disabled={saving} onClick={() => dialog.current.close()}>
          <X aria-hidden="true" />
        </Button>
      </header>
      <div className="flex flex-col gap-4 p-4 sm:px-6 sm:py-5">
        {data?.devices.length > 0 && (
          <label className={`${fieldClass} w-full sm:max-w-sm`}>
            <span id="settings-source-label">Thiết bị đang chỉnh</span>
            <select aria-labelledby="settings-source-label" className={selectClass}
              value={target && data.devices.some((entry) => entry.device === target) ? target : data.device}
              disabled={saving} onChange={(event) => loadDevice(event.target.value)}>
              {data.devices.map(({ device }) => <DeviceOption key={device} device={device} displayName={deviceNames.get(device)} />)}
            </select>
          </label>
        )}
        {loading && <p className={muted} role="status">Đang tải cấu hình…</p>}
        {error && (
          <div className="flex flex-wrap items-center gap-3">
            <p className={errorClass} role="alert">{error}</p>
            <Button type="button" variant="outline" onClick={() => loadDevice(target)}>Thử lại</Button>
          </div>
        )}
        {!loading && !error && data && (data.device
          ? <SettingsForm key={data.device} data={data} deviceNames={deviceNames}
            onDeviceSettingsSaved={onDeviceSettingsSaved} withDeviceSettingsAccess={withDeviceSettingsAccess}
            saving={saving} setSaving={setSaving} />
          : <p className={muted}>Chưa có thiết bị ESP32 được ghi nhận.</p>)}
      </div>
    </dialog>
  );
}
