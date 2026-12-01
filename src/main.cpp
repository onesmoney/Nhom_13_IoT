#include <Arduino.h>
#include <esp_timer.h>
#include <hal/gpio_ll.h>
#include <WiFiProvisioner.h>
#include "DhtSensor.h"
#include "Bh1750Sensor.h"
#include "Pms7003Sensor.h"
#include "DustFanController.h"
#include "FanStartup.h"
#include "StatusDisplay.h"
#include "RgbLed.h"
#include "ClockTime.h"
#include "FirebaseUploader.h"
#include "LogTimestamp.h"

// Cau hinh AP: ten + mat khau (toi thieu 8 ky tu) khi mo trang cau hinh WiFi.
// LED trang thai mac dinh o GPIO 2 (LED tren board ESP32 DevKit);
// truyen -1 lam tham so cuoi de tat LED, hoac doi chan khac.
WiFiProvisioner provisioner("Nhom13_IoT_Setup", "12345678");

// Cap 3.3V vao GPIO32 luc khoi dong/reset de cho phep SmartConfig.
// INPUT_PULLDOWN giu chan o LOW khi khong cap dien ap.
const uint8_t SMARTCONFIG_TRIGGER_PIN = 32;

// DHT11: DATA cai o D4 (GPIO 4), doc moi 3 giay.
const uint8_t DHT_PIN = 4;
DhtSensor dhtSensor(DHT_PIN, 3000);

// Cam bien BH1750 I2C 5 chan: SDA=GPIO21, SCL=GPIO22, ADDR de ho/noi GND -> 0x23
Bh1750Sensor bh1750(0x23, 21, 22, 1000);

// KY-016: R=GPIO27, G=GPIO26, B=GPIO25, cathode chung noi GND.
RgbLed rgbLed(27, 26, 25);

// Cam bien bui PMS7003 qua UART2: PMS TX -> GPIO17, PMS RX -> GPIO16 (tuy
// chon), VCC -> 5V/VIN, GND chung. Khong dung chung chan voi BH1750/OLED.
Pms7003Sensor pms7003(Serial2, 17, 16);
DustFanController dustFan;
FanStartup fanStartup;
DeviceSettings dustFanSettings;
bool pmsActive = false;
bool automaticFan = false;

// GPIO33 keo PWM cua quat xuong GND qua MOSFET open-drain, nen dao duty.
// Kenh 4 dung timer LEDC rieng voi cac kenh 0-2 cua RGB.
constexpr uint8_t FAN_PWM_PIN = 33;
constexpr uint8_t FAN_PWM_CHANNEL = 4;
constexpr uint8_t FAN_PWM_BITS = 8;
constexpr uint32_t FAN_PWM_HZ = 25000;
constexpr uint8_t FAN_TACH_PIN = 34;
constexpr uint32_t FAN_TACH_SAMPLE_MS = 2000;
constexpr uint32_t FAN_STOP_SETTLE_MS = 15000;
constexpr uint32_t FAN_TACH_PULSES_PER_REVOLUTION = 2;
constexpr uint32_t FAN_TACH_MIN_LEVEL_US = 200;
constexpr uint32_t SETTINGS_BOOT_WAIT_MS = 15000;
bool fanPwmReady = false;
bool fanPwmAttached = false;
bool fanStopWarningSent = false;
uint32_t fanDuty = 0;
uint32_t fanDutyChangedAt = 0;
int32_t fanRpm = -1;
uint32_t fanTachPulses = 0;
uint32_t fanTachLastEdgeUs = 0;
int fanTachRawLevel = HIGH;
int fanTachStableLevel = HIGH;
portMUX_TYPE fanTachLock = portMUX_INITIALIZER_UNLOCKED;
bool sensorsActive = false;
bool waitingForSettings = true;
unsigned long settingsBootAt = 0;

