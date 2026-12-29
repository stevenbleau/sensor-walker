// Calibration, zeroing and fault detection (plan section 6). No hardware in here.
#pragma once

#include <stdint.h>
#include <vector>

#include "wl_config.h"

namespace wl {

// pounds = (raw - zero) / countsPerLb. Saved in flash by the calibrate mode.
struct Calibration {
  float countsPerLb[2];
  uint8_t calibrated[2];   // 0: still the default from config
};

struct Zero {
  int32_t raw[2];
  uint8_t saved;           // 0: nothing has been saved yet
};

class Scale {
 public:
  Scale() { cal.countsPerLb[0] = cal.countsPerLb[1] = 1; cal.calibrated[0] = cal.calibrated[1] = 0; zero.raw[0] = zero.raw[1] = 0; zero.saved = 0; }
  float pounds(Side s, int32_t raw) const { return (float)((double)(raw - zero.raw[s]) / (double)cal.countsPerLb[s]); }
  // A difference in raw counts as pounds, always 0 or more.
  float spanPounds(Side s, int32_t rawA, int32_t rawB) const {
    double d = ((double)rawA - (double)rawB) / (double)cal.countsPerLb[s];
    return (float)(d < 0 ? -d : d);
  }
  Calibration cal;
  Zero zero;
};

// What a short watch of both load cells saw (raw values).
struct Readings {
  bool valid[2];        // false: that load cell gave no readings
  int32_t mean[2];
  int32_t minRaw[2];
  int32_t maxRaw[2];
};

bool isSteady(const Config& cfg, const Scale& scale, const Readings& r);

struct ZeroDecision {
  bool apply;           // true: newRaw becomes the zero
  int32_t newRaw[2];
  const char* note;     // "" when applied normally; otherwise why not, or a warning
};

// At boot. Zero if the readings are steady. If a saved zero exists and the reading is more than
// bootZeroMaxAwayLb from it, keep the saved zero and warn: someone may be leaning.
ZeroDecision bootZero(const Config& cfg, const Scale& scale, const Readings& r);

// From the app: only if the readings are steady.
ZeroDecision appZero(const Config& cfg, const Scale& scale, const Readings& r);

// Automatic: wheels still for autoZeroStillS, and for all of that time both legs steady and within
// autoZeroWithinLb of empty. Fed once per awake second; never fed while asleep, so it cannot zero
// on waking.
class AutoZero {
 public:
  explicit AutoZero(const Config& cfg) : cfg_(cfg) { reset(); }
  void reset();
  // Returns true when a zero is due; then newRaw holds the mean over the still period.
  bool onSecond(const Scale& scale, const bool valid[2], const int32_t meanRaw[2], uint32_t wheelCounts, int32_t newRaw[2]);
  uint32_t stillSeconds() const { return n_; }

 private:
  const Config& cfg_;
  uint32_t n_;
  int64_t sum_[2];
  int32_t min_[2], max_[2];
};

// ---- Faults (plan section 6, fault flags) ----
// Each fault is reported once when it starts, and again only after it has gone away and come back.
struct Fault {
  const char* flag;   // load_cell_not_responding, load_cell_stuck, load_cell_out_of_range, wheel_mismatch
  int side;           // LEFT or RIGHT; for wheel_mismatch the wheel that is NOT counting
};

class FaultMonitor {
 public:
  explicit FaultMonitor(const Config& cfg);
  // Once per awake second. Raw 24-bit HX711 limits count as out of range too.
  void onSecond(const Scale& scale, const bool valid[2], const int32_t meanRaw[2], const int32_t minRaw[2],
                const int32_t maxRaw[2], const uint32_t counts[2], std::vector<Fault>* raised);
  // The 5-second load check while asleep: only "not responding" can be seen there.
  void onLoadCheck(const bool valid[2], std::vector<Fault>* raised);
  // Awake again after sleep: streaks of seconds start over, reported faults stay reported.
  void onWake();

 private:
  const Config& cfg_;
  uint32_t missing_[2], same_[2];
  int32_t lastRaw_[2];
  bool haveLast_[2];
  bool notResponding_[2], stuck_[2], outOfRange_[2];
  uint32_t alone_[2];       // counts by this wheel since the other one last counted
  bool mismatch_;
};

// ---- Calibrate mode arithmetic ----

// Counts per pound from an empty reading and a reading with a known weight on the cell.
// False when the weight changed the reading too little to trust (wiring, or nothing on the cell).
bool countsPerLbFrom(int32_t rawEmpty, int32_t rawLoaded, float knownLb, float* countsPerLb);

// Distance per count from a measured walk: the distance divided by the average count of the
// configured sensor(s). With one sensor only that sensor's count is used.
bool distancePerCountMm(const Config& cfg, float distanceMm, uint32_t leftCounts, uint32_t rightCounts, float* mmPerCount);

// ---- powerbank_test mode ----
// The last few runs' wake counts, kept in flash. A run starts at every boot (opening the serial
// monitor reboots the board too), so the history shows the long run even after a later short one.
struct RunHistory {
  enum { kRuns = 6 };
  uint32_t magic;
  uint32_t runNumber;            // the current run
  uint32_t wakes[kRuns];         // wakes[0] is the current run, wakes[1] the one before, ...
};
void runHistoryStart(RunHistory* h);   // call at boot: begins a new run (or a fresh history)
void runHistoryWake(RunHistory* h);    // call at each timed wake
uint32_t runMinutes(uint32_t wakes, uint32_t wakeIntervalS);

}  // namespace wl
