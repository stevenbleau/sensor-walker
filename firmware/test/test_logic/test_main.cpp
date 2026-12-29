// Unit tests for the firmware logic. They run on the laptop: `pio test -e native` (from firmware/),
// or `npm run test:m4:unit` from the repository root. No board is involved, and none of this is a
// hardware test.
//
// Plan section 10, milestone 4: "Unit tests cover in-use detection, zeroing rules, batching, retry,
// time correction and sleep decisions." The test names start with the area they cover.

#include <unity.h>

#include <config.h>
#include <walker_logic.h>

#include "fakes.h"

using namespace wl;

void setUp(void) {}
void tearDown(void) {}

// A whole device on the bench: the logic, with fake pins, flash, Wi-Fi and server.
struct Rig {
  Config cfg;
  FakeHal hal;
  FakeNet net;
  FakeBlocks blocks;
  FakeKv kv;
  FakeUplink uplink;
  App* app;

  // 300: the plan's upload every 5 minutes with Wi-Fi off in between. Every test written for
  // milestone 4 runs with it, unchanged. The live tests at the end use 1 (the default in config.h).
  explicit Rig(uint32_t uploadIntervalS = 300) : cfg(makeConfig()), net(hal), uplink(hal, net), app(0) {
    cfg.uploadIntervalS = uploadIntervalS;
    // As after the calibrate mode: 1000 counts a pound on both sides.
    Calibration cal;
    cal.countsPerLb[0] = cal.countsPerLb[1] = 1000.0f;
    cal.calibrated[0] = cal.calibrated[1] = 1;
    kv.save("cal", &cal, sizeof(cal));
  }
  ~Rig() { delete app; }

  void boot() {
    delete app;
    app = new App(cfg, hal, net, blocks, kv, &uplink);
    app->begin();
  }
  // Power lost and back: the time since boot starts again, flash is kept.
  void reboot() {
    net.utcBaseMs += (int64_t)hal.now;
    hal.now = 0;
    hal.powered = false;
    hal.pending[0] = hal.pending[1] = 0;
    boot();
  }
  void run(double seconds) {
    uint64_t end = hal.now + (uint64_t)(seconds * 1000.0);
    while (hal.now < end) app->step();
  }
  bool runUntilAsleep(double maxSeconds) {
    uint64_t end = hal.now + (uint64_t)(maxSeconds * 1000.0);
    while (hal.now < end && !app->asleep()) app->step();
    return app->asleep();
  }
  bool runUntilAwake(double maxSeconds) {
    uint64_t end = hal.now + (uint64_t)(maxSeconds * 1000.0);
    while (hal.now < end && app->asleep()) app->step();
    return !app->asleep();
  }
  void walk(double leftLb, double rightLb, double leftRate, double rightRate) {
    hal.lb[0] = leftLb; hal.lb[1] = rightLb; hal.rate[0] = leftRate; hal.rate[1] = rightRate;
  }
  void stop() { walk(0, 0, 0, 0); }
};

static bool contains(const std::string& text, const char* part) { return text.find(part) != std::string::npos; }

// ============================================================ config

void test_config_holds_the_plans_numbers() {
  Config c = makeConfig();
  TEST_ASSERT_EQUAL_STRING(FIRMWARE_VERSION, c.firmware);
  TEST_ASSERT_EQUAL(1, c.wheelSensors);            // Steven: one Hall sensor
  TEST_ASSERT_EQUAL(LEFT, c.singleWheelSide);      // on the left front wheel
  TEST_ASSERT_EQUAL(25, WHEEL_LEFT_PIN);
  TEST_ASSERT_EQUAL(26, WHEEL_RIGHT_PIN);
  TEST_ASSERT_EQUAL(16, HX_LEFT_DT_PIN);
  TEST_ASSERT_EQUAL(17, HX_LEFT_SCK_PIN);
  TEST_ASSERT_EQUAL(18, HX_RIGHT_DT_PIN);
  TEST_ASSERT_EQUAL(19, HX_RIGHT_SCK_PIN);
  TEST_ASSERT_EQUAL(10, c.pulseIgnoreMs);
  TEST_ASSERT_EQUAL(2, c.movingWindowS);
  TEST_ASSERT_EQUAL(10, c.inUseWindowS);
  TEST_ASSERT_EQUAL_FLOAT(4.0f, c.inUseMinLb);
  TEST_ASSERT_EQUAL(1, c.uploadIntervalS);         // Steven, 2026-12-29: live, one upload a second
  TEST_ASSERT_TRUE(c.live());
  c.uploadIntervalS = 300;                         // the plan's value is one setting away
  TEST_ASSERT_FALSE(c.live());
  TEST_ASSERT_EQUAL(120, c.sleepAfterIdleS);
  TEST_ASSERT_EQUAL(5, c.loadPollS);
  TEST_ASSERT_EQUAL(3600, c.checkInIntervalS);
  TEST_ASSERT_EQUAL(400, c.settleMs);
  TEST_ASSERT_EQUAL(60, c.autoZeroStillS);
  TEST_ASSERT_EQUAL_FLOAT(2.0f, c.autoZeroWithinLb);
  TEST_ASSERT_EQUAL_FLOAT(5.0f, c.bootZeroMaxAwayLb);
  TEST_ASSERT_EQUAL(600, POWERBANK_WAKE_INTERVAL_S);
}

// ============================================================ pulse counting

void test_pulses_one_count_per_edge_and_the_10_ms_ignore_window() {
  PulseCounter p(10);
  TEST_ASSERT_TRUE(p.onEdge(1000));
  TEST_ASSERT_FALSE(p.onEdge(1004));   // 4 ms after the last counted pulse: ignored
  TEST_ASSERT_FALSE(p.onEdge(1009));   // 9 ms: ignored
  TEST_ASSERT_TRUE(p.onEdge(1010));    // 10 ms: counted
  TEST_ASSERT_FALSE(p.onEdge(1019));   // measured from the last COUNTED pulse (1010)
  TEST_ASSERT_TRUE(p.onEdge(1020));
  TEST_ASSERT_EQUAL(3, p.take());
  TEST_ASSERT_EQUAL(0, p.take());
  TEST_ASSERT_EQUAL(3, p.total());
}

void test_pulses_ten_turns_of_eight_magnets_is_eighty() {
  // Milestone 6 expects exactly 80 from 10 turns. Here: 80 clean edges 60 ms apart, each followed
  // by two bounces 1 ms and 3 ms later.
  PulseCounter p(10);
  uint32_t t = 500;
  for (int i = 0; i < 80; i++) { p.onEdge(t); p.onEdge(t + 1); p.onEdge(t + 3); t += 60; }
  TEST_ASSERT_EQUAL(80, p.take());
}

void test_pulses_the_millisecond_clock_wrapping_does_not_lose_or_add_a_count() {
  PulseCounter p(10);
  TEST_ASSERT_TRUE(p.onEdge(0xFFFFFFFAu));   // 6 ms before the 32-bit clock wraps
  TEST_ASSERT_FALSE(p.onEdge(0x00000002u));  // 8 ms later, after the wrap: still inside the window
  TEST_ASSERT_TRUE(p.onEdge(0x00000004u));   // 10 ms later
  TEST_ASSERT_EQUAL(2, p.total());
  p.add(1);                                  // the pulse that woke the device
  TEST_ASSERT_EQUAL(3, p.take());
}

// ============================================================ one sample per second

void test_sampling_a_second_is_the_mean_of_its_readings() {
  SecondAverager a;
  int32_t mean, lo, hi;
  uint16_t n;
  TEST_ASSERT_FALSE(a.take(&mean));          // no reading: the load cell did not respond
  const int32_t readings[10] = {1000, 1002, 998, 1001, 999, 1003, 997, 1000, 1000, 1000};
  for (int i = 0; i < 10; i++) a.add(readings[i]);
  TEST_ASSERT_TRUE(a.take(&mean, &lo, &hi, &n));
  TEST_ASSERT_EQUAL(1000, mean);
  TEST_ASSERT_EQUAL(997, lo);
  TEST_ASSERT_EQUAL(1003, hi);
  TEST_ASSERT_EQUAL(10, n);
  TEST_ASSERT_FALSE(a.take(&mean));          // cleared for the next second
  a.add(-5); a.add(-6);                      // the back legs lifted: negative, kept signed
  TEST_ASSERT_TRUE(a.take(&mean));
  TEST_ASSERT_EQUAL(-6, mean);               // -5.5 rounds away from zero
}

void test_sampling_one_sample_per_second_from_non_blocking_reads() {
  Rig r;
  r.boot();
  r.walk(30, 25, 10, 0);
  r.run(20);
  r.stop();
  TEST_ASSERT_TRUE(r.runUntilAsleep(200));
  // Each second in use is one sample, with the mean of about ten readings.
  // (The second in which the load came off is a mix of both, so it is left out of this check.)
  int exact = 0, walking = 0;
  for (std::map<std::string, ServerSample>::const_iterator it = r.net.samples.begin(); it != r.net.samples.end(); ++it) {
    if (it->second.lc == 0) continue;
    walking++;
    TEST_ASSERT_UINT_WITHIN(1, 10, it->second.lc);
    if (fabs(it->second.l - 30.0) < 0.11 && fabs(it->second.r - 25.0) < 0.11) exact++;
  }
  TEST_ASSERT_INT_WITHIN(1, 20, walking);
  TEST_ASSERT_TRUE(exact >= walking - 1);
  TEST_ASSERT_EQUAL(0, r.net.duplicateSamples);
  // Consecutive seconds: 20 s of walking plus the 10 s the wheel still counts as recent.
  TEST_ASSERT_INT_WITHIN(2, 30, (int)r.net.samples.size());
}

// ============================================================ in-use detection

void test_in_use_moving_is_a_wheel_count_within_two_seconds() {
  Config c = makeConfig();
  UseDetector d(c);
  d.onSecond(100, 0, 0, 0);
  TEST_ASSERT_FALSE(d.moving());
  d.onSecond(101, 0, 0, 3);
  TEST_ASSERT_TRUE(d.moving());      // counted in this second
  d.onSecond(102, 0, 0, 0);
  TEST_ASSERT_TRUE(d.moving());      // counted in the second before: still inside 2 seconds
  d.onSecond(103, 0, 0, 0);
  TEST_ASSERT_FALSE(d.moving());     // same rule as the database's 2-second window
}

void test_in_use_load_over_four_pounds_on_either_leg() {
  Config c = makeConfig();
  UseDetector d(c);
  d.onSecond(1, 4.0f, 4.0f, 0);
  TEST_ASSERT_FALSE(d.inUse());      // exactly 4 lb is not "over 4 lb"
  d.onSecond(2, 4.1f, 0, 0);
  TEST_ASSERT_TRUE(d.inUse());       // left leg
  d.onSecond(3, 0, 4.1f, 0);
  TEST_ASSERT_TRUE(d.inUse());       // right leg
  d.onSecond(4, 3.0f, 3.0f, 0);
  TEST_ASSERT_FALSE(d.inUse());      // 6 lb in total but neither leg over 4
  d.onSecond(5, -1.0f, -0.5f, 0);
  TEST_ASSERT_FALSE(d.inUse());      // legs lifted
  TEST_ASSERT_FALSE(d.moving());
}

void test_in_use_a_wheel_moved_in_the_last_ten_seconds() {
  Config c = makeConfig();
  UseDetector d(c);
  d.onSecond(50, 0, 0, 1);
  TEST_ASSERT_TRUE(d.inUse());
  for (uint32_t s = 51; s <= 59; s++) {
    d.onSecond(s, 0, 0, 0);
    TEST_ASSERT_TRUE(d.inUse());     // seconds 50 to 59: ten seconds
  }
  d.onSecond(60, 0, 0, 0);
  TEST_ASSERT_FALSE(d.inUse());
  TEST_ASSERT_EQUAL(1, d.idleSeconds(60));
  d.onSecond(180, 0, 0, 0);
  TEST_ASSERT_EQUAL(121, d.idleSeconds(180));
}

void test_in_use_samples_are_recorded_only_while_in_use() {
  Rig r;
  r.boot();
  r.run(30);                           // nothing on it, wheels still
  TEST_ASSERT_EQUAL(0, (int)r.app->pendingSamples());
  r.walk(20, 20, 0, 0);                // leaning, not moving
  r.run(10);
  size_t leaning = r.app->pendingSamples();
  TEST_ASSERT_INT_WITHIN(1, 10, (int)leaning);
  r.stop();
  r.run(30);                           // hands off again
  TEST_ASSERT_INT_WITHIN(1, (int)leaning, (int)r.app->pendingSamples());
  r.walk(0, 0, 8, 0);                  // rolling with no load on the back legs
  r.run(5);
  r.stop();
  r.run(20);
  // 5 s rolling + the 9 s after the last count that are still "in use".
  TEST_ASSERT_INT_WITHIN(2, (int)leaning + 14, (int)r.app->pendingSamples());
}

// ============================================================ zeroing

static Readings steadyAt(int32_t left, int32_t right) {
  Readings r;
  r.valid[0] = r.valid[1] = true;
  r.mean[0] = left; r.mean[1] = right;
  r.minRaw[0] = left - 5; r.maxRaw[0] = left + 5;
  r.minRaw[1] = right - 5; r.maxRaw[1] = right + 5;
  return r;
}

