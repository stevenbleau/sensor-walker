// Fakes for the unit tests: pins, flash, Wi-Fi and a small stand-in for the ingest function.
// Time only moves when the code under test waits or sleeps, so a 12-minute walk runs in milliseconds.
#pragma once

#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <map>
#include <set>
#include <string>
#include <vector>

#include <walker_logic.h>

struct FakeHal : wl::Hal {
  uint64_t now;
  bool powered;
  uint64_t poweredAt;
  uint64_t nextReady[2];
  bool dead[2];            // that HX711 never has a reading
  bool frozen[2];          // that HX711 repeats one raw value
  double lb[2];            // the real load on each back leg
  double countsPerLb;
  int32_t offset[2];       // raw reading with nothing on the leg
  int32_t noise;           // +/- raw counts
  uint32_t rng;
  double rate[2];          // wheel pulses a second
  double acc[2];
  uint32_t pending[2];
  uint32_t delivered[2];   // pulses handed to the code through takeWheelCount()
  bool level[2];
  int settleMs;            // readings before this long after power-up are garbage

  std::vector<wl::SleepPlan> plans;
  int sleptWithLoadPower;  // light sleeps entered with the HX711s still powered
  int powerUps;
  int garbageReads;        // readings handed out before the HX711 had settled
  std::vector<std::string> logs;

  FakeHal() : now(0), powered(false), poweredAt(0), countsPerLb(1000.0), noise(3), rng(12345u),
              settleMs(400), sleptWithLoadPower(0), powerUps(0), garbageReads(0) {
    for (int s = 0; s < 2; s++) {
      nextReady[s] = 0; dead[s] = false; frozen[s] = false; lb[s] = 0; rate[s] = 0; acc[s] = 0;
      pending[s] = 0; delivered[s] = 0; level[s] = true;
    }
    offset[0] = 120000;
    offset[1] = -80000;
  }

  void advance(uint32_t ms) {
    now += ms;
    for (int s = 0; s < 2; s++) {
      acc[s] += rate[s] * ms / 1000.0;
      while (acc[s] >= 1.0) { acc[s] -= 1.0; pending[s]++; }
    }
  }

  int32_t rawNow(int s) {
    if (frozen[s]) return offset[s];
    rng = rng * 1664525u + 1013904223u;
    int32_t n = noise > 0 ? (int32_t)((rng >> 8) % (uint32_t)(2 * noise + 1)) - noise : 0;
    return offset[s] + (int32_t)lround(lb[s] * countsPerLb) + n;
  }

  uint64_t nowMs() { return now; }
  void waitMs(uint32_t ms) { advance(ms); }
  void loadPower(bool on) {
    if (on && !powered) { poweredAt = now; powerUps++; nextReady[0] = nextReady[1] = now + 100; }
    powered = on;
  }
  bool loadReady(wl::Side s) { return powered && !dead[s] && now >= nextReady[s]; }
  int32_t loadRead(wl::Side s) {
    nextReady[s] = now + 100;   // 10 samples a second
    if (now - poweredAt < (uint64_t)settleMs) { garbageReads++; return 8000000; }
    return rawNow(s);
  }
  uint32_t takeWheelCount(wl::Side s) { uint32_t n = pending[s]; pending[s] = 0; delivered[s] += n; return n; }
  bool wheelLevel(wl::Side s) { return level[s]; }
  wl::WakeCause lightSleep(const wl::SleepPlan& plan) {
    plans.push_back(plan);
    if (powered) sleptWithLoadPower++;
    wl::WakeCause cause;
    cause.wheel[0] = cause.wheel[1] = false;
    for (uint32_t t = 0; t < plan.ms; t += 10) {
      now += 10;
      for (int s = 0; s < 2; s++) {
        if (rate[s] <= 0) continue;
        acc[s] += rate[s] * 0.01;
        if (acc[s] < 1.0) continue;
        acc[s] -= 1.0;
        if (!plan.wakeOnWheel[s]) continue;      // no sensor on that wheel: nothing sees it
        level[s] = plan.wakeLevel[s];            // the magnet arrived (or left): the pin changed
        cause.wheel[s] = true;                   // seen as a level, not counted by the interrupt
        return cause;
      }
    }
    return cause;
  }
  void log(const char* line) { logs.push_back(line); }
};

