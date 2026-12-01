#include "FirebaseUploader.h"
#include "LogTimestamp.h"
#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <Preferences.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <LittleFS.h>
#include <esp_partition.h>
#include <esp_system.h>
#include <esp_timer.h>
#include <sys/time.h>
#include <algorithm>
#include <stddef.h>
#include "OfflineCacheConfig.h"

namespace {
constexpr uint32_t fanPushIntervalSeconds = 5;
constexpr uint32_t remoteDustMaxAgeMs = 45000;
constexpr uint32_t remoteDustClockSkewMs = 5000;
constexpr uint32_t remoteDustIndexProbeMs = 5UL * 60 * 1000;
constexpr uint32_t remoteDustErrorLogMs = 60000;
constexpr uint32_t deviceStatusMaxAgeMs = 90000;
constexpr uint32_t deviceStatusMinSendMs = 5000;
constexpr uint32_t deviceStatusRetryMs = 30000;
constexpr uint32_t fanRunNowPollMs = 2000;
constexpr uint32_t fanRunNowLifetimeMs = 15000;
constexpr int remoteDustRecentMaxBytes = 24 * 1024;
constexpr int maxSettingsResponseBytes = 1024;
constexpr char settingsNamespace[] = "device-config";
constexpr char settingsKey[] = "settings-v4";

DeviceSettings loadCachedSettings() {
  Preferences preferences;
  DeviceSettings cached;
  if (!preferences.begin(settingsNamespace, true)) return cached;
  const size_t cachedSize = preferences.getBytesLength(settingsKey);
  if ((cachedSize == sizeof(cached) || cachedSize == offsetof(DeviceSettings, fanStartMode)) &&
      preferences.getBytes(settingsKey, &cached, cachedSize) == cachedSize && cached.isValid()) {
    return cached;
  }

  cached = DeviceSettings{};
  const struct { const char *key; size_t count; } formats[] = {
      {"settings-v3", 6}, {"settings-v2", 4}, {"settings-v1", 3}};
  for (const auto &format : formats) {
    uint32_t legacy[6];
    const size_t size = format.count * sizeof(uint32_t);
    if (preferences.getBytesLength(format.key) != size || preferences.getBytes(format.key, legacy, size) != size) continue;
    cached.pushIntervalSeconds = legacy[0];
    cached.rgbColor = legacy[1];
    cached.lightThresholdLux = legacy[2];
    if (format.count >= 4) cached.settingsCheckIntervalSeconds = legacy[3];
    if (format.count == 6) {
      cached.role = static_cast<DeviceSettings::Role>(legacy[4]);
      cached.fanDutyPercent = legacy[5];
    }
    break;
  }
  return cached.isValid() ? cached : DeviceSettings{};
}

bool decodeSettings(JsonVariantConst config, DeviceSettings &settings) {
  if (config.isNull()) return true;
  if (!config["pushIntervalSeconds"].is<uint32_t>() ||
      !config["lightThresholdLux"].is<uint32_t>() || !config["rgbColor"].is<const char *>()) {
    return false;
  }
  settings.pushIntervalSeconds = config["pushIntervalSeconds"].as<uint32_t>();
  settings.lightThresholdLux = config["lightThresholdLux"].as<uint32_t>();
  const JsonVariantConst checkInterval = config["settingsCheckIntervalSeconds"];
  if (!checkInterval.isNull()) {
    if (!checkInterval.is<uint32_t>()) return false;
    settings.settingsCheckIntervalSeconds = checkInterval.as<uint32_t>();
  }
  const char *color = config["rgbColor"].as<const char *>();
  if (strcmp(color, "rainbow") != 0) {
    if (strlen(color) != 7 || color[0] != '#' ||
        strspn(color + 1, "0123456789abcdefABCDEF") != 6) return false;
    settings.rgbColor = strtoul(color + 1, nullptr, 16);
  }
  const JsonVariantConst role = config["role"];
  if (!role.isNull()) {
    const char *value = role.as<const char *>();
    if (!value) return false;
    if (strcmp(value, "fan") == 0) settings.role = DeviceSettings::Role::Fan;
    else if (strcmp(value, "sensor") != 0) return false;
  }
  const JsonVariantConst duty = config["fanDutyPercent"];
  if (!duty.isNull()) {
    if (!duty.is<uint32_t>()) return false;
    settings.fanDutyPercent = duty.as<uint32_t>();
  }
  const JsonVariantConst mode = config["fanMode"];
  if (!mode.isNull()) {
    const char *value = mode.as<const char *>();
    if (!value) return false;
    if (strcmp(value, "dust") == 0) settings.fanMode = DeviceSettings::FanMode::Dust;
    else if (strcmp(value, "manual") != 0) return false;
  }
  const JsonVariantConst threshold = config["fanPm25Threshold"];
  const JsonVariantConst startMode = config["fanStartMode"];
  if (!startMode.isNull()) {
    const char *value = startMode.as<const char *>();
    if (!value) return false;
    if (strcmp(value, "fast") == 0) settings.fanStartMode = DeviceSettings::FanStartMode::Fast;
    else if (strcmp(value, "gentle") != 0) return false;
  }
  const JsonVariantConst trial = config["fanTrialMinutes"];
  if (!threshold.isNull()) {
    if (!threshold.is<uint32_t>()) return false;
    settings.fanPm25Threshold = threshold.as<uint32_t>();
  }
  if (!trial.isNull()) {
    if (!trial.is<uint32_t>()) return false;
    settings.fanTrialMinutes = trial.as<uint32_t>();
  }
  const JsonVariantConst source = config["fanDustSource"];
  if (!source.isNull()) {
    const char *value = source.as<const char *>();
    if (!value) return false;
    if (strcmp(value, "local") != 0) {
      if (!DeviceSettings::isDustSourceMac(value)) return false;
      memcpy(settings.fanDustSource, value, sizeof(settings.fanDustSource));
    }
  }
  return settings.isValid();
}

uint64_t epochMillis() {
  timeval now; gettimeofday(&now, nullptr);
  return now.tv_sec > 1700000000 ? uint64_t(now.tv_sec) * 1000 + now.tv_usec / 1000 : 0;
}

bool freshFanRunNow(uint64_t issuedAt) {
  const uint64_t now = epochMillis();
  const uint64_t uptimeMs = esp_timer_get_time() / 1000;
  return now > uptimeMs && issuedAt > now - uptimeMs &&
      issuedAt <= now + 5000 && issuedAt > now - fanRunNowLifetimeMs;
}

const char *devicePhaseName(DeviceStatus::Phase phase) {
  switch (phase) {
    case DeviceStatus::Phase::Sensor: return "sensor";
    case DeviceStatus::Phase::Settings: return "settings";
    case DeviceStatus::Phase::Manual: return "manual";
    case DeviceStatus::Phase::Timed: return "manual";
    case DeviceStatus::Phase::Waiting: return "waiting";
    case DeviceStatus::Phase::Idle: return "idle";
    case DeviceStatus::Phase::Trial: return "trial";
    case DeviceStatus::Phase::Resting: return "resting";
  }
  return "settings";
}

struct DustHttpResult {
  int status;
  const char *failure;
};

DustHttpResult fetchDust(WiFiClientSecure &client, const String &url, bool recent, JsonDocument &document) {
  client.stop();
  HTTPClient http;
  http.useHTTP10(true);
  http.setConnectTimeout(2500);
  http.setTimeout(3000);
  if (!http.begin(client, url)) return {0, "request_begin_failed"};

  const int status = http.GET();
  const int bytes = http.getSize();
  const char *failure = "http_error";
  if (status == 400 && bytes >= 0 && bytes <= 512) {
    JsonDocument error;
    if (!deserializeJson(error, http.getStream(), DeserializationOption::NestingLimit(2)) &&
        strstr(error["error"] | "", "Index not defined")) failure = "missing_device_index";
  } else if (status == 200) {
    if (bytes > (recent ? remoteDustRecentMaxBytes : 1024) || (recent && bytes < 0)) {
      failure = "response_size";
    } else {
      JsonDocument filter;
      JsonObject row = filter["*"].to<JsonObject>();
      row["deviceName"] = true;
      row["timestamp"] = true;
      row["sensors"]["PM"]["ok"] = true;
      row["sensors"]["PM"]["pm2_5"] = true;
      const auto error = deserializeJson(document, http.getStream(), DeserializationOption::NestingLimit(5),
                                         DeserializationOption::Filter(filter));
      failure = error ? error.c_str() : (!document.isNull() && !document.is<JsonObject>() ? "invalid_root" : nullptr);
    }
  }
  http.end();
  return {status, failure};
}

JsonVariantConst latestDustReading(const JsonDocument &document, const char *source) {
  const char *latestKey = nullptr;
  JsonVariantConst latest;
  for (const JsonPairConst entry : document.as<JsonObjectConst>()) {
    const char *key = entry.key().c_str();
    if (strlen(key) != 20 || strcmp(entry.value()["deviceName"] | "", source) != 0) continue;
    if (!latestKey || strcmp(key, latestKey) > 0) {
      latest = entry.value();
      latestKey = key;
    }
  }
  return latest;
}

bool mountOfflineStorage() {
  if (LittleFS.begin(false, "/littlefs", 5, "spiffs")) return true;
  const esp_partition_t *partition = esp_partition_find_first(ESP_PARTITION_TYPE_DATA, ESP_PARTITION_SUBTYPE_ANY, "spiffs");
  if (!partition) return false;
  // Formatting is permitted only for an entirely erased, never-used partition.
  uint8_t block[1024];
  for (size_t offset = 0; offset < partition->size; offset += sizeof(block)) {
    const size_t size = std::min(sizeof(block), size_t(partition->size - offset));
    if (esp_partition_read(partition, offset, block, size) != ESP_OK) return false;
    for (size_t i = 0; i < size; ++i) if (block[i] != 0xff) return false;
  }
  Serial.println("[CACHE] Phan vung trang: khoi tao LittleFS lan dau");
  return LittleFS.format() && LittleFS.begin(false, "/littlefs", 5, "spiffs");
}

String jsonEscape(const char *value) {
  String result;
  for (const unsigned char *p = reinterpret_cast<const unsigned char *>(value); *p; ++p) {
    if (*p < 32) { char escaped[7]; snprintf(escaped, sizeof(escaped), "\\u%04x", *p); result += escaped; }
    else { if (*p == '"' || *p == '\\') result += '\\'; result += char(*p); }
  }
  return result;
}
}