static Scale scale1000() {
  Scale s;
  s.cal.countsPerLb[0] = s.cal.countsPerLb[1] = 1000.0f;
  return s;
}

void test_zero_boot_rule() {
  Config c = makeConfig();
  Scale s = scale1000();

  // No saved zero, steady: zero.
  ZeroDecision d = bootZero(c, s, steadyAt(120000, -80000));
  TEST_ASSERT_TRUE(d.apply);
  TEST_ASSERT_EQUAL(120000, d.newRaw[0]);
  TEST_ASSERT_EQUAL(-80000, d.newRaw[1]);
  TEST_ASSERT_EQUAL_STRING("", d.note);

  // A saved zero, steady and 3 lb away (3000 counts): zero again.
  s.zero.raw[0] = 120000; s.zero.raw[1] = -80000; s.zero.saved = 1;
  d = bootZero(c, s, steadyAt(123000, -80000));
  TEST_ASSERT_TRUE(d.apply);
  TEST_ASSERT_EQUAL(123000, d.newRaw[0]);

  // Exactly 5 lb away is not "more than 5 lb".
  d = bootZero(c, s, steadyAt(125000, -80000));
  TEST_ASSERT_TRUE(d.apply);

  // More than 5 lb away on either leg: someone may be leaning. Keep the saved zero and warn.
  d = bootZero(c, s, steadyAt(120000, -74000));
  TEST_ASSERT_FALSE(d.apply);
  TEST_ASSERT_EQUAL(120000, d.newRaw[0]);
  TEST_ASSERT_EQUAL(-80000, d.newRaw[1]);
  TEST_ASSERT_TRUE(contains(d.note, "far from the saved zero"));
  d = bootZero(c, s, steadyAt(110000, -80000));   // lighter than the saved zero counts too
  TEST_ASSERT_FALSE(d.apply);

  // Not steady (2 lb between the lowest and highest reading): keep the saved zero.
  Readings shaky = steadyAt(121000, -80000);
  shaky.minRaw[0] = 120000; shaky.maxRaw[0] = 122000;
  d = bootZero(c, s, shaky);
  TEST_ASSERT_FALSE(d.apply);
  TEST_ASSERT_TRUE(contains(d.note, "not steady"));

  // A load cell that gives nothing: keep.
  Readings dead = steadyAt(120000, -80000);
  dead.valid[1] = false;
  d = bootZero(c, s, dead);
  TEST_ASSERT_FALSE(d.apply);
  TEST_ASSERT_TRUE(contains(d.note, "not responding"));
}

void test_zero_boot_is_logged_with_old_and_new_values_and_saved() {
  Rig r;
  r.boot();
  // First boot: nothing saved, steady: zeroed to the empty readings and saved in flash.
  TEST_ASSERT_INT_WITHIN(5, 120000, r.app->scale().zero.raw[0]);
  TEST_ASSERT_INT_WITHIN(5, -80000, r.app->scale().zero.raw[1]);
  Zero saved;
  TEST_ASSERT_TRUE(r.kv.load("zero", &saved, sizeof(saved)));
  TEST_ASSERT_EQUAL(r.app->scale().zero.raw[0], saved.raw[0]);
  const ServerEvent* e = r.net.lastEvent("zero");
  TEST_ASSERT_NOT_NULL(e);
  TEST_ASSERT_TRUE(contains(e->data, "\"source\":\"boot\""));
  TEST_ASSERT_TRUE(contains(e->data, "\"old\":[0.00,0.00]"));
  TEST_ASSERT_TRUE(contains(e->data, "\"new\":[120.00,-80.00]"));
  TEST_ASSERT_TRUE(contains(e->data, "\"old_raw\":[0,0]"));

  // Second boot with someone leaning 20 lb on the left: the saved zero is kept, with a warning.
  int32_t before = r.app->scale().zero.raw[0];
  r.hal.lb[0] = 20;
  r.reboot();
  TEST_ASSERT_EQUAL(before, r.app->scale().zero.raw[0]);
  TEST_ASSERT_EQUAL(1, r.net.countEvents("zero"));                 // no second zero
  const ServerEvent* kept = r.net.lastEvent("zero_kept");
  TEST_ASSERT_NOT_NULL(kept);
  TEST_ASSERT_TRUE(contains(kept->data, "far from the saved zero"));
  TEST_ASSERT_TRUE(contains(kept->data, "\"away\":[20.00,"));

  // Third boot, empty and 1 lb of drift: zeroed again, old and new both in the log.
  r.hal.lb[0] = 0;
  r.hal.offset[0] += 1000;
  r.reboot();
  TEST_ASSERT_INT_WITHIN(5, 121000, r.app->scale().zero.raw[0]);
  TEST_ASSERT_EQUAL(2, r.net.countEvents("zero"));
  e = r.net.lastEvent("zero");
  TEST_ASSERT_TRUE(contains(e->data, "\"old\":[120.00,-80.00]"));
  TEST_ASSERT_TRUE(contains(e->data, "\"new\":[121.00,-80.00]"));
}

void test_zero_automatic_rule() {
  Config c = makeConfig();
  Scale s = scale1000();
  AutoZero z(c);
  bool valid[2] = {true, true};
  int32_t out[2];

  // Still for 60 seconds, both legs steady and 1 lb from empty: zero at the 60th second.
  int32_t raw[2] = {1000, -1000};
  for (int i = 0; i < 59; i++) TEST_ASSERT_FALSE(z.onSecond(s, valid, raw, 0, out));
  TEST_ASSERT_TRUE(z.onSecond(s, valid, raw, 0, out));
  TEST_ASSERT_EQUAL(1000, out[0]);
  TEST_ASSERT_EQUAL(-1000, out[1]);

  // A wheel count starts the 60 seconds again.
  for (int i = 0; i < 59; i++) TEST_ASSERT_FALSE(z.onSecond(s, valid, raw, 0, out));
  TEST_ASSERT_FALSE(z.onSecond(s, valid, raw, 1, out));
  for (int i = 0; i < 59; i++) TEST_ASSERT_FALSE(z.onSecond(s, valid, raw, 0, out));
  TEST_ASSERT_TRUE(z.onSecond(s, valid, raw, 0, out));

  // More than 2 lb from empty on one leg: never.
  int32_t heavy[2] = {2100, 0};
  for (int i = 0; i < 200; i++) TEST_ASSERT_FALSE(z.onSecond(s, valid, heavy, 0, out));
  int32_t negative[2] = {0, -2100};
  for (int i = 0; i < 200; i++) TEST_ASSERT_FALSE(z.onSecond(s, valid, negative, 0, out));

  // Within 2 lb but not steady (swinging by 1 lb): never.
  for (int i = 0; i < 200; i++) {
    int32_t swing[2] = {i % 2 ? 1000 : 0, 0};
    TEST_ASSERT_FALSE(z.onSecond(s, valid, swing, 0, out));
  }

  // A load cell with no reading: never.
  bool oneDead[2] = {true, false};
  for (int i = 0; i < 200; i++) TEST_ASSERT_FALSE(z.onSecond(s, oneDead, raw, 0, out));

  // Already at zero: nothing to change, so no zero and no log entry.
  int32_t empty[2] = {10, -10};
  for (int i = 0; i < 200; i++) TEST_ASSERT_FALSE(z.onSecond(s, valid, empty, 0, out));
}

void test_zero_automatic_is_logged_and_never_runs_on_waking() {
  Rig r;
  r.boot();
  TEST_ASSERT_EQUAL(1, r.net.countEvents("zero"));
  // The empty reading drifts by 1 lb on the right leg. Nobody touches the walker.
  r.hal.offset[1] += 1000;
  TEST_ASSERT_TRUE(r.runUntilAsleep(200));
  TEST_ASSERT_EQUAL(1, r.net.countEvents("zero", "\"source\":\"auto\""));
  const ServerEvent* e = r.net.lastEvent("zero");
  TEST_ASSERT_TRUE(contains(e->data, "\"old\":[120.00,-80.00]"));
  TEST_ASSERT_TRUE(contains(e->data, "\"new\":[120.00,-79.00]"));
  TEST_ASSERT_INT_WITHIN(5, -79000, r.app->scale().zero.raw[1]);

  // Asleep, a hand rests 1.5 lb on the left grip (under the 4 lb that wakes it), then the wheel
  // moves. Waking must not zero that hand away.
  r.hal.lb[0] = 1.5;
  r.run(60);
  TEST_ASSERT_TRUE(r.app->asleep());
  int zerosAsleep = r.net.countEvents("zero");
  r.hal.rate[0] = 5;
  TEST_ASSERT_TRUE(r.runUntilAwake(10));
  r.run(3);
  r.hal.rate[0] = 0;
  r.run(40);                            // awake and still, but for less than 60 seconds
  TEST_ASSERT_INT_WITHIN(5, 120000, r.app->scale().zero.raw[0]);
  r.hal.lb[0] = 0;
  TEST_ASSERT_TRUE(r.runUntilAsleep(300));
  TEST_ASSERT_EQUAL(zerosAsleep, r.net.countEvents("zero"));
}

void test_zero_from_the_app_runs_only_if_steady_and_reports() {
  Config c = makeConfig();
  Scale s = scale1000();
  s.zero.raw[0] = 100; s.zero.raw[1] = 200; s.zero.saved = 1;
  // Steady: applied, however far from the old zero (the app asked for hands off).
  ZeroDecision d = appZero(c, s, steadyAt(30000, 200));
  TEST_ASSERT_TRUE(d.apply);
  TEST_ASSERT_EQUAL(30000, d.newRaw[0]);
  // Not steady: refused, the old zero stays.
  Readings shaky = steadyAt(30000, 200);
  shaky.minRaw[1] = 0; shaky.maxRaw[1] = 600;
  d = appZero(c, s, shaky);
  TEST_ASSERT_FALSE(d.apply);
  TEST_ASSERT_EQUAL(100, d.newRaw[0]);
  TEST_ASSERT_EQUAL_STRING("readings not steady", d.note);
}

// ============================================================ commands

static Command zeroCommand(const char* id) {
  Command c;
  c.id = id;
  c.type = "zero";
  return c;
}

void test_commands_zero_runs_at_the_next_connection_and_reports_done() {
  Rig r;
  r.boot();
  TEST_ASSERT_TRUE(r.runUntilAsleep(200));
  r.hal.offset[0] += 3000;             // 3 lb of drift while asleep: over the automatic rule's 2 lb
  r.net.commands.push_back(zeroCommand("11111111-2222-4333-8444-555555555555"));
  int powerUps = r.hal.powerUps;
  r.run(3700);                         // the hourly check-in
  TEST_ASSERT_TRUE(r.app->asleep());
  TEST_ASSERT_EQUAL(1, (int)r.net.results.size());
  TEST_ASSERT_EQUAL_STRING("done", r.net.results[0].status.c_str());
  TEST_ASSERT_TRUE(contains(r.net.results[0].result, "\"old\":[120.00,-80.00]"));
  TEST_ASSERT_TRUE(contains(r.net.results[0].result, "\"new\":[123.00,-80.00]"));
  TEST_ASSERT_EQUAL(0, (int)r.net.commands.size());      // the server stopped handing it out
  TEST_ASSERT_INT_WITHIN(5, 123000, r.app->scale().zero.raw[0]);
  const ServerEvent* e = r.net.lastEvent("zero");
  TEST_ASSERT_TRUE(contains(e->data, "\"source\":\"command\""));
  TEST_ASSERT_TRUE(contains(e->data, "11111111-2222-4333-8444-555555555555"));
  TEST_ASSERT_TRUE(r.hal.powerUps > powerUps);            // the load cells were powered for it ...
  TEST_ASSERT_FALSE(r.hal.powered);                       // ... and are off again
}

void test_commands_zero_fails_when_readings_are_not_steady() {
  Rig r;
  r.boot();
  int32_t zero = r.app->scale().zero.raw[0];
  r.hal.noise = 2000;                  // +/- 2 lb of shaking
  r.walk(10, 10, 0, 0);
  r.net.commands.push_back(zeroCommand("aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee"));
  r.run(320);                          // in use: the 5-minute upload fetches the command
  TEST_ASSERT_EQUAL(1, (int)r.net.results.size());
  TEST_ASSERT_EQUAL_STRING("failed", r.net.results[0].status.c_str());
  TEST_ASSERT_EQUAL_STRING("{\"reason\":\"readings not steady\"}", r.net.results[0].result.c_str());
  TEST_ASSERT_EQUAL(zero, r.app->scale().zero.raw[0]);    // nothing was changed
}

