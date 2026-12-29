// Sensor walker firmware: every pin, timing and threshold in one place.
// Plain constants only (no Arduino includes), so the laptop unit tests use the same file.
//
// [assumed] marks a value that is a sensible default, not something Steven decided or measured.
// Change it here; nothing else in the code holds a copy.
#pragma once

#include <wl_config.h>

// ---- Version. Sent as "firmware" in every upload. ----
#define FIRMWARE_VERSION "0.5.0"

// ---- Wheel sensors (Steven, 2026-12-28) ----
// ONE Hall sensor on the left front wheel. For two sensors change this line to 2 and wire the second
// board to WHEEL_RIGHT_PIN (docs/wiring.md), and set the walker's wheel_sensors to 2 in the database.
#ifndef WHEEL_SENSORS   // (the checks also build with -DWHEEL_SENSORS=2 to prove both compile)
#define WHEEL_SENSORS 1
#endif
// With one sensor: which wheel it is on. wl::LEFT uses WHEEL_LEFT_PIN, wl::RIGHT uses WHEEL_RIGHT_PIN.
#define WHEEL_SINGLE_SIDE wl::LEFT

// ---- Pins (plan section 4). GPIO numbers; the name printed on a 30-pin WROOM-32 board is in the comment. ----
#define HX_LEFT_DT_PIN 16    // RX2   (WROVER board: use 32)
#define HX_LEFT_SCK_PIN 17   // TX2   (WROVER board: use 33)
#define HX_RIGHT_DT_PIN 18   // D18
#define HX_RIGHT_SCK_PIN 19  // D19
#define WHEEL_LEFT_PIN 25    // D25
#define WHEEL_RIGHT_PIN 26   // D26   (only read when WHEEL_SENSORS is 2, or WHEEL_SINGLE_SIDE is wl::RIGHT)

// ---- Serial ----
#define SERIAL_BAUD 115200

// ---- Wheels ----
#define PULSE_IGNORE_MS 10            // plan: ignore pulses within 10 ms of the last
#define WHEEL_COUNT_FALLING true      // [assumed] the sensor board's DOUT goes LOW in front of a magnet; count that edge
#define WHEEL_PIN_PULLUP true         // [assumed] harmless if the board already has its own pull-up
#define DISTANCE_PER_COUNT_MM 50.0f   // plan: about 50 mm with 8 magnets; bench and calibrate display only. The real value lives in the database

// ---- Definitions (plan section 5; the same numbers as public.app_config) ----
#define MOVING_WINDOW_S 2             // [assumed] in the plan
#define IN_USE_WINDOW_S 10
#define IN_USE_MIN_LB 4.0f

// ---- Normal operation and sleep (plan section 6) ----
// How often the walker uploads while it is awake (Steven, 2026-12-29: "have the device ping every
// second so we can see").
//   1    live: Wi-Fi stays on while awake and one upload goes out every second, with the current
//        reading, in use or not. The upload runs beside the sampling loop (src/hal/uplink_task.cpp).
//   300  the plan (section 6): every 5 minutes during use, Wi-Fi on, upload, Wi-Fi off.
// Any value under KEEP_WIFI_BELOW_S works the live way; any other value works the plan's way.
// Battery: plan section 11's estimates assume 300. See docs/firmware.md, "Live uploads: what they cost".
#ifndef UPLOAD_INTERVAL_S   // (the checks also build with -DUPLOAD_INTERVAL_S=300)
#define UPLOAD_INTERVAL_S 1
#endif
#define KEEP_WIFI_BELOW_S 60          // [assumed] joining Wi-Fi takes seconds, so under a minute it stays on
#define SLEEP_AFTER_IDLE_S 120        // sleep after 2 minutes with no use
#define LOAD_POLL_S 5                 // asleep: check the load cells every 5 seconds
#define CHECK_IN_INTERVAL_S 3600      // asleep: connect once an hour
#define RETRY_INTERVAL_S 300          // [assumed] asleep with samples still stored: try again every 5 minutes
#define HX_SETTLE_MS 400              // plan: about 400 ms after power-up at 10 samples a second
#define LOAD_READ_TIMEOUT_MS 300      // [assumed] one reading takes 100 ms at 10 samples a second
#define LOOP_POLL_MS 5                // [assumed] how often the loop looks for a new HX711 reading

// ---- Zeroing (plan section 6) ----
#define STEADY_CHECK_MS 2000          // [assumed] watch for 2 seconds at boot and for the app's Zero
#define STEADY_RANGE_LB 0.5f          // [assumed] steady: readings stay within half a pound
#define BOOT_ZERO_MAX_AWAY_LB 5.0f    // [assumed] in the plan
#define AUTO_ZERO_STILL_S 60
#define AUTO_ZERO_WITHIN_LB 2.0f
#define AUTO_ZERO_MIN_CHANGE_LB 0.05f // [assumed] an automatic zero that would move nothing is skipped

// ---- Faults ----
#define NOT_RESPONDING_S 2            // [assumed]
#define STUCK_S 10                    // [assumed] identical raw readings for 10 seconds
#define OUT_OF_RANGE_LB 600.0f        // [assumed] a 200 kg cell is 441 lb
#define WHEEL_MISMATCH_COUNTS 100     // [assumed] two sensors only: about 5 m on one wheel, none on the other