struct FakeBlocks : wl::BlockStore {
  std::map<uint32_t, std::vector<uint8_t> > files;
  size_t capacityBytes;
  int puts, removes;
  FakeBlocks() : capacityBytes((size_t)-1), puts(0), removes(0) {}
  size_t used() const {
    size_t n = 0;
    for (std::map<uint32_t, std::vector<uint8_t> >::const_iterator it = files.begin(); it != files.end(); ++it) n += it->second.size();
    return n;
  }
  bool put(uint32_t id, const uint8_t* data, size_t size) {
    size_t old = files.count(id) ? files[id].size() : 0;
    if (used() - old + size > capacityBytes) return false;
    files[id] = std::vector<uint8_t>(data, data + size);
    puts++;
    return true;
  }
  bool get(uint32_t id, std::vector<uint8_t>* out) {
    if (!files.count(id)) return false;
    *out = files[id];
    return true;
  }
  bool remove(uint32_t id) { removes++; return files.erase(id) > 0; }
  void list(std::vector<uint32_t>* ids) {
    ids->clear();
    for (std::map<uint32_t, std::vector<uint8_t> >::const_iterator it = files.begin(); it != files.end(); ++it) ids->push_back(it->first);
  }
};

struct FakeKv : wl::KeyValue {
  std::map<std::string, std::vector<uint8_t> > values;
  int saves;
  FakeKv() : saves(0) {}
  bool load(const char* key, void* data, size_t size) {
    if (!values.count(key) || values[key].size() != size) return false;
    memcpy(data, values[key].data(), size);
    return true;
  }
  bool save(const char* key, const void* data, size_t size) {
    values[key] = std::vector<uint8_t>((const uint8_t*)data, (const uint8_t*)data + size);
    saves++;
    return true;
  }
};

// A stand-in for the ingest function with the rules of docs/database.md that matter to the device:
// a sample already stored for that second is skipped, `accepted` counts every sample sent, and a
// command is handed out until its result arrives.
struct ServerSample { double l, r; unsigned lc, rc; };
struct ServerEvent { std::string t, type, data; };
struct ServerResult { std::string id, status, result; };

struct FakeNet : wl::Net {
  FakeHal& hal;
  bool wifi, ntp;
  int64_t utcBaseMs;       // real UTC when the device booted
  int64_t driftMs;         // how far the device's own clock has fallen behind since then
  int forceStatus;         // answer every upload with this status and store nothing
  int rejectNext;          // answer the next n uploads with 400 and store nothing
  int loseReplies;         // store the next n uploads but let the reply get lost
  bool garbleReply;
  int connects, connectFailures, timeSyncs, posts, disconnects;
  bool connected;
  std::vector<std::string> bodies;
  std::map<std::string, ServerSample> samples;   // by time: the server keeps one per second
  std::vector<ServerEvent> events;
  std::vector<ServerResult> results;
  std::vector<wl::Command> commands;             // waiting for a result
  unsigned duplicateSamples;

  explicit FakeNet(FakeHal& h) : hal(h), wifi(true), ntp(true), utcBaseMs(1798499401000LL), driftMs(0), forceStatus(0), rejectNext(0),
      loseReplies(0), garbleReply(false), connects(0), connectFailures(0), timeSyncs(0), posts(0), disconnects(0),
      connected(false), duplicateSamples(0) {}

  bool connect() {
    connects++;
    hal.advance(wifi ? 2000 : 15000);
    if (!wifi) connectFailures++;
    connected = wifi;
    return wifi;
  }
  bool utcNow(int64_t* utcMs) {
    if (!ntp) { hal.advance(10000); return false; }
    hal.advance(300);
    timeSyncs++;
    *utcMs = utcBaseMs + (int64_t)hal.now + driftMs;
    return true;
  }
  void disconnect() { disconnects++; connected = false; }

  static std::string between(const std::string& s, size_t from, const char* open, const char* close, size_t* next) {
    size_t a = s.find(open, from);
    if (a == std::string::npos) { *next = std::string::npos; return ""; }
    a += strlen(open);
    size_t b = s.find(close, a);
    *next = b;
    return b == std::string::npos ? "" : s.substr(a, b - a);
  }
  // The JSON object that starts at s[at] == '{'.
  static std::string object(const std::string& s, size_t at) {
    int depth = 0;
    bool inString = false;
    for (size_t i = at; i < s.size(); i++) {
      char c = s[i];
      if (inString) { if (c == '\\') i++; else if (c == '"') inString = false; continue; }
      if (c == '"') inString = true;
      else if (c == '{') depth++;
      else if (c == '}') { depth--; if (depth == 0) return s.substr(at, i - at + 1); }
    }
    return "";
  }

