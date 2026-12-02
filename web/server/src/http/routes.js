import { availabilityHandler, devicesHandler, readingsHandler } from './controllers/readings.js';
import { debugCountsHandler } from './controllers/debugCounts.js';
import { registerDeviceSettingsRoutes } from './controllers/deviceSettings.js';
import { streamHandler } from './sse.js';

export function registerRoutes(app, { store, config, debugCounts, deviceSettings, watchDeviceStatus }) {
  app.get('/api/status', (_req, res) => res.json(store.status()));
  app.get('/api/debug/counts', debugCountsHandler(debugCounts, { token: config.debugApiToken }));
  app.get('/api/devices', devicesHandler(store));
  if (deviceSettings) registerDeviceSettingsRoutes(app, {
    store, deviceSettings, proxyToken: config.deviceSettingsProxyToken, password: config.deviceSettingsPassword,
  });
  app.get('/api/readings', readingsHandler(store));
  app.get('/api/availability', availabilityHandler(store));
  app.get('/api/stream', streamHandler(store, watchDeviceStatus));
}
