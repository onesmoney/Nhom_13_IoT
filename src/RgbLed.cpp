#include "RgbLed.h"

namespace {
constexpr uint8_t kRedChannel = 0;
constexpr uint8_t kGreenChannel = 1;
constexpr uint8_t kBlueChannel = 2;
constexpr uint32_t kPwmFrequencyHz = 1000;
constexpr uint8_t kPwmResolutionBits = 8;
constexpr uint32_t kSegmentMs = 2000;
constexpr uint32_t kCycleMs = 6 * kSegmentMs;
constexpr uint32_t kUpdateIntervalMs = 16;
constexpr uint8_t kMaxDuty = (1 << kPwmResolutionBits) - 1;
}

RgbLed::RgbLed(uint8_t redPin, uint8_t greenPin, uint8_t bluePin)
    : _redPin(redPin), _greenPin(greenPin), _bluePin(bluePin) {}

void RgbLed::begin() {
  ledcSetup(kRedChannel, kPwmFrequencyHz, kPwmResolutionBits);
  ledcSetup(kGreenChannel, kPwmFrequencyHz, kPwmResolutionBits);
  ledcSetup(kBlueChannel, kPwmFrequencyHz, kPwmResolutionBits);
  writeColor(0, 0, 0);
  ledcAttachPin(_redPin, kRedChannel);
  ledcAttachPin(_greenPin, kGreenChannel);
  ledcAttachPin(_bluePin, kBlueChannel);
}

void RgbLed::setColor(uint32_t color) {
  if (_color == color) return;
  _color = color;
  if (_enabled) {
    _enabled = false;
    setEnabled(true);
  }
}

void RgbLed::setEnabled(bool enabled) {
  if (_enabled == enabled) {
    return;
  }

  _enabled = enabled;
  _lastUpdateMs = millis();
  _cycleMs = 0;
  if (!enabled) {
    writeColor(0, 0, 0);
  } else if (_color == DeviceSettings::Rainbow) {
    writeColor(kMaxDuty, 0, 0);
  } else {
    writeColor(uint8_t(_color >> 16), uint8_t(_color >> 8), uint8_t(_color));
  }
}

void RgbLed::update() {
  if (!_enabled || _color != DeviceSettings::Rainbow) {
    return;
  }

  const uint32_t now = millis();
  const uint32_t elapsedMs = now - _lastUpdateMs;
  if (elapsedMs < kUpdateIntervalMs) {
    return;
  }

  _lastUpdateMs = now;
  _cycleMs = (_cycleMs + elapsedMs % kCycleMs) % kCycleMs;
  const uint8_t rising = (_cycleMs % kSegmentMs) * kMaxDuty / kSegmentMs;
  const uint8_t falling = kMaxDuty - rising;

  // Do -> vang -> xanh la -> cyan -> xanh duong -> magenta -> do.
  switch (_cycleMs / kSegmentMs) {
    case 0: writeColor(kMaxDuty, rising, 0); break;
    case 1: writeColor(falling, kMaxDuty, 0); break;
    case 2: writeColor(0, kMaxDuty, rising); break;
    case 3: writeColor(0, falling, kMaxDuty); break;
    case 4: writeColor(rising, 0, kMaxDuty); break;
    case 5: writeColor(kMaxDuty, 0, falling); break;
  }
}

void RgbLed::writeColor(uint8_t red, uint8_t green, uint8_t blue) {
  ledcWrite(kRedChannel, red);
  ledcWrite(kGreenChannel, green);
  ledcWrite(kBlueChannel, blue);
}