// Man hinh OLED I2C 1.3 inch (128x64, SH1106, dia chi 0x3C), chung bus I2C
// voi BH1750: SDA=GPIO21, SCL=GPIO22
StatusDisplay oled(21, 22, 0x3C);

// Dong ho lay gio tu NTP (GMT+7), chi chay duoc khi da co WiFi
ClockTime clockTime(7 * 3600);

const bool FIREBASE_UPLOAD_ENABLED = true;

// Firebase Realtime Database: gui theo chu ky cau hinh rieng cua thiet bi.
// Can bat Anonymous sign-in trong Authentication tren Firebase Console.
// Moi ban ghi duoc append vao nhanh sensorData chung; deviceName la MAC
// cua ESP32 de phan biet cac thiet bi.
FirebaseUploader firebase(
    "AIzaSyDUAf2shvLwkoB-b2o_EU-bD_wi27LyhsU",
    "https://iot-ptit-13-default-rtdb.asia-southeast1.firebasedatabase.app",
    "ESP32 Node 13",    // deviceName tam, se thay bang MAC trong setup()
    "Lab IoT");         // location: vi tri dat thiet bi

unsigned long lastPortalPrint = 0;
unsigned long connectedAt = 0;   // thoi diem bat dau ket noi WiFi
const unsigned long IP_SHOW_MS = 5000; // hien IP 5 giay roi chuyen sang dong ho

// Callback gan vao WiFiProvisioner: chay ~100ms/lan ngay ca khi begin()
// dang cho, nen OLED cap nhat trang thai trong suot qua trinh ket noi.
// remainingSeconds >= 0 khi dang dem nguoc (WiFi cu / SmartConfig) -> hien
// so giay con lai + thanh progress; -1 khi portal mo hoac da ket noi.
void buildClimateLines(String &line1, String &line2);

bool setFanDuty(uint32_t percent) {
  if (!fanPwmReady || percent == fanDuty) return false;
  if (percent == 0 || percent == 100) {
    // Preload the GPIO latch before routing it back from LEDC. With the
    // open-drain MOSFET, GPIO HIGH holds the fan's PWM input LOW at 0%.
    digitalWrite(FAN_PWM_PIN, percent == 0 ? HIGH : LOW);
    if (fanPwmAttached) {
      ledcDetachPin(FAN_PWM_PIN);
      fanPwmAttached = false;
    }
    pinMode(FAN_PWM_PIN, OUTPUT);
  } else {
    if (!fanPwmAttached) {
      ledcAttachPin(FAN_PWM_PIN, FAN_PWM_CHANNEL);
      fanPwmAttached = true;
    }
    const uint32_t invertedDuty = ((100 - percent) * (1UL << FAN_PWM_BITS) + 50) / 100;
    ledcWrite(FAN_PWM_CHANNEL, invertedDuty);
  }
  fanDuty = percent;
  fanDutyChangedAt = millis();
  fanStopWarningSent = false;
  return true;
}

void IRAM_ATTR handleFanTachEdge() {
  const uint32_t nowUs = static_cast<uint32_t>(esp_timer_get_time());
  const int level = gpio_ll_get_level(&GPIO, static_cast<gpio_num_t>(FAN_TACH_PIN));
  portENTER_CRITICAL_ISR(&fanTachLock);
  if (level != fanTachRawLevel) {
    const uint32_t previousLevelUs = nowUs - fanTachLastEdgeUs;
    // Accept the previous level only after it survived the minimum duration.
    // Remembering the last accepted level avoids recounting through a glitch.
    if (previousLevelUs >= FAN_TACH_MIN_LEVEL_US && fanTachRawLevel != fanTachStableLevel) {
      fanTachStableLevel = fanTachRawLevel;
      if (fanTachStableLevel == LOW) ++fanTachPulses;
    }
    fanTachRawLevel = level;
    fanTachLastEdgeUs = nowUs;
  }
  portEXIT_CRITICAL_ISR(&fanTachLock);
}

