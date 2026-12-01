#pragma once

#include <stdint.h>

struct DeviceStatus {
  enum class Phase : uint8_t { Sensor, Settings, Manual, Waiting, Idle, Trial, Resting };

  Phase phase = Phase::Settings;
  bool fan = false;
  bool wifiConnected = false;
  bool firebaseAuthenticated = false;
  bool pwmReady = false;
  bool rotatingAtStop = false;
  bool hasPm25 = false;
  uint8_t pwmPercent = 0;
  int32_t rpm = -1;
  uint16_t pm25 = 0;
  uint16_t pm25Threshold = 0;
  uint16_t sampleIntervalSeconds = 0;
  uint16_t settingsCheckSeconds = 0;
  uint32_t remainingSeconds = 0;

  bool sameState(const DeviceStatus &other) const {
    return phase == other.phase && fan == other.fan && wifiConnected == other.wifiConnected &&
        firebaseAuthenticated == other.firebaseAuthenticated && pwmReady == other.pwmReady &&
        pwmPercent == other.pwmPercent && rotatingAtStop == other.rotatingAtStop &&
        pm25Threshold == other.pm25Threshold && sampleIntervalSeconds == other.sampleIntervalSeconds &&
        settingsCheckSeconds == other.settingsCheckSeconds;
  }
};