void test_commands_an_id_already_run_is_reported_again_not_run_again() {
  Rig r;
  r.boot();
  TEST_ASSERT_TRUE(r.runUntilAsleep(200));
  const char* id = "99999999-8888-4777-8666-555555555555";
  r.net.commands.push_back(zeroCommand(id));
  // The reply to the result is lost, so the server never... it did get it; make the server lose it
  // instead: hand the same command out again by hand after the device has run it.
  r.run(3700);
  TEST_ASSERT_EQUAL(1, (int)r.net.results.size());
  int zeros = r.net.countEvents("zero");
  int saves = r.kv.saves;
  int32_t zero = r.app->scale().zero.raw[0];

  r.hal.offset[0] += 4000;             // if it ran again the zero would move by 4 lb
  r.net.commands.push_back(zeroCommand(id));
  r.run(3700);
  TEST_ASSERT_EQUAL(2, (int)r.net.results.size());        // reported again
  TEST_ASSERT_EQUAL_STRING(r.net.results[0].result.c_str(), r.net.results[1].result.c_str());
  TEST_ASSERT_EQUAL_STRING("done", r.net.results[1].status.c_str());
  TEST_ASSERT_EQUAL(zeros, r.net.countEvents("zero"));    // not run again
  TEST_ASSERT_EQUAL(zero, r.app->scale().zero.raw[0]);
  TEST_ASSERT_EQUAL(saves, r.kv.saves);

  // Also after a restart: the list of commands already run is in flash.
  r.hal.offset[0] -= 4000;
  r.reboot();
  int zerosAfterBoot = r.net.countEvents("zero");
  r.hal.offset[0] += 4000;
  r.net.commands.push_back(zeroCommand(id));
  TEST_ASSERT_TRUE(r.runUntilAsleep(200));
  TEST_ASSERT_EQUAL(3, (int)r.net.results.size());
  TEST_ASSERT_EQUAL_STRING(r.net.results[0].result.c_str(), r.net.results[2].result.c_str());
  TEST_ASSERT_EQUAL(0, r.net.countEvents("zero", "\"source\":\"command\"") - 1);   // one command zero in total
  (void)zerosAfterBoot;
}

void test_commands_an_unknown_type_is_reported_as_failed() {
  Rig r;
  r.boot();
  Command c;
  c.id = "12121212-3434-4565-8787-909090909090";
  c.type = "self_destruct";
  r.net.commands.push_back(c);
  TEST_ASSERT_TRUE(r.runUntilAsleep(200));
  TEST_ASSERT_EQUAL(1, (int)r.net.results.size());
  TEST_ASSERT_EQUAL_STRING("failed", r.net.results[0].status.c_str());
  TEST_ASSERT_TRUE(contains(r.net.results[0].result, "unknown command"));
}

void test_commands_the_log_keeps_the_last_eight() {
  FakeKv kv;
  CommandLog log(kv);
  log.begin();
  char id[40];
  for (int i = 0; i < 10; i++) {
    CommandResult r;
    snprintf(id, sizeof(id), "00000000-0000-4000-8000-%012d", i);
    r.id = id;
    r.done = i % 2 == 0;
    r.result = "{\"n\":1}";
    log.record(r);
  }
  CommandLog again(kv);                 // as after a restart
  again.begin();
  CommandResult out;
  TEST_ASSERT_FALSE(again.find("00000000-0000-4000-8000-000000000001", &out));   // pushed out
  TEST_ASSERT_TRUE(again.find("00000000-0000-4000-8000-000000000002", &out));
  TEST_ASSERT_TRUE(out.done);
  TEST_ASSERT_TRUE(again.find("00000000-0000-4000-8000-000000000009", &out));
  TEST_ASSERT_FALSE(out.done);
  TEST_ASSERT_EQUAL_STRING("{\"n\":1}", out.result.c_str());
}

// ============================================================ batching

void test_batching_uploads_every_five_minutes_during_use() {
  Rig r;
  r.boot();
  int postsAfterBoot = r.net.posts;
  r.walk(40, 35, 12, 0);
  r.run(299);
  TEST_ASSERT_EQUAL(postsAfterBoot, r.net.posts);         // nothing sent before 5 minutes
  TEST_ASSERT_EQUAL(0, (int)r.net.samples.size());
  r.run(8);
  TEST_ASSERT_EQUAL(postsAfterBoot + 1, r.net.posts);     // one upload at 5 minutes
  TEST_ASSERT_INT_WITHIN(2, 300, (int)r.net.samples.size());
  TEST_ASSERT_FALSE(r.net.connected);                     // Wi-Fi off again
  r.run(300);
  TEST_ASSERT_EQUAL(postsAfterBoot + 2, r.net.posts);     // and again 5 minutes later
  TEST_ASSERT_INT_WITHIN(8, 600, (int)r.net.samples.size());
  // Each connection syncs the time first.
  TEST_ASSERT_EQUAL(r.net.connects, r.net.timeSyncs);
}

void test_batching_samples_are_deleted_only_after_the_server_confirms() {
  Rig r;
  r.boot();
  r.walk(40, 35, 12, 0);
  r.net.forceStatus = 500;              // the server cannot store
  r.run(310);
  TEST_ASSERT_EQUAL(1, (int)r.app->storedBlocks());       // sent, not confirmed: still in flash
  TEST_ASSERT_EQUAL(0, r.blocks.removes);
  r.net.forceStatus = 401;              // wrong token: also kept
  r.run(305);
  TEST_ASSERT_EQUAL(2, (int)r.app->storedBlocks());
  TEST_ASSERT_EQUAL(0, r.blocks.removes);
  r.net.forceStatus = 0;
  r.net.garbleReply = true;             // 200 but not the ingest reply: not a confirmation
  r.run(305);
  TEST_ASSERT_EQUAL(3, (int)r.app->storedBlocks());
  r.net.garbleReply = false;
  r.stop();
  TEST_ASSERT_TRUE(r.runUntilAsleep(300));
  TEST_ASSERT_EQUAL(0, (int)r.app->storedBlocks());       // confirmed: deleted
  TEST_ASSERT_EQUAL(r.hal.delivered[0], r.net.sumLc());   // every wheel count arrived once
  TEST_ASSERT_EQUAL(0, r.app->droppedSamples());
}

void test_batching_block_format_round_trip_and_damage() {
  std::vector<Sample> in;
  for (int i = 0; i < 300; i++) {
    Sample s;
    s.t = 1798499401u + i;
    s.l10 = (int16_t)(94 - i);
    s.r10 = (int16_t)(-3 + i);
    s.lc = (uint8_t)(i % 256);
    s.rc = 0;
    in.push_back(s);
  }
  BlockHeader h;
  h.bootId = 7; h.utc = true; h.count = 300;
  std::vector<uint8_t> bytes;
  encodeBlock(h, in.data(), &bytes);
  TEST_ASSERT_EQUAL(16 + 300 * 10, (int)bytes.size());
  BlockHeader h2;
  std::vector<Sample> out;
  TEST_ASSERT_TRUE(decodeBlock(bytes, &h2, &out));
  TEST_ASSERT_EQUAL(7, h2.bootId);
  TEST_ASSERT_TRUE(h2.utc);
  TEST_ASSERT_EQUAL(300, (int)out.size());
  for (int i = 0; i < 300; i++) {
    TEST_ASSERT_EQUAL(in[i].t, out[i].t);
    TEST_ASSERT_EQUAL(in[i].l10, out[i].l10);
    TEST_ASSERT_EQUAL(in[i].r10, out[i].r10);
    TEST_ASSERT_EQUAL(in[i].lc, out[i].lc);
  }
  std::vector<uint8_t> cut(bytes.begin(), bytes.end() - 7);    // power lost during the write
  TEST_ASSERT_FALSE(decodeBlock(cut, &h2, &out));
  bytes[40] ^= 0x10;                                           // one flipped bit
  TEST_ASSERT_FALSE(decodeBlock(bytes, &h2, &out));

  TEST_ASSERT_EQUAL(94, toTenths(9.4f));
  TEST_ASSERT_EQUAL(-3, toTenths(-0.26f));
  TEST_ASSERT_EQUAL(32767, toTenths(99999.0f));
  TEST_ASSERT_EQUAL(255, toCount8(300));
}

// ============================================================ retry

void test_retry_wifi_down_keeps_samples_in_flash_and_sends_them_later() {
  Rig r;
  r.boot();
  r.walk(40, 35, 12, 0);
  r.net.wifi = false;                   // the router is unplugged
  r.run(30 * 60);                       // 30 minutes of walking
  TEST_ASSERT_TRUE(r.net.connectFailures >= 5);           // it tried at each interval
  TEST_ASSERT_TRUE(r.app->storedBlocks() >= 5);
  TEST_ASSERT_EQUAL(0, (int)r.net.samples.size());
  TEST_ASSERT_EQUAL(0, r.app->droppedSamples());
  TEST_ASSERT_EQUAL(0, r.blocks.removes);

  r.net.wifi = true;                    // back
  r.stop();
  TEST_ASSERT_TRUE(r.runUntilAsleep(600));
  TEST_ASSERT_EQUAL(0, (int)r.app->storedBlocks());
  TEST_ASSERT_EQUAL(0, r.app->droppedSamples());
  // Nothing lost and nothing doubled: every pulse the wheel made is on the server exactly once.
  TEST_ASSERT_EQUAL(r.hal.delivered[0], r.net.sumLc());
  TEST_ASSERT_EQUAL(0, r.net.duplicateSamples);
  TEST_ASSERT_TRUE(r.net.samples.size() > 1500);
  // The failed uploads are reported as a fault event once the connection is back.
  const ServerEvent* e = r.net.lastEvent("fault");
  TEST_ASSERT_NOT_NULL(e);
  TEST_ASSERT_EQUAL(1, r.net.countEvents("fault", "\"flag\":\"upload_failed\""));
  TEST_ASSERT_TRUE(r.net.countEvents("fault", "\"reason\":\"wifi\"") == 1);
}

void test_retry_asleep_with_samples_stored_tries_again_at_the_next_interval() {
  Rig r;
  r.boot();
  r.walk(40, 35, 12, 0);
  r.run(60);
  r.net.wifi = false;
  r.stop();
  TEST_ASSERT_TRUE(r.runUntilAsleep(300));                // the upload before sleep fails
  TEST_ASSERT_EQUAL(1, (int)r.app->storedBlocks());
  int connects = r.net.connects;
  r.run(16 * 60);
  // Asleep with samples stored: every 5 minutes, not once an hour.
  TEST_ASSERT_INT_WITHIN(1, 3, r.net.connects - connects);
  TEST_ASSERT_TRUE(r.app->asleep());
  r.net.wifi = true;
  r.run(6 * 60);
  TEST_ASSERT_EQUAL(0, (int)r.app->storedBlocks());
  TEST_ASSERT_EQUAL(r.hal.delivered[0], r.net.sumLc());
}

void test_retry_a_lost_reply_is_resent_and_changes_nothing() {
  Rig r;
  r.boot();
  r.walk(40, 35, 12, 0);
  r.net.loseReplies = 1;                // the server stores the batch, the device never hears back
  r.run(310);
  TEST_ASSERT_EQUAL(1, (int)r.app->storedBlocks());       // not confirmed: kept
  unsigned stored = (unsigned)r.net.samples.size();
  unsigned counts = r.net.sumLc();
  TEST_ASSERT_TRUE(stored > 290);
  r.run(300);                           // the next interval sends it again, with the next batch
  TEST_ASSERT_EQUAL(0, (int)r.app->storedBlocks());
  // The resend carried the very same seconds: the server skipped all of them.
  TEST_ASSERT_EQUAL(stored, r.net.duplicateSamples);
  r.stop();
  TEST_ASSERT_TRUE(r.runUntilAsleep(300));
  TEST_ASSERT_EQUAL(r.hal.delivered[0], r.net.sumLc());   // the distance is not doubled
  TEST_ASSERT_TRUE(r.net.sumLc() > counts);
}

void test_retry_storage_full_drops_the_oldest_and_counts_them() {
  Rig r;
  r.cfg.maxStoredBlocks = 3;            // room for 15 minutes
  r.boot();
  r.walk(40, 35, 12, 0);
  r.net.wifi = false;
  r.run(28 * 60);                       // 5 batches sealed; the 2 oldest had to go
  TEST_ASSERT_EQUAL(3, (int)r.app->storedBlocks());
  TEST_ASSERT_INT_WITHIN(8, 600, (int)r.app->droppedSamples());
  r.net.wifi = true;
  r.stop();
  TEST_ASSERT_TRUE(r.runUntilAsleep(600));
  unsigned dropped = r.app->droppedSamples();   // the batch sealed before sleeping pushed out one more
  // The newest samples survived; the count of lost ones is reported.
  char want[48];
  snprintf(want, sizeof(want), "\"count\":%u", dropped);
  TEST_ASSERT_EQUAL(1, r.net.countEvents("fault", "\"flag\":\"samples_dropped\""));
  TEST_ASSERT_EQUAL(1, r.net.countEvents("fault", want));
  TEST_ASSERT_EQUAL(1, r.net.countEvents("fault", "\"reason\":\"full\""));
  TEST_ASSERT_TRUE(r.net.samples.size() > 600);
  TEST_ASSERT_TRUE(r.net.sumLc() < r.hal.delivered[0]);

  // The same when the flash itself refuses the write.
  Config c = makeConfig();
  FakeBlocks small;
  small.capacityBytes = 2 * (16 + 300 * 10) + 100;   // two blocks fit, a third does not
  SampleQueue q(c, small);
  q.begin(1);
  Sample s;
  s.l10 = s.r10 = 0; s.lc = s.rc = 0;
  for (uint32_t i = 0; i < 900; i++) { s.t = 1798499401u + i; q.add(s, true); if (q.pendingFull()) q.seal(); }
  TEST_ASSERT_EQUAL(2, (int)q.blockCount());
  TEST_ASSERT_EQUAL(300, q.droppedTotal());
  std::vector<Sample> oldest;
  uint32_t id;
  TEST_ASSERT_TRUE(q.loadOldest(&id, &oldest));
  TEST_ASSERT_EQUAL(1798499401u + 300, oldest[0].t);      // the first five minutes are the ones lost
}

