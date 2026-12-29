#include "wl_json.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

namespace wl {

std::string isoTime(uint32_t utcSeconds) {
  uint32_t days = utcSeconds / 86400u;
  uint32_t rem = utcSeconds % 86400u;
  // Days since 1970-01-01 to a calendar date (Howard Hinnant's civil_from_days).
  int64_t z = (int64_t)days + 719468;
  int64_t era = z / 146097;
  unsigned doe = (unsigned)(z - era * 146097);
  unsigned yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
  int64_t y = (int64_t)yoe + era * 400;
  unsigned doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
  unsigned mp = (5 * doy + 2) / 153;
  unsigned d = doy - (153 * mp + 2) / 5 + 1;
  unsigned m = mp < 10 ? mp + 3 : mp - 9;
  if (m <= 2) y++;
  char buf[32];
  snprintf(buf, sizeof(buf), "%04d-%02u-%02uT%02u:%02u:%02uZ", (int)y, m, d,
           (unsigned)(rem / 3600u), (unsigned)(rem % 3600u / 60u), (unsigned)(rem % 60u));
  return buf;
}

std::string tenthsText(int16_t tenths) {
  int v = tenths;
  char buf[16];
  snprintf(buf, sizeof(buf), "%s%d.%d", v < 0 ? "-" : "", abs(v) / 10, abs(v) % 10);
  return buf;
}

std::string num(double value, int decimals) {
  if (!(value == value) || value > 1e15 || value < -1e15) return "0";
  char buf[40];
  snprintf(buf, sizeof(buf), "%.*f", decimals, value);
  return buf;
}

std::string jsonString(const std::string& text) {
  std::string out = "\"";
  for (size_t i = 0; i < text.size(); i++) {
    unsigned char c = (unsigned char)text[i];
    if (c == '"' || c == '\\') { out += '\\'; out += (char)c; }
    else if (c < 0x20) { char buf[8]; snprintf(buf, sizeof(buf), "\\u%04x", c); out += buf; }
    else out += (char)c;
  }
  out += '"';
  return out;
}

std::string buildUpload(const char* firmware, uint32_t sentAtUtc,
                        const std::vector<Sample>& samples,
                        const std::vector<Event>& events,
                        const std::vector<CommandResult>& results,
                        const NowReading* now) {
  std::string out;
  out.reserve(96 + samples.size() * 64 + events.size() * 120 + results.size() * 160);
  out += "{\"firmware\":";
  out += jsonString(firmware);
  out += ",\"sent_at\":\"";
  out += isoTime(sentAtUtc);
  out += "\",\"samples\":[";
  char buf[48];
  for (size_t i = 0; i < samples.size(); i++) {
    const Sample& s = samples[i];
    if (i) out += ',';
    out += "{\"t\":\"";
    out += isoTime(s.t);
    out += "\",\"l\":";
    out += tenthsText(s.l10);
    out += ",\"r\":";
    out += tenthsText(s.r10);
    snprintf(buf, sizeof(buf), ",\"lc\":%u,\"rc\":%u}", (unsigned)s.lc, (unsigned)s.rc);
    out += buf;
  }
  out += "],\"events\":[";
  for (size_t i = 0; i < events.size(); i++) {
    const Event& e = events[i];
    if (i) out += ',';
    out += "{\"t\":\"";
    out += isoTime(e.at.t);
    out += "\",\"type\":";
    out += jsonString(e.type);
    out += ",\"data\":";
    out += e.data.empty() ? "{}" : e.data;
    out += '}';
  }
  out += "],\"command_results\":[";
  for (size_t i = 0; i < results.size(); i++) {
    const CommandResult& r = results[i];
    if (i) out += ',';
    out += "{\"id\":";
    out += jsonString(r.id);
    out += ",\"status\":\"";
    out += r.done ? "done" : "failed";
    out += "\",\"result\":";
    out += r.result.empty() ? "{}" : r.result;
    out += '}';
  }
  out += "]";
  if (now) {
    out += ",\"now\":{\"t\":\"";
    out += isoTime(now->t);
    out += "\",\"l\":";
    out += tenthsText(now->l10);
    out += ",\"r\":";
    out += tenthsText(now->r10);
    snprintf(buf, sizeof(buf), ",\"lc\":%u,\"rc\":%u", (unsigned)now->lc, (unsigned)now->rc);
    out += buf;
    out += ",\"in_use\":";
    out += now->inUse ? "true" : "false";
    out += ",\"moving\":";
    out += now->moving ? "true" : "false";
    out += ",\"sleeping\":";
    out += now->sleeping ? "true" : "false";
    out += "}";
  }
  out += "}";
  return out;
}

// ---------------------------------------------------------------- reply parser
// A small JSON reader: enough to walk any valid JSON and pick out the two fields we use.

namespace {

struct Reader {
  const char* p;
  const char* end;
  bool ok;