// ---- Storage and upload ----
#define SAMPLES_PER_BLOCK 300         // 5 minutes
#define MAX_STORED_BLOCKS 400         // [assumed] about 33 hours of use; 400 x 3 KB fits the default 1.4 MB data partition
#define MAX_EVENTS 48                 // [assumed]
#define MAX_EVENTS_PER_UPLOAD 40      // ingest allows 500
#define MAX_UPLOADS_PER_CONNECTION 40 // [assumed] a long backlog is sent over several connections
#define WIFI_CONNECT_TIMEOUT_MS 15000 // [assumed]
#define NTP_TIMEOUT_MS 10000          // [assumed]
#define HTTP_TIMEOUT_MS 15000         // [assumed]
#define LIVE_HTTP_TIMEOUT_MS 5000     // [assumed] live: give up on one upload after this; its samples go with the next
#define LIVE_TASK_STACK_BYTES 12288   // [assumed] the upload task's stack; a TLS handshake needs several KB
#define LIVE_TASK_CORE 0              // the Arduino loop (sampling) runs on core 1
#define LIVE_OFFLINE_AFTER_S 15        // [assumed] live: not joined for this long is logged as a failed upload (once)
#define LIVE_NTP_RESYNC_S 3600        // [assumed] live: ask the time servers again this often while awake
#define NTP_SERVER_1 "pool.ntp.org"   // [assumed]
#define NTP_SERVER_2 "time.google.com"
#define INGEST_PATH "/functions/v1/ingest"

// ---- Load cells ----
// Used only until the calibrate mode has saved a real factor for each side.
// [assumed] 200 kg cell, 2 mV/V, about 3 V excitation, HX711 gain 128: roughly 5700 counts a pound.
#define DEFAULT_COUNTS_PER_LB 5700.0f
#define HX_GAIN 128                   // channel A

// ---- calibrate mode ----
#define CAL_READ_SECONDS 3            // [assumed] average this long for each step
#define CAL_DISTANCE_MM 10000.0f      // plan: a measured 10 m walk

// ---- powerbank_test mode ----
#define POWERBANK_WAKE_INTERVAL_S 600 // plan: wakes every 10 minutes

inline wl::Config makeConfig() {
  wl::Config c;
  c.firmware = FIRMWARE_VERSION;
  c.wheelSensors = WHEEL_SENSORS;
  c.singleWheelSide = WHEEL_SINGLE_SIDE;
  c.pulseIgnoreMs = PULSE_IGNORE_MS;
  c.countOnFallingEdge = WHEEL_COUNT_FALLING;
  c.movingWindowS = MOVING_WINDOW_S;
  c.inUseWindowS = IN_USE_WINDOW_S;
  c.inUseMinLb = IN_USE_MIN_LB;
  c.uploadIntervalS = UPLOAD_INTERVAL_S;
  c.keepWifiBelowS = KEEP_WIFI_BELOW_S;
  c.liveOfflineAfterS = LIVE_OFFLINE_AFTER_S;
  c.sleepAfterIdleS = SLEEP_AFTER_IDLE_S;
  c.loadPollS = LOAD_POLL_S;
  c.checkInIntervalS = CHECK_IN_INTERVAL_S;
  c.retryIntervalS = RETRY_INTERVAL_S;
  c.settleMs = HX_SETTLE_MS;
  c.loadReadTimeoutMs = LOAD_READ_TIMEOUT_MS;
  c.pollMs = LOOP_POLL_MS;
  c.steadyCheckMs = STEADY_CHECK_MS;
  c.steadyRangeLb = STEADY_RANGE_LB;
  c.bootZeroMaxAwayLb = BOOT_ZERO_MAX_AWAY_LB;
  c.autoZeroStillS = AUTO_ZERO_STILL_S;
  c.autoZeroWithinLb = AUTO_ZERO_WITHIN_LB;
  c.autoZeroMinChangeLb = AUTO_ZERO_MIN_CHANGE_LB;
  c.notRespondingS = NOT_RESPONDING_S;
  c.stuckS = STUCK_S;
  c.outOfRangeLb = OUT_OF_RANGE_LB;
  c.wheelMismatchCounts = WHEEL_MISMATCH_COUNTS;
  c.samplesPerBlock = SAMPLES_PER_BLOCK;
  c.maxStoredBlocks = MAX_STORED_BLOCKS;
  c.maxEvents = MAX_EVENTS;
  c.maxEventsPerUpload = MAX_EVENTS_PER_UPLOAD;
  c.maxUploadsPerConnection = MAX_UPLOADS_PER_CONNECTION;
  c.defaultCountsPerLb = DEFAULT_COUNTS_PER_LB;
  return c;
}

#if UPLOAD_INTERVAL_S < 1
#error "UPLOAD_INTERVAL_S must be 1 or more"
#endif
#if WHEEL_SENSORS != 1 && WHEEL_SENSORS != 2
#error "WHEEL_SENSORS must be 1 or 2"
#endif
