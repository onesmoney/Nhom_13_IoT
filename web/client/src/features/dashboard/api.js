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

function passwordHeaders(password) {
  if (!password) return {};
  if (window.location.protocol !== 'https:') {
    throw new Error('Hãy mở trang bằng HTTPS để dùng mật khẩu quản trị.');
  }
  return { 'X-Device-Settings-Password': encodeURIComponent(password) };
}

export async function checkDeviceSettingsAccess(password) {
  const headers = passwordHeaders(password);
  const res = await fetch('/api/device-settings/access', {
    method: 'POST', headers, redirect: 'error', signal: AbortSignal.timeout(10000),
  }).catch(() => { throw new Error('Không xác thực được. Hãy kiểm tra kết nối rồi thử lại.'); });
  if (res.status === 204) return;
  const body = await res.json().catch(() => null);
  throw Object.assign(new Error(body?.error || 'Máy chủ chưa thể xác thực quyền cấu hình.'), { code: body?.code });
}

export async function runFanNow(device, settings, password) {
  const signal = AbortSignal.timeout(22000);
  const headers = { 'Content-Type': 'application/json', ...passwordHeaders(password) };
  const res = await fetch(`/api/device-settings/${encodeURIComponent(device)}/run-now`, {
    method: 'PUT', headers, body: JSON.stringify(settings), signal, redirect: password ? 'error' : 'follow',
  })
    .catch(() => { throw new Error('Máy chủ chưa xác nhận lệnh. Hãy kiểm tra trạng thái quạt.'); });
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    throw Object.assign(new Error(body?.error || (settings.cancel ? 'Không gửi được lệnh hủy hẹn giờ.' : 'Không gửi được lệnh chạy quạt.')), {
      code: body?.code,
    });
  }
  if (!Number.isSafeInteger(body?.issuedAt) || !Number.isSafeInteger(body?.expiresAt)) {
    throw new Error('Máy chủ chưa xác nhận lệnh. Hãy kiểm tra trạng thái quạt.');
  }
  return body;
}

export async function saveDeviceSettings(device, change, password) {
  const signal = AbortSignal.timeout(25000);
  const headers = { 'Content-Type': 'application/json', ...passwordHeaders(password) };
  let response, body;
  try {
    response = await fetch(`/api/device-settings/${encodeURIComponent(device)}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify(change),
      signal,
      redirect: password ? 'error' : 'follow',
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
  if (!response.redirected) {
    error.requestId = response.headers.get('X-Request-Id');
    error.code = body?.code;
  }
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
