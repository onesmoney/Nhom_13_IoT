#ifndef RGB_LED_H
#define RGB_LED_H

#include <Arduino.h>
#include "DeviceSettings.h"

class RgbLed {
public:
  RgbLed(uint8_t redPin, uint8_t greenPin, uint8_t bluePin);

  void begin();
  void setColor(uint32_t color);
  void setEnabled(bool enabled);
  void update();

private:
  void writeColor(uint8_t red, uint8_t green, uint8_t blue);

  const uint8_t _redPin;
  const uint8_t _greenPin;
  const uint8_t _bluePin;
  bool _enabled = false;
  uint32_t _color = DeviceSettings::Rainbow;
  uint32_t _lastUpdateMs = 0;
  uint32_t _cycleMs = 0;
};

#endif // RGB_LED_H
