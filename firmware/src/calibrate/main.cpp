// calibrate mode: guided serial steps for each load cell and for distance per count
// (plan section 6, Calibration). Step by step instructions: docs/bench.md.
//
// The load cell factors are saved in the ESP32's flash and are used by bench and production.
// The distance per count is printed, not saved: that value lives in the database.

#include <Arduino.h>
#include <config.h>
#include <walker_logic.h>

#include "../hal/board.h"
#include "../hal/kv_nvs.h"

static wl::Config cfg = makeConfig();
static NvsKeyValue kv;
static wl::Calibration cal;

static const char* sideWord(int s) { return s == wl::LEFT ? "LEFT" : "RIGHT"; }

// Waits for a line typed in the serial monitor (ended by Enter).
static String readLine() {
  String text;
  while (true) {
    while (!Serial.available()) delay(10);
    char c = (char)Serial.read();
    if (c == '\r') continue;
    if (c == '\n') break;
    text += c;
  }
  text.trim();
  return text;
}

static void waitForEnter(const char* prompt) {
  Serial.println(prompt);
  readLine();
}

// The mean raw reading of one load cell over CAL_READ_SECONDS. False when it gave no readings.
static bool readRaw(wl::Side s, int32_t* mean, float* spread) {
  wl::SecondAverager a;
  while (board::loadReady(s)) board::loadRead(s);   // drop a stale reading
  uint64_t end = board::nowMs() + (uint64_t)CAL_READ_SECONDS * 1000;
  while (board::nowMs() < end) {
    if (board::loadReady(s)) a.add(board::loadRead(s));
    delay(cfg.pollMs);
  }
  int32_t lo = 0, hi = 0;
  uint16_t n = 0;
  if (!a.take(mean, &lo, &hi, &n) || n < 5) return false;
  *spread = (float)(hi - lo);
  return true;
}

static void showSaved() {
  for (int s = 0; s < 2; s++) {
    if (cal.calibrated[s]) Serial.printf("  %s load cell: %.2f counts per lb (saved)\n", sideWord(s), cal.countsPerLb[s]);
    else Serial.printf("  %s load cell: not calibrated yet (default %.0f counts per lb)\n", sideWord(s), cal.countsPerLb[s]);
  }
}

static void calibrateCell(wl::Side s) {
  Serial.printf("\n--- %s load cell ---\n", sideWord(s));
  Serial.println("Step 1 of 3. Take ALL weight off this load cell.");
  waitForEnter("Press Enter when nothing is on it.");
  int32_t empty = 0, loaded = 0;
  float spread = 0;
  Serial.printf("Reading for %d seconds, do not touch it...\n", CAL_READ_SECONDS);
  if (!readRaw(s, &empty, &spread)) { Serial.println("No readings from this load cell. Check its four wires and the HX711 wiring, then try again."); return; }
  Serial.printf("Empty: raw %ld (readings spread over %.0f counts).\n", (long)empty, spread);

  Serial.println("Step 2 of 3. Put a KNOWN weight directly on the load cell, centered and still.");
  Serial.println("Type its weight in pounds and press Enter (for example 25).");
  float known = readLine().toFloat();
  if (!(known > 0)) { Serial.println("That is not a weight. Nothing saved."); return; }
  Serial.printf("Reading for %d seconds, do not touch it...\n", CAL_READ_SECONDS);
  if (!readRaw(s, &loaded, &spread)) { Serial.println("No readings from this load cell. Nothing saved."); return; }
  Serial.printf("With %.2f lb: raw %ld (readings spread over %.0f counts).\n", known, (long)loaded, spread);

  float factor = 0;
  if (!wl::countsPerLbFrom(empty, loaded, known, &factor)) {
    Serial.println("The reading hardly changed, so the weight was not felt by this load cell. Nothing saved.");
    Serial.println("Check that the weight sits on the button of the cell and that this is the cell wired to this side.");
    return;
  }
  Serial.printf("Result: %.2f counts per lb.%s\n", factor, factor < 0 ? " (Negative: the cell's signal wires are swapped. That is fine, the sign is handled.)" : "");

  Serial.println("Step 3 of 3. Type y and press Enter to save, anything else to discard.");
  String answer = readLine();
  if (answer != "y" && answer != "Y") { Serial.println("Discarded."); return; }
  cal.countsPerLb[s] = factor;
  cal.calibrated[s] = 1;
  if (kv.save("cal", &cal, sizeof(cal))) Serial.println("Saved in flash. It stays there when you flash another mode.");
  else Serial.println("COULD NOT SAVE to flash.");

  Serial.println("Check: leave the weight on. Live pounds for 10 seconds (should read close to the known weight):");
  wl::Scale scale;
  scale.cal = cal;
  scale.zero.raw[s] = empty;
  for (int i = 0; i < 10; i++) {
    wl::SecondAverager a;
    uint64_t end = board::nowMs() + 1000;
    while (board::nowMs() < end) { if (board::loadReady(s)) a.add(board::loadRead(s)); delay(cfg.pollMs); }
    int32_t mean = 0;
    if (a.take(&mean)) Serial.printf("  %.2f lb\n", scale.pounds(s, mean));
    else Serial.println("  no reading");
  }
}

