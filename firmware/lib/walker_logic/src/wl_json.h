// The upload body and the server's reply, exactly as docs/database.md describes them.
#pragma once

#include <stdint.h>
#include <string>
#include <vector>

#include "wl_store.h"

namespace wl {

// 2026-12-28T23:15:00Z
std::string isoTime(uint32_t utcSeconds);
// Tenths of a pound as text: 94 -> "9.4", -3 -> "-0.3".
std::string tenthsText(int16_t tenths);
std::string jsonString(const std::string& text);  // with quotes, escaped

// The walker's current reading, sent as "now" (docs/database.md). Not a sample: the server keeps
// only the newest one. It is sent in use or not, so the Live page can show an idle or sleeping walker.
struct NowReading {
  uint32_t t;      // UTC seconds of the reading
  int16_t l10;     // tenths of a pound, signed
  int16_t r10;
  uint8_t lc;      // wheel counts in that second
  uint8_t rc;
  bool inUse;
  bool moving;
  bool sleeping;   // this upload is the last before sleep, or a check-in while asleep
};

// {"firmware":…,"sent_at":…,"samples":[…],"events":[…],"command_results":[…]} and, when `now` is
// given, ,"now":{"t":…,"l":…,"r":…,"lc":…,"rc":…,"in_use":…,"moving":…,"sleeping":…}
// Every time must already be UTC.
std::string buildUpload(const char* firmware, uint32_t sentAtUtc,
                        const std::vector<Sample>& samples,
                        const std::vector<Event>& events,
                        const std::vector<CommandResult>& results,
                        const NowReading* now = 0);

struct Command {
  std::string id;
  std::string type;
};

struct Reply {
  uint32_t accepted;
  std::vector<Command> commands;
};

// {"accepted": n, "commands": [{"id": "…", "type": "zero"}]}. False when it is not that.
bool parseReply(const std::string& body, Reply* out);

// Small helpers for the data objects of events and results.
std::string num(double value, int decimals);

}  // namespace wl
