// Small pieces with no hardware in them: pulse counting, one sample per second, in-use detection,
// the clock, and the sleep wake-level rule. Plan sections 5 and 6.
#pragma once

#include <stdint.h>

#include "wl_config.h"

namespace wl {

// Counts wheel pulses. onEdge() is called from the pin interrupt, once per counting edge.
// A pulse that arrives within ignoreMs of the last COUNTED pulse is ignored (plan: 10 ms).
// Everything is in the header so the interrupt handler can inline it.
class PulseCounter {
 public:
  explicit PulseCounter(uint32_t ignoreMs = 10) : ignoreMs_(ignoreMs), lastMs_(0), any_(false), pending_(0), total_(0) {}

  void setIgnoreMs(uint32_t ms) { ignoreMs_ = ms; }

  // nowMs may wrap around (a 32-bit millisecond clock wraps after 49 days); the subtraction still works.
  inline bool onEdge(uint32_t nowMs) {
    if (any_ && (uint32_t)(nowMs - lastMs_) < ignoreMs_) return false;
    any_ = true;
    lastMs_ = nowMs;
    pending_ = pending_ + 1;
    total_ = total_ + 1;
    return true;
  }

  // Adds counts found another way (the pulse that woke the device from sleep).
  inline void add(uint32_t n) { pending_ = pending_ + n; total_ = total_ + n; }

  // Counts since the last take(). The caller keeps interrupts off around this on the device.
  inline uint32_t take() { uint32_t n = pending_; pending_ = 0; return n; }
  uint32_t total() const { return total_; }

 private:
  uint32_t ignoreMs_;
  volatile uint32_t lastMs_;
  volatile bool any_;
  volatile uint32_t pending_;
  volatile uint32_t total_;
};

// Collects the HX711 readings that arrive during one second (about 10) and gives their mean.
class SecondAverager {
 public:
  SecondAverager() { reset(); }
  void reset() { sum_ = 0; n_ = 0; min_ = 0; max_ = 0; }
  void add(int32_t raw) {
    if (n_ == 0) { min_ = raw; max_ = raw; }
    if (raw < min_) min_ = raw;
    if (raw > max_) max_ = raw;
    sum_ += raw;
    n_++;
  }
  uint16_t count() const { return n_; }
  // False when no reading arrived. Clears itself for the next second.
  bool take(int32_t* mean, int32_t* minRaw = 0, int32_t* maxRaw = 0, uint16_t* n = 0) {
    bool ok = n_ > 0;
    if (ok) {
      // Round to nearest, also for negative sums.
      int64_t m = sum_ >= 0 ? (sum_ + n_ / 2) / n_ : -((-sum_ + n_ / 2) / n_);
      *mean = (int32_t)m;
    }
    if (minRaw) *minRaw = min_;
    if (maxRaw) *maxRaw = max_;
    if (n) *n = n_;
    reset();
    return ok;
  }

 private:
  int64_t sum_;
  uint16_t n_;
  int32_t min_, max_;
};

// Moving and in use, exactly as the database works them out from the stored samples
// (docs/database.md): the windows are counted in whole one-second samples.
//   moving: a wheel counted in this second or within (movingWindowS - 1) seconds before it
//   in use: either leg over inUseMinLb, or a wheel counted in this second or within
//           (inUseWindowS - 1) seconds before it
class UseDetector {
 public:
  explicit UseDetector(const Config& cfg) : cfg_(cfg) { reset(0); }

  // Forgets everything; `sec` becomes the last moment of use, so the idle timer starts there.
  void reset(uint32_t sec) { haveWheel_ = false; lastWheelSec_ = 0; lastUseSec_ = sec; moving_ = false; inUse_ = false; }

  // A wheel moved outside a normal second (the pulse that woke the device).
  void noteWheel(uint32_t sec) { haveWheel_ = true; lastWheelSec_ = sec; lastUseSec_ = sec; }

