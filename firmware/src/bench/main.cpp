// bench mode: prints every sensor once a second over serial. No sleep, no Wi-Fi, nothing saved.
// See docs/bench.md for what the output should look like.
//
// Keys (type in the serial monitor, then Enter):  z = zero both load cells (until the next reset)
//                                                 c = clear the wheel totals

#include <Arduino.h>
#include <config.h>
#include <walker_logic.h>

#include "../hal/board.h"
#include "../hal/kv_nvs.h"

static wl::Config cfg = makeConfig();
static wl::Scale scale;
static wl::UseDetector use(cfg);
static wl::SecondAverager avg[2];
static NvsKeyValue kv;
static uint64_t nextSecondMs = 0;
static uint32_t shownTotal[2] = {0, 0};
static bool zeroRequested = true;   // the first full second becomes the zero
static uint32_t lines = 0;

static const char* sideName(int s) { return s == wl::LEFT ? "L" : "R"; }

void setup() {
  Serial.begin(SERIAL_BAUD);
  delay(300);
  Serial.println();
  Serial.printf("Sensor walker %s, bench mode. Prints all sensors once a second. No sleep, no Wi-Fi.\n", FIRMWARE_VERSION);
  Serial.printf("Wheel sensors configured: %d (%s). Keys: z = zero, c = clear wheel totals.\n", WHEEL_SENSORS,
                WHEEL_SENSORS == 2 ? "left GPIO 25 and right GPIO 26" : (WHEEL_SINGLE_SIDE == wl::LEFT ? "left, GPIO 25" : "right, GPIO 26"));

  wl::Calibration cal;
  if (kv.load("cal", &cal, sizeof(cal))) {
    scale.cal = cal;
  } else {
    scale.cal.countsPerLb[0] = scale.cal.countsPerLb[1] = cfg.defaultCountsPerLb;
    scale.cal.calibrated[0] = scale.cal.calibrated[1] = 0;
  }
  for (int s = 0; s < 2; s++) {
    if (scale.cal.calibrated[s]) Serial.printf("Load cell %s: calibrated, %.1f counts per lb.\n", sideName(s), scale.cal.countsPerLb[s]);
    else Serial.printf("Load cell %s: NOT calibrated. Pounds below use a rough default (%.0f counts per lb) until you run calibrate.\n", sideName(s), scale.cal.countsPerLb[s]);
  }
  board::begin(cfg);
  board::loadPower(true);
  delay(cfg.settleMs);
  nextSecondMs = board::nowMs() + 1000;
}

void loop() {
  for (int s = 0; s < 2; s++) {
    if (board::loadReady((wl::Side)s)) avg[s].add(board::loadRead((wl::Side)s));
  }
  while (Serial.available()) {
    int c = Serial.read();
    if (c == 'z' || c == 'Z') zeroRequested = true;
    if (c == 'c' || c == 'C') { shownTotal[0] = board::wheelTotal(wl::LEFT); shownTotal[1] = board::wheelTotal(wl::RIGHT); Serial.println("Wheel totals cleared."); }
  }
  uint64_t now = board::nowMs();
  if (now < nextSecondMs) { delay(cfg.pollMs); return; }
  nextSecondMs += 1000;

  bool valid[2];
  int32_t mean[2] = {0, 0}, lo[2] = {0, 0}, hi[2] = {0, 0};
  uint16_t n[2] = {0, 0};
  uint32_t counts[2] = {0, 0};
  for (int s = 0; s < 2; s++) {
    valid[s] = avg[s].take(&mean[s], &lo[s], &hi[s], &n[s]);
    if (board::wheelConfigured((wl::Side)s)) counts[s] = board::takeWheelCount((wl::Side)s);
  }
  if (zeroRequested && valid[0] && valid[1]) {
    scale.zero.raw[0] = mean[0];
    scale.zero.raw[1] = mean[1];
    zeroRequested = false;
    Serial.printf("Zeroed: L raw %ld, R raw %ld (bench mode does not save this).\n", (long)mean[0], (long)mean[1]);
  }
  float lb[2];
  for (int s = 0; s < 2; s++) lb[s] = valid[s] ? scale.pounds((wl::Side)s, mean[s]) : 0;
  use.onSecond((uint32_t)(now / 1000), lb[0], lb[1], counts[0] + counts[1]);

  if (lines++ % 20 == 0) {
    Serial.println("   time | left leg: raw        lb  n/s | right leg: raw       lb  n/s | wheel L +n total pin | wheel R +n total pin | moving in use");
  }
  char line[220];
  int at = snprintf(line, sizeof(line), "%6lus |", (unsigned long)(now / 1000));
  for (int s = 0; s < 2; s++) {
    if (valid[s]) at += snprintf(line + at, sizeof(line) - at, " %14ld %8.2f %4u |", (long)mean[s], lb[s], (unsigned)n[s]);
    else at += snprintf(line + at, sizeof(line) - at, "    NO READING (check wiring)   |");
  }
  for (int s = 0; s < 2; s++) {
    if (board::wheelConfigured((wl::Side)s)) {
      at += snprintf(line + at, sizeof(line) - at, " %9lu %5lu %4s |", (unsigned long)counts[s],
                     (unsigned long)(board::wheelTotal((wl::Side)s) - shownTotal[s]), board::wheelLevel((wl::Side)s) ? "HIGH" : "LOW");
    } else {
      at += snprintf(line + at, sizeof(line) - at, "      (no sensor)     |");
    }
  }
  snprintf(line + at, sizeof(line) - at, " %6s %6s", use.moving() ? "yes" : "no", use.inUse() ? "yes" : "no");
  Serial.println(line);
}