// REST API cua Identity Toolkit: dang nhap an danh -> tra ve idToken JWT.
// idToken dung lam ?auth=... tren Realtime Database REST, het han sau 1h
// thi dang nhap lai (refresh token khong can thiet cho do an - chi can
// sign-in lai khi 401/403).
static const char *AUTH_HOST = "identitytoolkit.googleapis.com";

static const char *wifiStatusName(wl_status_t status) {
  switch (status) {
  case WL_IDLE_STATUS: return "IDLE";
  case WL_NO_SSID_AVAIL: return "NO_SSID_AVAIL";
  case WL_SCAN_COMPLETED: return "SCAN_COMPLETED";
  case WL_CONNECTED: return "CONNECTED";
  case WL_CONNECT_FAILED: return "CONNECT_FAILED";
  case WL_CONNECTION_LOST: return "CONNECTION_LOST";
  case WL_DISCONNECTED: return "DISCONNECTED";
  default: return "UNKNOWN";
  }
}

// Chi doc trang thai hien tai; khong ping/DNS probe lam cham lan gui tiep theo.
static void logPostNetwork(uint32_t id, const char *kind, wl_status_t before,
                           unsigned long elapsedMs) {
  const wl_status_t now = WiFi.status();
  const String rssi = now == WL_CONNECTED ? String(WiFi.RSSI()) + "dBm" : "N/A";
  const String ip = WiFi.localIP().toString();
  const String gateway = WiFi.gatewayIP().toString();
  const String dns = WiFi.dnsIP().toString();
  Serial.printf("%s Firebase id=%lu kind=%s network wifi_before=%s(%d) wifi_after=%s(%d) "
                "RSSI=%s IP=%s gateway=%s DNS=%s request_ms=%lu "
                "heap_free=%u heap_min=%u heap_largest=%u\n",
                LogTimestamp().c_str(), static_cast<unsigned long>(id), kind,
                wifiStatusName(before), static_cast<int>(before),
                wifiStatusName(now), static_cast<int>(now), rssi.c_str(),
                ip.c_str(), gateway.c_str(), dns.c_str(), elapsedMs,
                ESP.getFreeHeap(), ESP.getMinFreeHeap(), ESP.getMaxAllocHeap());
}

namespace {
enum Stage { Connect, WriteHeaders, WriteBody, Wait, Status, Headers, Body, Token, StageCount };
const char *const stageNames[] = {"connect_dns_tcp_tls", "write_headers", "write_body",
                                "wait", "status", "headers", "body", "token_parse"};

// Never echo server-controlled strings, even truncated ones: auth bodies contain tokens.
const char *responseCategory(const String &body) {
  const char *const allowed[] = {"PERMISSION_DENIED", "Permission denied",
    "INVALID_ID_TOKEN", "TOKEN_EXPIRED", "API_KEY_INVALID", "OPERATION_NOT_ALLOWED",
    "TOO_MANY_ATTEMPTS_TRY_LATER", "CONFIGURATION_NOT_FOUND", "INVALID_API_KEY"};
  for (const char *category : allowed) {
    if (body.indexOf(category) >= 0) return category;
  }
  return body.length() ? "unclassified" : "empty";
}

// Bat lai khi can dieu tra tung request; mac dinh chi log loi/canh bao.
static constexpr bool FIREBASE_VERBOSE_LOG = false;

// Observations only: no connected() probes, retries, or changes to parsing/returns.
struct RequestTrace {
  uint32_t id;
  const char *kind;
  wl_status_t wifiBefore;
  uint32_t start, stageStart;
  Stage stage = Connect;
  uint32_t durations[StageCount] = {};
  size_t headerWritten = 0, headerExpected = 0, bodyWritten = 0, bodyExpected = 0;
  size_t statusRead = 0, headersRead = 0, bodyRead = 0;
  bool reused = false, headerShort = false, headersComplete = false, malformed = false;
  bool errorCaptured = false, readHeaders = false;
  int cachedConnectResult = 0;
  int httpStatus = 0;
  int responseExpected = -1;
  const char *reason = "unspecified";
  bool waitExpired = false;

