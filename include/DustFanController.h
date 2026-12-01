#pragma once

#include <stdint.h>

class DustFanController {
public:
  enum class State { Waiting, Idle, Running, Slowing, Resting };
  static constexpr uint32_t RestMs = 30UL * 60 * 1000;
  static constexpr uint32_t SignalLossRampMs = 30UL * 60 * 1000;
  static constexpr uint32_t SampleIntervalMs = 5000;

  void resetMeasurement() {
    _hasAverage = false;
    if (_state != State::Resting) _state = State::Waiting;
  }

  uint32_t update(uint32_t now, bool fresh, uint16_t pm25, uint32_t sampleStamp,
                  uint32_t threshold, uint32_t trialMinutes) {
    if (_state == State::Resting && now - _phaseStarted >= RestMs) _state = State::Idle;
    if (!fresh) {
      if (_state == State::Running) {
        _state = State::Slowing;
        _phaseStarted = now;
        _hasAverage = false;
      }
      if (_state == State::Slowing) {
        const uint32_t elapsed = now - _phaseStarted;
        if (elapsed < SignalLossRampMs) {
          return MinFanDuty + (_runningDuty - MinFanDuty) * (SignalLossRampMs - elapsed) / SignalLossRampMs;
        }
      }
      resetMeasurement();
      return 0;
    }

    const bool newSample = !_hasAverage || (sampleStamp != _lastStamp && now - _lastSampleAt >= SampleIntervalMs);
    if (newSample) {
      _average = _hasAverage ? (_average * 3 + pm25) / 4 : pm25;
      _hasAverage = true;
      _lastStamp = sampleStamp;
      _lastSampleAt = now;
    }
    if (_state == State::Resting) return 0;

    if (_state != State::Running) {
      _state = State::Idle;
      if (_average < threshold) return 0;
      _state = State::Running;
      startTrial(now);
    }

    const uint32_t hysteresis = threshold / 10 > 3 ? threshold / 10 : 3;
    if (_average <= threshold - hysteresis) {
      _state = State::Idle;
      return 0;
    }
    if (now - _phaseStarted >= trialMinutes * 60000UL) {
      const float minimumDrop = _baseline > 30 ? _baseline / 10 : 3;
      if (_baseline - _average < minimumDrop) {
        _state = State::Resting;
        _phaseStarted = now;
        return 0;
      }
      startTrial(now);
    }

    if (_average <= threshold) {
      _runningDuty = 30;
    } else if (_average >= 2 * threshold) {
      _runningDuty = 100;
    } else {
      const auto steps = static_cast<uint32_t>((_average - threshold) * 14 / threshold);
      _runningDuty = 30 + 5 * steps;
    }
    return _runningDuty;
  }

  State state() const { return _state; }
  uint32_t trialRemainingSeconds(uint32_t now, uint32_t trialMinutes) const {
    return _state == State::Running ? remainingSeconds(now, trialMinutes * 60000UL) : 0;
  }
  uint32_t restRemainingSeconds(uint32_t now) const {
    return _state == State::Resting ? remainingSeconds(now, RestMs) : 0;
  }
  uint32_t slowdownRemainingSeconds(uint32_t now) const {
    return _state == State::Slowing ? remainingSeconds(now, SignalLossRampMs) : 0;
  }
  uint32_t restMinutes(uint32_t now) const {
    return (restRemainingSeconds(now) + 59) / 60;
  }

private:
  // The P14 Pro stops below this duty. Hold the floor until the ramp ends.
  static constexpr uint32_t MinFanDuty = 5;

  uint32_t remainingSeconds(uint32_t now, uint32_t durationMs) const {
    const uint32_t elapsed = now - _phaseStarted;
    return elapsed < durationMs ? (durationMs - elapsed + 999) / 1000 : 0;
  }

  void startTrial(uint32_t now) {
    _phaseStarted = now;
    _baseline = _average;
  }

  State _state = State::Waiting;
  float _average = 0;
  float _baseline = 0;
  bool _hasAverage = false;
  uint32_t _phaseStarted = 0;
  uint32_t _runningDuty = 0;
  uint32_t _lastSampleAt = 0;
  uint32_t _lastStamp = 0;
};
