#ifndef FIREBASE_UPLOADER_H
#define FIREBASE_UPLOADER_H

#include <Arduino.h>
#include "DeviceSettings.h"
#include "DeviceStatus.h"
#include "FirebaseDiagnostics.h"
#include "OfflineQueue.h"

class WiFiClientSecure;

// Ghi LittleFS truoc khi gui HTTPS; PATCH bang push ID co dinh, ACK sau 2xx.
// Can bat Anonymous Auth va cau hinh rules chi cho phep truy cap can thiet.
// Moi ban ghi gom deviceName, location, sensors hoac fanRpm, RSSI va timestamp.
// Task mang xu ly dang nhap/gui; loop() chi cap nhat ban du lieu cho gui.
class FirebaseUploader {
public:
  static constexpr uint32_t RemoteDustPollMs = 10000;

  FirebaseUploader(const char *apiKey, const char *databaseUrl,
                   const char *deviceName, const char *location);

  // Goi mot lan trong setup() de tao task mang va TLS client.
  void begin();

  // Dat ten truoc khi begin(), vi du dung MAC ESP32 de phan biet thiet bi.
  void setDeviceName(const String &deviceName) { _deviceName = deviceName; }

  // Goi ca khi offline. Cache theo chu ky cua thiet bi.
  void handle(bool hasDht, float temperature, float humidity,
              bool hasLux, float lux, bool hasPm, uint16_t pm1_0,
              uint16_t pm2_5, uint16_t pm10, bool dhtStale);
  void handleFan(int32_t rpm);
  DeviceSettings settings(bool *receivedThisBoot = nullptr);
  bool readRemoteDust(const char *source, uint16_t &pm25, uint32_t &sampleStamp);
  struct FanRunNow {
    uint64_t issuedAt;
    uint64_t runId;
    uint32_t dutyPercent;
    uint32_t durationMinutes;
    bool revoked;
  };
  bool takeFanRunNow(FanRunNow &command);
  void reportDeviceStatus(const DeviceStatus &status, uint32_t sampledAt);

  // Trang thai dang nhap, khong dam bao ket noi mang hay gui thanh cong.
  bool isReady() const { return _authed; }
  // Moc millis() lan lay mau/thu ghi cache, khong phai luc gui thanh cong.
  unsigned long lastPushMs() const { return _lastPush; }
  unsigned long successCount() const { return _okCount; }
  unsigned long failCount() const { return _failCount; }

private:
  // Task tren core 0: peek journal, dang nhap, PATCH, roi checkpoint ACK.
  static void networkTask(void *arg);
  void networkLoop();
  void beginOfflineQueue();
  void cacheReading(CachedReading reading, uint32_t intervalSeconds);
  void signInAnonymously();
  void syncSettings();
  void syncRemoteDust(const char *source);
  void syncDeviceStatus();
  void recordResult(const char *kind, FirebaseDiagnostics::Counters &stats, bool ok);
  void logSummary();
  // Worker-owned request counters; storage counters are protected by _mutex.
  FirebaseDiagnostics::Counters _postStats, _authStats;
  FirebaseDiagnostics::Interval _summaryInterval;
  FirebaseDiagnostics::Counters _dustReadStats;
  FirebaseDiagnostics::Interval _dustErrorLog;
  uint32_t _lastDustIndexProbe = 0;
  bool _dustIndexMissing = false;
  uint32_t _requestId = 0;
  const char *_authReason = "initial_no_token";
  int httpRequest(WiFiClientSecure &client, const char *host,
                  const char *method, const String &path,
                  const String &body, String *response);

  const char *_apiKey;
  const char *_databaseUrl;
  String _deviceName;
  const char *_location;
  DeviceSettings _settings;
  bool _receivedSettings = false;
  bool _settingsPersistPending = false;
  FanRunNow _pendingFanRunNow{};
  uint64_t _lastFanRunNowAt = 0;
  struct RemoteDust {
    char source[18] = {};
    uint32_t timestamp = 0;
    uint32_t receivedAt = 0;
    uint32_t ageWhenReceived = 0;
    uint16_t pm25 = 0;
  } _remoteDust;
  portMUX_TYPE _settingsLock = portMUX_INITIALIZER_UNLOCKED;
  portMUX_TYPE _statusLock = portMUX_INITIALIZER_UNLOCKED;
  DeviceStatus _deviceStatus;
  uint32_t _statusSampledAt = 0;
  uint32_t _statusRevision = 0;
  uint32_t _statusSentRevision = 0;
  uint32_t _statusAttemptedAt = 0;
  DeviceStatus::Phase _statusAttemptedPhase = DeviceStatus::Phase::Settings;
  uint32_t _statusRetryMs = 0;
  FirebaseDiagnostics::Interval _statusErrorLog;
  uint32_t _authenticatedAt = 0;
  // 0 truoc mau dau tien. Gui mot mau ngay khi chu ky thay doi.
  uint32_t _lastSampleIntervalSeconds = 0;
  bool _lastSampleWasFan = false;

  String _host;
  String _idToken;

  // Mutex chi bao ve LittleFS/checkpoint, khong bao gio giu khi goi mang.
  OfflineQueue *_queue = nullptr;
  uint32_t _bootId = 0;
  uint32_t _cacheWriteFailures = 0;
  uint64_t _replayFrom = 0;
  SemaphoreHandle_t _mutex;

  volatile unsigned long _lastPush;
  volatile unsigned long _okCount;
  volatile unsigned long _failCount;
  bool _begun;
  volatile bool _authed;
  WiFiClientSecure *_dbClient;
};

#endif // FIREBASE_UPLOADER_H