  RequestTrace(uint32_t requestId, const char *requestKind)
      : id(requestId), kind(requestKind), wifiBefore(WiFi.status()),
        start(millis()), stageStart(start) {
    if (FIREBASE_VERBOSE_LOG) Serial.printf("%s Firebase id=%lu kind=%s start\n", LogTimestamp().c_str(),
                  static_cast<unsigned long>(id), kind);
  }
  void next(Stage nextStage) {
    const uint32_t now = millis();
    durations[stage] += FirebaseDiagnostics::elapsed(now, stageStart);
    stageStart = now;
    stage = nextStage;
    if (nextStage == Headers) readHeaders = true;
  }
  void wroteHeader(size_t written, size_t expected) {
    headerWritten += written;
    headerExpected += expected;
    headerShort |= written != expected;
  }
  void observeHeader(const String &line) {
    String lower = line;
    lower.toLowerCase();
    if (lower.startsWith("content-length:")) responseExpected = lower.substring(15).toInt();
    headersRead += line.length(); // excludes consumed LF; not a wire-byte count
    if (line == "\r") headersComplete = true;
    else if (line.length() == 0 || line.indexOf(':') <= 0 || !line.endsWith("\r"))
      malformed = true;
  }
  void capture(WiFiClientSecure &client) {
    if (errorCaptured) return;
    // Installed core caches connect's result, including a POSITIVE socket on success.
    // It is not updated for I/O; do not label positive values as errors or print text.
    char text[128] = {};
    cachedConnectResult = client.lastError(text, sizeof(text));
    errorCaptured = true;
  }
  void end(WiFiClientSecure *client, bool ok, const char *failure, const String &response) {
    next(stage);
    if (client) capture(*client); // caller must capture before any earlier stop()
    if (!ok && strcmp(reason, "unspecified") == 0) reason = failure;
    if (!FIREBASE_VERBOSE_LOG) {
      const bool unusual = headerShort || bodyWritten != bodyExpected || malformed ||
          (!headersComplete && readHeaders) ||
          (responseExpected >= 0 && bodyRead != static_cast<size_t>(responseExpected));
      if (!ok) {
        Serial.printf("%s [ERROR] Firebase %s #%lu HTTP=%d stage=%s reason=%s ms=%lu category=%s\n",
                      LogTimestamp().c_str(), kind, static_cast<unsigned long>(id), httpStatus,
                      failure, reason, static_cast<unsigned long>(FirebaseDiagnostics::elapsed(millis(), start)),
                      responseCategory(response));
        logPostNetwork(id, kind, wifiBefore, FirebaseDiagnostics::elapsed(millis(), start));
      } else if (unusual) {
        Serial.printf("%s [WARN] Firebase %s #%lu HTTP=%d phan hoi/ghi bat thuong: header_short=%d body_short=%d headers_complete=%d malformed=%d rx_body=%u/%d\n",
                      LogTimestamp().c_str(), kind, static_cast<unsigned long>(id), httpStatus,
                      headerShort, bodyWritten != bodyExpected, headersComplete, malformed,
                      static_cast<unsigned>(bodyRead), responseExpected);
      }
      return;
    }
    Serial.printf("%s Firebase id=%lu kind=%s detail reason=%s rx_body_expected=%d wait_deadline_reached=%d\n",
                  LogTimestamp().c_str(), static_cast<unsigned long>(id), kind,
                  ok ? "none" : reason, responseExpected, waitExpired);
    Serial.printf("%s Firebase id=%lu kind=%s end result=%s stage=%s http=%d "
                  "total_ms=%lu reused=%d tx_headers=%u/%u tx_body=%u/%u "
                  "rx_status_chars=%u rx_header_chars=%u rx_body=%u response_len=%u category=%s\n",
                  LogTimestamp().c_str(), static_cast<unsigned long>(id), kind,
                  ok ? "ok" : "fail", ok ? "done" : failure, httpStatus,
                  static_cast<unsigned long>(FirebaseDiagnostics::elapsed(millis(), start)), reused,
                  static_cast<unsigned>(headerWritten), static_cast<unsigned>(headerExpected),
                  static_cast<unsigned>(bodyWritten), static_cast<unsigned>(bodyExpected),
                  static_cast<unsigned>(statusRead), static_cast<unsigned>(headersRead),
                  static_cast<unsigned>(bodyRead), response.length(),
                  ok ? "none" : responseCategory(response));
    Serial.printf("%s Firebase id=%lu kind=%s stage_ms connect_dns_tcp_tls=%lu "
                  "write_headers=%lu write_body=%lu wait=%lu status=%lu headers=%lu body=%lu token_parse=%lu "
                  "cached_connect_result_possibly_stale=%d cached_connect_error=%d\n",
                  LogTimestamp().c_str(), static_cast<unsigned long>(id), kind,
                  static_cast<unsigned long>(durations[Connect]), static_cast<unsigned long>(durations[WriteHeaders]),
                  static_cast<unsigned long>(durations[WriteBody]), static_cast<unsigned long>(durations[Wait]),
                  static_cast<unsigned long>(durations[Status]), static_cast<unsigned long>(durations[Headers]),
                  static_cast<unsigned long>(durations[Body]), static_cast<unsigned long>(durations[Token]),
                  cachedConnectResult, cachedConnectResult < 0 ? cachedConnectResult : 0);
    if (responseExpected >= 0 && bodyRead != static_cast<size_t>(responseExpected)) {
      Serial.printf("%s Firebase id=%lu kind=%s warning response_body_length_mismatch=1 expected=%d received=%u parser_unchanged=1\n",
                    LogTimestamp().c_str(), static_cast<unsigned long>(id), kind,
                    responseExpected, static_cast<unsigned>(bodyRead));
    }
    if (headerShort || bodyWritten != bodyExpected || malformed || (!headersComplete && readHeaders)) {
      Serial.printf("%s Firebase id=%lu kind=%s warning header_write_short=%d body_write_short=%d "
                    "response_headers_complete=%d response_malformed=%d parser_unchanged=1\n",
                    LogTimestamp().c_str(), static_cast<unsigned long>(id), kind,
                    headerShort, bodyWritten != bodyExpected, headersComplete, malformed);
    }
    if (!ok) logPostNetwork(id, kind, wifiBefore, FirebaseDiagnostics::elapsed(millis(), start));
  }
};
} // namespace

FirebaseUploader::FirebaseUploader(const char *apiKey, const char *databaseUrl,
                                   const char *deviceName, const char *location)
    : _apiKey(apiKey), _databaseUrl(databaseUrl),
      _deviceName(deviceName), _location(location),
      _mutex(nullptr), _lastPush(0), _okCount(0), _failCount(0),
      _begun(false), _authed(false), _dbClient(nullptr) {}

DeviceSettings FirebaseUploader::settings(bool *receivedThisBoot) {
  portENTER_CRITICAL(&_settingsLock);
  const DeviceSettings snapshot = _settings;
  if (receivedThisBoot) *receivedThisBoot = _receivedSettings;
  portEXIT_CRITICAL(&_settingsLock);
  return snapshot;
}

void FirebaseUploader::begin() {
  if (_begun) return;
  _settings = loadCachedSettings();
  // Tach host tu "https://host" bo phan protocol.
  String url(_databaseUrl);
  int p = url.indexOf("://");
  _host = (p >= 0) ? url.substring(p + 3) : url;
  int slash = _host.indexOf('/');
  if (slash >= 0) {
    _host = _host.substring(0, slash);
  }

  _bootId = esp_random();
  beginOfflineQueue();
  _dbClient = new WiFiClientSecure();
  if (_dbClient) _dbClient->setInsecure();
  if (!_dbClient || xTaskCreatePinnedToCore(networkTask, "fb_net", 8192, this, 1, nullptr, 0) != pdPASS) {
    Serial.println("[FIREBASE] LOI tao network worker");
    return;
  }
  _begun = true;
}