void test_retry_a_refused_body_does_not_block_the_queue() {
  Rig r;
  r.boot();
  r.walk(40, 35, 12, 0);
  r.net.rejectNext = 1;                 // the server says this upload can never be stored
  r.run(310);
  TEST_ASSERT_EQUAL(0, (int)r.app->storedBlocks());       // not kept: resending will not help
  TEST_ASSERT_INT_WITHIN(5, 300, (int)r.app->droppedSamples());
  r.run(305);
  TEST_ASSERT_TRUE(r.net.samples.size() > 290);           // the next batch goes through
  TEST_ASSERT_EQUAL(1, r.net.countEvents("fault", "\"flag\":\"upload_rejected\",\"status\":400"));
  TEST_ASSERT_EQUAL(1, r.net.countEvents("fault", "\"reason\":\"rejected\""));
}

// ============================================================ time correction

void test_time_before_the_first_sync_is_converted_once_the_clock_is_set() {
  Rig r;
  r.net.wifi = false;                   // no Wi-Fi at boot: no clock
  r.boot();
  TEST_ASSERT_FALSE(r.app->clock().isSet());
  uint64_t walkStart = r.hal.now;
  r.walk(40, 35, 12, 0);
  r.run(400);                           // one batch sealed with times since boot, more in memory
  uint64_t walkEnd = r.hal.now;
  TEST_ASSERT_TRUE(r.app->storedBlocks() >= 1);
  TEST_ASSERT_FALSE(r.app->clock().isSet());
  r.stop();
  r.net.wifi = true;
  TEST_ASSERT_TRUE(r.runUntilAsleep(600));
  TEST_ASSERT_TRUE(r.app->clock().isSet());
  TEST_ASSERT_EQUAL(0, (int)r.app->storedBlocks());
  TEST_ASSERT_EQUAL(r.hal.delivered[0], r.net.sumLc());

  // Real UTC at boot was 2026-12-28T23:10:01Z. The first and last samples must carry the real
  // time they were recorded, within a second.
  uint32_t first = (uint32_t)((r.net.utcBaseMs + (int64_t)walkStart) / 1000);
  uint32_t last = (uint32_t)((r.net.utcBaseMs + (int64_t)walkEnd) / 1000) + 9;   // + the 9 s still "in use"
  std::string firstT = r.net.samples.begin()->first;
  std::string lastT = r.net.samples.rbegin()->first;
  TEST_ASSERT_TRUE(firstT == isoTime(first) || firstT == isoTime(first + 1) || firstT == isoTime(first - 1));
  TEST_ASSERT_TRUE(lastT == isoTime(last) || lastT == isoTime(last + 1) || lastT == isoTime(last - 1));
  // One sample per second, no second used twice.
  TEST_ASSERT_EQUAL(0, r.net.duplicateSamples);
  // Events made before the clock was set are converted too: the boot event is stamped at boot.
  const ServerEvent* boot = r.net.lastEvent("boot");
  TEST_ASSERT_NOT_NULL(boot);
  TEST_ASSERT_EQUAL_STRING("2026-12-28T23:10:01Z", boot->t.c_str());
}

void test_time_converted_times_do_not_move_on_a_resend() {
  // Converted once and written back to flash: a later resync must not shift samples already stamped.
  Config c = makeConfig();
  FakeBlocks flash;
  SampleQueue q(c, flash);
  q.begin(4);
  Sample s;
  s.l10 = 100; s.r10 = 90; s.lc = 5; s.rc = 0;
  for (uint32_t i = 0; i < 300; i++) { s.t = 20 + i; q.add(s, false); }   // seconds since boot
  q.seal();
  uint32_t id;
  std::vector<Sample> got;
  TEST_ASSERT_FALSE(q.loadOldest(&id, &got));      // no clock yet: cannot be sent
  Clock clock;
  clock.set(1798499401000LL + 500000, 500000);     // set 500 s after boot
  q.onClockSet(clock);
  TEST_ASSERT_TRUE(q.loadOldest(&id, &got));
  TEST_ASSERT_EQUAL(1798499401u + 20, got[0].t);
  TEST_ASSERT_EQUAL(1798499401u + 319, got[299].t);
  clock.set(1798499401000LL + 900000 + 4000, 900000);   // resync: the clock was 4 s slow
  q.onClockSet(clock);                                   // even if asked again
  TEST_ASSERT_TRUE(q.loadOldest(&id, &got));
  TEST_ASSERT_EQUAL(1798499401u + 20, got[0].t);        // unchanged
}

void test_time_blocks_from_an_earlier_boot_without_a_clock_are_dropped_and_counted() {
  Rig r;
  r.net.wifi = false;
  r.boot();
  r.walk(40, 35, 12, 0);
  r.run(310);
  TEST_ASSERT_EQUAL(1, (int)r.app->storedBlocks());
  r.stop();
  r.net.wifi = true;
  r.reboot();                           // power lost before any clock: those times mean nothing now
  TEST_ASSERT_EQUAL(0, (int)r.app->storedBlocks());
  TEST_ASSERT_INT_WITHIN(5, 300, (int)r.app->droppedSamples());
  TEST_ASSERT_TRUE(r.runUntilAsleep(200));
  TEST_ASSERT_EQUAL(1, r.net.countEvents("fault", "\"reason\":\"no_clock\""));
  TEST_ASSERT_EQUAL(0, (int)r.net.samples.size());
}

void test_time_resyncs_at_each_connection() {
  Rig r;
  r.boot();
  TEST_ASSERT_TRUE(r.app->clock().isSet());
  TEST_ASSERT_EQUAL(1, r.net.timeSyncs);
  TEST_ASSERT_EQUAL((int64_t)(r.net.utcBaseMs / 1000 + 100), (int64_t)r.app->clock().utcSecondsAt(100000));
  TEST_ASSERT_TRUE(r.runUntilAsleep(200));
  TEST_ASSERT_EQUAL(2, r.net.timeSyncs);
  // While asleep the device's clock falls 7 seconds behind real time.
  r.net.driftMs = 7000;
  r.run(3700);                          // the hourly check-in resyncs
  TEST_ASSERT_EQUAL(3, r.net.timeSyncs);
  TEST_ASSERT_EQUAL((int64_t)(r.net.utcBaseMs / 1000 + 100 + 7), (int64_t)r.app->clock().utcSecondsAt(100000));
  // A walk after that is stamped with the corrected time.
  uint64_t start = r.hal.now;
  r.hal.rate[0] = 10;
  TEST_ASSERT_TRUE(r.runUntilAwake(10));
  r.run(5);
  r.hal.rate[0] = 0;
  TEST_ASSERT_TRUE(r.runUntilAsleep(300));
  uint32_t want = (uint32_t)((r.net.utcBaseMs + 7000 + (int64_t)start) / 1000);
  std::string firstT = r.net.samples.begin()->first;
  TEST_ASSERT_TRUE(firstT == isoTime(want) || firstT == isoTime(want + 1) || firstT == isoTime(want + 2));

  // If the time server does not answer, the last known clock is used and the upload still happens.
  r.net.ntp = false;
  int posts = r.net.posts;
  r.run(3700);
  TEST_ASSERT_TRUE(r.net.posts > posts);
}

void test_time_clock_arithmetic() {
  Clock c;
  TEST_ASSERT_FALSE(c.isSet());
  Stamp s = stampAt(c, 65432);
  TEST_ASSERT_FALSE(s.utc);
  TEST_ASSERT_EQUAL(65, s.t);                              // seconds since boot
  c.set(1798499401000LL, 100000);                          // 23:10:01 real time, 100 s after boot
  TEST_ASSERT_TRUE(c.isSet());
  TEST_ASSERT_EQUAL(1798499401u, c.utcSecondsAt(100000));
  TEST_ASSERT_EQUAL(1798499401u - 35, c.utcFromUptimeSeconds(65));   // recorded 35 s before the sync
  s = stampAt(c, 101500);
  TEST_ASSERT_TRUE(s.utc);
  TEST_ASSERT_EQUAL(1798499402u, s.t);
}

// ============================================================ sleep decisions

void test_sleep_after_two_minutes_with_no_use_uploads_and_powers_down() {
  Rig r;
  r.boot();
  r.walk(40, 35, 12, 0);
  r.run(30);
  r.stop();
  uint64_t stopped = r.hal.now;
  r.run(125);                           // the wheel counts as recent for 10 s, then 2 minutes idle: 130 s
  TEST_ASSERT_FALSE(r.app->asleep());
  TEST_ASSERT_TRUE(r.runUntilAsleep(20));
  double idle = (r.hal.now - stopped) / 1000.0;
  TEST_ASSERT_TRUE(idle >= 129 && idle <= 142);            // 10 + 120 s, plus the upload
  // It uploaded what was left before sleeping ...
  TEST_ASSERT_EQUAL(0, (int)r.app->storedBlocks());
  TEST_ASSERT_EQUAL(0, (int)r.app->pendingSamples());
  TEST_ASSERT_EQUAL(r.hal.delivered[0], r.net.sumLc());
  TEST_ASSERT_EQUAL(1, r.net.countEvents("sleep"));
  // ... and powered both HX711 boards down before the first light sleep.
  r.run(20);
  TEST_ASSERT_TRUE(r.hal.plans.size() >= 3);
  TEST_ASSERT_EQUAL(0, r.hal.sleptWithLoadPower);
  TEST_ASSERT_FALSE(r.hal.powered);
}

void test_sleep_wake_level_is_the_opposite_of_the_pins_level() {
  TEST_ASSERT_FALSE(wakeLevelFor(true));
  TEST_ASSERT_TRUE(wakeLevelFor(false));

  Rig r;
  r.boot();
  TEST_ASSERT_TRUE(r.runUntilAsleep(200));
  r.hal.level[0] = true;                // the wheel stopped away from a magnet
  r.run(6);
  TEST_ASSERT_FALSE(r.hal.plans.back().wakeLevel[0]);
  r.hal.level[0] = false;               // the wheel stopped with a magnet in front of the sensor
  r.run(6);
  TEST_ASSERT_TRUE(r.hal.plans.back().wakeLevel[0]);
  // One sensor: only that pin can wake the device.
  TEST_ASSERT_TRUE(r.hal.plans.back().wakeOnWheel[0]);
  TEST_ASSERT_FALSE(r.hal.plans.back().wakeOnWheel[1]);
}

void test_sleep_wakes_from_a_wheel_and_counts_the_waking_pulse() {
  TEST_ASSERT_TRUE(wakeEdgeIsCount(true, false, true));    // high to low, counting falling edges
  TEST_ASSERT_FALSE(wakeEdgeIsCount(false, true, true));   // the magnet leaving is not a count
  TEST_ASSERT_TRUE(wakeEdgeIsCount(false, true, false));
  TEST_ASSERT_FALSE(wakeEdgeIsCount(true, true, true));

  Rig r;
  r.boot();
  TEST_ASSERT_TRUE(r.runUntilAsleep(200));
  r.hal.level[0] = true;
  r.run(7);
  unsigned before = r.hal.delivered[0];
  r.hal.rate[0] = 10;
  TEST_ASSERT_TRUE(r.runUntilAwake(1));                    // within a second, not at the next 5 s check
  TEST_ASSERT_TRUE(r.hal.powered);                         // load cells on again
  r.run(10);
  r.hal.rate[0] = 0;
  TEST_ASSERT_TRUE(r.runUntilAsleep(300));
  TEST_ASSERT_EQUAL(1, r.net.countEvents("wake", "\"source\":\"wheel\""));
  // The pulse that woke it was not seen by the counting interrupt; it is counted anyway.
  TEST_ASSERT_EQUAL(r.hal.delivered[0] - before + 1, r.net.sumLc());
}

void test_sleep_checks_the_load_every_five_seconds_and_wakes_over_four_pounds() {
  Rig r;
  r.boot();
  TEST_ASSERT_TRUE(r.runUntilAsleep(200));
  size_t plans = r.hal.plans.size();
  int powerUps = r.hal.powerUps;
  uint64_t t0 = r.hal.now;
  r.hal.lb[1] = 3.5;                    // a light hand: under 4 lb
  r.run(60);
  TEST_ASSERT_TRUE(r.app->asleep());                       // stays asleep
  double checks = (double)(r.hal.powerUps - powerUps);
  double each = (r.hal.now - t0) / 1000.0 / checks;
  TEST_ASSERT_TRUE(each > 5.0 && each < 6.0);              // every 5 s, plus the settle and one reading
  TEST_ASSERT_EQUAL(5000, r.hal.plans[plans].ms);
  TEST_ASSERT_EQUAL(0, r.hal.sleptWithLoadPower);          // powered down again after each look

  r.hal.lb[1] = 12;                     // someone leans on the right grip
  uint64_t leaned = r.hal.now;
  TEST_ASSERT_TRUE(r.runUntilAwake(10));
  TEST_ASSERT_TRUE((r.hal.now - leaned) <= 6000);          // up to about 5 seconds to notice
  r.run(8);
  r.hal.lb[1] = 0;
  TEST_ASSERT_TRUE(r.runUntilAsleep(300));
  TEST_ASSERT_EQUAL(1, r.net.countEvents("wake", "\"source\":\"load\""));
  TEST_ASSERT_TRUE(r.net.samples.size() >= 7);             // the leaning was recorded
  TEST_ASSERT_EQUAL(0, r.net.sumLc());
}