uint32_t takeFanTachPulses() {
  portENTER_CRITICAL(&fanTachLock);
  const uint32_t pulses = fanTachPulses;
  fanTachPulses = 0;
  portEXIT_CRITICAL(&fanTachLock);
  return pulses;
}

void updateFanTachometer(bool enabled, bool pwmChanged) {
  static bool active = false;
  static bool tachDetected = false;
  static uint32_t windowStartedAt = 0;
  if (!enabled) {
    if (active) {
      detachInterrupt(FAN_TACH_PIN);
      active = false;
      tachDetected = false;
      fanRpm = -1;
    }
    return;
  }

  const uint32_t now = millis();
  if (!active || pwmChanged) {
    takeFanTachPulses();
    windowStartedAt = now;
    fanRpm = -1;
    if (!active) {
      pinMode(FAN_TACH_PIN, INPUT); // GPIO34 uses the external 3.3 V pull-up.
      fanTachRawLevel = digitalRead(FAN_TACH_PIN);
      fanTachStableLevel = fanTachRawLevel;
      fanTachLastEdgeUs = static_cast<uint32_t>(esp_timer_get_time());
      attachInterrupt(FAN_TACH_PIN, handleFanTachEdge, CHANGE);
      active = true;
    }
    return;
  }

  const uint32_t elapsedMs = now - windowStartedAt;
  if (elapsedMs < FAN_TACH_SAMPLE_MS) return;
  const uint32_t pulses = takeFanTachPulses();
  windowStartedAt = now;
  const uint64_t divisor = uint64_t(FAN_TACH_PULSES_PER_REVOLUTION) * elapsedMs;
  if (pulses > 0) {
    tachDetected = true;
    fanRpm = (pulses * 60000ULL + divisor / 2) / divisor;
  } else {
    // A missing tach signal is ambiguous. Report zero only after a known fan is turned off.
    fanRpm = (tachDetected && fanDuty == 0) ? 0 : -1;
  }
}

void logDeviceStatus(const DeviceStatus &status) {
  const char *wifi = status.wifiConnected ? "ket noi" : "mat ket noi";
  const char *firebaseState = !FIREBASE_UPLOAD_ENABLED ? "tat" :
      (status.firebaseAuthenticated ? "da xac thuc" : "cho ket noi");
  char dust[16] = "--";
  if (status.hasPm25) snprintf(dust, sizeof(dust), "%u ug/m3", static_cast<unsigned>(status.pm25));

  if (!status.fan) {
    Serial.printf("%s [STATUS] WiFi=%s | Firebase=%s | Vai tro=cam bien | PM2.5=%s | Chu ky gui %lu giay.\n",
                  LogTimestamp().c_str(), wifi, firebaseState, dust, static_cast<unsigned long>(status.sampleIntervalSeconds));
    return;
  }

  char pwm[8] = "loi";
  if (status.pwmReady) snprintf(pwm, sizeof(pwm), "%u%%", static_cast<unsigned>(status.pwmPercent));
  char rpm[16] = "--";
  if (status.rpm >= 0) snprintf(rpm, sizeof(rpm), "%ld", static_cast<long>(status.rpm));
  char action[144] = {};
  const auto threshold = static_cast<unsigned>(status.pm25Threshold);
  const auto left = static_cast<unsigned long>((status.remainingMs + 999) / 1000);
  switch (status.phase) {
    case DeviceStatus::Phase::Sensor:
    case DeviceStatus::Phase::Settings:
      snprintf(action, sizeof(action), "Cho nhan cau hinh.");
      break;
    case DeviceStatus::Phase::Manual:
      snprintf(action, sizeof(action), "Chinh tay; kiem tra cau hinh moi %u giay.", static_cast<unsigned>(status.settingsCheckSeconds));
      break;
    case DeviceStatus::Phase::Timed:
      snprintf(action, sizeof(action), "Dang chay hen gio; tro lai tu dong sau %02lu:%02lu.", left / 60, left % 60);
      break;
    case DeviceStatus::Phase::Waiting:
      if (left > 0) {
        const char *note = status.pwmPercent > 0 ? "Mat PM2.5; giam toc, dung sau" : "Cho PM2.5; chay du phong sau";
        snprintf(action, sizeof(action), "%s %02lu:%02lu neu chua co mau moi.", note, left / 60, left % 60);
      } else {
        snprintf(action, sizeof(action), "Cho mau PM2.5 hop le de dieu toc.");
      }
      break;
    case DeviceStatus::Phase::Idle:
      snprintf(action, sizeof(action), "Dang dung; bat khi PM2.5 dat %u ug/m3.", threshold);
      break;
    case DeviceStatus::Phase::Trial:
      snprintf(action, sizeof(action), "Dang chay thu; danh gia sau %02lu:%02lu; xet PWM theo mau moi (~%u giay).",
               left / 60, left % 60, static_cast<unsigned>(status.sampleIntervalSeconds));
      break;
    case DeviceStatus::Phase::Resting:
      snprintf(action, sizeof(action), "Dang nghi; thu lai sau %02lu:%02lu neu PM2.5 dat %u ug/m3.", left / 60, left % 60, threshold);
      break;
  }
  Serial.printf("%s [STATUS] WiFi=%s | Firebase=%s | Vai tro=quat | PWM=%s | RPM=%s | PM2.5=%s | %s\n",
                LogTimestamp().c_str(), wifi, firebaseState, pwm, rpm, dust, action);
}