void FirebaseUploader::beginOfflineQueue() {
  _mutex = xSemaphoreCreateMutex();
  if (!_mutex || !mountOfflineStorage()) {
    Serial.println("[CACHE] LOI mount LittleFS; khong format du lieu cu. Chi dong bo cau hinh.");
    return;
  }
  // Credit existing journal bytes when calculating capacity after a reboot.
  size_t existing = 0;
  File directory = LittleFS.open("/offline-v1", "r");
  if (directory) {
    for (File file = directory.openNextFile(); file; file = directory.openNextFile()) {
      existing += file.size(); file.close();
    }
    directory.close();
  }
  const size_t free = LittleFS.totalBytes() - LittleFS.usedBytes();
  const size_t spare = free > OFFLINE_CACHE_FS_RESERVE ? free - OFFLINE_CACHE_FS_RESERVE : 0;
  // Half the spare space leaves room for LittleFS block/metadata amplification.
  const size_t budget = std::min(OFFLINE_CACHE_MAX_BYTES, existing + spare / 2);
  // Reserve for the fastest allowed cadence so a live settings change needs no
  // journal resize and cannot evict existing records.
  const size_t requested = (OFFLINE_CACHE_MINUTES * 60 + DeviceSettings::MinPushIntervalSeconds - 1) /
      DeviceSettings::MinPushIntervalSeconds;
  const size_t capacity = std::min(requested, budget / sizeof(CachedReading));
  _queue = new OfflineQueue(LittleFS);
  if (!_queue || !_queue->begin(capacity)) {
    delete _queue;
    _queue = nullptr;
    Serial.println("[CACHE] LOI mo journal/dung luong; du lieu cu duoc giu lai.");
    return;
  }
  Serial.printf("[CACHE] LittleFS free=%u capacity=%u records recovered=%u X_seconds=%lu dropped=%lu\n",
                unsigned(free), unsigned(capacity), unsigned(_queue->count()),
                static_cast<unsigned long>(capacity * settings().pushIntervalSeconds),
                static_cast<unsigned long>(_queue->dropped()));
}

// ====================== phia loop() - khong chan ======================

void FirebaseUploader::handle(bool hasDht, float temperature, float humidity,
                              bool hasLux, float lux, bool hasPm,
                              uint16_t pm1_0, uint16_t pm2_5, uint16_t pm10,
                              bool dhtStale) {
  if (!_begun || !_queue) return;
  const DeviceSettings current = settings();
  if (current.role != DeviceSettings::Role::Sensor) return;
  CachedReading reading;
  reading.temperature = temperature; reading.humidity = humidity; reading.lux = lux;
  reading.pm1_0 = pm1_0; reading.pm2_5 = pm2_5; reading.pm10 = pm10;
  reading.flags = (hasDht ? CachedReading::Dht : 0) | (hasDht && dhtStale ? CachedReading::DhtStale : 0) |
      (hasLux ? CachedReading::Lux : 0) | (hasPm ? CachedReading::Pm : 0);
  cacheReading(reading, current.pushIntervalSeconds);
}

void FirebaseUploader::handleFan(int32_t rpm) {
  if (!_begun || !_queue || rpm < 0 || settings().role != DeviceSettings::Role::Fan) return;
  CachedReading reading;
  reading.setFanRpm(static_cast<uint32_t>(rpm));
  cacheReading(reading, fanPushIntervalSeconds);
}

void FirebaseUploader::cacheReading(CachedReading reading, uint32_t intervalSeconds) {
  const uint32_t now = millis();
  if (intervalSeconds == _lastSampleIntervalSeconds && reading.hasFan() == _lastSampleWasFan &&
      now - _lastPush < intervalSeconds * 1000UL) return;
  reading.epochMs = epochMillis();
  reading.uptimeMs = esp_timer_get_time() / 1000;
  reading.bootId = _bootId;
  if (WiFi.status() == WL_CONNECTED) {
    reading.flags |= CachedReading::Wifi;
    reading.rssi = std::max(-127, std::min(0, static_cast<int>(WiFi.RSSI())));
  }
  cacheTimePrefix(reading.key, reading.epochMs);
  static const char alphabet[] = "-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz";
  for (unsigned i = 8; i < sizeof(reading.key); ++i) reading.key[i] = alphabet[esp_random() & 63];
  if (xSemaphoreTake(_mutex, pdMS_TO_TICKS(100)) != pdTRUE) return;
  const uint32_t droppedBefore = _queue->dropped();
  const bool stored = _queue->append(reading);
  const uint32_t dropped = _queue->dropped();
  xSemaphoreGive(_mutex);
  _lastSampleIntervalSeconds = intervalSeconds;
  _lastSampleWasFan = reading.hasFan();
  _lastPush = now;
  if (!stored) {
    ++_cacheWriteFailures;
    Serial.printf("[CACHE] write_failed=%lu sample_not_persisted=1\n", static_cast<unsigned long>(_cacheWriteFailures));
  }
  if (dropped != droppedBefore)
    Serial.printf("[CACHE] capacity_full: dropped_oldest=%lu total_dropped=%lu\n",
                  static_cast<unsigned long>(dropped - droppedBefore), static_cast<unsigned long>(dropped));
}

// ====================== phia task phu - duoc phep block ======================

void FirebaseUploader::networkTask(void *arg) {
  static_cast<FirebaseUploader *>(arg)->networkLoop();
  vTaskDelete(nullptr);
}

void FirebaseUploader::recordResult(const char *kind, FirebaseDiagnostics::Counters &stats, bool ok) {
  const uint32_t now = millis();
  const auto recovery = stats.record(ok, now);
  if (recovery.failures) {
    Serial.printf("%s [RECOVERED] Firebase kind=%s recovered streak=%lu since_first_error_ms=%lu\n",
                  LogTimestamp().c_str(), kind, static_cast<unsigned long>(recovery.failures),
                  static_cast<unsigned long>(recovery.elapsedMs));
  } else if (!ok && FIREBASE_VERBOSE_LOG) {
    Serial.printf("%s Firebase kind=%s failure streak=%lu since_first_error_ms=%lu\n",
                  LogTimestamp().c_str(), kind, static_cast<unsigned long>(stats.streak),
                  static_cast<unsigned long>(FirebaseDiagnostics::elapsed(now, stats.firstError)));
  }
}

void FirebaseUploader::logSummary() {
  const uint32_t now = millis();
  if (!_summaryInterval.due(now, 60000)) return;
  const String postAge = _postStats.hasSuccess
      ? String(FirebaseDiagnostics::elapsed(now, _postStats.lastSuccess)) : String("never");
  const String authAge = _authStats.hasSuccess
      ? String(FirebaseDiagnostics::elapsed(now, _authStats.lastSuccess)) : String("never");
  size_t queued = 0; uint32_t dropped = 0;
  if (_queue && xSemaphoreTake(_mutex, pdMS_TO_TICKS(100)) == pdTRUE) {
    queued = _queue->count(); dropped = _queue->dropped(); xSemaphoreGive(_mutex);
  }
  Serial.printf("%s [SUMMARY] Firebase patch_ok=%lu patch_fail=%lu patch_streak=%lu "
                "auth_ok=%lu auth_fail=%lu auth_streak=%lu post_last_success_age_ms=%s "
                "auth_last_success_age_ms=%s cache_queued=%u cache_dropped=%lu\n",
                LogTimestamp().c_str(), static_cast<unsigned long>(_postStats.successes),
                static_cast<unsigned long>(_postStats.failures), static_cast<unsigned long>(_postStats.streak),
                static_cast<unsigned long>(_authStats.successes), static_cast<unsigned long>(_authStats.failures),
                static_cast<unsigned long>(_authStats.streak), postAge.c_str(), authAge.c_str(),
                unsigned(queued), static_cast<unsigned long>(dropped));
}

