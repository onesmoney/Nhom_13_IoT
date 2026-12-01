import { useEffect, useEffectEvent, useState } from 'react';
import { openLiveStream } from '../api.js';

// Trang thai server + Firebase, cap nhat qua Server-Sent Events.
// Moi ban ghi moi tu ESP32 goi onReading (de nap lai bieu do).
export function useLiveStream(onReading, statusDevice) {
  const [status, setStatus] = useState(null);
  const [connected, setConnected] = useState(false);
  const [deviceStatus, setDeviceStatus] = useState(null);
  const handleReading = useEffectEvent((reading) => onReading(reading));

  useEffect(() => {
    const es = openLiveStream(statusDevice);
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);
    es.addEventListener('status', (e) => setStatus(JSON.parse(e.data)));
    es.addEventListener('reading', (e) => handleReading(JSON.parse(e.data)));
    es.addEventListener('device-status', (e) => {
      const update = JSON.parse(e.data);
      setDeviceStatus((previous) => update.error && previous?.device === update.device
        ? { ...previous, error: update.error } : update);
    });
    return () => es.close();
  }, [statusDevice]);

  return { status, connected, deviceStatus: deviceStatus?.device === statusDevice ? deviceStatus : null };
}

