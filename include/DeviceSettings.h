#pragma once
#include <stdint.h>
#include <string.h>

struct DeviceSettings {
  enum class Role : uint32_t { Sensor, Fan };
  enum class FanMode : uint32_t { Manual, Dust };
  enum class FanStartMode : uint32_t { Gentle, Fast };

  static constexpr uint32_t Rainbow = UINT32_MAX;
  static constexpr uint32_t MinPushIntervalSeconds = 1;
  static constexpr uint32_t MaxPushIntervalSeconds = 3600;
  static constexpr uint32_t MinSettingsCheckIntervalSeconds = 5;
  static constexpr uint32_t MaxSettingsCheckIntervalSeconds = 300;
  static constexpr uint32_t MaxLightThresholdLux = 65535;

  uint32_t pushIntervalSeconds = 5;
  uint32_t rgbColor = Rainbow;
  uint32_t lightThresholdLux = 100;
  uint32_t settingsCheckIntervalSeconds = 30;
  Role role = Role::Sensor;
  uint32_t fanDutyPercent = 0;
  FanMode fanMode = FanMode::Manual;
  uint32_t fanPm25Threshold = 35;
  uint32_t fanTrialMinutes = 10;
  char fanDustSource[18] = {}; // Empty means local PMS7003; otherwise an ESP32 MAC.
  FanStartMode fanStartMode = FanStartMode::Gentle;

  bool usesDustControl() const { return role == Role::Fan && fanMode == FanMode::Dust; }

  static bool isDustSourceMac(const char *value) {
    if (!value || strnlen(value, 18) != 17) return false;
    for (unsigned i = 0; i < 17; ++i) {
      const char c = value[i];
      if (i % 3 == 2 ? c != ':' : !((c >= '0' && c <= '9') || (c >= 'A' && c <= 'F'))) return false;
    }
    return true;
  }

  bool sameDustControl(const DeviceSettings &other) const {
    return fanPm25Threshold == other.fanPm25Threshold && fanTrialMinutes == other.fanTrialMinutes &&
        strcmp(fanDustSource, other.fanDustSource) == 0;
  }

  bool isValid() const {
    return pushIntervalSeconds >= MinPushIntervalSeconds &&
        pushIntervalSeconds <= MaxPushIntervalSeconds &&
        settingsCheckIntervalSeconds >= MinSettingsCheckIntervalSeconds &&
        settingsCheckIntervalSeconds <= MaxSettingsCheckIntervalSeconds &&
        (rgbColor <= 0xffffff || rgbColor == Rainbow) &&
        lightThresholdLux <= MaxLightThresholdLux &&
        (role == Role::Sensor || role == Role::Fan) &&
        fanDutyPercent <= 100 && (fanMode == FanMode::Manual || fanMode == FanMode::Dust) &&
        (fanStartMode == FanStartMode::Gentle || fanStartMode == FanStartMode::Fast) &&
        fanPm25Threshold >= 5 && fanPm25Threshold <= 250 && fanTrialMinutes >= 1 && fanTrialMinutes <= 60 &&
        (!fanDustSource[0] || isDustSourceMac(fanDustSource));
  }

  bool operator==(const DeviceSettings &other) const {
    return pushIntervalSeconds == other.pushIntervalSeconds &&
        settingsCheckIntervalSeconds == other.settingsCheckIntervalSeconds &&
        rgbColor == other.rgbColor && lightThresholdLux == other.lightThresholdLux &&
        role == other.role && fanDutyPercent == other.fanDutyPercent && fanMode == other.fanMode &&
        fanStartMode == other.fanStartMode && sameDustControl(other);
  }
};
