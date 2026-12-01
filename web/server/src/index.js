import { createApp } from './app.js';
import { config } from './config/index.js';
import { createDebugCounts } from './services/debugCounts.js';
import { SensorStore } from './services/sensorStore.js';
import { StatusLogger } from './infrastructure/statusLogger.js';
import { createDeviceSettingsRepository } from './infrastructure/firebase/deviceSettings.js';

// Production composition root: importing app.js alone never starts any of this.
const store = new SensorStore(config);
const getAuth = () => !store.stopped && store.app ? store.adapter.auth(store.app) : null;
const debugCounts = createDebugCounts({ databaseURL: config.firebase.databaseURL, dataPath: store.dataPath }, {
  // Reuse the SDK session; no sign-in, sync/readiness gate or history read.
  getAuth,
});
const deviceSettings = createDeviceSettingsRepository({
  databaseURL: config.firebase.databaseURL,
  getUser: () => getAuth()?.currentUser,
  bounded: (load, options) => store.bounded(load, options),
});
function watchDeviceStatus(device, onSnapshot, onError) {
  if (!getAuth()?.currentUser) return undefined;
  const ref = store.adapter.reference(store.app, `deviceStatus/${device}`);
  return store.adapter.realtime.onValue(ref, (snapshot) => onSnapshot(snapshot.val()), onError);
}
const terminal = new StatusLogger();
terminal.startup();
const logStatus = (status) => terminal.observe(status);
store.on('status', logStatus); // One observer, independent of SSE client count.
logStatus(store.status());
store.start();

const app = createApp({ store, config, debugCounts, deviceSettings, watchDeviceStatus });
const server = app.listen(config.port, () => {
  terminal.listening(config.port);
});

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  server.close();
  server.closeAllConnections(); // Includes long-lived SSE connections.
  try { await store.stop(); terminal.shutdown(); }
  catch (error) { terminal.shutdown(error); process.exitCode = 1; }
  finally { store.off('status', logStatus); }
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
