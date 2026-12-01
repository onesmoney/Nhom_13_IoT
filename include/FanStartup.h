#pragma once

#include <stdint.h>

class FanStartup {
public:
  static constexpr uint32_t RampMs = 8000;
  static constexpr uint32_t InitialDuty = 20;

  uint32_t update(uint32_t now, uint32_t target, bool gentle) {
    if (target == 0) {
      _running = false;
      return 0;
    }
    if (!_running) {
      _running = true;
      _ramping = gentle;
      _startedAt = now;
    }
    const uint32_t elapsed = now - _startedAt;
    if (!_ramping || !gentle || elapsed >= RampMs) {
      _ramping = false;
      return target;
    }
    if (target <= InitialDuty) return target;
    return InitialDuty + (target - InitialDuty) * elapsed / RampMs;
  }

private:
  uint32_t _startedAt = 0;
  bool _running = false;
  bool _ramping = false;
};