void FirebaseUploader::networkLoop() {
  CachedReading snap;
  uint32_t retryMs = 1000;
  uint32_t retryStartedAt = 0;
  uint32_t retryDelayMs = 0;
  FirebaseDiagnostics::Interval settingsPoll;
  FirebaseDiagnostics::Interval dustPoll;
  for (;;) {
    logSummary();
    if (WiFi.status() != WL_CONNECTED) {
      settingsPoll.seen = false;
      dustPoll.seen = false;
      vTaskDelay(pdMS_TO_TICKS(250));
      continue;
    }
    if (_authed && millis() - _authenticatedAt >= 55UL * 60 * 1000) {
      _authReason = "token_age";
      _authed = false;
    }
    if (!_authed) {
      _dbClient->stop(); // Do not retain a DB TLS session during auth TLS allocation.
      signInAnonymously();
      if (!_authed) { vTaskDelay(pdMS_TO_TICKS(10000)); continue; }
      _authenticatedAt = millis();
    }
    portENTER_CRITICAL(&_statusLock);
    const bool canRunNow = _deviceStatus.phase == DeviceStatus::Phase::Timed || _deviceStatus.phase == DeviceStatus::Phase::Resting ||
        (_deviceStatus.phase == DeviceStatus::Phase::Waiting && _deviceStatus.pwmReady && _deviceStatus.pwmPercent == 0);
    portEXIT_CRITICAL(&_statusLock);
    const uint32_t pollMs = canRunNow ? fanRunNowPollMs : settings().settingsCheckIntervalSeconds * 1000UL;
    if (settingsPoll.due(millis(), pollMs, true)) {
      syncSettings();
      settingsPoll.last = millis();
    }
    syncDeviceStatus();
    const DeviceSettings current = settings();
    const bool remoteDust = current.usesDustControl() &&
        current.fanDustSource[0] && strcmp(current.fanDustSource, _deviceName.c_str()) != 0;
    if (!remoteDust) {
      dustPoll.seen = false;
      _dustErrorLog.seen = false;
      _dustReadStats.streak = 0;
    } else if (dustPoll.due(millis(), RemoteDustPollMs, true)) {
      syncRemoteDust(current.fanDustSource);
      dustPoll.last = millis();
    }
    if (retryDelayMs && millis() - retryStartedAt < retryDelayMs) {
      vTaskDelay(pdMS_TO_TICKS(100));
      continue;
    }
    retryDelayMs = 0;

    uint64_t ticket = 0;
    bool available = false;
    if (_queue && xSemaphoreTake(_mutex, pdMS_TO_TICKS(100)) == pdTRUE) {
      available = _queue->peek(snap, ticket);
      xSemaphoreGive(_mutex);
    }
    if (!available) { vTaskDelay(pdMS_TO_TICKS(100)); continue; }

    const uint64_t nowEpoch = epochMillis();
    // Wait for the first NTP sync before finalizing keys of unclocked samples.
    if (!snap.epochMs && memcmp(snap.key, "--------", 8) == 0) {
      if (!nowEpoch) { vTaskDelay(pdMS_TO_TICKS(1000)); continue; }
      const uint64_t uptime = esp_timer_get_time() / 1000;
      if (snap.bootId == _bootId && uptime >= snap.uptimeMs && nowEpoch > uptime - snap.uptimeMs)
        snap.epochMs = nowEpoch - (uptime - snap.uptimeMs);
      // A previous boot without NTP cannot be dated honestly. Keep timestamp=0,
      // persist the receipt-time key and publish timeQuality=unknown for audit.
      cacheTimePrefix(snap.key, snap.epochMs ? snap.epochMs : nowEpoch);
      bool saved = false;
      if (xSemaphoreTake(_mutex, pdMS_TO_TICKS(100)) == pdTRUE) {
        saved = _queue->replaceHead(ticket, snap); xSemaphoreGive(_mutex);
      }
      if (!saved) { vTaskDelay(pdMS_TO_TICKS(250)); continue; }
    }
    const unsigned long ts = snap.epochMs / 1000;
    const bool replay = snap.epochMs && (snap.bootId != _bootId || (nowEpoch > snap.epochMs && nowEpoch - snap.epochMs > 10000));
    if (replay && (!_replayFrom || snap.epochMs < _replayFrom)) _replayFrom = snap.epochMs;

    // Build JSON - payload ~300 byte. Metadata kem moi ban ghi de query
    // orderByChild tren RTDB loc duoc theo device/location ngay tren server.
    String json = "{";
    json += "\"deviceName\":\"" + jsonEscape(_deviceName.c_str()) + "\"";
    json += ",\"location\":\"" + jsonEscape(_location) + "\"";
    if (snap.hasFan()) {
      json += ",\"fanRpm\":" + String(snap.fanRpm());
    } else {
      json += ",\"sensors\":{";
      json += "\"DHT11\":{";
      // JSON null (khong phai 0/chuoi rong); RTDB co the bo leaf null khi luu.
      json += "\"temperature\":" + (snap.hasDht() ? String(snap.temperature, 1) : String("null"));
      json += ",\"humidity\":" + (snap.hasDht() ? String(snap.humidity, 1) : String("null"));
      json += ",\"ok\":" + String(snap.hasDht() ? "true" : "false");
      json += ",\"stale\":" + String(snap.dhtStale() ? "true" : "false");
      json += "}";
      json += ",\"BH1750\":{";
      json += "\"lux\":" + (snap.hasLux() ? String(snap.lux, 1) : String("null"));
      json += ",\"ok\":" + String(snap.hasLux() ? "true" : "false");
      json += "}";
      // Key Firebase khong duoc chua dau ".", nen dung pm2_5 thay vi PM2.5
      json += ",\"PM\":{";
      json += "\"pm1_0\":" + (snap.hasPm() ? String(snap.pm1_0) : String("null"));
      json += ",\"pm2_5\":" + (snap.hasPm() ? String(snap.pm2_5) : String("null"));
      json += ",\"pm10\":" + (snap.hasPm() ? String(snap.pm10) : String("null"));
      json += ",\"ok\":" + String(snap.hasPm() ? "true" : "false");
      json += "}";
      json += "}";
    }
    json += ",\"rssi\":" + (snap.flags & CachedReading::Wifi ? String(int(snap.rssi)) : String("null"));
    json += ",\"timestamp\":" + String(ts);
    json += ",\"timeQuality\":\"" + String(snap.epochMs ? "device" : "unknown") + "\"";
    if (!replay) json += ",\"pushIntervalSeconds\":" + String(snap.hasFan() ? fanPushIntervalSeconds : settings().pushIntervalSeconds);
    json += "}";

    char key[21]; memcpy(key, snap.key, 20); key[20] = 0;
    String update = "{\"" + String(key) + "\":" + json;
    if (replay) {
      // MAC is the configured device name. Remove forbidden key characters if
      // another caller supplies a human-readable name instead.
      String deviceKey = _deviceName;
      for (const char *c = ".$#[]/"; *c; ++c) deviceKey.replace(String(*c), "_");
      update += ",\"_backfills/" + jsonEscape(deviceKey.c_str()) + "\":{\"revision\":\"" + String(key) + "\"";
      update += ",\"from\":" + String(static_cast<double>(_replayFrom), 0);
      update += ",\"to\":" + String(static_cast<double>(snap.epochMs), 0);
      update += ",\"updatedAt\":{\".sv\":\"timestamp\"}}";
    }
    update += "}";
    String errBody;
    const int code = httpRequest(*_dbClient, _host.c_str(), "PATCH",
                                "/sensorData.json?auth=" + _idToken + "&print=silent", update, &errBody);
    const bool ok = code >= 200 && code < 300;
    recordResult("PATCH", _postStats, ok);
    if (ok) {
      bool acknowledged = false;
      if (xSemaphoreTake(_mutex, pdMS_TO_TICKS(100)) == pdTRUE) {
        acknowledged = _queue->acknowledge(ticket); xSemaphoreGive(_mutex);
      }
      if (!acknowledged) Serial.println("[CACHE] ACK checkpoint failed/head evicted; stable ID protects retry");
      ++_okCount; retryMs = 1000;
      vTaskDelay(pdMS_TO_TICKS(25));
    } else {
      ++_failCount;
      _dbClient->stop();
      if (code == 401 || code == 403) {
        _authReason = code == 401 ? "http_401" : "http_403";
        _idToken = ""; _authed = false;
      }
      // Keep settings checks running while the upload waits to retry.
      retryStartedAt = millis();
      retryDelayMs = retryMs + esp_random() % 500;
      retryMs = std::min(uint32_t(30000), retryMs * 2);
    }
  }
}

