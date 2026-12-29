// Every number the logic uses, passed in as one struct so tests can change any of them.
// The values for the real device are in firmware/include/config.h.
#pragma once

#include <stdint.h>

namespace wl {

enum Side { LEFT = 0, RIGHT = 1 };

struct Config {
  const char* firmware;          // sent as "firmware" in every upload

  // Wheels (Steven, 2026-12-28: one sensor by default; two is the plan's original design).
  uint8_t wheelSensors;          // 1 or 2
  Side singleWheelSide;          // with 1 sensor: which wheel it is on (its count is sent as lc or rc)
  uint32_t pulseIgnoreMs;        // ignore a pulse this soon after the last counted one
  bool countOnFallingEdge;       // which edge is "one magnet"

  // Plan section 5.
  uint32_t movingWindowS;        // moving: a wheel counted within this many seconds
  uint32_t inUseWindowS;         // in use: a wheel counted within this many seconds ...
  float inUseMinLb;              // ... or either back leg over this

  // Plan section 6, normal operation and sleep.
  uint32_t uploadIntervalS;      // upload this often while awake. 300: the plan (Wi-Fi off in between). 1: live
  uint32_t keepWifiBelowS;       // an upload interval under this keeps Wi-Fi on and uploads in the background (live)
  uint32_t liveOfflineAfterS;    // live: Wi-Fi not joined for this long counts as a failed upload (joining takes a few seconds)
  uint32_t sleepAfterIdleS;      // sleep after this long with no use
  uint32_t loadPollS;            // asleep: check the load cells this often
  uint32_t checkInIntervalS;     // asleep: connect this often with nothing to send
  uint32_t retryIntervalS;       // asleep with samples still stored: try again this often
  uint32_t settleMs;             // HX711 settling time after power-up
  uint32_t loadReadTimeoutMs;    // give up waiting for one reading after this long
  uint32_t pollMs;               // how long the main loop rests between looks at the HX711s

  // Zeroing.
  uint32_t steadyCheckMs;        // how long to watch the readings for "steady" at boot and for the app
  float steadyRangeLb;           // steady: highest minus lowest reading under this
  float bootZeroMaxAwayLb;       // boot: keep the saved zero when the reading is further away than this
  uint32_t autoZeroStillS;       // automatic: wheels still this long ...
  float autoZeroWithinLb;        // ... and both legs within this of empty
  float autoZeroMinChangeLb;     // automatic: skip a zero that would change nothing

  // Faults.
  uint32_t notRespondingS;       // no reading from a load cell for this many seconds
  uint32_t stuckS;               // exactly the same raw value for this many seconds
  float outOfRangeLb;            // beyond this (either sign) is not a real load
  uint32_t wheelMismatchCounts;  // two sensors: one wheel counted this many while the other counted none

  // Storage and upload.
  uint16_t samplesPerBlock;      // one stored block = at most this many samples = one upload
  uint16_t maxStoredBlocks;      // storage is "full" at this many blocks, or when a write fails
  uint16_t maxEvents;            // events kept in memory until sent
  uint16_t maxEventsPerUpload;
  uint16_t maxUploadsPerConnection;

  // Live uploads: Wi-Fi stays on while awake and uploads run beside the sampling loop.
  bool live() const { return uploadIntervalS < keepWifiBelowS; }

  // Used until the calibrate mode has saved a real factor.
  float defaultCountsPerLb;
};

}  // namespace wl