  unsigned store(const std::string& body) {
    size_t sAt = body.find("\"samples\":[");
    size_t eAt = body.find("],\"events\":[");
    size_t rAt = body.find("],\"command_results\":[");
    unsigned n = 0;
    if (sAt == std::string::npos || eAt == std::string::npos || rAt == std::string::npos) return 0;
    size_t i = sAt;
    while (true) {
      i = body.find("{\"t\":\"", i);
      if (i == std::string::npos || i > eAt) break;
      char t[32];
      ServerSample v;
      if (sscanf(body.c_str() + i, "{\"t\":\"%20[^\"]\",\"l\":%lf,\"r\":%lf,\"lc\":%u,\"rc\":%u}", t, &v.l, &v.r, &v.lc, &v.rc) == 5) {
        n++;
        if (samples.count(t)) duplicateSamples++;
        else samples[t] = v;
      }
      i++;
    }
    i = eAt;
    while (true) {
      i = body.find("{\"t\":\"", i);
      if (i == std::string::npos || i > rAt) break;
      std::string obj = object(body, i);
      size_t next;
      ServerEvent e;
      e.t = between(obj, 0, "\"t\":\"", "\"", &next);
      e.type = between(obj, 0, "\"type\":\"", "\"", &next);
      size_t d = obj.find("\"data\":");
      e.data = d == std::string::npos ? "" : object(obj, d + 7);
      bool have = false;
      for (size_t k = 0; k < events.size(); k++) have = have || (events[k].t == e.t && events[k].type == e.type);
      if (!have) events.push_back(e);
      i += obj.size() ? obj.size() : 1;
    }
    i = rAt;
    while (true) {
      i = body.find("{\"id\":\"", i);
      if (i == std::string::npos) break;
      std::string obj = object(body, i);
      size_t next;
      ServerResult r;
      r.id = between(obj, 0, "\"id\":\"", "\"", &next);
      r.status = between(obj, 0, "\"status\":\"", "\"", &next);
      size_t d = obj.find("\"result\":");
      r.result = d == std::string::npos ? "" : object(obj, d + 9);
      // A result is recorded once; the command stops being handed out.
      for (size_t k = 0; k < commands.size(); k++) {
        if (commands[k].id == r.id) { commands.erase(commands.begin() + k); results.push_back(r); break; }
      }
      i += obj.size() ? obj.size() : 1;
    }
    return n;
  }

  int post(const std::string& body, std::string* reply) {
    posts++;
    hal.advance(1500);
    bodies.push_back(body);
    if (!connected) return -1;
    if (forceStatus) { *reply = "{\"error\":\"test\"}"; return forceStatus; }
    if (rejectNext > 0) { rejectNext--; *reply = "{\"error\":\"samples[0].t is in the future\"}"; return 400; }
    unsigned n = store(body);
    if (loseReplies > 0) { loseReplies--; return -1; }
    if (garbleReply) { *reply = "<html>gateway</html>"; return 200; }
    char buf[64];
    snprintf(buf, sizeof(buf), "{\"accepted\":%u,\"commands\":[", n);
    *reply = buf;
    for (size_t k = 0; k < commands.size(); k++) {
      if (k) *reply += ",";
      *reply += "{\"id\":\"" + commands[k].id + "\",\"type\":\"" + commands[k].type + "\"}";
    }
    *reply += "]}";
    return 200;
  }

  unsigned sumLc() const { unsigned n = 0; for (std::map<std::string, ServerSample>::const_iterator it = samples.begin(); it != samples.end(); ++it) n += it->second.lc; return n; }
  unsigned sumRc() const { unsigned n = 0; for (std::map<std::string, ServerSample>::const_iterator it = samples.begin(); it != samples.end(); ++it) n += it->second.rc; return n; }
  int countEvents(const char* type, const char* dataContains = 0) const {
    int n = 0;
    for (size_t k = 0; k < events.size(); k++) {
      if (events[k].type == type && (!dataContains || events[k].data.find(dataContains) != std::string::npos)) n++;
    }
    return n;
  }
  const ServerEvent* lastEvent(const char* type) const {
    for (size_t k = events.size(); k > 0; k--) if (events[k - 1].type == type) return &events[k - 1];
    return 0;
  }
};