void FirebaseUploader::syncSettings() {
  _dbClient->stop();
  HTTPClient http;
  http.useHTTP10(true);
  http.setConnectTimeout(2500);
  http.setTimeout(3000);
  const String base = "https://" + _host + "/deviceSettings/" + _deviceName;
  const String suffix = ".json?auth=" + _idToken;
  if (!http.begin(*_dbClient, base + suffix)) return;

  bool previouslyReceived = false;
  const DeviceSettings current = settings(&previouslyReceived);
  if (!previouslyReceived) Serial.println("[SETTINGS] Dang doc cau hinh thiet bi khi khoi dong.");
  const int status = http.GET();
  const int bodyBytes = http.getSize();
  JsonDocument document;
  const char *failure = nullptr;
  if (status != 200) {
    failure = "http_error";
  } else if (bodyBytes > maxSettingsResponseBytes) {
    failure = "response_too_large";
  } else {
    const auto jsonError = deserializeJson(document, http.getStream(), DeserializationOption::NestingLimit(3));
    if (jsonError) failure = jsonError.c_str();
    else if (!document.isNull() && !document.is<JsonObject>()) failure = "invalid_root";
  }
  http.end();
  if (failure) {
    Serial.printf("[SETTINGS] Khong doc duoc cau hinh Firebase (HTTP %d, bytes=%d, reason=%s).\n",
                  status, bodyBytes, failure);
    return;
  }

  DeviceSettings next;
  if (!decodeSettings(document["config"], next)) {
    Serial.println("[SETTINGS] Cau hinh Firebase khong hop le.");
  } else {
    const bool changed = !(next == current);
    const bool automatic = next.usesDustControl();
    const JsonVariantConst runNow = document["fanRunNow"];
    const uint64_t runNowAt = runNow["issuedAt"].as<uint64_t>();
    if (!automatic) _lastFanRunNowAt = std::max(_lastFanRunNowAt, runNowAt);
    if (changed || !previouslyReceived || !automatic) {
      portENTER_CRITICAL(&_settingsLock);
      _settings = next;
      _receivedSettings = true;
      if (!automatic) _pendingFanRunNow = {};
      portEXIT_CRITICAL(&_settingsLock);
    }
    if (changed || !previouslyReceived) {
      const auto check = static_cast<unsigned long>(next.settingsCheckIntervalSeconds);
      if (next.role == DeviceSettings::Role::Sensor) {
        Serial.printf("[SETTINGS] Vai tro=sensor; kiem tra moi %lu giay.\n", check);
      } else if (next.fanMode == DeviceSettings::FanMode::Dust) {
        Serial.printf("[SETTINGS] Vai tro=fan; che do=PM2.5; nguong=%lu ug/m3; thu=%lu phut; kiem tra moi %lu giay.\n",
                      static_cast<unsigned long>(next.fanPm25Threshold), static_cast<unsigned long>(next.fanTrialMinutes), check);
      } else {
        Serial.printf("[SETTINGS] Vai tro=fan; che do=chinh tay; PWM=%lu%%; kiem tra moi %lu giay.\n",
                      static_cast<unsigned long>(next.fanDutyPercent), check);
      }
    }
    if (changed || _settingsPersistPending) {
      Preferences preferences;
      const bool saved = preferences.begin(settingsNamespace) &&
          preferences.putBytes(settingsKey, &next, sizeof(next)) == sizeof(next);
      if (!saved && !_settingsPersistPending) Serial.println("[SETTINGS] Loi luu cau hinh vao NVS, se thu lai.");
      _settingsPersistPending = !saved;
    }
    const uint64_t runId = runNow["runId"].as<uint64_t>();
    const uint32_t durationMinutes = runNow["durationMinutes"].as<uint32_t>();
    if (automatic && runNow.isNull()) {
      portENTER_CRITICAL(&_settingsLock);
      _pendingFanRunNow = {};
      _pendingFanRunNow.revoked = true;
      portEXIT_CRITICAL(&_settingsLock);
    } else if (automatic &&
        runNowAt > _lastFanRunNowAt && freshFanRunNow(runNowAt) &&
        runNow["dutyPercent"].is<uint32_t>() && ((runId && runNow["runId"].is<uint64_t>() && runNow["durationMinutes"].isNull()) ||
        (runNow["runId"].isNull() && runNow["durationMinutes"].is<uint32_t>()))) {
      _lastFanRunNowAt = runNowAt;
      portENTER_CRITICAL(&_settingsLock);
      _pendingFanRunNow = {runNowAt, runId, runNow["dutyPercent"].as<uint32_t>(), durationMinutes, false};
      portEXIT_CRITICAL(&_settingsLock);
    }
  }

  if (!document["registered"].as<bool>() &&
      http.begin(*_dbClient, base + "/registered" + suffix + "&print=silent")) {
    http.addHeader("Content-Type", "application/json");
    const int registered = http.PUT("true");
    http.end();
    if (registered < 200 || registered >= 300) {
      Serial.printf("[SETTINGS] Khong dang ky duoc thiet bi (HTTP %d).\n", registered);
    }
  }
}

bool FirebaseUploader::takeFanRunNow(FanRunNow &command) {
  portENTER_CRITICAL(&_settingsLock);
  command = _pendingFanRunNow;
  _pendingFanRunNow = {};
  portEXIT_CRITICAL(&_settingsLock);
  return command.revoked || (command.issuedAt && freshFanRunNow(command.issuedAt));
}

bool FirebaseUploader::readRemoteDust(const char *source, uint16_t &pm25, uint32_t &sampleStamp) {
  portENTER_CRITICAL(&_settingsLock);
  const RemoteDust sample = _remoteDust;
  portEXIT_CRITICAL(&_settingsLock);
  if (!sample.timestamp || strcmp(source, sample.source) != 0 ||
      millis() - sample.receivedAt >= remoteDustMaxAgeMs - sample.ageWhenReceived) return false;
  pm25 = sample.pm25;
  sampleStamp = sample.timestamp;
  return true;
}

void FirebaseUploader::reportDeviceStatus(const DeviceStatus &status, uint32_t sampledAt) {
  if (!_begun) return;
  const uint64_t nowEpoch = status.timedRunId ? epochMillis() : 0;
  portENTER_CRITICAL(&_statusLock);
  const uint64_t previousTimedEnd = status.timedRunId == _deviceStatus.timedRunId ? _deviceStatus.timedEndsAt : 0;
  _deviceStatus = status;
  if (nowEpoch) _deviceStatus.timedEndsAt = previousTimedEnd ? previousTimedEnd : nowEpoch + status.remainingMs;
  _statusSampledAt = sampledAt;
  ++_statusRevision;
  portEXIT_CRITICAL(&_statusLock);
}