void test_sleep_readings_before_the_hx711_settles_are_discarded() {
  Rig r;
  r.hal.settleMs = 390;                 // the fake gives garbage (8,000,000) until then
  r.boot();
  r.walk(30, 30, 5, 0);
  r.run(20);
  r.stop();
  TEST_ASSERT_TRUE(r.runUntilAsleep(300));
  r.run(120);                           // two minutes of 5-second load checks
  r.hal.lb[0] = 10;
  TEST_ASSERT_TRUE(r.runUntilAwake(10));
  r.run(5);
  r.hal.lb[0] = 0;
  TEST_ASSERT_TRUE(r.runUntilAsleep(300));
  // No garbage reading woke it, zeroed it or reached a sample.
  TEST_ASSERT_EQUAL(0, r.hal.garbageReads);
  for (std::map<std::string, ServerSample>::const_iterator it = r.net.samples.begin(); it != r.net.samples.end(); ++it) {
    TEST_ASSERT_TRUE(it->second.l < 31 && it->second.r < 31);
  }
  TEST_ASSERT_EQUAL(1, r.net.countEvents("wake"));
  TEST_ASSERT_INT_WITHIN(5, 120000, r.app->scale().zero.raw[0]);
}

void test_sleep_checks_in_once_an_hour_with_no_samples() {
  Rig r;
  r.boot();
  TEST_ASSERT_TRUE(r.runUntilAsleep(200));
  int connects = r.net.connects;
  int posts = r.net.posts;
  r.run(3 * 3600 + 120);
  TEST_ASSERT_EQUAL(3, r.net.connects - connects);         // three hours: three check-ins
  TEST_ASSERT_EQUAL(3, r.net.posts - posts);
  TEST_ASSERT_EQUAL(3, r.net.countEvents("check_in"));
  TEST_ASSERT_EQUAL(0, (int)r.net.samples.size());
  TEST_ASSERT_TRUE(contains(r.net.bodies.back(), "\"samples\":[]"));
  TEST_ASSERT_TRUE(r.app->asleep());
  TEST_ASSERT_FALSE(r.net.connected);
}

void test_sleep_duration_and_connection_due() {
  Config c = makeConfig();
  // Nothing stored: the next connection is an hour after the last one.
  TEST_ASSERT_EQUAL_UINT64(1000 + 3600000ULL, connectionDueMs(c, 1000, false));
  // Samples still stored: five minutes.
  TEST_ASSERT_EQUAL_UINT64(1000 + 300000ULL, connectionDueMs(c, 1000, true));
  // Sleep 5 seconds, or less when the connection is due sooner, never past it.
  TEST_ASSERT_EQUAL(5000, sleepDurationMs(5000, 10000, 100000));
  TEST_ASSERT_EQUAL(1200, sleepDurationMs(5000, 10000, 11200));
  TEST_ASSERT_EQUAL(0, sleepDurationMs(5000, 10000, 9000));
}

// ============================================================ one or two wheel sensors

void test_wheels_one_sensor_only_that_pin_counts_and_wakes() {
  Rig r;                                // config.h: 1 sensor, left
  TEST_ASSERT_EQUAL(1, r.cfg.wheelSensors);
  r.boot();
  r.walk(30, 30, 10, 10);               // something pulses on the unused right pin too
  r.run(60);
  r.stop();
  TEST_ASSERT_TRUE(r.runUntilAsleep(300));
  TEST_ASSERT_TRUE(r.net.sumLc() > 590);
  TEST_ASSERT_EQUAL(0, r.net.sumRc());                     // the unused count is sent as 0
  TEST_ASSERT_EQUAL(0, r.hal.delivered[1]);                // the pin is never even read
  TEST_ASSERT_EQUAL(0, r.net.countEvents("fault", "wheel_mismatch"));   // never raised with one sensor

  // Asleep: the unused pin cannot wake it.
  r.hal.rate[1] = 10;
  r.run(30);
  TEST_ASSERT_TRUE(r.app->asleep());
  TEST_ASSERT_FALSE(r.hal.plans.back().wakeOnWheel[1]);
  r.hal.rate[1] = 0;
}

void test_wheels_one_sensor_on_the_right() {
  Rig r;
  r.cfg.singleWheelSide = RIGHT;
  r.boot();
  r.walk(30, 30, 10, 10);
  r.run(30);
  r.stop();
  TEST_ASSERT_TRUE(r.runUntilAsleep(300));
  TEST_ASSERT_EQUAL(0, r.net.sumLc());
  TEST_ASSERT_TRUE(r.net.sumRc() > 290);
  r.run(6);
  TEST_ASSERT_TRUE(r.hal.plans.back().wakeOnWheel[1]);
  TEST_ASSERT_FALSE(r.hal.plans.back().wakeOnWheel[0]);
}

void test_wheels_two_sensors_both_count_both_wake_and_a_mismatch_is_a_fault() {
  Rig r;
  r.cfg.wheelSensors = 2;               // the plan's original design
  r.boot();
  r.walk(30, 30, 10, 9);
  r.run(60);
  r.stop();
  TEST_ASSERT_TRUE(r.runUntilAsleep(300));
  TEST_ASSERT_EQUAL(r.hal.delivered[0], r.net.sumLc());
  TEST_ASSERT_EQUAL(r.hal.delivered[1], r.net.sumRc());
  TEST_ASSERT_TRUE(r.net.sumRc() > 530);
  TEST_ASSERT_EQUAL(0, r.net.countEvents("fault", "wheel_mismatch"));
  r.run(7);
  TEST_ASSERT_TRUE(r.hal.plans.back().wakeOnWheel[0]);
  TEST_ASSERT_TRUE(r.hal.plans.back().wakeOnWheel[1]);

  // The right wheel alone wakes it.
  r.hal.rate[1] = 10;
  TEST_ASSERT_TRUE(r.runUntilAwake(1));
  // Then only the right wheel counts for 30 s (300 counts, the limit is 100): the left sensor is
  // reported as not counting, once.
  r.run(30);
  r.hal.rate[1] = 0;
  TEST_ASSERT_TRUE(r.runUntilAsleep(300));
  TEST_ASSERT_EQUAL(1, r.net.countEvents("fault", "\"flag\":\"wheel_mismatch\""));
  TEST_ASSERT_EQUAL(1, r.net.countEvents("fault", "\"side\":\"left\""));
}

// ============================================================ faults

void test_faults_load_cell_not_responding_stuck_and_out_of_range() {
  Config c = makeConfig();
  Scale s = scale1000();
  FaultMonitor f(c);
  std::vector<Fault> raised;
  uint32_t none[2] = {0, 0};
  bool ok[2] = {true, true};
  int32_t lo[2] = {95, 195}, hi[2] = {105, 205}, mean[2] = {100, 200};

  for (int i = 0; i < 100; i++) f.onSecond(s, ok, mean, lo, hi, none, &raised);
  TEST_ASSERT_EQUAL(0, (int)raised.size());                // a healthy pair raises nothing

  // Left gives no readings: raised after 2 seconds, once.
  bool leftDead[2] = {false, true};
  f.onSecond(s, leftDead, mean, lo, hi, none, &raised);
  TEST_ASSERT_EQUAL(0, (int)raised.size());
  for (int i = 0; i < 20; i++) f.onSecond(s, leftDead, mean, lo, hi, none, &raised);
  TEST_ASSERT_EQUAL(1, (int)raised.size());
  TEST_ASSERT_EQUAL_STRING("load_cell_not_responding", raised[0].flag);
  TEST_ASSERT_EQUAL(LEFT, raised[0].side);
  // It comes back, then fails again: reported again.
  f.onSecond(s, ok, mean, lo, hi, none, &raised);
  for (int i = 0; i < 3; i++) f.onSecond(s, leftDead, mean, lo, hi, none, &raised);
  TEST_ASSERT_EQUAL(2, (int)raised.size());
  raised.clear();
  f.onSecond(s, ok, mean, lo, hi, none, &raised);

  // Right repeats exactly one raw value for 10 seconds: stuck.
  int32_t flatLo[2] = {95, 4242}, flatHi[2] = {105, 4242}, flatMean[2] = {100, 4242};
  for (int i = 0; i < 9; i++) f.onSecond(s, ok, flatMean, flatLo, flatHi, none, &raised);
  TEST_ASSERT_EQUAL(0, (int)raised.size());
  for (int i = 0; i < 30; i++) f.onSecond(s, ok, flatMean, flatLo, flatHi, none, &raised);
  TEST_ASSERT_EQUAL(1, (int)raised.size());
  TEST_ASSERT_EQUAL_STRING("load_cell_stuck", raised[0].flag);
  TEST_ASSERT_EQUAL(RIGHT, raised[0].side);
  raised.clear();
  f.onSecond(s, ok, mean, lo, hi, none, &raised);

  // 700 lb, or the HX711 at the end of its 24 bits: out of range.
  int32_t bigMean[2] = {700000, 200}, bigLo[2] = {699990, 195}, bigHi[2] = {700010, 205};
  f.onSecond(s, ok, bigMean, bigLo, bigHi, none, &raised);
  f.onSecond(s, ok, bigMean, bigLo, bigHi, none, &raised);
  TEST_ASSERT_EQUAL(1, (int)raised.size());
  TEST_ASSERT_EQUAL_STRING("load_cell_out_of_range", raised[0].flag);
  raised.clear();
  f.onSecond(s, ok, mean, lo, hi, none, &raised);
  int32_t railMean[2] = {100, 8388607}, railLo[2] = {95, 8388607}, railHi[2] = {105, 8388607};
  f.onSecond(s, ok, railMean, railLo, railHi, none, &raised);
  TEST_ASSERT_EQUAL(1, (int)raised.size());
  TEST_ASSERT_EQUAL(RIGHT, raised[0].side);
}

void test_faults_wheel_mismatch_only_with_two_sensors() {
  Config two = makeConfig();
  two.wheelSensors = 2;
  Scale s = scale1000();
  bool ok[2] = {true, true};
  int32_t lo[2] = {95, 195}, hi[2] = {105, 205}, mean[2] = {100, 200};
  std::vector<Fault> raised;
  uint32_t leftOnly[2] = {10, 0}, both[2] = {10, 10}, rightOnly[2] = {0, 10};

  FaultMonitor f(two);
  for (int i = 0; i < 9; i++) f.onSecond(s, ok, mean, lo, hi, leftOnly, &raised);
  TEST_ASSERT_EQUAL(0, (int)raised.size());                // 90 counts: a turn on the spot is not a fault
  f.onSecond(s, ok, mean, lo, hi, leftOnly, &raised);
  TEST_ASSERT_EQUAL(1, (int)raised.size());                // 100 counts on one wheel, none on the other
  TEST_ASSERT_EQUAL_STRING("wheel_mismatch", raised[0].flag);
  TEST_ASSERT_EQUAL(RIGHT, raised[0].side);                // the wheel that is not counting
  for (int i = 0; i < 50; i++) f.onSecond(s, ok, mean, lo, hi, leftOnly, &raised);
  TEST_ASSERT_EQUAL(1, (int)raised.size());                // once
  f.onSecond(s, ok, mean, lo, hi, both, &raised);          // both count again: cleared
  for (int i = 0; i < 10; i++) f.onSecond(s, ok, mean, lo, hi, rightOnly, &raised);
  TEST_ASSERT_EQUAL(2, (int)raised.size());
  TEST_ASSERT_EQUAL(LEFT, raised[1].side);

  // One sensor: the other count is always 0, and that is never a fault.
  Config one = makeConfig();
  FaultMonitor g(one);
  raised.clear();
  for (int i = 0; i < 5000; i++) g.onSecond(s, ok, mean, lo, hi, leftOnly, &raised);
  TEST_ASSERT_EQUAL(0, (int)raised.size());
}

void test_faults_are_reported_as_events() {
  Rig r;
  r.boot();
  r.walk(30, 30, 10, 0);
  r.hal.dead[1] = true;                 // the right HX711 stops answering
  r.run(20);
  r.hal.dead[1] = false;
  r.hal.frozen[0] = true;               // the left one repeats one value
  r.run(20);
  r.hal.frozen[0] = false;
  r.stop();
  TEST_ASSERT_TRUE(r.runUntilAsleep(300));
  TEST_ASSERT_EQUAL(1, r.net.countEvents("fault", "\"flag\":\"load_cell_not_responding\",\"side\":\"right\""));
  TEST_ASSERT_EQUAL(1, r.net.countEvents("fault", "\"flag\":\"load_cell_stuck\",\"side\":\"left\""));
  // While the right cell was dead its side was recorded as 0, not as a stale number.
  int zeros = 0;
  for (std::map<std::string, ServerSample>::const_iterator it = r.net.samples.begin(); it != r.net.samples.end(); ++it) {
    if (it->second.r == 0.0 && it->second.l > 29) zeros++;
  }
  TEST_ASSERT_INT_WITHIN(2, 20, zeros);
}

