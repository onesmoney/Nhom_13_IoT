import { useEffect, useRef, useState } from 'react';
import { fetchDeviceMetadata, fetchDevices } from '../api.js';

export function useDevices(refreshKey) {
  const [readingDevices, setReadingDevices] = useState([]);
  const [metadata, setMetadata] = useState(() => new Map());
  const [readingsReady, setReadingsReady] = useState(false);
  const [metadataReady, setMetadataReady] = useState(false);
  const request = useRef(null);
  useEffect(() => {
    const controller = new AbortController();
    request.current = controller;
    fetchDeviceMetadata(controller.signal)
      .then((entries) => {
        if (!controller.signal.aborted) setMetadata(new Map(entries.map((entry) => [entry.device, entry])));
      })
      .catch(() => {})
      .finally(() => { if (!controller.signal.aborted) setMetadataReady(true); });
    fetchDevices(controller.signal)
      .then((entries) => { if (!controller.signal.aborted) setReadingDevices(entries); })
      .catch(() => {})
      .finally(() => { if (!controller.signal.aborted) setReadingsReady(true); });
    return () => controller.abort();
  }, [refreshKey]);

  function updateDeviceSettings(device, settings) {
    request.current?.abort();
    setMetadata((previous) => new Map(previous).set(device, { device, ...previous.get(device), ...settings }));
  }

  const byDevice = new Map(readingDevices.map((entry) => [entry.device, entry]));
  for (const [device, entry] of metadata) byDevice.set(device, { ...byDevice.get(device), ...entry });
  const deviceNames = new Map([...metadata].map(([device, { displayName }]) => [device, displayName]));
  return {
    devices: [...byDevice.values()], deviceNames, updateDeviceSettings, metadataReady,
    loading: !readingsReady || !metadataReady,
  };
}

