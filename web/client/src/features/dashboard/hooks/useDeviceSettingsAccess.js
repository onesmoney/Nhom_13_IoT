import { useRef, useState } from 'react';
import { checkDeviceSettingsAccess } from '../api.js';

const passwordKey = 'nhom13.deviceSettingsPassword';

function readPassword() {
  try { return window.localStorage.getItem(passwordKey) ?? ''; } catch { return ''; }
}

export function useDeviceSettingsAccess() {
  const password = useRef(undefined);
  const pending = useRef(null);
  const [passwordPrompt, setPasswordPrompt] = useState(false);

  function finishPrompt(value) {
    const request = pending.current;
    pending.current = null;
    setPasswordPrompt(false);
    request?.resolve(value);
  }

  async function confirmPassword(value) {
    await checkDeviceSettingsAccess(value);
    password.current = value;
    try { window.localStorage.setItem(passwordKey, value); } catch { /* Keep it in memory for this page. */ }
    finishPrompt(value);
  }

  async function withDeviceSettingsAccess(action) {
    password.current ??= readPassword();
    const saved = password.current;
    try {
      return await action(saved);
    } catch (error) {
      if (error.code !== 'DEVICE_SETTINGS_PASSWORD_REQUIRED') throw error;
      if (password.current !== saved) return action(password.current);
    }

    password.current = '';
    try {
      if (readPassword() === saved) window.localStorage.removeItem(passwordKey);
    } catch { /* Storage may be disabled. */ }
    if (!pending.current) {
      let finish;
      const promise = new Promise((resolve) => { finish = resolve; });
      pending.current = { promise, resolve: finish };
      setPasswordPrompt(true);
    }
    const entered = await pending.current.promise;
    if (entered === null) throw Object.assign(new Error('Đã hủy nhập mật khẩu.'), { code: 'DEVICE_SETTINGS_PASSWORD_CANCELLED' });
    return action(entered);
  }

  return { withDeviceSettingsAccess, passwordPrompt, confirmPassword, dismissPassword: () => finishPrompt(null) };
}