// ============================================================ upload JSON

void test_json_times() {
  TEST_ASSERT_EQUAL_STRING("2026-12-28T23:10:01Z", isoTime(1798499401u).c_str());
  TEST_ASSERT_EQUAL_STRING("2026-12-28T23:15:00Z", isoTime(1798499700u).c_str());
  TEST_ASSERT_EQUAL_STRING("2024-02-29T12:00:00Z", isoTime(1709208000u).c_str());   // leap day
  TEST_ASSERT_EQUAL_STRING("2000-01-01T00:00:00Z", isoTime(946684800u).c_str());
  TEST_ASSERT_EQUAL_STRING("2027-01-01T00:00:00Z", isoTime(1798761600u).c_str());
  TEST_ASSERT_EQUAL_STRING("2038-01-19T03:14:08Z", isoTime(2147483648u).c_str());   // past the 31-bit limit
  TEST_ASSERT_EQUAL_STRING("1970-01-01T00:00:00Z", isoTime(0).c_str());
}

void test_json_upload_is_exactly_the_contract() {
  // The example in plan section 7 and docs/database.md.
  std::vector<Sample> samples(1);
  samples[0].t = 1798499401u;
  samples[0].l10 = 94;
  samples[0].r10 = 87;
  samples[0].lc = 9;
  samples[0].rc = 9;
  std::vector<Event> events(1);
  events[0].at.t = 1798499398u;
  events[0].at.utc = true;
  events[0].type = "wake";
  events[0].data = "{\"source\":\"wheel\"}";
  std::vector<CommandResult> results(1);
  results[0].id = "11111111-2222-4333-8444-555555555555";
  results[0].done = true;
  results[0].result = "{}";
  TEST_ASSERT_EQUAL_STRING(
      "{\"firmware\":\"0.1.0\",\"sent_at\":\"2026-12-28T23:15:00Z\","
      "\"samples\":[{\"t\":\"2026-12-28T23:10:01Z\",\"l\":9.4,\"r\":8.7,\"lc\":9,\"rc\":9}],"
      "\"events\":[{\"t\":\"2026-12-28T23:09:58Z\",\"type\":\"wake\",\"data\":{\"source\":\"wheel\"}}],"
      "\"command_results\":[{\"id\":\"11111111-2222-4333-8444-555555555555\",\"status\":\"done\",\"result\":{}}]}",
      buildUpload("0.1.0", 1798499700u, samples, events, results).c_str());

  // Nothing to send: still all five fields (the hourly check-in).
  TEST_ASSERT_EQUAL_STRING(
      "{\"firmware\":\"0.4.0\",\"sent_at\":\"2026-12-28T23:15:00Z\",\"samples\":[],\"events\":[],\"command_results\":[]}",
      buildUpload("0.4.0", 1798499700u, std::vector<Sample>(), std::vector<Event>(), std::vector<CommandResult>()).c_str());

  // Negative pounds stay signed; a failed result; quotes are escaped.
  samples[0].l10 = -3;
  samples[0].r10 = 0;
  samples[0].rc = 0;
  results[0].done = false;
  results[0].result = "{\"reason\":\"readings not steady\"}";
  std::string body = buildUpload("0.4.0 \"dev\"", 1798499700u, samples, std::vector<Event>(), results);
  TEST_ASSERT_TRUE(contains(body, "\"firmware\":\"0.4.0 \\\"dev\\\"\""));
  TEST_ASSERT_TRUE(contains(body, "\"l\":-0.3,\"r\":0.0,\"lc\":9,\"rc\":0}"));
  TEST_ASSERT_TRUE(contains(body, "\"status\":\"failed\",\"result\":{\"reason\":\"readings not steady\"}"));
  TEST_ASSERT_EQUAL_STRING("-12.5", tenthsText(-125).c_str());
  TEST_ASSERT_EQUAL_STRING("441.0", tenthsText(4410).c_str());
}

void test_json_reply_parsing() {
  Reply r;
  // Exactly what the ingest function sends.
  TEST_ASSERT_TRUE(parseReply("{\"accepted\": 300, \"commands\": [{\"id\": \"11111111-2222-4333-8444-555555555555\", \"type\": \"zero\"}]}", &r));
  TEST_ASSERT_EQUAL(300, r.accepted);
  TEST_ASSERT_EQUAL(1, (int)r.commands.size());
  TEST_ASSERT_EQUAL_STRING("11111111-2222-4333-8444-555555555555", r.commands[0].id.c_str());
  TEST_ASSERT_EQUAL_STRING("zero", r.commands[0].type.c_str());

  TEST_ASSERT_TRUE(parseReply("{\"accepted\":0,\"commands\":[]}", &r));
  TEST_ASSERT_EQUAL(0, r.accepted);
  TEST_ASSERT_EQUAL(0, (int)r.commands.size());

  // Field order, extra fields and two commands do not matter.
  TEST_ASSERT_TRUE(parseReply("{\"commands\":[{\"type\":\"zero\",\"id\":\"a\",\"extra\":{\"x\":[1,2,{\"y\":null}]}},{\"id\":\"b\",\"type\":\"other\"}],\"note\":\"hi \\\"there\\\"\",\"accepted\":12}\n", &r));
  TEST_ASSERT_EQUAL(12, r.accepted);
  TEST_ASSERT_EQUAL(2, (int)r.commands.size());
  TEST_ASSERT_EQUAL_STRING("a", r.commands[0].id.c_str());
  TEST_ASSERT_EQUAL_STRING("other", r.commands[1].type.c_str());

  // Not a confirmation: nothing may be deleted on these.
  TEST_ASSERT_FALSE(parseReply("", &r));
  TEST_ASSERT_FALSE(parseReply("<html>502 Bad Gateway</html>", &r));
  TEST_ASSERT_FALSE(parseReply("{\"error\":\"invalid walker token\"}", &r));
  TEST_ASSERT_FALSE(parseReply("{\"accepted\":3", &r));
  TEST_ASSERT_FALSE(parseReply("{\"accepted\":-1,\"commands\":[]}", &r));
  TEST_ASSERT_FALSE(parseReply("{\"accepted\":2.5,\"commands\":[]}", &r));
  TEST_ASSERT_FALSE(parseReply("{\"accepted\":\"3\",\"commands\":[]}", &r));
  TEST_ASSERT_FALSE(parseReply("{\"accepted\":3,\"commands\":[{\"id\":\"a\"}]}", &r));   // a command with no type
  TEST_ASSERT_FALSE(parseReply("{\"accepted\":3,\"commands\":[]} trailing", &r));
}

void test_json_events_queue() {
  EventQueue q(3);
  Stamp at;
  at.t = 100; at.utc = false;
  q.add(at, "fault", "{\"flag\":\"a\"}");
  q.add(at, "fault", "{\"flag\":\"b\"}");   // same type, same second: the server would keep only one
  q.add(at, "wake", "");
  TEST_ASSERT_EQUAL(100, q.at(0).at.t);
  TEST_ASSERT_EQUAL(101, q.at(1).at.t);     // moved on a second
  TEST_ASSERT_EQUAL(100, q.at(2).at.t);
  TEST_ASSERT_EQUAL_STRING("{}", q.at(2).data.c_str());
  Clock c;
  c.set(1798499401000LL, 100000);           // boot + 100 s is 23:10:01
  q.onClockSet(c);
  TEST_ASSERT_TRUE(q.at(0).at.utc);
  TEST_ASSERT_EQUAL(1798499401u, q.at(0).at.t);
  q.onClockSet(c);                          // converted once only
  TEST_ASSERT_EQUAL(1798499401u, q.at(0).at.t);
  at.t = 1798499500u; at.utc = true;
  q.add(at, "sleep", "");                   // full: the oldest goes, and is counted
  TEST_ASSERT_EQUAL(3, (int)q.size());
  TEST_ASSERT_EQUAL(1, q.lost());
  TEST_ASSERT_EQUAL_STRING("{\"flag\":\"b\"}", q.at(0).data.c_str());
  q.removeFirst(2);
  TEST_ASSERT_EQUAL(1, (int)q.size());
  TEST_ASSERT_EQUAL_STRING("sleep", q.at(0).type.c_str());
}

void test_upload_sends_the_firmware_version_and_boot_event() {
  Rig r;
  r.boot();
  TEST_ASSERT_TRUE(contains(r.net.bodies[0], "{\"firmware\":\"" FIRMWARE_VERSION "\",\"sent_at\":\"2026-12-28T23:10:0"));
  const ServerEvent* boot = r.net.lastEvent("boot");
  TEST_ASSERT_NOT_NULL(boot);
  TEST_ASSERT_TRUE(contains(boot->data, "\"wheel_sensors\":1"));
  TEST_ASSERT_TRUE(contains(boot->data, "\"calibrated\":[true,true]"));
}

// ============================================================ calibrate and powerbank_test arithmetic

void test_calibrate_counts_per_pound() {
  float f = 0;
  // Empty 120,000; with 25 lb on the cell 262,500: 5700 counts a pound.
  TEST_ASSERT_TRUE(countsPerLbFrom(120000, 262500, 25.0f, &f));
  TEST_ASSERT_EQUAL_FLOAT(5700.0f, f);
  // Wired the other way round the reading falls: a negative factor, which still gives positive pounds.
  TEST_ASSERT_TRUE(countsPerLbFrom(120000, -22500, 25.0f, &f));
  TEST_ASSERT_EQUAL_FLOAT(-5700.0f, f);
  Scale s;
  s.cal.countsPerLb[0] = f;
  s.zero.raw[0] = 120000;
  TEST_ASSERT_EQUAL_FLOAT(25.0f, s.pounds(LEFT, -22500));
  // The weight was not on the cell, or no weight given: refused.
  TEST_ASSERT_FALSE(countsPerLbFrom(120000, 120300, 25.0f, &f));
  TEST_ASSERT_FALSE(countsPerLbFrom(120000, 262500, 0.0f, &f));
}

void test_calibrate_distance_uses_the_configured_sensors_only() {
  Config one = makeConfig();              // one sensor, left
  float mm = 0;
  // 10 m, 200 counts on the left sensor. Whatever the unused right pin picked up is ignored.
  TEST_ASSERT_TRUE(distancePerCountMm(one, 10000.0f, 200, 0, &mm));
  TEST_ASSERT_EQUAL_FLOAT(50.0f, mm);
  TEST_ASSERT_TRUE(distancePerCountMm(one, 10000.0f, 200, 37, &mm));
  TEST_ASSERT_EQUAL_FLOAT(50.0f, mm);
  TEST_ASSERT_FALSE(distancePerCountMm(one, 10000.0f, 0, 200, &mm));   // the configured sensor counted nothing

  Config right = makeConfig();
  right.singleWheelSide = RIGHT;
  TEST_ASSERT_TRUE(distancePerCountMm(right, 10000.0f, 5, 250, &mm));
  TEST_ASSERT_EQUAL_FLOAT(40.0f, mm);

  Config two = makeConfig();
  two.wheelSensors = 2;                   // the average of the two wheels
  TEST_ASSERT_TRUE(distancePerCountMm(two, 10000.0f, 190, 210, &mm));
  TEST_ASSERT_EQUAL_FLOAT(50.0f, mm);
  TEST_ASSERT_FALSE(distancePerCountMm(two, 0.0f, 190, 210, &mm));
}

void test_powerbank_run_history() {
  RunHistory h;
  memset(&h, 0xFF, sizeof(h));            // flash that has never held a history
  runHistoryStart(&h);
  TEST_ASSERT_EQUAL(1, h.runNumber);
  TEST_ASSERT_EQUAL(0, h.wakes[0]);
  for (int i = 0; i < 24; i++) runHistoryWake(&h);   // 4 hours on the power bank
  TEST_ASSERT_EQUAL(24, h.wakes[0]);
  TEST_ASSERT_EQUAL(240, runMinutes(h.wakes[0], 600));
  // Plugged into USB: a boot. Opening the serial monitor: another boot. The long run is still shown.
  runHistoryStart(&h);
  runHistoryStart(&h);
  TEST_ASSERT_EQUAL(3, h.runNumber);
  TEST_ASSERT_EQUAL(0, h.wakes[0]);
  TEST_ASSERT_EQUAL(0, h.wakes[1]);
  TEST_ASSERT_EQUAL(24, h.wakes[2]);
  for (int i = 0; i < 10; i++) runHistoryStart(&h);
  TEST_ASSERT_EQUAL(0, h.wakes[RunHistory::kRuns - 1]);  // older than the history holds
}

// ============================================================ live uploads (Steven, 2026-12-29)
// UPLOAD_INTERVAL_S is 1: while awake, Wi-Fi stays on and one upload a second goes out in the
// background, with the current reading ("now") in every one. FakeUplink never moves the clock, so
// these tests would hang, not pass, if the sampling loop waited for an upload.