void reportDeviceStatus(const DeviceSettings &settings, bool receivedSettings, bool freshPm, uint16_t pm25) {
  static FirebaseDiagnostics::Interval statusLog;
  static DeviceStatus lastReported;
  static uint32_t lastReportedAt = 0;
  static bool reported = false;
  const uint32_t now = millis();
  const bool printStatus = statusLog.due(now, 60000);

  DeviceStatus status;
  status.fan = settings.role == DeviceSettings::Role::Fan;
  status.wifiConnected = provisioner.isConnected();
  status.firebaseAuthenticated = FIREBASE_UPLOAD_ENABLED && status.wifiConnected && firebase.isReady();
  status.settingsCheckSeconds = settings.settingsCheckIntervalSeconds;
  status.hasPm25 = freshPm;
  status.pm25 = pm25;
  if (status.fan) {
    status.pwmReady = fanPwmReady;
    status.pwmPercent = fanDuty;
    status.rpm = fanRpm;
    status.rotatingAtStop = fanStopWarningSent && fanRpm > 0 && dustFan.state() == DustFanController::State::Resting;
    if (receivedSettings) status.phase = DeviceStatus::Phase::Manual;
    if (automaticFan) {
      status.pm25Threshold = settings.fanPm25Threshold;
      status.sampleIntervalSeconds = (settings.fanDustSource[0] ? FirebaseUploader::RemoteDustPollMs :
           DustFanController::SampleIntervalMs) / 1000;
      switch (dustFan.state()) {
        case DustFanController::State::Waiting:
          status.phase = DeviceStatus::Phase::Waiting;
          status.remainingMs = dustFan.waitRemainingMs(now);
          break;
        case DustFanController::State::Idle: status.phase = DeviceStatus::Phase::Idle; break;
        case DustFanController::State::Running:
          status.phase = DeviceStatus::Phase::Trial;
          status.remainingMs = dustFan.trialRemainingSeconds(now, settings.fanTrialMinutes) * 1000;
          break;
        case DustFanController::State::Slowing:
          status.phase = DeviceStatus::Phase::Waiting;
          status.remainingMs = dustFan.slowdownRemainingMs(now);
          break;
        case DustFanController::State::Resting:
          status.phase = DeviceStatus::Phase::Resting;
          status.remainingMs = dustFan.restRemainingMs(now);
          break;
        case DustFanController::State::Fallback:
          status.phase = DeviceStatus::Phase::Trial;
          status.remainingMs = dustFan.fallbackRemainingMs(now);
          break;
        case DustFanController::State::Timed:
          status.phase = DeviceStatus::Phase::Timed;
          status.remainingMs = dustFan.timedRemainingMs(now);
          status.timedRunId = dustFan.timedRunId();
          status.targetPwmPercent = dustFan.timedDuty();
          break;
      }
    }
  } else {
    status.phase = waitingForSettings ? DeviceStatus::Phase::Settings : DeviceStatus::Phase::Sensor;
    status.sampleIntervalSeconds = settings.pushIntervalSeconds;
  }

  const uint32_t elapsed = now - lastReportedAt;
  const uint32_t expectedMs = elapsed < lastReported.remainingMs ? lastReported.remainingMs - elapsed : 0;
  const bool newDeadline = status.remainingMs > expectedMs + 1000;
  if (FIREBASE_UPLOAD_ENABLED && (printStatus || !reported || !status.sameState(lastReported) || newDeadline)) {
    firebase.reportDeviceStatus(status, now);
    lastReported = status;
    lastReportedAt = now;
    reported = true;
  }
  if (printStatus) logDeviceStatus(status);
}

