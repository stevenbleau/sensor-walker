// The pins: two HX711 boards and one or two wheel sensors. Thin on purpose: everything that
// decides anything is in lib/walker_logic and is tested on a laptop. Nothing in this folder has
// been run on a board yet (docs/firmware.md lists what that leaves untested).
#pragma once

#include <Arduino.h>
#include <walker_logic.h>

namespace board {

void begin(const wl::Config& cfg);        // pin modes, both HX711s powered, counting interrupts on

uint64_t nowMs();                         // since boot, 64-bit, keeps counting through light sleep
bool wheelConfigured(wl::Side s);

void loadPower(bool on);                  // both HX711 boards: power-down holds SCK high
bool loadReady(wl::Side s);
int32_t loadRead(wl::Side s);

uint32_t takeWheelCount(wl::Side s);      // pulses since the last call
uint32_t wheelTotal(wl::Side s);
bool wheelLevel(wl::Side s);

wl::WakeCause lightSleep(const wl::SleepPlan& plan);

}  // namespace board

// The logic's view of the pins, for the production mode.
class BoardHal : public wl::Hal {
 public:
  uint64_t nowMs() override { return board::nowMs(); }
  void waitMs(uint32_t ms) override { delay(ms); }
  void loadPower(bool on) override { board::loadPower(on); }
  bool loadReady(wl::Side s) override { return board::loadReady(s); }
  int32_t loadRead(wl::Side s) override { return board::loadRead(s); }
  uint32_t takeWheelCount(wl::Side s) override { return board::takeWheelCount(s); }
  bool wheelLevel(wl::Side s) override { return board::wheelLevel(s); }
  wl::WakeCause lightSleep(const wl::SleepPlan& plan) override { return board::lightSleep(plan); }
  void log(const char* line) override { Serial.println(line); }
};
