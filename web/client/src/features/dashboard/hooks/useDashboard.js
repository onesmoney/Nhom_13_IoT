import { useEffect, useRef, useState } from 'react';
import { applyTheme, readTheme, saveTheme } from '../../../app/theme.js';
import { readFilters, saveFilters } from '../preferences.mjs';
import { useDevices } from './useDevices.js';
import { useLiveStream } from './useLiveStream.js';
import { useReadings } from './useReadings.js';
import { newestReading, selectStatReading } from '../lib/latestReading.mjs';
import { cacheNotice } from '../lib/cacheNotice.mjs';
import { chartTimeDomain } from '../lib/chartDomain.js';

export function useDashboard() {
  const [saved] = useState(() => readFilters());
  const [period, setPeriod] = useState(saved.period);
  const [liveReading, setLiveReading] = useState(null);
  const [selected, setSelected] = useState(saved.device);
  const [theme, setTheme] = useState(() => readTheme());

  useEffect(() => { saveFilters(period, selected); }, [period, selected]);
  useEffect(() => { applyTheme(theme); }, [theme]);
  const [devicesKey, setDevicesKey] = useState(0);

  const { devices, deviceNames, updateDeviceSettings, metadataReady, loading: devicesLoading } = useDevices(devicesKey);
  const device = selected || (!devicesLoading && devices[0]?.device) || '';
  const current = devices.find((d) => d.device === device);
  const isFan = current?.role === 'fan';
  const showSensorData = metadataReady && !isFan;
  useEffect(() => {
    if (!selected && device) setSelected(device);
  }, [device, selected]);
  // Apply reads the requested days directly, preserving empty days/selections.
  const { data, error, loading, refreshing, reload, requestRefresh } = useReadings(
    period, metadataReady ? device : '', 30000, isFan ? 'fan' : 'sensor',
  );

  const { status, connected, deviceStatus } = useLiveStream((reading) => {
    if (!devices.some((d) => d.device === reading.device)) {
      setDevicesKey((k) => k + 1);
    }
    if (metadataReady && reading.device === device && Number.isFinite(reading.fanRpm) === isFan) {
      if (!isFan) setLiveReading((previous) => newestReading(device, previous, reading));
      if (period.mode === 'recent') {
        if (isFan && data?.count === 0) reload();
        else requestRefresh();
      }
    }
  }, isFan ? device : '');

  // Khi Firebase vua tai xong lich su (hoac ket noi lai) thi nap lai danh sach thiet bi.
  const loadedAt = status?.loadedAt;
  const handledLoad = useRef(null);
  useEffect(() => {
    if (loadedAt && handledLoad.current !== loadedAt) {
      handledLoad.current = loadedAt;
      setDevicesKey((k) => k + 1);
      reload();
    }
  }, [loadedAt, reload]);

  // Truot cua so thoi gian ca khi thiet bi ngung gui.
  useEffect(() => {
    const id = setInterval(() => {
      if (period.mode === 'recent') reload();
      setDevicesKey((k) => k + 1);
    }, 30 * 1000);
    return () => clearInterval(id);
  }, [reload, period]);

  const cachedDataNotice = period.mode === 'recent' ? cacheNotice(data, status) : null;
  // Keep initial placeholders visible while discovering a device or waiting
  // for the backend's first synchronization. Background polling keeps charts.
  const chartsLoading = loading || (!device && (devicesLoading || status?.firebase === 'connecting'));
  const points = data?.points ?? [];
  const [from, to] = chartTimeDomain(points,
    data?.from ?? Date.now() - 3600 * 1000,
    data?.to ?? Date.now(), period.mode === 'dates');
  const statReading = selectStatReading(period.mode, device, data, liveReading);
  // lastSeen is only a liveness hint, never a source of sensor values.
  const liveLatest = [newestReading(device, data?.liveLatest, liveReading),
    current?.lastSeen != null ? { time: current.lastSeen } : null].filter(Boolean).sort((a, b) => b.time - a.time)[0];

  function toggleTheme() {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    saveTheme(next);
  }

  function onDeviceSettingsSaved(device, settings) {
    updateDeviceSettings(device, settings);
    setDevicesKey((key) => key + 1);
  }

  return {
    period, setPeriod, selected, setSelected, theme, toggleTheme,
    devices, device, deviceNames, onDeviceSettingsSaved, isFan, showSensorData,
    data, error, loading, chartsLoading, refreshing, reload,
    status, connected, deviceStatus, cachedDataNotice, points, from, to, statReading, liveLatest,
  };
}