// Also serviced by the provisioning callback while setup() waits for Wi-Fi.
void runDeviceRole() {
  clockTime.handle();
  bool receivedThisBoot = false;
  const DeviceSettings settings = firebase.settings(&receivedThisBoot);
  waitingForSettings = FIREBASE_UPLOAD_ENABLED && !receivedThisBoot &&
      millis() - settingsBootAt < SETTINGS_BOOT_WAIT_MS;
  const bool fanRole = settings.role == DeviceSettings::Role::Fan;
  const bool useDust = receivedThisBoot && settings.usesDustControl();
  if (useDust && (!automaticFan || !settings.sameDustControl(dustFanSettings))) {
    dustFan.resetMeasurement();
    dustFanSettings = settings;
  } else if (!useDust && automaticFan) {
    dustFan = DustFanController{};
  }
  automaticFan = useDust;
  const bool localDust = useDust && !settings.fanDustSource[0];
  const bool needPms = (!fanRole && !waitingForSettings) || localDust;
  if (needPms != pmsActive) {
    if (needPms) pms7003.begin();
    else Serial2.end();
    pmsActive = needPms;
  }
  if (pmsActive) pms7003.handle();

  bool hasFreshPm = pmsActive && pms7003.hasReading() && !pms7003.isStale();
  uint16_t pm25 = pms7003.pm2_5();
  uint32_t requestedDuty = fanRole && receivedThisBoot ? settings.fanDutyPercent : 0;
  if (useDust) {
    const uint32_t now = millis();
    uint32_t stamp = now - pms7003.dataAgeMs();
    if (!localDust) hasFreshPm = firebase.readRemoteDust(settings.fanDustSource, pm25, stamp);
    const auto previous = dustFan.state();
    FirebaseUploader::FanRunNow command{};
    if (firebase.takeFanRunNow(command)) {
      if (command.revoked) {
        dustFan.cancelTimedRun();
      } else if (fanPwmReady) {
        if (command.runId) dustFan.setTimedDuty(now, command.runId, command.dutyPercent);
        else dustFan.runNow(now, command.dutyPercent, command.durationMinutes, command.issuedAt);
      }
    }
    requestedDuty = dustFan.update(now, hasFreshPm, pm25, stamp, settings.fanPm25Threshold, settings.fanTrialMinutes);
    if (previous != DustFanController::State::Resting && dustFan.state() == DustFanController::State::Resting) {
      Serial.printf("%s [FAN-AUTO] PM2.5 khong giam du; lenh PWM=0%%; nghi 30 phut.\n", LogTimestamp().c_str());
    }
  }
  const bool gentleStart = settings.fanStartMode == DeviceSettings::FanStartMode::Gentle;
  const bool pwmChanged = setFanDuty(fanStartup.update(millis(), requestedDuty, gentleStart));
  updateFanTachometer(fanRole, pwmChanged);
  if (useDust && dustFan.state() == DustFanController::State::Resting && fanDuty == 0 && !fanStopWarningSent &&
      fanRpm > 0 && millis() - fanDutyChangedAt >= FAN_STOP_SETTLE_MS) {
    fanStopWarningSent = true;
    Serial.printf("%s [FAN-AUTO] Da ra lenh PWM=0%% nhung Tach van do %ld RPM. Kiem tra muc LOW tai chan PWM cua quat.\n",
                  LogTimestamp().c_str(), static_cast<long>(fanRpm));
  }
  reportDeviceStatus(settings, receivedThisBoot, hasFreshPm, pm25);
  if (fanRole || waitingForSettings) {
    if (FIREBASE_UPLOAD_ENABLED && fanRole && receivedThisBoot && fanRpm >= 0) {
      firebase.handleFan(fanRpm);
    }
    sensorsActive = false;
    rgbLed.setEnabled(false);
    return;
  }

  if (!sensorsActive) {
    dhtSensor.begin();
    bh1750.begin();
    sensorsActive = true;
  }
  dhtSensor.handle();
  bh1750.handle();
  rgbLed.setColor(settings.rgbColor);
  rgbLed.setEnabled(bh1750.hasReading() && bh1750.dataAgeMs() <= 3000 &&
                    bh1750.lux() < settings.lightThresholdLux);
  rgbLed.update();
  if (FIREBASE_UPLOAD_ENABLED) {
    firebase.handle(dhtSensor.hasUploadReading(), dhtSensor.uploadTemperature(),
                    dhtSensor.uploadHumidity(), bh1750.hasReading(), bh1750.lux(),
                    hasFreshPm, pms7003.pm1_0(), pms7003.pm2_5(), pms7003.pm10(),
                    dhtSensor.isUploadReadingStale());
  }
}

