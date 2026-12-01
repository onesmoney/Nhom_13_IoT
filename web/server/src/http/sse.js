import { isDeviceMac } from '../../../shared/deviceSettings.mjs';
import { normalizeDeviceStatus } from '../domain/deviceStatus.js';

export function streamHandler(store, watchDeviceStatus) {
  return (req, res) => {
    const device = req.query.deviceStatus;
    if (device !== undefined && !isDeviceMac(device)) return res.status(400).json({ error: 'Thiết bị không hợp lệ.' });
    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    res.flushHeaders();

    const send = (event, data) => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    const onReading = (reading) => send('reading', reading);
    const onStatus = (status) => send('status', status);
    let stopWatching;

    function subscribeStatus() {
      if (!device || !watchDeviceStatus || stopWatching) return;
      let failed = false;
      const unsubscribe = watchDeviceStatus(device, (value) => {
        send('device-status', { device, snapshot: normalizeDeviceStatus(value) });
      }, (error) => {
        failed = true;
        const stop = stopWatching;
        stopWatching = undefined;
        stop?.();
        const message = /permission.denied|permission denied/i.test(`${error?.code} ${error?.message}`)
          ? 'Firebase từ chối quyền đọc trạng thái quạt.' : 'Tạm thời chưa đọc được trạng thái quạt từ Firebase.';
        send('device-status', { device, error: message });
      });
      if (failed) unsubscribe?.();
      else stopWatching = unsubscribe;
    }

    send('status', store.status());
    store.on('reading', onReading);
    store.on('status', onStatus);
    subscribeStatus();
    const ping = setInterval(() => {
      res.write(': ping\n\n');
      subscribeStatus();
    }, 25 * 1000);

    res.on('close', () => {
      clearInterval(ping);
      store.off('reading', onReading);
      store.off('status', onStatus);
      stopWatching?.();
    });
  };
}