static void calibrateDistance() {
  Serial.println("\n--- Distance per count ---");
  Serial.printf("Uses the configured wheel sensor(s) only: %d sensor(s)%s.\n", WHEEL_SENSORS,
                WHEEL_SENSORS == 2 ? ", left and right" : (WHEEL_SINGLE_SIDE == wl::LEFT ? ", on the LEFT wheel" : ", on the RIGHT wheel"));
  Serial.printf("Mark a start line and a second line exactly %.1f m away.\n", CAL_DISTANCE_MM / 1000.0f);
  waitForEnter("Put the front wheels on the start line. Press Enter.");
  board::takeWheelCount(wl::LEFT);
  board::takeWheelCount(wl::RIGHT);
  uint32_t counts[2] = {0, 0};
  Serial.println("Walk straight to the second line and stop with the front wheels on it. Do not roll back.");
  Serial.println("Press Enter when you are there. Counts so far are printed every 2 seconds.");
  uint64_t nextPrint = board::nowMs() + 2000;
  while (!Serial.available()) {
    for (int s = 0; s < 2; s++) if (board::wheelConfigured((wl::Side)s)) counts[s] += board::takeWheelCount((wl::Side)s);
    if (board::nowMs() >= nextPrint) {
      nextPrint += 2000;
      Serial.printf("  left %lu  right %lu\n", (unsigned long)counts[0], (unsigned long)counts[1]);
    }
    delay(20);
  }
  readLine();
  for (int s = 0; s < 2; s++) if (board::wheelConfigured((wl::Side)s)) counts[s] += board::takeWheelCount((wl::Side)s);
  Serial.printf("Counts: left %lu, right %lu.\n", (unsigned long)counts[0], (unsigned long)counts[1]);
  float mm = 0;
  if (!wl::distancePerCountMm(cfg, CAL_DISTANCE_MM, counts[0], counts[1], &mm)) {
    Serial.println("The configured sensor counted nothing. Check the sensor, the magnets and the wiring (bench mode shows the counts).");
    return;
  }
  Serial.printf("Result: %.2f mm per count (the plan expects about 50 with 8 magnets on a 5 inch wheel).\n", mm);
  Serial.println("This value is NOT saved on the walker. Put it in the database (docs/bench.md):");
  Serial.printf("  update public.walkers set distance_per_count_mm = %.2f where label = '<your walker label>';\n", mm);
}

static void referenceCheck() {
  Serial.println("\n--- Live pounds (for the reference check, plan section 6) ---");
  Serial.println("Take all weight off both back legs.");
  waitForEnter("Press Enter to zero.");
  wl::Scale scale;
  scale.cal = cal;
  float spread = 0;
  if (!readRaw(wl::LEFT, &scale.zero.raw[0], &spread) || !readRaw(wl::RIGHT, &scale.zero.raw[1], &spread)) {
    Serial.println("A load cell gave no readings.");
    return;
  }
  Serial.println("Zeroed. Hang the reference weight. Pounds are printed once a second; press Enter to stop.");
  wl::SecondAverager a[2];
  uint64_t next = board::nowMs() + 1000;
  while (!Serial.available()) {
    for (int s = 0; s < 2; s++) if (board::loadReady((wl::Side)s)) a[s].add(board::loadRead((wl::Side)s));
    if (board::nowMs() >= next) {
      next += 1000;
      int32_t l = 0, r = 0;
      bool okL = a[0].take(&l), okR = a[1].take(&r);
      Serial.printf("  left %.2f lb   right %.2f lb\n", okL ? scale.pounds(wl::LEFT, l) : 0.0f, okR ? scale.pounds(wl::RIGHT, r) : 0.0f);
    }
    delay(cfg.pollMs);
  }
  readLine();
}

static void menu() {
  Serial.println("\n=== Sensor walker " FIRMWARE_VERSION ", calibrate mode ===");
  showSaved();
  Serial.println("Type a number and press Enter:");
  Serial.println("  1  Calibrate the LEFT load cell");
  Serial.println("  2  Calibrate the RIGHT load cell");
  Serial.println("  3  Measure distance per count (10 m walk)");
  Serial.println("  4  Live pounds (reference check)");
  Serial.println("  5  Forget both load cell factors");
}

void setup() {
  Serial.begin(SERIAL_BAUD);
  delay(300);
  if (!kv.load("cal", &cal, sizeof(cal))) {
    cal.countsPerLb[0] = cal.countsPerLb[1] = cfg.defaultCountsPerLb;
    cal.calibrated[0] = cal.calibrated[1] = 0;
  }
  board::begin(cfg);
  board::loadPower(true);
  delay(cfg.settleMs);
  menu();
}

void loop() {
  String choice = readLine();
  if (choice == "1") calibrateCell(wl::LEFT);
  else if (choice == "2") calibrateCell(wl::RIGHT);
  else if (choice == "3") calibrateDistance();
  else if (choice == "4") referenceCheck();
  else if (choice == "5") {
    cal.countsPerLb[0] = cal.countsPerLb[1] = cfg.defaultCountsPerLb;
    cal.calibrated[0] = cal.calibrated[1] = 0;
    kv.save("cal", &cal, sizeof(cal));
    Serial.println("Both factors forgotten.");
  }
  menu();
}
