#include "OfflineQueue.h"
#include "DhtSensor.h"
#include "DustFanController.h"
#include <cassert>
#include <iostream>
#include <deque>
#include <random>

CachedReading sample(unsigned sequence) {
  CachedReading r;
  r.epochMs = 1794531600000ULL + sequence * 5000;
  r.temperature = float(sequence); r.flags = CachedReading::Dht;
  cacheTimePrefix(r.key, r.epochMs);
  memset(r.key + 8, 'A', 12);
  return r;
}
void frame(uint8_t integer, uint8_t decimal = 0, bool valid = true) {
  const uint8_t data[] = {60, 0, integer, decimal,
      uint8_t(60 + integer + decimal + (valid ? 0 : 1))};
  pulses = {{20, HIGH}, {80, LOW}, {80, HIGH}};
  for (auto byte : data) for (int bit = 7; bit >= 0; --bit) {
    pulses.push_back({50, LOW}); pulses.push_back({unsigned(byte & (1 << bit) ? 70 : 26), HIGH});
  }
  pulses.push_back({80, LOW});
  testMicros += 2000000;
}
int main() {
  {
    DustFanController fan;
    const auto step = [&](uint32_t ms, uint16_t pm, bool fresh = true) {
      return fan.update(ms, fresh, pm, ms, 35, 1);
    };
    assert(step(0, 15) == 0 && fan.state() == DustFanController::State::Idle);
    assert(fan.trialRemainingSeconds(0, 1) == 0);
    assert(step(5000, 95) == 30);
    assert(fan.trialRemainingSeconds(5000, 1) == 60);
    for (uint32_t time = 10000; time < 65000; time += 5000) assert(step(time, 80) > 0);
    assert(fan.trialRemainingSeconds(64999, 1) == 1);
    assert(step(65000, 80) == 0 && fan.state() == DustFanController::State::Resting);
    assert(fan.trialRemainingSeconds(65000, 1) == 0);
    assert(fan.restRemainingSeconds(65000) == 1800);
    assert(fan.restMinutes(65000) == 30);
    assert(step(66000, 0, false) == 0 && fan.state() == DustFanController::State::Resting);
    fan.resetMeasurement(); // Changing the selected source cannot cut the rest short.
    assert(step(65000 + DustFanController::RestMs - 1, 90) == 0);
    assert(fan.restRemainingSeconds(65000 + DustFanController::RestMs - 1) == 1);
    assert(step(65000 + DustFanController::RestMs, 90) == 100);
    assert(fan.restRemainingSeconds(65000 + DustFanController::RestMs) == 0);
    assert(step(65000 + DustFanController::RestMs + 60000, 90) == 0);
    assert(fan.state() == DustFanController::State::Resting);
  }
  {
    DustFanController fan;
    const auto step = [&](uint32_t ms, uint16_t pm, bool fresh = true) {
      return fan.update(ms, fresh, pm, ms, 35, 1);
    };
    assert(step(0, 100) == 100);
    for (uint32_t time = 5000; time < 60000; time += 5000) assert(step(time, 50) > 0);
    const uint32_t duty = step(60000, 50);
    assert(duty > 30 && duty < 100 && fan.state() == DustFanController::State::Running);
    // A noisy plateau after improvement still triggers a rest on the next trial.
    for (uint32_t time = 65000; time < 120000; time += 5000) assert(step(time, time % 10000 ? 49 : 51) > 0);
    assert(step(120000, 49) == 0 && fan.state() == DustFanController::State::Resting);
    assert(step(120000 + DustFanController::RestMs - 10000, 10) == 0);
    assert(step(120000 + DustFanController::RestMs, 10) == 0 && fan.state() == DustFanController::State::Idle);
    assert(step(120000 + DustFanController::RestMs + 5000, 200) > 0);
  }
  {
    DustFanController fan;
    // The outage starts just before the millis counter wraps.
    const uint32_t outage = UINT32_MAX - 1000;
    const auto missing = [&](uint32_t elapsed) {
      return fan.update(outage + elapsed, false, 0, 0, 35, 1);
    };
    assert(fan.update(outage - 10000, false, 0, 0, 35, 1) == 0);
    assert(fan.update(outage - 5000, true, 90, 1, 35, 1) == 100);
    assert(missing(0) == 100 && fan.state() == DustFanController::State::Slowing);
    assert(fan.slowdownRemainingSeconds(outage) == 1800);
    assert(missing(60000) == 96);
    assert(missing(15 * 60000) == 52);
    assert(missing(DustFanController::SignalLossRampMs - 1) == 5);
    assert(missing(DustFanController::SignalLossRampMs) == 0);
    assert(missing(DustFanController::SignalLossRampMs + 5000) == 0);
    assert(fan.state() == DustFanController::State::Waiting);
  }
  {
    DustFanController fan;
    const auto step = [&](uint32_t ms, uint16_t pm, bool fresh = true) {
      return fan.update(ms, fresh, pm, ms, 35, 10);
    };
    assert(step(0, 35) == 30);
    assert(step(10000, 0, false) == 30);
    assert(step(910000, 0, false) == 17);
    assert(step(915000, 15) == 0 && fan.state() == DustFanController::State::Idle);
    assert(step(920000, 200) > 30 && fan.state() == DustFanController::State::Running);
    assert(step(925000, 200) == 100);
    assert(step(930000, 0, false) == 100);
    assert(fan.slowdownRemainingSeconds(930000) == 1800);
  }
  {
    DustFanController fan;
    const uint32_t start = UINT32_MAX - 10000;
    assert(fan.update(start, true, 80, 1, 35, 1) == 100);
    assert(fan.trialRemainingSeconds(start + 30000, 1) == 30);
    assert(fan.update(start + 60000, true, 80, 2, 35, 1) == 0);
    assert(fan.update(start + 60000 + DustFanController::RestMs, true, 80, 3, 35, 1) == 100);
  }
  {
    fs::FS fs; OfflineQueue q(fs); assert(q.begin(3));
    assert(q.append(sample(1)));
    CachedReading fan;
    fan.setFanRpm(1550);
    assert(q.append(fan));
    fan.setFanRpm(0);
    assert(q.append(fan));

    OfflineQueue reboot(fs); assert(reboot.begin(3));
    CachedReading record; uint64_t ticket;
    assert(reboot.peek(record, ticket) && record.hasDht() && !record.hasFan() && record.temperature == 1);
    assert(reboot.acknowledge(ticket));
    assert(reboot.peek(record, ticket) && record.hasFan() && !record.hasDht() && record.fanRpm() == 1550);
    assert(reboot.acknowledge(ticket));
    assert(reboot.peek(record, ticket) && record.hasFan() && record.fanRpm() == 0);
  }
  {
    fs::FS fs; OfflineQueue q(fs); assert(q.begin(3));
    for (unsigned i = 0; i < 3; ++i) assert(q.append(sample(i)));
    CachedReading r; uint64_t ticket; assert(q.peek(r, ticket));
    const auto firstTicket = ticket;
    assert(q.append(sample(3))); assert(q.count() == 3 && q.dropped() == 1);
    assert(!q.acknowledge(firstTicket)); // stale in-flight ACK cannot lose the new head
    assert(q.peek(r, ticket) && r.temperature == 1);
    OfflineQueue reboot(fs); assert(reboot.begin(3));
    assert(reboot.count() == 3 && reboot.dropped() == 1);
    assert(reboot.peek(r, ticket) && r.temperature == 1);
    assert(reboot.acknowledge(ticket));
    OfflineQueue again(fs); assert(again.begin(3));
    assert(again.count() == 2 && again.peek(r, ticket) && r.temperature == 2);
  }
  {
    fs::FS fs; OfflineQueue q(fs); assert(q.begin(100));
    for (unsigned i = 0; i < 70; ++i) assert(q.append(sample(i)));
    for (unsigned i = 0; i < 70; ++i) {
      CachedReading r; uint64_t t; assert(q.peek(r, t) && r.temperature == i);
      assert(q.acknowledge(t));
    }
    assert(q.count() == 0);
    OfflineQueue reboot(fs); assert(reboot.begin(100)); assert(reboot.append(sample(70)));
    CachedReading r; uint64_t t; assert(reboot.peek(r, t) && r.temperature == 70);
  }
  {
    fs::FS fs; OfflineQueue q(fs); assert(q.begin(10));
    assert(q.append(sample(1))); assert(q.append(sample(2)));
    CachedReading r; uint64_t t; assert(q.peek(r, t));
    // Server may already have accepted this ID; a torn ACK must retry it.
    fs.failPath = "/offline-v1/ack1"; fs.failAfter = 7;
    assert(!q.acknowledge(t));
    OfflineQueue reboot(fs); assert(reboot.begin(10));
    CachedReading retry; uint64_t rt; assert(reboot.peek(retry, rt));
    assert(memcmp(r.key, retry.key, 20) == 0 && reboot.count() == 2);
    fs.failPath.clear(); assert(reboot.acknowledge(rt));
    assert(reboot.peek(retry, rt) && retry.temperature == 2);
    fs.failPath = "/offline-v1/ack0"; fs.failAfter = 4;
    assert(!reboot.acknowledge(rt));
    OfflineQueue again(fs); assert(again.begin(10));
    assert(again.count() == 1 && again.peek(retry, rt) && retry.temperature == 2);
  }
  {
    fs::FS fs; OfflineQueue q(fs); assert(q.begin(10)); assert(q.append(sample(1)));
    fs.failPath = "/offline-v1/q00000000.bin"; fs.failAfter = 13;
    assert(!q.append(sample(2))); fs.failPath.clear(); assert(q.append(sample(3)));
    OfflineQueue reboot(fs); assert(reboot.begin(10));
    CachedReading r; uint64_t t; assert(reboot.peek(r, t) && r.temperature == 1);
    assert(reboot.acknowledge(t));
    assert(reboot.peek(r, t) && r.temperature == 3 && reboot.dropped() == 1);
    assert(reboot.count() == 1);
  }
  {
    fs::FS fs; OfflineQueue q(fs); assert(q.begin(10));
    assert(q.append(sample(1))); assert(q.append(sample(2)));
    fs.nodes["/offline-v1/q00000000.bin"].bytes[24] ^= 1;
    CachedReading r; uint64_t t; assert(q.peek(r, t) && r.temperature == 2);
    assert(q.dropped() == 1);
    r.epochMs += 1234; cacheTimePrefix(r.key, r.epochMs);
    assert(q.replaceHead(t, r));
    OfflineQueue reboot(fs); assert(reboot.begin(10));
    CachedReading restored; assert(reboot.peek(restored, t));
    assert(restored.epochMs == r.epochMs && memcmp(restored.key, r.key, 20) == 0);
  }
  {
    fs::FS fs;
    for (unsigned i = 0; i < 360; ++i) {
      OfflineQueue q(fs); assert(q.begin(360)); assert(q.append(sample(i)));
    }
    assert(fs.nodes.size() < 20); // one reset per sample still packs 32/segment
    OfflineQueue q(fs); assert(q.begin(360)); assert(q.count() == 360);
    for (unsigned i = 0; i < 360; ++i) {
      CachedReading r; uint64_t t; assert(q.peek(r, t) && r.temperature == i); assert(q.acknowledge(t));
    }
  }
  {
    fs::FS fs;
    auto q = std::make_unique<OfflineQueue>(fs); assert(q->begin(37));
    std::deque<unsigned> expected;
    std::mt19937 random(13);
    unsigned sequence = 0, expectedDropped = 0;
    for (unsigned step = 0; step < 10000; ++step) {
      const auto action = random() % 10;
      if (action < 6) {
        if (expected.size() == 37) { expected.pop_front(); ++expectedDropped; }
        expected.push_back(++sequence); assert(q->append(sample(sequence)));
      } else if (action < 9 && !expected.empty()) {
        CachedReading r; uint64_t t; assert(q->peek(r, t) && r.temperature == expected.front());
        assert(q->acknowledge(t)); expected.pop_front();
      } else {
        q = std::make_unique<OfflineQueue>(fs); assert(q->begin(37));
      }
      assert(q->count() == expected.size() && q->dropped() == expectedDropped);
      if (!expected.empty()) { CachedReading r; uint64_t t; assert(q->peek(r, t) && r.temperature == expected.front()); }
      // Segment metadata/files stay bounded even over frequent reboots.
      assert(fs.nodes.size() < 45);
    }
  }
  {
    DhtSensor dht(4); dht.begin();
    frame(0, 6); dht.handle(); // the observed startup spike
    assert(!dht.hasReading() && !dht.hasUploadReading() && std::isnan(dht.temperature()));
    frame(25, 0, false); dht.handle(); // checksum failure must not consume warmup
    assert(!dht.hasUploadReading());
    frame(24, 7); dht.handle(); assert(!dht.hasReading() && !dht.hasUploadReading());
    frame(25, 3); dht.handle();
    assert(dht.hasReading() && dht.hasUploadReading());
    assert(std::abs(dht.temperature() - 25.3f) < 0.001f && dht.humidity() == 60);
    frame(0, 0, false); dht.handle(); assert(dht.hasUploadReading() && dht.isUploadReadingStale());
    frame(0, 0, false); dht.handle(); assert(dht.hasUploadReading());
    frame(0, 0, false); dht.handle(); assert(!dht.hasUploadReading());
    dht.begin(); frame(0, 6); dht.handle(); assert(!dht.hasUploadReading());
    frame(24, 0); dht.handle(); assert(!dht.hasUploadReading());
    frame(26, 0); dht.handle(); assert(dht.hasUploadReading() && dht.temperature() == 26);
  }
  std::cout << "PASS: PM2.5 fan control, rest/retry, durable FIFO, fan readings, CRC, stable keys, DHT startup/error/restart\n";
}