void oledProgress(int remainingSeconds) {
  runDeviceRole();
  if (!oled.isReady() || oled.isPaused()) {
    return;
  }
  if (provisioner.isConnected()) {
    // Da online: ghi nhan thoi diem ket noi. Chi ve man INFO trong 3s dau;
    // sau do oledUpdateSensors() lo man hinh dong ho, khong de ham nay
    // ve ONLINE nua (tranh 2 màn thay nhau -> nhay).
    if (connectedAt == 0) {
      connectedAt = millis();
    }
    if (millis() - connectedAt < IP_SHOW_MS) {
      oled.update(StatusDisplay::WIFI_ONLINE, WiFi.SSID(), WiFi.RSSI(),
                  WiFi.localIP().toString());
    }
  } else {
    connectedAt = 0;
    StatusDisplay::WifiMode mode;
    String ssid;
    String ip;
    if (provisioner.isPortalActive()) {
      mode = StatusDisplay::WIFI_PORTAL;
      ssid = "Nhom13_IoT_Setup";
      ip = "192.168.4.1";
    } else if (provisioner.isSmartConfigActive()) {
      mode = StatusDisplay::WIFI_SMARTCONFIG;
    } else {
      mode = StatusDisplay::WIFI_CONNECTING;
    }
    String line1;
    String line2;
    buildClimateLines(line1, line2);
    oled.update(mode, ssid, 0, ip, &line1, &line2, remainingSeconds);
  }
}

