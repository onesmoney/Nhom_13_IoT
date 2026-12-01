import { fetchJson } from '../../lib/http.js';

export function fetchDevices(signal) {
  return fetchJson('/api/devices', signal);
}

export function fetchDeviceMetadata(signal) {
  return fetchJson('/api/device-settings/devices', signal);
}

export function fetchDeviceSettings(device, signal) {
  const query = new URLSearchParams({ device });
  return fetchJson(`/api/device-settings?${query}`, signal);
}

export async function runFanNow(device, settings) {
  const signal = AbortSignal.timeout(22000);
  const res = await fetch(`/api/device-settings/${encodeURIComponent(device)}/run-now`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(settings), signal,
  })
    .catch(() => { throw new Error('Máy chủ chưa xác nhận lệnh. Hãy kiểm tra trạng thái quạt.'); });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.error || (settings.cancel ? 'Không gửi được lệnh hủy hẹn giờ.' : 'Không gửi được lệnh chạy quạt.'));
  if (!Number.isSafeInteger(body?.issuedAt) || !Number.isSafeInteger(body?.expiresAt)) {
    throw new Error('Máy chủ chưa xác nhận lệnh. Hãy kiểm tra trạng thái quạt.');
  }
  return body;
}

export async function saveDeviceSettings(device, change) {
  const signal = AbortSignal.timeout(25000);
  let response, body;
  try {
    response = await fetch(`/api/device-settings/${encodeURIComponent(device)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(change),
      signal,
    });
    body = await response.json();
  } catch (error) {
    if (signal.aborted) {
      throw new Error('Máy chủ chưa xác nhận đã lưu. Hãy mở lại cấu hình để kiểm tra.', { cause: error });
    }
    if (!response || error.name !== 'SyntaxError') {
      throw new Error('Mất kết nối khi gửi yêu cầu lưu. Hãy kiểm tra mạng và mở lại cấu hình để xác nhận.', { cause: error });
    }
  }

  if (response.ok && !response.redirected && Array.isArray(body?.appliedDevices) && body.appliedDevices.length &&
      body.appliedDevices.every((entry) => typeof entry === 'string' && entry)) return body;

  const messages = {
    401: 'Yêu cầu lưu cần xác thực. Hãy đăng nhập lại.',
    403: 'Máy chủ từ chối quyền lưu. Hãy mở trang qua localhost hoặc cổng quản trị.',
    404: 'Không tìm thấy API lưu cấu hình. Hãy kiểm tra phiên bản máy chủ.',
    405: 'API lưu không nhận phương thức PUT. Hãy kiểm tra cấu hình proxy.',
    429: 'Máy chủ nhận quá nhiều yêu cầu. Hãy đợi rồi thử lại.',
    502: 'Máy chủ trung gian không nhận được phản hồi hợp lệ. Hãy mở lại cấu hình để kiểm tra.',
    503: 'Máy chủ lưu cấu hình đang tạm thời gián đoạn. Hãy đợi rồi thử lại.',
    504: 'Máy chủ phản hồi quá chậm. Hãy mở lại cấu hình để kiểm tra đã lưu hay chưa.',
  };
  const structured = !response.ok && typeof body?.error === 'string' && body.error.trim();
  const detail = structured && Object.values(body.fields ?? {}).find((value) => typeof value === 'string' && value.trim());
  let message = `${messages[response.status] || 'API lưu trả về phản hồi không đúng định dạng.'} (HTTP ${response.status})`;
  if (response.redirected) {
    message = 'Yêu cầu lưu bị chuyển hướng. Hãy kiểm tra phiên đăng nhập hoặc địa chỉ quản trị.';
  } else if (structured) {
    message = [structured, detail].filter(Boolean).join(' ');
  }
  const error = new Error(message);
  if (!response.redirected) error.requestId = response.headers.get('X-Request-Id');
  throw error;
}

export function fetchAvailability(key, signal) {
  return fetchJson(`/api/availability?${key}`, signal);
}

export function fetchReadings(key, signal) {
  return fetchJson(`/api/readings?${key}`, signal);
}

export function openLiveStream(statusDevice) {
  const query = statusDevice ? `?${new URLSearchParams({ deviceStatus: statusDevice })}` : '';
  return new EventSource(`/api/stream${query}`);
}