  // Call once per second. `sec` is the second's number on any steadily counting clock.
  void onSecond(uint32_t sec, float leftLb, float rightLb, uint32_t wheelCounts) {
    if (wheelCounts > 0) { haveWheel_ = true; lastWheelSec_ = sec; }
    uint32_t since = haveWheel_ ? sec - lastWheelSec_ : 0xFFFFFFFFu;
    moving_ = haveWheel_ && since + 1 <= cfg_.movingWindowS;
    bool wheelRecent = haveWheel_ && since + 1 <= cfg_.inUseWindowS;
    inUse_ = wheelRecent || leftLb > cfg_.inUseMinLb || rightLb > cfg_.inUseMinLb;
    if (inUse_) lastUseSec_ = sec;
  }

  bool moving() const { return moving_; }
  bool inUse() const { return inUse_; }
  // Whole seconds since the last second that was in use.
  uint32_t idleSeconds(uint32_t sec) const { return sec - lastUseSec_; }
  // Whole seconds since a wheel last counted; a very large number when none has.
  uint32_t secondsSinceWheel(uint32_t sec) const { return haveWheel_ ? sec - lastWheelSec_ : 0xFFFFFFFFu; }

 private:
  const Config& cfg_;
  bool haveWheel_;
  uint32_t lastWheelSec_;
  uint32_t lastUseSec_;
  bool moving_, inUse_;
};

// UTC from the time since boot. Before the first sync nothing is known, so samples are stamped
// with seconds since boot and converted once, when the clock is first set (plan section 6, Time).
// Every later connection sets it again, which corrects drift for stamps made from then on.
class Clock {
 public:
  Clock() : set_(false), offsetMs_(0) {}
  bool isSet() const { return set_; }
  // utcMs: milliseconds since 1970 from the time server. uptimeMs: time since boot at that moment.
  void set(int64_t utcMs, uint64_t uptimeMs) { offsetMs_ = utcMs - (int64_t)uptimeMs; set_ = true; }
  int64_t utcMsAt(uint64_t uptimeMs) const { return (int64_t)uptimeMs + offsetMs_; }
  // Whole UTC seconds at a moment given as time since boot.
  uint32_t utcSecondsAt(uint64_t uptimeMs) const { return (uint32_t)(utcMsAt(uptimeMs) / 1000); }
  // Converts a stamp that was recorded as whole seconds since boot.
  uint32_t utcFromUptimeSeconds(uint32_t uptimeS) const { return utcSecondsAt((uint64_t)uptimeS * 1000u); }

 private:
  bool set_;
  int64_t offsetMs_;
};

// A time stamp that is either UTC seconds, or seconds since boot when the clock was not set yet.
struct Stamp {
  uint32_t t;
  bool utc;
};

inline Stamp stampAt(const Clock& clock, uint64_t uptimeMs) {
  Stamp s;
  s.utc = clock.isSet();
  s.t = s.utc ? clock.utcSecondsAt(uptimeMs) : (uint32_t)(uptimeMs / 1000u);
  return s;
}

// ---- Sleep (plan section 6) ----

// A wheel can stop with a magnet in front of the sensor, so the idle level may be high or low.
// The level to wake on is the opposite of the level the pin has now.
inline bool wakeLevelFor(bool currentLevel) { return !currentLevel; }

// The pulse that wakes the device is seen as a level, not by the counting interrupt.
// It is one count when the change was the counting edge.
inline bool wakeEdgeIsCount(bool levelBeforeSleep, bool levelAfterWake, bool countOnFallingEdge) {
  if (levelBeforeSleep == levelAfterWake) return false;
  return countOnFallingEdge ? (levelBeforeSleep && !levelAfterWake) : (!levelBeforeSleep && levelAfterWake);
}

// How long to sleep: until the next load check, or sooner if a connection is due before that.
inline uint32_t sleepDurationMs(uint32_t loadPollMs, uint64_t nowMs, uint64_t connectionDueMs) {
  if (connectionDueMs <= nowMs) return 0;
  uint64_t until = connectionDueMs - nowMs;
  return until < loadPollMs ? (uint32_t)until : loadPollMs;
}

// When the next connection is due while asleep: the hourly check-in, or sooner when samples are
// still stored after a failed upload.
inline uint64_t connectionDueMs(const Config& cfg, uint64_t lastAttemptMs, bool samplesStored) {
  uint32_t s = samplesStored && cfg.retryIntervalS < cfg.checkInIntervalS ? cfg.retryIntervalS : cfg.checkInIntervalS;
  return lastAttemptMs + (uint64_t)s * 1000u;
}

}  // namespace wl
