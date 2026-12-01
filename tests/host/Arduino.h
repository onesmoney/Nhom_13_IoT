#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <string>
#include <vector>

class String {
  std::string value;
public:
  String() = default;
  String(const char *s) : value(s) {}
  String(unsigned int n) : value(std::to_string(n)) {}
  String(uint8_t n) : value(std::to_string(n)) {}
  const char *c_str() const { return value.c_str(); }
  friend String operator+(const char *a, const String &b) { return String((std::string(a) + b.value).c_str()); }
};
struct SerialStub {
  void println(const char *) {}
  void println(const String &) {}
  template<class... T> void printf(const char *, T...) {}
};
inline SerialStub Serial;
constexpr int HIGH = 1, LOW = 0, INPUT_PULLUP = 2, OUTPUT = 3;
inline uint64_t testMicros = 0, frameStart = 0;
inline std::vector<std::pair<unsigned, int>> pulses;
inline unsigned long millis() { return static_cast<unsigned long>(testMicros / 1000); }
inline uint32_t micros() { return static_cast<uint32_t>(testMicros++); }
inline void delay(unsigned long ms) { testMicros += ms * 1000; }
inline void pinMode(uint8_t, int mode) { if (mode == INPUT_PULLUP) frameStart = testMicros; }
inline void digitalWrite(uint8_t, int) {}
inline int digitalRead(uint8_t) {
  uint64_t elapsed = testMicros - frameStart;
  for (const auto &pulse : pulses) {
    if (elapsed < pulse.first) return pulse.second;
    elapsed -= pulse.first;
  }
  return LOW;
}