// Every second from the first to the last one the server holds is there: none skipped.
static int missingSeconds(const FakeNet& net) {
  if (net.samples.empty()) return -1;
  std::set<long> have;
  for (std::map<std::string, ServerSample>::const_iterator it = net.samples.begin(); it != net.samples.end(); ++it) {
    int h, m, sec;
    sscanf(it->first.c_str() + 11, "%d:%d:%d", &h, &m, &sec);
    have.insert(h * 3600L + m * 60L + sec);
  }
  long first = *have.begin(), last = *have.rbegin();
  return (int)((last - first + 1) - (long)have.size());
}

void test_live_json_now_is_exactly_the_contract() {
  NowReading now;
  now.t = 1798499401u;
  now.l10 = 415;
  now.r10 = -3;
  now.lc = 11;
  now.rc = 0;
  now.inUse = true;
  now.moving = true;
  now.sleeping = false;
  TEST_ASSERT_EQUAL_STRING(
      "{\"firmware\":\"0.5.0\",\"sent_at\":\"2026-12-28T23:15:00Z\",\"samples\":[],\"events\":[],\"command_results\":[],"
      "\"now\":{\"t\":\"2026-12-28T23:10:01Z\",\"l\":41.5,\"r\":-0.3,\"lc\":11,\"rc\":0,\"in_use\":true,\"moving\":true,\"sleeping\":false}}",
      buildUpload("0.5.0", 1798499700u, std::vector<Sample>(), std::vector<Event>(), std::vector<CommandResult>(), &now).c_str());
  now.inUse = now.moving = false;
  now.sleeping = true;
  std::string body = buildUpload("0.5.0", 1798499700u, std::vector<Sample>(), std::vector<Event>(), std::vector<CommandResult>(), &now);
  TEST_ASSERT_TRUE(contains(body, "\"in_use\":false,\"moving\":false,\"sleeping\":true}}"));
}

void test_live_one_upload_a_second_while_awake() {
  Rig r(1);
  r.boot();
  TEST_ASSERT_TRUE(r.app->live());
  TEST_ASSERT_EQUAL(1, r.uplink.starts);                   // Wi-Fi is kept on from boot
  r.run(5);                                                // joined, time known
  r.walk(40, 35, 12, 0);
  int sends = r.uplink.sends;
  uint64_t from = r.hal.now;
  r.run(60);
  TEST_ASSERT_INT_WITHIN(1, 60, r.uplink.sends - sends);   // one a second
  // Evenly: never two in one second, never a second without one.
  for (size_t i = 1; i < r.uplink.sendTimes.size(); i++) {
    if (r.uplink.sendTimes[i] < from + 2000) continue;
    uint64_t gap = r.uplink.sendTimes[i] - r.uplink.sendTimes[i - 1];
    TEST_ASSERT_TRUE(gap >= 900 && gap <= 1100);
  }
  // The blocking upload of the plan is not used while awake, and Wi-Fi is not switched off.
  TEST_ASSERT_EQUAL(1, r.net.connects);                    // the one at boot
  TEST_ASSERT_EQUAL(0, r.uplink.stops);
  // Samples reach the server within about a second, and none is skipped.
  TEST_ASSERT_INT_WITHIN(2, 60, (int)r.net.samples.size());
  TEST_ASSERT_EQUAL(0, missingSeconds(r.net));
  TEST_ASSERT_EQUAL(0, (int)r.app->storedBlocks());        // nothing needs flash while uploads succeed
  TEST_ASSERT_TRUE(r.app->pendingSamples() <= 2);
}

void test_live_now_is_in_every_upload_in_use_or_not() {
  Rig r(1);
  r.boot();
  r.run(5);
  int posts = r.net.posts, nows = r.net.nows;
  // Awake with nothing on it: no samples are recorded (plan section 6), but "now" still goes out.
  r.run(30);
  TEST_ASSERT_INT_WITHIN(1, 30, r.net.posts - posts);
  TEST_ASSERT_EQUAL(r.net.posts - posts, r.net.nows - nows);
  TEST_ASSERT_EQUAL(0, (int)r.net.samples.size());
  TEST_ASSERT_TRUE(contains(r.net.lastNow, "\"in_use\":false,\"moving\":false,\"sleeping\":false"));
  TEST_ASSERT_TRUE(contains(r.net.lastNow, "\"lc\":0,\"rc\":0"));

  // Leaning on it without rolling: in use, not moving, with the pounds of that second.
  r.walk(40, 35, 0, 0);
  r.run(5);
  TEST_ASSERT_TRUE(contains(r.net.lastNow, "\"l\":40.0,\"r\":35.0,\"lc\":0,\"rc\":0,\"in_use\":true,\"moving\":false,\"sleeping\":false"));

  // Walking: moving, with that second's wheel counts.
  posts = r.net.posts; nows = r.net.nows;
  r.walk(40, 35, 12, 0);
  r.run(20);
  TEST_ASSERT_EQUAL(r.net.posts - posts, r.net.nows - nows);
  TEST_ASSERT_TRUE(contains(r.net.lastNow, "\"lc\":12,\"rc\":0,\"in_use\":true,\"moving\":true,\"sleeping\":false"));
  // Each "now" is a newer second than the one before it.
  for (size_t i = 1; i < r.net.nowTimes.size(); i++) TEST_ASSERT_TRUE(r.net.nowTimes[i] > r.net.nowTimes[i - 1]);
  // Every body is a full upload with all the contract's fields.
  TEST_ASSERT_TRUE(contains(r.net.bodies.back(), "\"firmware\":\"" FIRMWARE_VERSION "\""));
  TEST_ASSERT_TRUE(contains(r.net.bodies.back(), "\"samples\":[{"));
}

void test_live_sampling_does_not_wait_for_a_slow_upload() {
  Rig r(1);
  r.uplink.latencyMs = 3600;            // every upload takes 3.6 s
  r.boot();
  r.run(5);
  r.walk(40, 35, 12, 0);
  int sends = r.uplink.sends;
  r.run(120);
  // Uploads are as frequent as the network allows: one at a time, about every 4 s.
  TEST_ASSERT_INT_WITHIN(3, 30, r.uplink.sends - sends);
  r.stop();
  TEST_ASSERT_TRUE(r.runUntilAsleep(300));
  // Yet every second of the walk was sampled and reached the server: none lost, none doubled.
  TEST_ASSERT_INT_WITHIN(2, 130, (int)r.net.samples.size());   // 120 s walking + 10 s the wheel counts as recent
  TEST_ASSERT_EQUAL(0, missingSeconds(r.net));
  TEST_ASSERT_EQUAL(r.hal.delivered[0], r.net.sumLc());
  TEST_ASSERT_EQUAL(0, (int)r.app->droppedSamples());
  // The weight was read all the way through: the seconds hold the real load, not gaps.
  int walking = 0;
  for (std::map<std::string, ServerSample>::const_iterator it = r.net.samples.begin(); it != r.net.samples.end(); ++it) {
    if (it->second.lc > 0 && fabs(it->second.l - 40.0) < 0.11) walking++;
  }
  TEST_ASSERT_INT_WITHIN(3, 120, walking);   // all but the second in which the load came on
}

void test_live_a_failed_upload_loses_nothing_and_the_backlog_drains() {
  Rig r(1);
  r.boot();
  r.run(5);
  r.walk(40, 35, 12, 0);
  r.run(20);
  size_t before = r.net.samples.size();
  r.net.forceStatus = 500;              // the server cannot store, for 11 minutes
  r.run(660);
  TEST_ASSERT_EQUAL((int)before, (int)r.net.samples.size());
  TEST_ASSERT_EQUAL(0, r.blocks.removes);                  // nothing deleted without a confirmation
  TEST_ASSERT_TRUE(r.app->storedBlocks() >= 2);            // the backlog moved to flash, 5 minutes a block
  TEST_ASSERT_TRUE(r.app->failedUploads() > 100);
  TEST_ASSERT_FALSE(r.app->asleep());

  r.net.forceStatus = 0;                // the server is back
  int posts = r.net.posts;
  r.run(10);
  // The backlog drains a block an upload: 11 minutes are gone within seconds.
  TEST_ASSERT_EQUAL(0, (int)r.app->storedBlocks());
  TEST_ASSERT_TRUE(r.app->pendingSamples() <= 2);
  TEST_ASSERT_TRUE(r.net.posts - posts <= 11);
  TEST_ASSERT_INT_WITHIN(3, 690, (int)r.net.samples.size());
  TEST_ASSERT_EQUAL(0, missingSeconds(r.net));
  TEST_ASSERT_EQUAL(0, (int)r.app->droppedSamples());
  r.stop();
  TEST_ASSERT_TRUE(r.runUntilAsleep(300));
  TEST_ASSERT_EQUAL(r.hal.delivered[0], r.net.sumLc());    // every wheel count arrived exactly once
  // The failures are reported once, as one event, not one a second.
  TEST_ASSERT_EQUAL(1, r.net.countEvents("fault", "upload_failed"));
  TEST_ASSERT_EQUAL(0, (int)r.app->failedUploads());
}

void test_live_a_lost_reply_is_resent_and_changes_nothing() {
  Rig r(1);
  r.boot();
  r.run(5);
  r.walk(40, 35, 12, 0);
  r.run(10);
  r.net.loseReplies = 3;                // the server stores three uploads, but the walker never hears
  r.run(40);
  r.stop();
  TEST_ASSERT_TRUE(r.runUntilAsleep(300));
  TEST_ASSERT_TRUE(r.net.duplicateSamples > 0);            // they were sent again ...
  TEST_ASSERT_EQUAL(r.hal.delivered[0], r.net.sumLc());    // ... and counted once
  TEST_ASSERT_EQUAL(0, missingSeconds(r.net));
  TEST_ASSERT_EQUAL(0, (int)r.app->storedBlocks());
}

void test_live_wifi_down_keeps_sampling_and_storing_without_blocking() {
  Rig r(1);
  r.boot();
  r.run(5);
  r.walk(40, 35, 12, 0);
  r.run(10);
  r.net.wifi = false;                   // the router is unplugged for 30 minutes (milestone 6)
  uint64_t from = r.hal.now;
  int sends = r.uplink.sends;
  r.run(1800);
  TEST_ASSERT_EQUAL(sends, r.uplink.sends);                // nothing can be sent ...
  TEST_ASSERT_EQUAL(1, r.net.connects);                    // ... and the loop never stops to try (no blocking connect)
  TEST_ASSERT_INT_WITHIN(1, 1800000, (int)(r.hal.now - from));
  TEST_ASSERT_INT_WITHIN(1, 6, (int)r.app->storedBlocks());   // 30 minutes in flash
  r.net.wifi = true;
  r.run(15);
  TEST_ASSERT_EQUAL(0, (int)r.app->storedBlocks());
  r.stop();
  TEST_ASSERT_TRUE(r.runUntilAsleep(300));
  TEST_ASSERT_INT_WITHIN(3, 1835, (int)r.net.samples.size());
  TEST_ASSERT_EQUAL(0, missingSeconds(r.net));
  TEST_ASSERT_EQUAL(r.hal.delivered[0], r.net.sumLc());
  TEST_ASSERT_EQUAL(0, (int)r.app->droppedSamples());
  TEST_ASSERT_EQUAL(1, r.net.countEvents("fault", "upload_failed"));
}

void test_live_a_refused_body_does_not_block_the_queue() {
  Rig r(1);
  r.boot();
  r.run(5);
  r.walk(40, 35, 12, 0);
  r.run(10);
  r.net.rejectNext = 1;                 // the server answers 400 once
  r.run(20);
  r.stop();
  TEST_ASSERT_TRUE(r.runUntilAsleep(300));
  TEST_ASSERT_EQUAL(1, r.net.countEvents("fault", "upload_rejected"));
  TEST_ASSERT_EQUAL(1, r.net.countEvents("fault", "samples_dropped"));
  TEST_ASSERT_TRUE(r.app->droppedSamples() >= 1 && r.app->droppedSamples() <= 3);   // only what that one body carried
  TEST_ASSERT_INT_WITHIN(3, 40 - (int)r.app->droppedSamples(), (int)r.net.samples.size());
}

