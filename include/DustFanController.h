#pragma once

#include <stdint.h>

class DustFanController {
public:
  enum class State { Waiting, Idle, Running, Slowing, Resting, Fallback, Timed };
  static constexpr uint32_t RestMs = 30UL * 60 * 1000;
  static constexpr uint32_t SignalLossRampMs = 30UL * 60 * 1000;
  static constexpr uint32_t MissingSampleWaitMs = 30UL * 60 * 1000;
  static constexpr uint32_t FallbackRunMs = 60000;
  static constexpr uint32_t SampleIntervalMs = 5000;

  void resetMeasurement() {
    _hasAverage = false;
    _waitingScheduled = false;
    if (_state != State::Resting && _state != State::Timed) _state = State::Waiting;
  }

  void runNow(uint32_t now, uint32_t dutyPercent, uint32_t durationMinutes, uint64_t runId) {
    if (_state != State::Waiting && (_state != State::Resting || now - _phaseStarted >= RestMs)) return;
    if (!runId || dutyPercent < MinFanDuty || dutyPercent > 100 || durationMinutes < 1 || durationMinutes > 60) return;
    _state = State::Timed;
    _phaseStarted = now;
    _timedDurationMs = durationMinutes * 60000UL;
    _timedDuty = dutyPercent;
    _timedRunId = runId;
  }

  void setTimedDuty(uint32_t now, uint64_t runId, uint32_t dutyPercent) {
    if (runId && runId == _timedRunId && timedRemainingMs(now) > 0 && dutyPercent >= MinFanDuty && dutyPercent <= 100) {
      _timedDuty = dutyPercent;
    }
  }

  void cancelTimedRun() {
    if (_state != State::Timed) return;
    _state = State::Waiting;
    _timedRunId = 0;
    resetMeasurement();
  }

  uint32_t update(uint32_t now, bool fresh, uint16_t pm25, uint32_t sampleStamp,
                  uint32_t threshold, uint32_t trialMinutes) {
    const uint32_t trialMs = trialMinutes * 60000UL;
    if (_state == State::Timed) {
      if (timedRemainingMs(now) > 0) return _timedDuty;
      cancelTimedRun();
    }
    if (_state == State::Resting && now - _phaseStarted >= RestMs) {
      if (!fresh) return startFallback(now);
      _state = State::Idle;
    }
    if (_state == State::Fallback) {
      if (!fresh && now - _phaseStarted < FallbackRunMs) return TrialDuty;
      resetMeasurement();
    }
    if (!fresh) {
      if (_state == State::Resting) {
        _hasAverage = false;
        return 0;
      }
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
      if (!_waitingScheduled) {
        resetMeasurement();
        _phaseStarted = now;
        _waitingScheduled = true;
      }
      if (now - _phaseStarted >= MissingSampleWaitMs) return startFallback(now);
      return 0;
    }

    _waitingScheduled = false;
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
    if (now - _phaseStarted >= trialMs) {
      const float minimumDrop = _baseline > 30 ? _baseline / 10 : 3;
      if (_baseline - _average < minimumDrop) {
        _state = State::Resting;
        _phaseStarted = now;
        return 0;
      }
      startTrial(now);
    }

    return _runningDuty = dutyForDust(threshold);
  }

  State state() const { return _state; }
  uint32_t trialRemainingSeconds(uint32_t now, uint32_t trialMinutes) const {
    return _state == State::Running ? remainingSeconds(now, trialMinutes * 60000UL) : 0;
  }
  uint32_t restRemainingSeconds(uint32_t now) const {
    return (restRemainingMs(now) + 999) / 1000;
  }
  uint32_t restRemainingMs(uint32_t now) const {
    return _state == State::Resting ? remainingMs(now, RestMs) : 0;
  }
  uint32_t waitRemainingMs(uint32_t now) const {
    return _state == State::Waiting && _waitingScheduled ? remainingMs(now, MissingSampleWaitMs) : 0;
  }
  uint32_t fallbackRemainingMs(uint32_t now) const {
    return _state == State::Fallback ? remainingMs(now, FallbackRunMs) : 0;
  }
  uint32_t timedRemainingMs(uint32_t now) const {
    return _state == State::Timed ? remainingMs(now, _timedDurationMs) : 0;
  }
  uint64_t timedRunId() const { return _timedRunId; }
  uint32_t timedDuty() const { return _timedDuty; }
  uint32_t slowdownRemainingSeconds(uint32_t now) const {
    return (slowdownRemainingMs(now) + 999) / 1000;
  }
  uint32_t slowdownRemainingMs(uint32_t now) const {
    return _state == State::Slowing ? remainingMs(now, SignalLossRampMs) : 0;
  }
  uint32_t restMinutes(uint32_t now) const {
    return (restRemainingSeconds(now) + 59) / 60;
  }

private:
  // The P14 Pro stops below this duty. Hold the floor until the ramp ends.
  static constexpr uint32_t MinFanDuty = 5;
  static constexpr uint32_t TrialDuty = 30;

  uint32_t dutyForDust(uint32_t threshold) const {
    if (_average <= threshold) return TrialDuty;
    if (_average >= 2 * threshold) return 100;
    const auto steps = static_cast<uint32_t>((_average - threshold) * 14 / threshold);
    return TrialDuty + 5 * steps;
  }

  uint32_t remainingSeconds(uint32_t now, uint32_t durationMs) const {
    return (remainingMs(now, durationMs) + 999) / 1000;
  }

  uint32_t remainingMs(uint32_t now, uint32_t durationMs) const {
    const uint32_t elapsed = now - _phaseStarted;
    return elapsed < durationMs ? durationMs - elapsed : 0;
  }

  void startTrial(uint32_t now) {
    _phaseStarted = now;
    _baseline = _average;
  }

  uint32_t startFallback(uint32_t now) {
    _state = State::Fallback;
    _phaseStarted = now;
    _hasAverage = false;
    _waitingScheduled = false;
    return TrialDuty;
  }

  State _state = State::Waiting;
  float _average = 0;
  float _baseline = 0;
  bool _hasAverage = false;
  bool _waitingScheduled = false;
  uint32_t _phaseStarted = 0;
  uint32_t _timedDurationMs = 0;
  uint32_t _timedDuty = 0;
  uint64_t _timedRunId = 0;
  uint32_t _runningDuty = 0;
  uint32_t _lastSampleAt = 0;
  uint32_t _lastStamp = 0;
};