void FirebaseUploader::syncDeviceStatus() {
  portENTER_CRITICAL(&_statusLock);
  const uint32_t revision = _statusRevision;
  const uint32_t sampledAt = _statusSampledAt;
  const DeviceStatus status = _deviceStatus;
  portEXIT_CRITICAL(&_statusLock);
  if (revision == _statusSentRevision) return;
  if (status.phase == _statusAttemptedPhase && millis() - _statusAttemptedAt < _statusRetryMs) return;
  const uint32_t age = millis() - sampledAt;
  if (age > deviceStatusMaxAgeMs) return; // Latest-state telemetry never replays old snapshots.

  JsonDocument document;
  document["role"] = status.fan ? "fan" : "sensor";
  document["phase"] = devicePhaseName(status.phase);
  document["wifiConnected"] = status.wifiConnected;
  document["firebaseAuthenticated"] = status.firebaseAuthenticated;
  document["settingsCheckSeconds"] = status.settingsCheckSeconds;
  document["sampleIntervalSeconds"] = status.sampleIntervalSeconds;
  document["updatedAt"][".sv"] = "timestamp";
  if (status.hasPm25) document["pm25"] = status.pm25;
  if (status.fan) {
    document["pwmReady"] = status.pwmReady;
    document["pwmPercent"] = status.pwmPercent;
    document["pm25Threshold"] = status.pm25Threshold;
    document["rotatingAtStop"] = status.rotatingAtStop;
    if (status.rpm >= 0) document["rpm"] = status.rpm;
  }
  if (status.remainingMs > 0 || status.phase == DeviceStatus::Phase::Trial ||
      status.phase == DeviceStatus::Phase::Resting || status.phase == DeviceStatus::Phase::Timed) {
    document["remainingMs"] = age < status.remainingMs ? status.remainingMs - age : 0;
  }
  if (status.phase == DeviceStatus::Phase::Timed) {
    document["timedRunId"] = status.timedRunId;
    document["targetPwmPercent"] = status.targetPwmPercent;
    if (status.timedEndsAt) document["timedEndsAt"] = status.timedEndsAt;
  }
  String body;
  serializeJson(document, body);
  _statusAttemptedPhase = status.phase;
  const int code = httpRequest(*_dbClient, _host.c_str(), "PUT",
      "/deviceStatus/" + _deviceName + ".json?auth=" + _idToken + "&print=silent", body, nullptr);
  _statusAttemptedAt = millis();
  if (code >= 200 && code < 300) {
    _statusSentRevision = revision;
    _statusRetryMs = deviceStatusMinSendMs;
    _statusErrorLog.seen = false;
  } else {
    _dbClient->stop();
    _statusRetryMs = deviceStatusRetryMs;
    if (_statusErrorLog.due(_statusAttemptedAt, 60000, true)) {
      Serial.printf("%s [STATUS] Firebase khong nhan trang thai (HTTP %d), se thu lai.\n", LogTimestamp().c_str(), code);
    }
  }
}

void FirebaseUploader::syncRemoteDust(const char *source) {
  const uint64_t epoch = epochMillis();
  const uint32_t uptime = millis();
  const String base = "https://" + _host + "/sensorData.json?";
  const String auth = "&auth=" + _idToken;
  JsonDocument document;
  DustHttpResult result{0, "clock_pending"};
  bool switchedToRecent = false;
  if (epoch && (!_dustIndexMissing || uptime - _lastDustIndexProbe >= remoteDustIndexProbeMs)) {
    _lastDustIndexProbe = uptime;
    result = fetchDust(*_dbClient, base + "orderBy=%22deviceName%22&equalTo=%22" + source +
                       "%22&limitToLast=1" + auth, false, document);
    if (result.failure && strcmp(result.failure, "missing_device_index") == 0) {
      switchedToRecent = !_dustIndexMissing;
      if (switchedToRecent) Serial.println("[FAN-AUTO] Firebase thieu chi muc deviceName; thu doc qua khoa thoi gian.");
      _dustIndexMissing = true;
    } else if (!result.failure && _dustIndexMissing) {
      _dustIndexMissing = false;
      Serial.println("[FAN-AUTO] Da tim thay chi muc deviceName; da khoi phuc truy van theo thiet bi.");
    }
  }
  if (epoch && _dustIndexMissing) {
    char firstKey[9] = {};
    char lastKey[10] = {};
    cacheTimePrefix(firstKey, epoch - remoteDustMaxAgeMs);
    cacheTimePrefix(lastKey, epoch + remoteDustClockSkewMs);
    lastKey[8] = '~'; // After all push IDs in the last millisecond, before metadata keys.
    result = fetchDust(*_dbClient, base + "orderBy=%22%24key%22&startAt=%22" + firstKey +
                       "%22&endAt=%22" + lastKey + "%22&limitToLast=48" + auth, true, document);
  }

  const char *failure = result.failure;
  if (!failure) {
    RemoteDust sample;
    const JsonVariantConst reading = latestDustReading(document, source);
    const JsonVariantConst pm = reading["sensors"]["PM"];
    const JsonVariantConst recordedAt = reading["timestamp"];
    const uint32_t timestamp = recordedAt.is<uint32_t>() ? recordedAt.as<uint32_t>() : 0;
    const uint64_t sampleTime = uint64_t(timestamp) * 1000;
    const uint64_t now = epochMillis();
    if (timestamp > 1700000000 && now && sampleTime <= now + remoteDustClockSkewMs && now < sampleTime + remoteDustMaxAgeMs &&
        pm["ok"].is<bool>() && pm["ok"].as<bool>() && pm["pm2_5"].is<uint16_t>()) {
      memcpy(sample.source, source, sizeof(sample.source));
      sample.timestamp = timestamp;
      sample.receivedAt = millis();
      sample.ageWhenReceived = now > sampleTime ? now - sampleTime : 0;
      sample.pm25 = pm["pm2_5"].as<uint16_t>();
    }
    portENTER_CRITICAL(&_settingsLock);
    _remoteDust = sample;
    portEXIT_CRITICAL(&_settingsLock);
    if (!sample.timestamp) failure = reading.isNull() ? "source_not_found" : "invalid_or_stale_sample";
  } // A failed request leaves the previous measurement available until it expires.

  const uint32_t now = millis();
  const auto recovery = _dustReadStats.record(!failure, now);
  if (failure) {
    if (_dustErrorLog.due(now, remoteDustErrorLogMs, true)) {
      Serial.printf("[FAN-AUTO] Chua co PM2.5 tu Firebase (HTTP %d, reason=%s, %lu lan); thu lai sau %lu giay.\n",
                    result.status, failure, static_cast<unsigned long>(_dustReadStats.streak),
                    static_cast<unsigned long>(RemoteDustPollMs / 1000));
    }
  } else {
    _dustErrorLog.seen = false;
    if (recovery.failures) {
      Serial.printf("[FAN-AUTO] Da doc lai PM2.5 sau %lu lan thu.\n", static_cast<unsigned long>(recovery.failures));
    } else if (switchedToRecent) {
      Serial.println("[FAN-AUTO] Da doc duoc PM2.5 qua khoa thoi gian.");
    }
  }
}

// ====================== HTTP helpers (chi goi trong task phu) ======================