void test_live_sleep_rules_are_unchanged_and_the_last_upload_says_asleep() {
  Rig r(1);
  r.boot();
  r.run(5);
  r.walk(40, 35, 12, 0);
  r.run(30);
  r.stop();
  uint64_t stopped = r.hal.now;
  r.run(125);
  TEST_ASSERT_FALSE(r.app->asleep());
  TEST_ASSERT_FALSE(contains(r.net.lastNow, "\"sleeping\":true"));
  TEST_ASSERT_TRUE(r.runUntilAsleep(20));
  double idle = (r.hal.now - stopped) / 1000.0;
  TEST_ASSERT_TRUE(idle >= 129 && idle <= 142);            // 10 + 120 s, plus the last upload: as with 300
  // The background upload was stopped, what was left was sent, and Wi-Fi is off.
  TEST_ASSERT_EQUAL(1, r.uplink.stops);
  TEST_ASSERT_FALSE(r.uplink.started);
  TEST_ASSERT_FALSE(r.net.connected);
  TEST_ASSERT_EQUAL(2, r.net.connects);                    // boot, and going to sleep
  TEST_ASSERT_EQUAL(0, (int)r.app->storedBlocks());
  TEST_ASSERT_EQUAL(0, (int)r.app->pendingSamples());
  TEST_ASSERT_EQUAL(r.hal.delivered[0], r.net.sumLc());
  TEST_ASSERT_EQUAL(1, r.net.countEvents("sleep"));
  // Its last upload says so, so the Live page shows "asleep", not "lost".
  TEST_ASSERT_TRUE(contains(r.net.bodies.back(), "\"in_use\":false,\"moving\":false,\"sleeping\":true}}"));

  // Asleep: no uploads, the load cells checked every 5 seconds, both HX711 boards off in between.
  int posts = r.net.posts, sends = r.uplink.sends;
  size_t plans = r.hal.plans.size();
  r.run(600);
  TEST_ASSERT_EQUAL(posts, r.net.posts);
  TEST_ASSERT_EQUAL(sends, r.uplink.sends);
  TEST_ASSERT_INT_WITHIN(12, 120, (int)(r.hal.plans.size() - plans));
  TEST_ASSERT_EQUAL(5000, r.hal.plans.back().ms);
  TEST_ASSERT_EQUAL(0, r.hal.sleptWithLoadPower);

  // The hourly check-in: one upload, still marked asleep, Wi-Fi off again.
  r.run(3600);
  TEST_ASSERT_EQUAL(posts + 1, r.net.posts);
  TEST_ASSERT_EQUAL(3, r.net.connects);
  TEST_ASSERT_FALSE(r.net.connected);
  TEST_ASSERT_EQUAL(1, r.net.countEvents("check_in"));
  TEST_ASSERT_TRUE(contains(r.net.bodies.back(), "\"sleeping\":true}}"));
  TEST_ASSERT_EQUAL(1, r.uplink.starts);                   // the live uploader stays off while asleep

  // A wheel wakes it: live uploads start again, awake and not asleep.
  r.walk(40, 35, 12, 0);
  TEST_ASSERT_TRUE(r.runUntilAwake(10));
  TEST_ASSERT_EQUAL(2, r.uplink.starts);
  sends = r.uplink.sends;
  r.run(20);
  TEST_ASSERT_INT_WITHIN(4, 17, r.uplink.sends - sends);   // one a second once Wi-Fi has joined again
  TEST_ASSERT_TRUE(contains(r.net.lastNow, "\"in_use\":true,\"moving\":true,\"sleeping\":false"));
  TEST_ASSERT_EQUAL(1, r.net.countEvents("wake", "wheel"));
  // And a load wakes it within the 5-second check, as before.
  r.stop();
  TEST_ASSERT_TRUE(r.runUntilAsleep(300));
  r.walk(30, 0, 0, 0);
  TEST_ASSERT_TRUE(r.runUntilAwake(6));
  r.run(8);                                                // Wi-Fi joins again, the event goes out
  TEST_ASSERT_EQUAL(1, r.net.countEvents("wake", "load"));
}

void test_live_sleep_with_wifi_down_keeps_the_samples_and_retries_asleep() {
  Rig r(1);
  r.boot();
  r.run(5);
  r.net.wifi = false;
  r.walk(40, 35, 12, 0);
  r.run(60);
  r.stop();
  TEST_ASSERT_TRUE(r.runUntilAsleep(300));
  TEST_ASSERT_EQUAL(1, (int)r.app->storedBlocks());        // sealed to flash before sleeping
  TEST_ASSERT_EQUAL(0, (int)r.net.samples.size());
  r.net.wifi = true;
  r.run(310);                                              // the retry while asleep, 5 minutes later
  TEST_ASSERT_TRUE(r.app->asleep());
  TEST_ASSERT_EQUAL(0, (int)r.app->storedBlocks());
  TEST_ASSERT_INT_WITHIN(2, 70, (int)r.net.samples.size());
  TEST_ASSERT_EQUAL(r.hal.delivered[0], r.net.sumLc());
}

void test_live_the_clock_comes_from_the_background_when_boot_had_no_wifi() {
  Rig r(1);
  r.net.wifi = false;
  r.boot();
  TEST_ASSERT_FALSE(r.app->clock().isSet());
  r.walk(40, 35, 12, 0);
  r.run(30);                            // recorded as seconds since boot
  r.net.wifi = true;
  r.run(10);
  TEST_ASSERT_TRUE(r.app->clock().isSet());
  r.run(5);
  TEST_ASSERT_INT_WITHIN(3, 45, (int)r.net.samples.size());
  TEST_ASSERT_EQUAL(0, missingSeconds(r.net));
  // Stamped with real UTC, not with seconds since boot.
  TEST_ASSERT_TRUE(r.net.samples.begin()->first >= "2026-12-28T23:10:00Z");
}

void test_live_zero_from_the_app_is_run_and_reported() {
  Rig r(1);
  r.boot();
  r.run(10);
  Command c;
  c.id = "11111111-2222-4333-8444-555555555555";
  c.type = "zero";
  r.net.commands.push_back(c);
  r.run(10);
  TEST_ASSERT_EQUAL(0, (int)r.net.commands.size());        // its result arrived
  TEST_ASSERT_EQUAL(1, (int)r.net.results.size());
  TEST_ASSERT_EQUAL_STRING("done", r.net.results[0].status.c_str());
  TEST_ASSERT_EQUAL(1, r.net.countEvents("zero", "\"source\":\"command\""));   // run once, not once an upload
}

void test_live_interval_300_is_the_plans_behavior() {
  Rig r(300);
  r.boot();
  TEST_ASSERT_FALSE(r.app->live());
  int postsAfterBoot = r.net.posts;
  r.walk(40, 35, 12, 0);
  r.run(299);
  TEST_ASSERT_EQUAL(postsAfterBoot, r.net.posts);          // nothing before 5 minutes
  r.run(8);
  TEST_ASSERT_EQUAL(postsAfterBoot + 1, r.net.posts);      // one upload at 5 minutes
  TEST_ASSERT_FALSE(r.net.connected);                      // Wi-Fi off in between
  r.stop();
  TEST_ASSERT_TRUE(r.runUntilAsleep(300));
  r.run(3700);
  // The background uploader is never used.
  TEST_ASSERT_EQUAL(0, r.uplink.starts);
  TEST_ASSERT_EQUAL(0, r.uplink.sends);
  TEST_ASSERT_EQUAL(0, r.uplink.stops);
  // Connections: boot, the 5-minute upload, going to sleep, one hourly check-in. Each ends with Wi-Fi off.
  TEST_ASSERT_EQUAL(4, r.net.connects);
  TEST_ASSERT_EQUAL(4, r.net.disconnects);
  TEST_ASSERT_EQUAL(r.hal.delivered[0], r.net.sumLc());
  // What the interval does not change: the upload before sleep and the check-in say the walker is asleep.
  TEST_ASSERT_TRUE(contains(r.net.bodies.back(), "\"sleeping\":true}}"));
}

void test_live_other_intervals_under_a_minute_work_the_live_way() {
  Rig r(5);
  r.boot();
  TEST_ASSERT_TRUE(r.app->live());
  r.run(5);
  r.walk(40, 35, 12, 0);
  int sends = r.uplink.sends;
  r.run(100);
  TEST_ASSERT_INT_WITHIN(1, 20, r.uplink.sends - sends);   // one every 5 seconds
  r.stop();
  TEST_ASSERT_TRUE(r.runUntilAsleep(300));
  TEST_ASSERT_EQUAL(0, missingSeconds(r.net));
  TEST_ASSERT_EQUAL(r.hal.delivered[0], r.net.sumLc());
}

int main(int, char**) {
  UNITY_BEGIN();
  RUN_TEST(test_config_holds_the_plans_numbers);
  RUN_TEST(test_pulses_one_count_per_edge_and_the_10_ms_ignore_window);
  RUN_TEST(test_pulses_ten_turns_of_eight_magnets_is_eighty);
  RUN_TEST(test_pulses_the_millisecond_clock_wrapping_does_not_lose_or_add_a_count);
  RUN_TEST(test_sampling_a_second_is_the_mean_of_its_readings);
  RUN_TEST(test_sampling_one_sample_per_second_from_non_blocking_reads);
  RUN_TEST(test_in_use_moving_is_a_wheel_count_within_two_seconds);
  RUN_TEST(test_in_use_load_over_four_pounds_on_either_leg);
  RUN_TEST(test_in_use_a_wheel_moved_in_the_last_ten_seconds);
  RUN_TEST(test_in_use_samples_are_recorded_only_while_in_use);
  RUN_TEST(test_zero_boot_rule);
  RUN_TEST(test_zero_boot_is_logged_with_old_and_new_values_and_saved);
  RUN_TEST(test_zero_automatic_rule);
  RUN_TEST(test_zero_automatic_is_logged_and_never_runs_on_waking);
  RUN_TEST(test_zero_from_the_app_runs_only_if_steady_and_reports);
  RUN_TEST(test_commands_zero_runs_at_the_next_connection_and_reports_done);
  RUN_TEST(test_commands_zero_fails_when_readings_are_not_steady);
  RUN_TEST(test_commands_an_id_already_run_is_reported_again_not_run_again);
  RUN_TEST(test_commands_an_unknown_type_is_reported_as_failed);
  RUN_TEST(test_commands_the_log_keeps_the_last_eight);
  RUN_TEST(test_batching_uploads_every_five_minutes_during_use);
  RUN_TEST(test_batching_samples_are_deleted_only_after_the_server_confirms);
  RUN_TEST(test_batching_block_format_round_trip_and_damage);
  RUN_TEST(test_retry_wifi_down_keeps_samples_in_flash_and_sends_them_later);
  RUN_TEST(test_retry_asleep_with_samples_stored_tries_again_at_the_next_interval);
  RUN_TEST(test_retry_a_lost_reply_is_resent_and_changes_nothing);
  RUN_TEST(test_retry_storage_full_drops_the_oldest_and_counts_them);
  RUN_TEST(test_retry_a_refused_body_does_not_block_the_queue);
  RUN_TEST(test_time_before_the_first_sync_is_converted_once_the_clock_is_set);
  RUN_TEST(test_time_converted_times_do_not_move_on_a_resend);
  RUN_TEST(test_time_blocks_from_an_earlier_boot_without_a_clock_are_dropped_and_counted);
  RUN_TEST(test_time_resyncs_at_each_connection);
  RUN_TEST(test_time_clock_arithmetic);
  RUN_TEST(test_sleep_after_two_minutes_with_no_use_uploads_and_powers_down);
  RUN_TEST(test_sleep_wake_level_is_the_opposite_of_the_pins_level);
  RUN_TEST(test_sleep_wakes_from_a_wheel_and_counts_the_waking_pulse);
  RUN_TEST(test_sleep_checks_the_load_every_five_seconds_and_wakes_over_four_pounds);
  RUN_TEST(test_sleep_readings_before_the_hx711_settles_are_discarded);
  RUN_TEST(test_sleep_checks_in_once_an_hour_with_no_samples);
  RUN_TEST(test_sleep_duration_and_connection_due);
  RUN_TEST(test_wheels_one_sensor_only_that_pin_counts_and_wakes);
  RUN_TEST(test_wheels_one_sensor_on_the_right);
  RUN_TEST(test_wheels_two_sensors_both_count_both_wake_and_a_mismatch_is_a_fault);
  RUN_TEST(test_faults_load_cell_not_responding_stuck_and_out_of_range);
  RUN_TEST(test_faults_wheel_mismatch_only_with_two_sensors);
  RUN_TEST(test_faults_are_reported_as_events);
  RUN_TEST(test_json_times);
  RUN_TEST(test_json_upload_is_exactly_the_contract);
  RUN_TEST(test_json_reply_parsing);
  RUN_TEST(test_json_events_queue);
  RUN_TEST(test_upload_sends_the_firmware_version_and_boot_event);
  RUN_TEST(test_calibrate_counts_per_pound);
  RUN_TEST(test_calibrate_distance_uses_the_configured_sensors_only);
  RUN_TEST(test_powerbank_run_history);
  RUN_TEST(test_live_json_now_is_exactly_the_contract);
  RUN_TEST(test_live_one_upload_a_second_while_awake);
  RUN_TEST(test_live_now_is_in_every_upload_in_use_or_not);
  RUN_TEST(test_live_sampling_does_not_wait_for_a_slow_upload);
  RUN_TEST(test_live_a_failed_upload_loses_nothing_and_the_backlog_drains);
  RUN_TEST(test_live_a_lost_reply_is_resent_and_changes_nothing);
  RUN_TEST(test_live_wifi_down_keeps_sampling_and_storing_without_blocking);
  RUN_TEST(test_live_a_refused_body_does_not_block_the_queue);
  RUN_TEST(test_live_sleep_rules_are_unchanged_and_the_last_upload_says_asleep);
  RUN_TEST(test_live_sleep_with_wifi_down_keeps_the_samples_and_retries_asleep);
  RUN_TEST(test_live_the_clock_comes_from_the_background_when_boot_had_no_wifi);
  RUN_TEST(test_live_zero_from_the_app_is_run_and_reported);
  RUN_TEST(test_live_interval_300_is_the_plans_behavior);
  RUN_TEST(test_live_other_intervals_under_a_minute_work_the_live_way);
  return UNITY_END();
}
