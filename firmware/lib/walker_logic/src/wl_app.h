// The whole production behavior (plan section 6) as one object that only talks to the hardware
// through three small interfaces. On the device they are the real pins, flash and Wi-Fi; in the
// unit tests they are fakes with a clock the test controls.
#pragma once

#include <stdint.h>
#include <string>
#include <vector>

#include "wl_config.h"
#include "wl_core.h"
#include "wl_json.h"
#include "wl_store.h"
#include "wl_zero.h"

namespace wl {

struct SleepPlan {
  uint32_t ms;            // wake after this long at the latest
  bool wakeOnWheel[2];    // which wheel pins can wake the device (the configured ones)
  bool wakeLevel[2];      // the level that wakes: the opposite of the pin's level now
};

struct WakeCause {
  bool wheel[2];          // that wheel pin reached its wake level; both false: the timer
};

class Hal {
 public:
  virtual ~Hal() {}
  virtual uint64_t nowMs() = 0;              // since boot; must keep counting through light sleep
  virtual void waitMs(uint32_t ms) = 0;      // an ordinary pause, awake
  virtual void loadPower(bool on) = 0;       // both HX711 boards
  virtual bool loadReady(Side s) = 0;        // a reading is waiting (never blocks)
  virtual int32_t loadRead(Side s) = 0;      // only after loadReady()
  virtual uint32_t takeWheelCount(Side s) = 0;  // pulses since the last call
  virtual bool wheelLevel(Side s) = 0;
  virtual WakeCause lightSleep(const SleepPlan& plan) = 0;   // holds HX711 SCK high, restores the interrupts
  virtual void log(const char* line) = 0;    // serial; may do nothing
};

class Net {
 public:
  virtual ~Net() {}
  virtual bool connect() = 0;                          // Wi-Fi on and joined
  virtual bool utcNow(int64_t* utcMs) = 0;             // from the time server; false if it did not answer
  // One upload. Returns the HTTP status, or 0 or less when nothing came back.
  virtual int post(const std::string& body, std::string* reply) = 0;
  virtual void disconnect() = 0;                       // Wi-Fi off
};

class App {
 public:
  App(const Config& cfg, Hal& hal, Net& net, BlockStore& blocks, KeyValue& kv);

  void begin();   // once at boot
  void step();    // call forever

  // For tests and for the serial log.
  bool asleep() const { return asleep_; }
  const Scale& scale() const { return scale_; }
  const Clock& clock() const { return clock_; }
  size_t storedBlocks() const { return samples_.blockCount(); }
  size_t pendingSamples() const { return samples_.pending(); }
  size_t pendingEvents() const { return events_.size(); }
  uint32_t droppedSamples() const { return samples_.droppedTotal(); }
  uint32_t failedUploads() const { return failStreak_; }
  uint32_t bootId() const { return bootId_; }

 private:
  bool configured(Side s) const;
  void event(const char* type, const std::string& data);
  void pollLoads();
  void closeSecond();
  void restartSeconds();
  void goToSleep();
  void sleepStep();
  bool loadCheck();
  void wake(const char* source, bool alreadyPowered);
  void powerUpAndSettle();
  void watchReadings(Readings* r);
  void applyZero(const char* source, const int32_t newRaw[2], const std::string& extra);
  CommandResult runCommand(const Command& c);
  void handleCommands(const Reply& reply);
  bool sync();
  void syncFailed(const char* reason, int status);
  std::string zeroPair(const int32_t raw[2]) const;

  const Config& cfg_;
  Hal& hal_;
  Net& net_;
  KeyValue& kv_;

  Scale scale_;
  Clock clock_;
  UseDetector use_;
  AutoZero autoZero_;
  FaultMonitor faults_;
  SampleQueue samples_;
  EventQueue events_;
  CommandLog commandLog_;
  std::vector<CommandResult> results_;
  SecondAverager avg_[2];

  uint32_t bootId_;
  bool asleep_;
  uint64_t nextCloseMs_;
  uint64_t batchStartMs_;
  uint64_t lastAttemptMs_;
  uint32_t carry_[2];          // counts found at wake, added to the next second
  uint32_t failStreak_;
  Stamp failFirst_;
  std::string failReason_;
  int failStatus_;
};

}  // namespace wl