// Hai dong duoi: nhiet do/do am (DHT11) + anh sang (BH1750).
void buildClimateLines(String &line1, String &line2) {
  if (!sensorsActive) {
    line1 = waitingForSettings ? "Dang doc cau hinh" : "Dieu khien quat";
    if (automaticFan) {
      switch (dustFan.state()) {
        case DustFanController::State::Waiting:
          line1 = "Cho PM2.5: " + String((dustFan.waitRemainingMs(millis()) + 59999) / 60000) + " ph";
          break;
        case DustFanController::State::Idle: line1 = "Quat: Bui thap"; break;
        case DustFanController::State::Running: line1 = "Quat: Tu dong"; break;
        case DustFanController::State::Slowing:
          line1 = "Giam toc: " + String((dustFan.slowdownRemainingSeconds(millis()) + 59) / 60) + " ph";
          break;
        case DustFanController::State::Resting:
          line1 = "Quat: Nghi " + String(dustFan.restMinutes(millis())) + " ph";
          break;
        case DustFanController::State::Fallback: line1 = "Quat: Du phong"; break;
        case DustFanController::State::Timed: line1 = "Quat: Hen gio"; break;
      }
    }
    if (!waitingForSettings) {
      line2 = fanPwmReady ? "PWM:" + String(fanDuty) + "%" : "PWM:loi";
      line2 += fanRpm >= 0 ? " RPM:" + String(fanRpm) : " RPM:--";
    }
    return;
  }
  if (dhtSensor.hasReading()) {
    line1 = "ND:" + String(dhtSensor.temperature(), 1) + "C DA:" +
            String(dhtSensor.humidity(), 0) + "%";
    if (dhtSensor.dataAgeMs() > 5000) {
      line1 = "DHT: du lieu cu";
    }
  } else {
    line1 = "ND:--C DA:--%";
  }
  if (bh1750.isReady() && bh1750.hasReading()) {
    line2 = "AS:" + String(bh1750.lux(), 0) + " lux";
  } else {
    line2 = bh1750.isReady() ? "BH1750: cho du lieu" : "BH1750: loi day";
  }
}

// Hai dong giua trong che do dong ho: bui min PMS7003 (ug/m3).
void buildPmLines(String &line1, String &line2) {
  if (!sensorsActive) return;
  if (!pms7003.hasReading()) {
    line1 = "PMS7003: cho du lieu";
    line2 = "";
  } else if (pms7003.isStale()) {
    line1 = "PMS7003: du lieu cu";
    line2 = "Kiem tra day/nguon 5V";
  } else {
    line1 = "PM1:" + String(pms7003.pm1_0()) + " PM2.5:" +
            String(pms7003.pm2_5());
    if (line1.length() > 21) {
      line1.replace(" PM2.5:", "PM2.5:");
    }
    line2 = "PM10:" + String(pms7003.pm10()) + " ug/m3";
  }
}

// 3 giay dau giu man hinh IP; sau do hien dong ho va ca 4 dong cam bien.
// StatusDisplay tu loc thay doi de tranh gui lai buffer khi noi dung khong doi.
void oledUpdateSensors() {
  if (!oled.isReady() || oled.isPaused()) {
    return;
  }
  String line1;
  String line2;
  String pmLine1;
  String pmLine2;
  buildClimateLines(line1, line2);
  buildPmLines(pmLine1, pmLine2);

  // Trong 3s dau sau ket noi: van hien man INFO, chi thay 2 dong duoi
  if (millis() - connectedAt < IP_SHOW_MS) {
    oled.update(StatusDisplay::WIFI_ONLINE, WiFi.SSID(), WiFi.RSSI(),
                WiFi.localIP().toString(), &line1, &line2);
    return;
  }

  // Qua 3s: man hinh dong ho. Gio lay moi lan, chi day len man hinh khi phut
  // hoac giay doi (dau ":" nhay theo giay) -> nhay dung 1s moi nhay.
  char timeBuf[8];
  char dateBuf[8];
  clockTime.getTime(timeBuf, sizeof(timeBuf)); // "HH:MM"
  clockTime.getDate(dateBuf, sizeof(dateBuf)); // "DD/MM"
  struct tm t;
  int blinkSec = getLocalTime(&t, 50) ? t.tm_sec : -1;

  oled.update(StatusDisplay::WIFI_CLOCK, WiFi.SSID(), WiFi.RSSI(),
              WiFi.localIP().toString(), &line1, &line2, -1,
              timeBuf, dateBuf, blinkSec, &pmLine1, &pmLine2);
}