int FirebaseUploader::httpRequest(WiFiClientSecure &client, const char *host,
                                  const char *method, const String &path,
                                  const String &body, String *response) {
  RequestTrace trace(++_requestId, method);
  auto finish = [&](int code, const char *failure) {
    trace.bodyRead = response ? response->length() : trace.bodyRead;
    trace.end(&client, code >= 200 && code < 300, failure, response ? *response : String());
    return code;
  };
  // setTimeout cua WiFiClientSecure nhan GIAY, khong phai ms.
  // Chi connect lai khi socket da bi dong; neu con song thi tai su dung TLS.
  if (!client.connected()) {
    if (!client.connect(host, 443)) {
      return finish(0, stageNames[Connect]);
    }
  } else {
    trace.reused = true;
  }
  client.setTimeout(2);

  trace.next(WriteHeaders);
  trace.wroteHeader(client.printf("%s %s HTTP/1.1\r\n", method, path.c_str()),
                    strlen(method) + path.length() + 12);
  trace.wroteHeader(client.printf("Host: %s\r\n", host), strlen(host) + 8);
  trace.wroteHeader(client.print("Content-Type: application/json\r\n"), sizeof("Content-Type: application/json\r\n") - 1);
  trace.wroteHeader(client.printf("Content-Length: %u\r\n", body.length()),
                    18 + String(body.length()).length());
  trace.wroteHeader(client.print("Connection: keep-alive\r\n\r\n"), sizeof("Connection: keep-alive\r\n\r\n") - 1);
  trace.next(WriteBody);
  trace.bodyExpected = body.length();
  if (body.length() > 0 && (trace.bodyWritten = client.print(body)) != body.length()) {
    return finish(0, stageNames[WriteBody]);
  }

  trace.next(Wait);
  const unsigned long deadline = millis() + 8000;
  while (!client.available() && client.connected() && millis() < deadline) {
    delay(1);
  }
  if (!client.available()) {
    trace.waitExpired = millis() >= deadline;
    trace.reason = trace.waitExpired ? "no_response_deadline" : "connection_ended_before_response";
    return finish(0, trace.headerShort ? stageNames[WriteHeaders] : stageNames[Wait]);
  }

  trace.next(Status);
  String statusLine = client.readStringUntil('\n');
  trace.statusRead = statusLine.length();
  int code = 0;
  int sp1 = statusLine.indexOf(' ');
  if (sp1 > 0) {
    code = statusLine.substring(sp1 + 1, sp1 + 4).toInt();
  }

  trace.httpStatus = code;
  trace.malformed = code == 0 || !statusLine.startsWith("HTTP/") || !statusLine.endsWith("\r");
  trace.next(Headers);
  int contentLength = 0;
  bool hasContentLength = false;
  bool connectionClose = false;
  while (millis() < deadline) {
    if (!client.available()) {
      if (!client.connected()) {
        break;
      }
      delay(1);
      continue;
    }
    String line = client.readStringUntil('\n');
    trace.observeHeader(line);
    if (line == "\r" || line.length() == 0) {
      break;
    }
    String lower = line;
    lower.toLowerCase();
    if (lower.startsWith("content-length:")) {
      contentLength = lower.substring(15).toInt();
      trace.responseExpected = contentLength;
      hasContentLength = true;
    } else if (lower.startsWith("connection:") && lower.indexOf("close") >= 0) {
      connectionClose = true;
    }
  }

  trace.next(Body);
  if (response != nullptr) {
    response->remove(0);
    if (hasContentLength && contentLength > 0) {
      unsigned long bodyDeadline = millis() + 2000;
      while ((int)response->length() < contentLength && millis() < bodyDeadline) {
        if (client.available()) {
          response->concat((char)client.read());
        } else {
          delay(1);
        }
      }
      if ((int)response->length() < contentLength) {
        trace.reason = "response_body_incomplete_deadline";
        return finish(0, stageNames[Body]);
      }
    } else if (connectionClose) {
      while (client.connected() || client.available()) {
        if (client.available()) {
          response->concat((char)client.read());
        } else {
          delay(1);
        }
        if (millis() >= deadline) {
          break;
        }
      }
    }
  } else if (hasContentLength) {
    for (int i = 0; i < contentLength && millis() < deadline; ++i) {
      while (!client.available() && client.connected() && millis() < deadline) {
        delay(1);
      }
      if (client.available()) {
        client.read();
        ++trace.bodyRead;
      }
    }
  }

  trace.capture(client);
  if (connectionClose) {
    client.stop();
  }
  if (trace.headerShort || trace.bodyWritten != trace.bodyExpected || trace.malformed || !trace.headersComplete) {
    client.stop(); return finish(0, "incomplete_http_response");
  }
  return finish(code, trace.headerShort ? stageNames[WriteHeaders] :
                code == 0 ? stageNames[Status] : !trace.headersComplete ? stageNames[Headers] : "http_status");
}

// POST /v1/accounts:signUp?key=API_KEY  body {}
// -> idToken trong response JSON. Parse thu cong bang indexOf cho gon,
// khoi can keo ArduinoJson vao.
void FirebaseUploader::signInAnonymously() {
  RequestTrace trace(++_requestId, "AUTH");
  if (FIREBASE_VERBOSE_LOG) Serial.printf("%s Firebase id=%lu kind=AUTH reason=%s previous_auth_streak=%lu\n",
                LogTimestamp().c_str(), static_cast<unsigned long>(_requestId), _authReason,
                static_cast<unsigned long>(_authStats.streak));
  WiFiClientSecure client;
  client.setInsecure();
  auto finish = [&](bool ok, const char *failure, const String &body) {
    trace.end(&client, ok, failure, body);
    recordResult("AUTH", _authStats, ok);
    if (!ok) _authReason = "retry_after_auth_failure";
  };

  if (!client.connect(AUTH_HOST, 443)) {
    finish(false, stageNames[Connect], String());
    return;
  }
  client.setTimeout(8); // giay; chi goi sau khi socket da mo

  String path = String("/v1/accounts:signUp?key=") + _apiKey;
  trace.next(WriteHeaders);
  trace.wroteHeader(client.printf("POST %s HTTP/1.1\r\n", path.c_str()), path.length() + 16);
  trace.wroteHeader(client.printf("Host: %s\r\n", AUTH_HOST), strlen(AUTH_HOST) + 8);
  trace.wroteHeader(client.print("Content-Type: application/json\r\n"), sizeof("Content-Type: application/json\r\n") - 1);
  trace.wroteHeader(client.print("Content-Length: 2\r\n"), 19);
  // Preserve the original single combined header/body write and attribute its
  // time to write_body; accepted byte counts split at the header boundary.
  trace.next(WriteBody);
  const size_t combinedWritten = client.print("Connection: close\r\n\r\n{}");
  trace.wroteHeader(combinedWritten < 21 ? combinedWritten : 21, 21);
  trace.bodyExpected = 2;
  trace.bodyWritten = combinedWritten > 21 ? combinedWritten - 21 : 0;

  trace.next(Wait);
  unsigned long deadline = millis() + 8000;
  while (client.connected() && !client.available() && millis() < deadline) {
    delay(1);
  }
  trace.waitExpired = millis() >= deadline;
  trace.next(Status);
  String statusLine;
  bool hadStatus = false;
  if (client.available()) {
    hadStatus = true;
    statusLine = client.readStringUntil('\n');
  }
  trace.statusRead = statusLine.length();
  const int sp = statusLine.indexOf(' ');
  trace.httpStatus = sp > 0 ? statusLine.substring(sp + 1, sp + 4).toInt() : 0;
  trace.malformed = !statusLine.startsWith("HTTP/") || !statusLine.endsWith("\r");
  trace.next(Headers);
  while (client.connected() || client.available()) {
    String line = client.readStringUntil('\n');
    trace.observeHeader(line);
    if (line == "\r" || line.length() == 0) {
      break;
    }
  }
  trace.next(Body);
  String body = client.readString();
  trace.bodyRead = body.length();
  trace.capture(client); // lastError must be captured before application stop().
  client.stop();

  if (statusLine.indexOf(" 200") < 0) {
    if (!hadStatus) trace.reason = trace.waitExpired ? "no_response_deadline" : "no_status_received";
    const char *failure = trace.headerShort ? stageNames[WriteHeaders] :
        trace.bodyWritten != trace.bodyExpected ? stageNames[WriteBody] :
        !hadStatus ? stageNames[Wait] : trace.httpStatus == 0 ? stageNames[Status] :
        !trace.headersComplete ? stageNames[Headers] : "http_status";
    finish(false, failure, body);
    return;
  }

  trace.next(Token);
  int p = body.indexOf("\"idToken\"");
  if (p < 0) {
    finish(false, body.length() == 0 ? stageNames[Body] : stageNames[Token], body);
    return;
  }
  int q1 = body.indexOf('"', body.indexOf(':', p) + 1);
  int q2 = body.indexOf('"', q1 + 1);
  _idToken = body.substring(q1 + 1, q2);
  _authed = _idToken.length() > 0;
  finish(_authed, stageNames[Token], body);
}
