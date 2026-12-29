#include "wl_app.h"

#include <stdio.h>

namespace wl {

App::App(const Config& cfg, Hal& hal, Net& net, BlockStore& blocks, KeyValue& kv)
    : cfg_(cfg), hal_(hal), net_(net), kv_(kv), use_(cfg), autoZero_(cfg), faults_(cfg),
      samples_(cfg, blocks), events_(cfg.maxEvents), commandLog_(kv),
      bootId_(0), asleep_(false), nextCloseMs_(0), batchStartMs_(0), lastAttemptMs_(0),
      failStreak_(0), failStatus_(0) {
  carry_[0] = carry_[1] = 0;
  failFirst_.t = 0;
  failFirst_.utc = false;
}

bool App::configured(Side s) const { return cfg_.wheelSensors >= 2 || s == cfg_.singleWheelSide; }

void App::event(const char* type, const std::string& data) {
  events_.add(stampAt(clock_, hal_.nowMs()), type, data);
  std::string line = std::string("event ") + type + " " + (data.empty() ? "{}" : data);
  hal_.log(line.c_str());
}

// Zero offsets as pounds, [left, right], the way the simulator reports them.
std::string App::zeroPair(const int32_t raw[2]) const {
  return "[" + num((double)raw[0] / (double)scale_.cal.countsPerLb[0], 2) + "," +
         num((double)raw[1] / (double)scale_.cal.countsPerLb[1], 2) + "]";
}

// ---------------------------------------------------------------- boot

void App::begin() {
  uint32_t boots = 0;
  kv_.load("boots", &boots, sizeof(boots));
  bootId_ = boots + 1;
  kv_.save("boots", &bootId_, sizeof(bootId_));

  Calibration cal;
  if (kv_.load("cal", &cal, sizeof(cal))) {
    scale_.cal = cal;
  } else {
    scale_.cal.countsPerLb[0] = scale_.cal.countsPerLb[1] = cfg_.defaultCountsPerLb;
    scale_.cal.calibrated[0] = scale_.cal.calibrated[1] = 0;
  }
  for (int s = 0; s < 2; s++) {
    // A factor of zero would divide by zero; fall back to the default and say so below.
    if (!(scale_.cal.countsPerLb[s] != 0)) { scale_.cal.countsPerLb[s] = cfg_.defaultCountsPerLb; scale_.cal.calibrated[s] = 0; }
  }
  Zero zero;
  if (kv_.load("zero", &zero, sizeof(zero)) && zero.saved) scale_.zero = zero;

  commandLog_.begin();
  samples_.begin(bootId_);

  char buf[160];
  snprintf(buf, sizeof(buf), "{\"firmware\":%s,\"boot\":%u,\"wheel_sensors\":%u,\"calibrated\":[%s,%s]}",
           jsonString(cfg_.firmware).c_str(), (unsigned)bootId_, (unsigned)cfg_.wheelSensors,
           scale_.cal.calibrated[0] ? "true" : "false", scale_.cal.calibrated[1] ? "true" : "false");
  event("boot", buf);

  // Zero at boot (plan section 6, Zeroing).
  powerUpAndSettle();
  Readings r;
  watchReadings(&r);
  ZeroDecision d = bootZero(cfg_, scale_, r);
  if (d.apply) {
    applyZero("boot", d.newRaw, d.note[0] ? std::string(",\"warning\":") + jsonString(d.note) : std::string());
  } else {
    std::string data = std::string("{\"source\":\"boot\",\"reason\":") + jsonString(d.note);
    if (r.valid[0] && r.valid[1]) {
      data += ",\"away\":[" + num(scale_.pounds(LEFT, r.mean[0]), 2) + "," + num(scale_.pounds(RIGHT, r.mean[1]), 2) + "]";
    }
    data += "}";
    event("zero_kept", data);
  }
  bool valid[2] = {r.valid[0], r.valid[1]};
  std::vector<Fault> raised;
  faults_.onLoadCheck(valid, &raised);
  for (size_t i = 0; i < raised.size(); i++) {
    event("fault", std::string("{\"flag\":\"") + raised[i].flag + "\",\"side\":\"" + (raised[i].side == LEFT ? "left" : "right") + "\"}");
  }

  // Connect once straight away: it sets the clock and shows the walker in the app.
  asleep_ = false;
  use_.reset((uint32_t)(hal_.nowMs() / 1000u));
  sync();
  restartSeconds();
}

void App::powerUpAndSettle() {
  hal_.loadPower(true);
  // The HX711 needs about 400 ms after power-up; readings before that are discarded.
  hal_.waitMs(cfg_.settleMs);
  for (int s = 0; s < 2; s++) {
    if (hal_.loadReady((Side)s)) hal_.loadRead((Side)s);
    avg_[s].reset();
  }
}

// Watches both load cells for steadyCheckMs. They must be powered and settled.
void App::watchReadings(Readings* r) {
  SecondAverager a[2];
  uint64_t end = hal_.nowMs() + cfg_.steadyCheckMs;
  while (hal_.nowMs() < end) {
    for (int s = 0; s < 2; s++) {
      if (hal_.loadReady((Side)s)) a[s].add(hal_.loadRead((Side)s));
    }
    hal_.waitMs(cfg_.pollMs);
  }
  for (int s = 0; s < 2; s++) {
    uint16_t n = 0;
    r->mean[s] = 0;
    bool any = a[s].take(&r->mean[s], &r->minRaw[s], &r->maxRaw[s], &n);
    r->valid[s] = any && n >= 3;   // a couple of readings say nothing about steadiness
  }
}

void App::applyZero(const char* source, const int32_t newRaw[2], const std::string& extra) {
  int32_t old[2] = {scale_.zero.raw[0], scale_.zero.raw[1]};
  scale_.zero.raw[0] = newRaw[0];
  scale_.zero.raw[1] = newRaw[1];
  scale_.zero.saved = 1;
  kv_.save("zero", &scale_.zero, sizeof(scale_.zero));
  // Every zero is logged with the old and new values, so drift can be seen.
  char raw[120];
  snprintf(raw, sizeof(raw), ",\"old_raw\":[%ld,%ld],\"new_raw\":[%ld,%ld]", (long)old[0], (long)old[1], (long)newRaw[0], (long)newRaw[1]);
  event("zero", std::string("{\"source\":\"") + source + "\",\"old\":" + zeroPair(old) + ",\"new\":" + zeroPair(newRaw) + raw + extra + "}");
  autoZero_.reset();
}

// ---------------------------------------------------------------- awake

void App::restartSeconds() {
  nextCloseMs_ = hal_.nowMs() + 1000u;
  avg_[0].reset();
  avg_[1].reset();
}

void App::pollLoads() {
  for (int s = 0; s < 2; s++) {
    if (hal_.loadReady((Side)s)) avg_[s].add(hal_.loadRead((Side)s));
  }
}

void App::step() {
  if (asleep_) { sleepStep(); return; }
  pollLoads();
  uint64_t now = hal_.nowMs();
  if (now >= nextCloseMs_) {
    if (now - nextCloseMs_ > 1500u) {
      // The loop was held up (an upload). Do not invent the seconds that were missed.
      restartSeconds();
      return;
    }
    closeSecond();
    return;
  }
  hal_.waitMs(cfg_.pollMs);
}

void App::closeSecond() {
  uint64_t closeMs = nextCloseMs_;
  uint64_t startMs = closeMs - 1000u;
  nextCloseMs_ += 1000u;
  uint32_t sec = (uint32_t)(startMs / 1000u);

  bool valid[2];
  int32_t mean[2] = {0, 0}, minRaw[2] = {0, 0}, maxRaw[2] = {0, 0};
  float lb[2];
  uint32_t counts[2];
  for (int s = 0; s < 2; s++) {
    valid[s] = avg_[s].take(&mean[s], &minRaw[s], &maxRaw[s]);
    // A load cell with no reading is recorded as 0 and reported as a fault.
    lb[s] = valid[s] ? scale_.pounds((Side)s, mean[s]) : 0.0f;
    // With one sensor only that pin counts; the other count is always 0.
    counts[s] = configured((Side)s) ? carry_[s] + hal_.takeWheelCount((Side)s) : 0;
    carry_[s] = 0;
  }
  uint32_t wheelCounts = counts[0] + counts[1];

  std::vector<Fault> raised;
  faults_.onSecond(scale_, valid, mean, minRaw, maxRaw, counts, &raised);
  for (size_t i = 0; i < raised.size(); i++) {
    event("fault", std::string("{\"flag\":\"") + raised[i].flag + "\",\"side\":\"" + (raised[i].side == LEFT ? "left" : "right") + "\"}");
  }

  use_.onSecond(sec, lb[0], lb[1], wheelCounts);

  // Record a sample only while in use.
  if (use_.inUse()) {
    Stamp at = stampAt(clock_, startMs);
    Sample smp;
    smp.t = at.t;
    smp.l10 = toTenths(lb[0]);
    smp.r10 = toTenths(lb[1]);
    smp.lc = toCount8(counts[0]);
    smp.rc = toCount8(counts[1]);
    if (samples_.pending() == 0) batchStartMs_ = startMs;
    samples_.add(smp, at.utc);
  }

  int32_t newZero[2];
  if (autoZero_.onSecond(scale_, valid, mean, wheelCounts, newZero)) applyZero("auto", newZero, "");

  // Every batchIntervalS during use: upload.
  if (samples_.pending() > 0 &&
      (closeMs - batchStartMs_ >= (uint64_t)cfg_.batchIntervalS * 1000u || samples_.pendingFull())) {
    samples_.seal();
    sync();
    restartSeconds();
    return;
  }

  if (use_.idleSeconds(sec) >= cfg_.sleepAfterIdleS) goToSleep();
}

// ---------------------------------------------------------------- sleep

void App::goToSleep() {
  event("sleep", "{}");
  samples_.seal();
  sync();                 // upload what is left
  hal_.loadPower(false);
  asleep_ = true;
}

// One reading from each load cell after power-up and settling. True when a leg carries a load.
bool App::loadCheck() {
  powerUpAndSettle();
  bool valid[2] = {false, false};
  int32_t raw[2] = {0, 0};
  uint64_t end = hal_.nowMs() + cfg_.loadReadTimeoutMs;
  while ((!valid[0] || !valid[1]) && hal_.nowMs() < end) {
    for (int s = 0; s < 2; s++) {
      if (!valid[s] && hal_.loadReady((Side)s)) { raw[s] = hal_.loadRead((Side)s); valid[s] = true; }
    }
    if (!valid[0] || !valid[1]) hal_.waitMs(cfg_.pollMs);
  }
  std::vector<Fault> raised;
  faults_.onLoadCheck(valid, &raised);
  for (size_t i = 0; i < raised.size(); i++) {
    event("fault", std::string("{\"flag\":\"") + raised[i].flag + "\",\"side\":\"" + (raised[i].side == LEFT ? "left" : "right") + "\"}");
  }
  for (int s = 0; s < 2; s++) {
    if (valid[s] && scale_.pounds((Side)s, raw[s]) > cfg_.inUseMinLb) return true;
  }
  return false;
}

void App::sleepStep() {
  uint64_t now = hal_.nowMs();
  uint64_t due = connectionDueMs(cfg_, lastAttemptMs_, samples_.blockCount() > 0);
  if (now >= due) {
    // The hourly check-in (or a retry with samples still stored).
    event("check_in", "{}");
    sync();
    return;
  }

  SleepPlan plan;
  plan.ms = sleepDurationMs(cfg_.loadPollS * 1000u, now, due);
  bool before[2] = {false, false};
  for (int s = 0; s < 2; s++) {
    plan.wakeOnWheel[s] = configured((Side)s);
    before[s] = plan.wakeOnWheel[s] ? hal_.wheelLevel((Side)s) : false;
    // The idle level can be high or low: wake on the opposite of what the pin shows now.
    plan.wakeLevel[s] = wakeLevelFor(before[s]);
  }
  WakeCause cause = hal_.lightSleep(plan);

  bool wheel = false;
  for (int s = 0; s < 2; s++) {
    if (!plan.wakeOnWheel[s] || !cause.wheel[s]) continue;
    wheel = true;
    // The waking pulse was seen as a level, not by the counting interrupt.
    if (wakeEdgeIsCount(before[s], plan.wakeLevel[s], cfg_.countOnFallingEdge)) carry_[s]++;
  }
  if (wheel) { wake("wheel", false); return; }

  // Timer: power the load cells, let them settle, look for a load.
  bool loaded = loadCheck();
  bool moved = false;
  for (int s = 0; s < 2; s++) {
    if (!configured((Side)s)) continue;
    uint32_t n = hal_.takeWheelCount((Side)s);   // a wheel may have turned during the check
    if (n > 0) { carry_[s] += n; moved = true; }
  }
  if (moved) wake("wheel", true);
  else if (loaded) wake("load", true);
  else hal_.loadPower(false);
}

void App::wake(const char* source, bool alreadyPowered) {
  if (!alreadyPowered) powerUpAndSettle();
  asleep_ = false;
  uint32_t sec = (uint32_t)(hal_.nowMs() / 1000u);
  use_.reset(sec);
  if (carry_[0] + carry_[1] > 0 || std::string(source) == "wheel") use_.noteWheel(sec);
  autoZero_.reset();      // never zero on waking: the still period starts from here
  faults_.onWake();
  event("wake", std::string("{\"source\":\"") + source + "\"}");
  restartSeconds();
}

// ---------------------------------------------------------------- commands

CommandResult App::runCommand(const Command& c) {
  CommandResult out;
  out.id = c.id;
  if (c.type != "zero") {
    out.done = false;
    out.result = "{\"reason\":\"unknown command\"}";
    return out;
  }
  // From the app: run at this connection, only if the readings are steady.
  bool wasAsleep = asleep_;
  if (wasAsleep) powerUpAndSettle();
  Readings r;
  watchReadings(&r);
  ZeroDecision d = appZero(cfg_, scale_, r);
  if (d.apply) {
    int32_t old[2] = {scale_.zero.raw[0], scale_.zero.raw[1]};
    applyZero("command", d.newRaw, std::string(",\"command_id\":") + jsonString(c.id));
    out.done = true;
    out.result = "{\"old\":" + zeroPair(old) + ",\"new\":" + zeroPair(d.newRaw) + "}";
  } else {
    out.done = false;
    out.result = std::string("{\"reason\":") + jsonString(d.note) + "}";
  }
  if (wasAsleep) hal_.loadPower(false);
  return out;
}

void App::handleCommands(const Reply& reply) {
  for (size_t i = 0; i < reply.commands.size(); i++) {
    const Command& c = reply.commands[i];
    bool waiting = false;
    for (size_t k = 0; k < results_.size(); k++) waiting = waiting || results_[k].id == c.id;
    if (waiting) continue;   // its result is already on its way
    CommandResult r;
    if (!commandLog_.find(c.id, &r)) {
      r = runCommand(c);
      commandLog_.record(r);
    }
    // A command ID already run is reported again, not run again.
    results_.push_back(r);
  }
}

// ---------------------------------------------------------------- upload

void App::syncFailed(const char* reason, int status) {
  if (failStreak_ == 0) failFirst_ = stampAt(clock_, hal_.nowMs());
  failStreak_++;
  failReason_ = reason;
  failStatus_ = status;
  char buf[96];
  snprintf(buf, sizeof(buf), "upload failed (%s, status %d), %u in a row, %u blocks kept", reason, status,
           (unsigned)failStreak_, (unsigned)samples_.blockCount());
  hal_.log(buf);
}

// Wi-Fi on, sync time, upload everything stored, fetch commands, Wi-Fi off.
// Samples are deleted only after the server confirms them.
bool App::sync() {
  lastAttemptMs_ = hal_.nowMs();
  if (!net_.connect()) {
    net_.disconnect();
    syncFailed("wifi", 0);
    lastAttemptMs_ = hal_.nowMs();
    return false;
  }
  int64_t utcMs = 0;
  if (net_.utcNow(&utcMs)) {
    // Resync at each connection: the clock drifts during sleep.
    bool first = !clock_.isSet();
    clock_.set(utcMs, hal_.nowMs());
    if (first) {
      // Times recorded as seconds since boot are converted once, now.
      samples_.onClockSet(clock_);
      events_.onClockSet(clock_);
      if (!failFirst_.utc && failStreak_ > 0) { failFirst_.t = clock_.utcFromUptimeSeconds(failFirst_.t); failFirst_.utc = true; }
    }
  } else if (!clock_.isSet()) {
    // No time at all yet: nothing can be stamped, so nothing can be sent.
    net_.disconnect();
    syncFailed("time", 0);
    lastAttemptMs_ = hal_.nowMs();
    return false;
  }

  if (failStreak_ > 0) {
    char buf[120];
    snprintf(buf, sizeof(buf), "{\"flag\":\"upload_failed\",\"attempts\":%u,\"reason\":%s,\"status\":%d}",
             (unsigned)failStreak_, jsonString(failReason_).c_str(), failStatus_);
    events_.add(failFirst_, "fault", buf);
  }
  uint32_t reportedFailures = failStreak_;

  bool ok = true;
  int rejected = 0;
  for (uint16_t round = 0; round < cfg_.maxUploadsPerConnection; round++) {
    const char* why = "";
    uint32_t dropped = samples_.takeDropped(&why);
    if (dropped > 0) {
      char buf[96];
      snprintf(buf, sizeof(buf), "{\"flag\":\"samples_dropped\",\"count\":%u,\"reason\":\"%s\"}", (unsigned)dropped, why);
      event("fault", buf);
    }

    std::vector<Sample> block;
    uint32_t blockId = 0;
    bool haveBlock = samples_.loadOldest(&blockId, &block);
    size_t nEvents = events_.size() < cfg_.maxEventsPerUpload ? events_.size() : cfg_.maxEventsPerUpload;
    size_t nResults = results_.size();
    // The first upload always goes out, even empty: it is the check-in and fetches commands.
    if (round > 0 && !haveBlock && nEvents == 0 && nResults == 0) break;

    std::vector<Event> sendEvents;
    for (size_t i = 0; i < nEvents; i++) sendEvents.push_back(events_.at(i));
    std::vector<CommandResult> sendResults(results_.begin(), results_.begin() + nResults);
    std::string body = buildUpload(cfg_.firmware, clock_.utcSecondsAt(hal_.nowMs()), block, sendEvents, sendResults);

    std::string replyText;
    int status = net_.post(body, &replyText);
    Reply reply;
    if (status == 200 && parseReply(replyText, &reply) && reply.accepted == block.size()) {
      // The server confirmed these samples: only now are they deleted.
      if (haveBlock) samples_.confirmOldest(blockId);
      events_.removeFirst(nEvents);
      results_.erase(results_.begin(), results_.begin() + nResults);
      char said[96];
      snprintf(said, sizeof(said), "upload accepted: %u samples, %u events, %u commands", (unsigned)block.size(),
               (unsigned)nEvents, (unsigned)reply.commands.size());
      hal_.log(said);
      handleCommands(reply);
      continue;
    }
    if ((status == 400 || status == 413) && (haveBlock || nEvents > 0 || nResults > 0) && rejected < 3) {
      rejected++;
      // The server says this body can never be stored (docs/database.md). Sending it again would
      // block everything behind it, so it is dropped and the loss is reported.
      if (haveBlock) samples_.rejectOldest(blockId);
      events_.removeFirst(nEvents);
      results_.erase(results_.begin(), results_.begin() + nResults);
      char buf[80];
      snprintf(buf, sizeof(buf), "{\"flag\":\"upload_rejected\",\"status\":%d}", status);
      event("fault", buf);
      continue;
    }
    syncFailed(status == 200 ? "bad_reply" : "http", status);
    ok = false;
    break;
  }
  net_.disconnect();
  lastAttemptMs_ = hal_.nowMs();
  if (ok) {
    failStreak_ = 0;
  } else if (reportedFailures > 0) {
    // The failure event for the earlier attempts is already queued; start the count again from this one.
    failStreak_ = 1;
    failFirst_ = stampAt(clock_, hal_.nowMs());
  }
  return ok;
}

}  // namespace wl
