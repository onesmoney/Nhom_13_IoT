function firebaseSettingsError(status, code, message, firebaseStatus) {
  return Object.assign(new Error(message), { status, settingsCode: code, firebaseStatus });
}

export function createDeviceSettingsRepository({ databaseURL, getUser, bounded, fetchImpl = fetch }) {
  const root = new URL('/deviceSettings.json', databaseURL);
  const names = new URL('/deviceSettings/displayNames.json', databaseURL);

  async function request(path, updates, { withEtag = false, ifMatch } = {}) {
    const user = getUser();
    if (!user) {
      throw firebaseSettingsError(503, 'FIREBASE_AUTH_PENDING', 'Firebase đang kết nối. Hãy thử lại sau.');
    }
    const timeout = AbortSignal.timeout(10000);
    const controller = new AbortController();
    const signal = AbortSignal.any([timeout, controller.signal]);
    const writing = updates !== undefined;
    let awaitingToken = true;
    try {
      return await bounded(async () => {
        const url = new URL(path);
        url.searchParams.set('auth', await user.getIdToken());
        signal.throwIfAborted();
        awaitingToken = false;
        if (writing && !ifMatch) url.searchParams.set('print', 'silent');
        const headers = {};
        if (withEtag) headers['X-Firebase-ETag'] = 'true';
        if (ifMatch) headers['If-Match'] = ifMatch;
        if (writing && updates !== null) headers['Content-Type'] = 'application/json';
        const response = await fetchImpl(url, {
          signal, redirect: 'error', cache: 'no-store', headers,
          ...(writing && {
            method: updates === null ? 'DELETE' : ifMatch ? 'PUT' : 'PATCH',
            body: updates === null ? undefined : JSON.stringify(updates),
          }),
        });
        if (ifMatch && response.status === 412) {
          await response.body?.cancel();
          throw firebaseSettingsError(409, 'FAN_COMMAND_CHANGED', 'Lệnh hẹn giờ vừa thay đổi. Hãy thử lại.');
        }
        if (response.status === 401 || response.status === 403) {
          await response.body?.cancel();
          const message = writing
            ? 'Firebase từ chối ghi cấu hình. Hãy kiểm tra quyền ghi và Firebase Rules.'
            : 'Firebase từ chối quyền đọc cấu hình thiết bị.';
          throw firebaseSettingsError(502, 'FIREBASE_PERMISSION_DENIED', message, response.status);
        }
        if (!response.ok) {
          await response.body?.cancel();
          const message = writing && response.status >= 500
            ? 'Firebase gặp lỗi khi lưu. Hãy mở lại cấu hình để kiểm tra đã lưu hay chưa.'
            : `Firebase không xử lý được yêu cầu (HTTP ${response.status}).`;
          throw firebaseSettingsError(502, 'FIREBASE_HTTP_ERROR', message, response.status);
        }
        if (writing) {
          await response.body?.cancel();
          return;
        }
        const data = await response.json();
        if (withEtag) {
          const etag = response.headers.get('etag');
          if (!etag) throw new Error('Missing Firebase ETag');
          return { data, etag };
        }
        if (data === null) return {};
        if (typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid device settings inventory');
        return data;
      }, { signal });
    } catch (error) {
      if (error.settingsCode) throw error;
      const writeMayHaveStarted = writing && !awaitingToken;
      const uncertain = 'Firebase chưa xác nhận đã lưu. Hãy mở lại cấu hình để kiểm tra.';
      if (timeout.aborted || error.code === 'READ_TIMEOUT') {
        throw firebaseSettingsError(504, 'FIREBASE_TIMEOUT', writeMayHaveStarted ? uncertain : 'Firebase phản hồi quá chậm. Hãy thử lại.');
      }
      if (error.code === 'CONNECTION_CHANGED' || error.code === 'STORE_STOPPED') {
        throw firebaseSettingsError(503, error.code, writeMayHaveStarted ? uncertain : 'Kết nối Firebase bị gián đoạn. Hãy thử lại.');
      }
      if (awaitingToken) {
        throw firebaseSettingsError(503, 'FIREBASE_AUTH_FAILED', 'Không xác thực được với Firebase. Hãy thử lại.');
      }
      throw firebaseSettingsError(502, 'FIREBASE_RESPONSE_FAILED', writeMayHaveStarted ? uncertain : 'Không đọc được phản hồi từ Firebase. Hãy thử lại.');
    } finally {
      controller.abort();
    }
  }

  async function changeTimedRun(device, runId, command) {
    const path = new URL(`/deviceSettings/${encodeURIComponent(device)}/fanRunNow.json`, databaseURL);
    for (let attempt = 0; attempt < 2; attempt++) {
      const { data, etag } = await request(path, undefined, { withEtag: true });
      if (data === null && command === null) return;
      if ((data?.runId ?? data?.issuedAt) !== runId) {
        throw firebaseSettingsError(409, 'FAN_RUN_CHANGED', 'Lượt chạy hẹn giờ đã kết thúc hoặc đã thay đổi.');
      }
      try {
        return await request(path, command, { ifMatch: etag });
      } catch (error) {
        if (error.settingsCode !== 'FAN_COMMAND_CHANGED' || command !== null || attempt > 0) throw error;
      }
    }
  }

  return {
    readAll: () => request(root),
    readNames: () => request(names),
    readConfig: (device) => request(new URL(`/deviceSettings/${encodeURIComponent(device)}/config.json`, databaseURL)),
    readStatus: (device) => request(new URL(`/deviceStatus/${encodeURIComponent(device)}.json`, databaseURL)),
    runFanNow: (device, command) => request(root, { [`${device}/fanRunNow`]: command }),
    changeTimedRun,
    write(settingsByDevice, rename) {
      // Update only submitted fields, preserving per-device values in bulk
      // saves and when older dashboards omit fields.
      const updates = settingsByDevice.flatMap(([device, settings]) => {
        const path = `${device}/config`;
        const fields = Object.entries(settings).map(([name, value]) => [`${path}/${name}`, value]);
        if (settings.fanMode === 'manual') fields.push([`${device}/fanRunNow`, null]);
        return fields;
      });
      if (rename) updates.push([`displayNames/${rename.device}`, rename.displayName || null]);
      if (updates.length) return request(root, Object.fromEntries(updates));
    },
  };
}
