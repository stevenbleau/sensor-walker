#include "wl_zero.h"

#include <math.h>

namespace wl {

bool isSteady(const Config& cfg, const Scale& scale, const Readings& r) {
  for (int s = 0; s < 2; s++) {
    if (!r.valid[s]) return false;
    if (scale.spanPounds((Side)s, r.maxRaw[s], r.minRaw[s]) >= cfg.steadyRangeLb) return false;
  }
  return true;
}

static ZeroDecision decision(bool apply, const Readings& r, const Scale& scale, const char* note) {
  ZeroDecision d;
  d.apply = apply;
  for (int s = 0; s < 2; s++) d.newRaw[s] = apply ? r.mean[s] : scale.zero.raw[s];
  d.note = note;
  return d;
}

ZeroDecision bootZero(const Config& cfg, const Scale& scale, const Readings& r) {
  if (!r.valid[0] || !r.valid[1]) return decision(false, r, scale, "load cell not responding");
  bool steady = isSteady(cfg, scale, r);
  if (scale.zero.saved) {
    if (!steady) return decision(false, r, scale, "readings not steady, kept the saved zero");
    for (int s = 0; s < 2; s++) {
      if (scale.spanPounds((Side)s, r.mean[s], scale.zero.raw[s]) > cfg.bootZeroMaxAwayLb) {
        return decision(false, r, scale, "reading far from the saved zero, kept the saved zero");
      }
    }
    return decision(true, r, scale, "");
  }
  // No saved zero: there is nothing to keep, so the reading is used either way.
  return decision(true, r, scale, steady ? "" : "readings not steady, no saved zero to keep");
}

ZeroDecision appZero(const Config& cfg, const Scale& scale, const Readings& r) {
  if (!r.valid[0] || !r.valid[1]) return decision(false, r, scale, "load cell not responding");
  if (!isSteady(cfg, scale, r)) return decision(false, r, scale, "readings not steady");
  return decision(true, r, scale, "");
}

void AutoZero::reset() {
  n_ = 0;
  for (int s = 0; s < 2; s++) { sum_[s] = 0; min_[s] = 0; max_[s] = 0; }
}

bool AutoZero::onSecond(const Scale& scale, const bool valid[2], const int32_t meanRaw[2], uint32_t wheelCounts, int32_t newRaw[2]) {
  if (wheelCounts > 0 || !valid[0] || !valid[1]) { reset(); return false; }
  for (int s = 0; s < 2; s++) {
    float lb = scale.pounds((Side)s, meanRaw[s]);
    if (fabsf(lb) > cfg_.autoZeroWithinLb) { reset(); return false; }
  }
  for (int s = 0; s < 2; s++) {
    if (n_ == 0) { min_[s] = meanRaw[s]; max_[s] = meanRaw[s]; }
    if (meanRaw[s] < min_[s]) min_[s] = meanRaw[s];
    if (meanRaw[s] > max_[s]) max_[s] = meanRaw[s];
  }
  for (int s = 0; s < 2; s++) {
    if (scale.spanPounds((Side)s, max_[s], min_[s]) >= cfg_.steadyRangeLb) {
      // Not steady: start again from this second.
      reset();
      for (int k = 0; k < 2; k++) { min_[k] = meanRaw[k]; max_[k] = meanRaw[k]; sum_[k] = meanRaw[k]; }
      n_ = 1;
      return false;
    }
  }
  for (int s = 0; s < 2; s++) sum_[s] += meanRaw[s];
  n_++;
  if (n_ < cfg_.autoZeroStillS) return false;
  bool changes = false;
  for (int s = 0; s < 2; s++) {
    int64_t m = sum_[s] >= 0 ? (sum_[s] + n_ / 2) / n_ : -((-sum_[s] + n_ / 2) / n_);
    newRaw[s] = (int32_t)m;
    if (scale.spanPounds((Side)s, newRaw[s], scale.zero.raw[s]) >= cfg_.autoZeroMinChangeLb) changes = true;
  }
  reset();
  return changes;
}

// ---------------------------------------------------------------- faults

static const int32_t kRawMax = 8388607;    // the HX711 is 24 bits, signed
static const int32_t kRawMin = -8388608;

FaultMonitor::FaultMonitor(const Config& cfg) : cfg_(cfg), mismatch_(false) {
  for (int s = 0; s < 2; s++) {
    missing_[s] = same_[s] = 0;
    lastRaw_[s] = 0;
    haveLast_[s] = false;
    notResponding_[s] = stuck_[s] = outOfRange_[s] = false;
    alone_[s] = 0;
  }
}

void FaultMonitor::onWake() {
  for (int s = 0; s < 2; s++) { missing_[s] = same_[s] = 0; haveLast_[s] = false; }
}

static void raise(std::vector<Fault>* raised, const char* flag, int side) {
  Fault f;
  f.flag = flag;
  f.side = side;
  raised->push_back(f);
}

void FaultMonitor::onLoadCheck(const bool valid[2], std::vector<Fault>* raised) {
  for (int s = 0; s < 2; s++) {
    if (valid[s]) { notResponding_[s] = false; continue; }
    if (!notResponding_[s]) { notResponding_[s] = true; raise(raised, "load_cell_not_responding", s); }
  }
}

void FaultMonitor::onSecond(const Scale& scale, const bool valid[2], const int32_t meanRaw[2], const int32_t minRaw[2],
                            const int32_t maxRaw[2], const uint32_t counts[2], std::vector<Fault>* raised) {
  for (int s = 0; s < 2; s++) {
    if (!valid[s]) {
      missing_[s]++;
      same_[s] = 0;
      haveLast_[s] = false;
      if (missing_[s] >= cfg_.notRespondingS && !notResponding_[s]) {
        notResponding_[s] = true;
        raise(raised, "load_cell_not_responding", s);
      }
      continue;
    }
    missing_[s] = 0;
    notResponding_[s] = false;

    // Stuck: every reading in the second identical, and identical to the seconds before.
    // A working cell always shows some noise in its last digits.
    bool flat = minRaw[s] == maxRaw[s];
    if (flat && haveLast_[s] && lastRaw_[s] == meanRaw[s]) same_[s]++;
    else same_[s] = flat ? 1 : 0;
    lastRaw_[s] = meanRaw[s];
    haveLast_[s] = flat;
    if (same_[s] >= cfg_.stuckS) {
      if (!stuck_[s]) { stuck_[s] = true; raise(raised, "load_cell_stuck", s); }
    } else {
      stuck_[s] = false;
    }

    float lb = scale.pounds((Side)s, meanRaw[s]);
    bool out = minRaw[s] <= kRawMin || maxRaw[s] >= kRawMax || fabsf(lb) > cfg_.outOfRangeLb;
    if (out && !outOfRange_[s]) raise(raised, "load_cell_out_of_range", s);
    outOfRange_[s] = out;
  }

  // One wheel counting while the other does not. Only possible to tell with two sensors.
  if (cfg_.wheelSensors >= 2) {
    if (counts[0] > 0 && counts[1] > 0) {
      alone_[0] = alone_[1] = 0;
      mismatch_ = false;
    } else {
      for (int s = 0; s < 2; s++) {
        if (counts[s] == 0) continue;
        alone_[s] += counts[s];
        alone_[1 - s] = 0;
        if (alone_[s] >= cfg_.wheelMismatchCounts && !mismatch_) {
          mismatch_ = true;
          raise(raised, "wheel_mismatch", 1 - s);
        }
      }
    }
  }
}

// ---------------------------------------------------------------- calibrate mode

bool countsPerLbFrom(int32_t rawEmpty, int32_t rawLoaded, float knownLb, float* countsPerLb) {
  if (!(knownLb > 0)) return false;
  double delta = (double)rawLoaded - (double)rawEmpty;
  double perLb = delta / (double)knownLb;
  // Under 50 counts a pound is far below any HX711 with a load cell on it: the weight was not felt.
  if (fabs(perLb) < 50.0) return false;
  *countsPerLb = (float)perLb;
  return true;
}

bool distancePerCountMm(const Config& cfg, float distanceMm, uint32_t leftCounts, uint32_t rightCounts, float* mmPerCount) {
  double counts;
  if (cfg.wheelSensors >= 2) counts = ((double)leftCounts + (double)rightCounts) / 2.0;
  else counts = cfg.singleWheelSide == LEFT ? (double)leftCounts : (double)rightCounts;
  if (!(distanceMm > 0) || counts < 1.0) return false;
  *mmPerCount = (float)((double)distanceMm / counts);
  return true;
}

// ---------------------------------------------------------------- powerbank_test mode

static const uint32_t kRunMagic = 0x314E5552u;  // "RUN1"

void runHistoryStart(RunHistory* h) {
  if (h->magic != kRunMagic) {
    h->magic = kRunMagic;
    h->runNumber = 0;
    for (int i = 0; i < RunHistory::kRuns; i++) h->wakes[i] = 0;
  }
  for (int i = RunHistory::kRuns - 1; i > 0; i--) h->wakes[i] = h->wakes[i - 1];
  h->wakes[0] = 0;
  h->runNumber++;
}

void runHistoryWake(RunHistory* h) { h->wakes[0]++; }

uint32_t runMinutes(uint32_t wakes, uint32_t wakeIntervalS) { return (uint32_t)((uint64_t)wakes * wakeIntervalS / 60u); }

}  // namespace wl