  void ws() { while (p < end && (*p == ' ' || *p == '\n' || *p == '\r' || *p == '\t')) p++; }
  bool eat(char c) { ws(); if (p < end && *p == c) { p++; return true; } return false; }
  bool peek(char c) { ws(); return p < end && *p == c; }

  bool string(std::string* out) {
    ws();
    if (p >= end || *p != '"') return ok = false;
    p++;
    while (p < end && *p != '"') {
      char c = *p++;
      if (c == '\\') {
        if (p >= end) return ok = false;
        char e = *p++;
        switch (e) {
          case 'n': c = '\n'; break;
          case 't': c = '\t'; break;
          case 'r': c = '\r'; break;
          case 'b': c = '\b'; break;
          case 'f': c = '\f'; break;
          case 'u':
            if (end - p < 4) return ok = false;
            p += 4;
            c = '?';  // IDs and types are plain ASCII; anything else is not needed
            break;
          default: c = e;
        }
      }
      if (out) out->push_back(c);
    }
    if (p >= end) return ok = false;
    p++;
    return true;
  }

  bool number(double* out) {
    ws();
    const char* start = p;
    if (p < end && (*p == '-' || *p == '+')) p++;
    while (p < end && ((*p >= '0' && *p <= '9') || *p == '.' || *p == 'e' || *p == 'E' || *p == '-' || *p == '+')) p++;
    if (p == start) return ok = false;
    std::string text(start, p - start);
    char* stop = 0;
    double v = strtod(text.c_str(), &stop);
    if (!stop || *stop != 0) return ok = false;
    if (out) *out = v;
    return true;
  }

  bool literal(const char* word) {
    size_t n = strlen(word);
    if ((size_t)(end - p) < n || strncmp(p, word, n) != 0) return ok = false;
    p += n;
    return true;
  }

  // Skips any value. depth guards against a reply nested absurdly deep.
  bool skip(int depth = 0) {
    ws();
    if (p >= end || depth > 16) return ok = false;
    if (*p == '"') return string(0);
    if (*p == '{') {
      p++;
      if (eat('}')) return true;
      do {
        if (!string(0) || !eat(':') || !skip(depth + 1)) return ok = false;
      } while (eat(','));
      return eat('}') ? true : (ok = false);
    }
    if (*p == '[') {
      p++;
      if (eat(']')) return true;
      do {
        if (!skip(depth + 1)) return ok = false;
      } while (eat(','));
      return eat(']') ? true : (ok = false);
    }
    if (*p == 't') return literal("true");
    if (*p == 'f') return literal("false");
    if (*p == 'n') return literal("null");
    return number(0);
  }
};

bool readCommand(Reader& r, Command* c) {
  if (!r.eat('{')) return r.ok = false;
  if (r.eat('}')) return true;
  do {
    std::string key;
    if (!r.string(&key) || !r.eat(':')) return r.ok = false;
    if (key == "id" && r.peek('"')) { if (!r.string(&c->id)) return false; }
    else if (key == "type" && r.peek('"')) { if (!r.string(&c->type)) return false; }
    else if (!r.skip()) return false;
  } while (r.eat(','));
  return r.eat('}') ? true : (r.ok = false);
}

}  // namespace

bool parseReply(const std::string& body, Reply* out) {
  Reader r;
  r.p = body.data();
  r.end = body.data() + body.size();
  r.ok = true;
  out->accepted = 0;
  out->commands.clear();
  bool haveAccepted = false;
  if (!r.eat('{')) return false;
  if (!r.eat('}')) {
    do {
      std::string key;
      if (!r.string(&key) || !r.eat(':')) return false;
      if (key == "accepted") {
        double v;
        if (!r.number(&v) || v < 0 || v > 4294967295.0 || v != (double)(uint32_t)v) return false;
        out->accepted = (uint32_t)v;
        haveAccepted = true;
      } else if (key == "commands") {
        if (!r.eat('[')) return false;
        if (!r.eat(']')) {
          do {
            Command c;
            if (!readCommand(r, &c)) return false;
            if (c.id.empty() || c.type.empty()) return false;
            out->commands.push_back(c);
          } while (r.eat(','));
          if (!r.eat(']')) return false;
        }
      } else if (!r.skip()) {
        return false;
      }
    } while (r.eat(','));
    if (!r.eat('}')) return false;
  }
  r.ws();
  return r.ok && haveAccepted && r.p == r.end;
}

}  // namespace wl