void pauseOled() {
  provisioner.setProgressCallback(nullptr);
  oled.pause();
}

void resumeOled() {
  if (!oled.isPaused()) {
    return;
  }
  oled.resume();
  connectedAt = 0;
  provisioner.setProgressCallback(oledProgress);
  oledProgress(-1);
}

void setup() {
  // Giu dau ra cua module IRF520 cu o trang thai tat.
  pinMode(13, OUTPUT);
  digitalWrite(13, LOW);
  Serial.begin(115200);
  Serial.println("ESP32 khoi dong thanh cong!");
  digitalWrite(FAN_PWM_PIN, HIGH); // Hold the fan input at 0% before starting LEDC.
  pinMode(FAN_PWM_PIN, OUTPUT);
  fanPwmReady = ledcSetup(FAN_PWM_CHANNEL, FAN_PWM_HZ, FAN_PWM_BITS) == FAN_PWM_HZ;
  if (!fanPwmReady) {
    Serial.println("[FAN] Loi khoi tao PWM 25 kHz.");
  }
  settingsBootAt = millis();
  rgbLed.begin();

  // Dung dia chi MAC phan cung lam deviceName trong moi payload Firebase.
  // WiFi.macAddress() doc duoc truoc khi ket noi WiFi va tra ve dang AA:BB:CC:DD:EE:FF.
  const String deviceMac = WiFi.macAddress();
  firebase.setDeviceName(deviceMac);
  Serial.println("Firebase deviceName (MAC): " + deviceMac);

  pinMode(SMARTCONFIG_TRIGGER_PIN, INPUT_PULLDOWN);
  const bool allowSmartConfig = digitalRead(SMARTCONFIG_TRIGGER_PIN) == HIGH;
  Serial.printf("GPIO%d=%s -> SmartConfig %s neu WiFi da luu ket noi that bai.\n",
                SMARTCONFIG_TRIGGER_PIN, allowSmartConfig ? "HIGH" : "LOW",
                allowSmartConfig ? "DUOC BAT" : "BI BO QUA");

  oled.begin();        // Wire(21,22) dung chung voi BH1750 o vai tro cam bien
  clockTime.begin();   // dong bo NTP, se lay gio khi WiFi ket noi
  // Bat OLED ngay tu dau de hien trang thai ket noi, SmartConfig va AP portal.
  // Khong pause trong qua trinh provisioning; callback se cap nhat man hinh.
  provisioner.setProgressCallback(oledProgress);
  if (FIREBASE_UPLOAD_ENABLED) {
    firebase.begin();
  } else {
    Serial.println("Firebase: tam dung gui du lieu.");
  }
  oledProgress(-1);

  // Luon thu WiFi da luu truoc; SmartConfig chi chay khi GPIO32 da HIGH luc
  // boot, va se bi HUY ngay neu rut GPIO32 xuong LOW giua chung.
  provisioner.begin(allowSmartConfig, SMARTCONFIG_TRIGGER_PIN);
  oledProgress(-1);
}

void loop() {
  provisioner.handle(); // ben trong da goi oledProgress() dinh ky
  runDeviceRole();

  if (provisioner.isConnected()) {
    if (!oled.isPaused()) {
      oledUpdateSensors();
    }
  } else if (provisioner.isPortalActive()) {
    if (millis() - lastPortalPrint >= 5000) {
      lastPortalPrint = millis();
      Serial.println("Dang cho cau hinh: ket noi WiFi 'Nhom13_IoT_Setup' roi mo http://192.168.4.1");
    }
  }
}
