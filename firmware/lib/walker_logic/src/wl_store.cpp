#include "wl_store.h"

#include <math.h>
#include <string.h>
#include <algorithm>

namespace wl {

int16_t toTenths(float pounds) {
  float t = roundf(pounds * 10.0f);
  if (!(t == t)) return 0;  // not a number
  if (t > 32767.0f) return 32767;
  if (t < -32768.0f) return -32768;
  return (int16_t)t;
}

uint8_t toCount8(uint32_t counts) { return counts > 255u ? 255u : (uint8_t)counts; }

uint32_t crc32(const uint8_t* data, size_t size) {
  uint32_t crc = 0xFFFFFFFFu;
  for (size_t i = 0; i < size; i++) {
    crc ^= data[i];
    for (int b = 0; b < 8; b++) crc = (crc >> 1) ^ (0xEDB88320u & (0u - (crc & 1u)));
  }
  return ~crc;
}

static void put16(std::vector<uint8_t>* out, uint16_t v) { out->push_back(v & 0xFF); out->push_back(v >> 8); }
static void put32(std::vector<uint8_t>* out, uint32_t v) { put16(out, v & 0xFFFF); put16(out, v >> 16); }
static uint16_t get16(const uint8_t* p) { return (uint16_t)(p[0] | (p[1] << 8)); }
static uint32_t get32(const uint8_t* p) { return (uint32_t)get16(p) | ((uint32_t)get16(p + 2) << 16); }

static const uint32_t kMagic = 0x314B4C57u;  // "WLK1"

void encodeBlock(const BlockHeader& h, const Sample* samples, std::vector<uint8_t>* out) {
  std::vector<uint8_t> body;
  body.reserve((size_t)h.count * kSampleBytes);
  for (uint16_t i = 0; i < h.count; i++) {
    const Sample& s = samples[i];
    put32(&body, s.t);
    put16(&body, (uint16_t)s.l10);
    put16(&body, (uint16_t)s.r10);
    body.push_back(s.lc);
    body.push_back(s.rc);
  }
  out->clear();
  out->reserve(kBlockHeaderBytes + body.size());
  put32(out, kMagic);
  put32(out, h.bootId);
  out->push_back(h.utc ? 1 : 0);
  out->push_back(0);
  put16(out, h.count);
  // The checksum covers the boot ID, the flags, the count and the samples.
  std::vector<uint8_t> covered(out->begin() + 4, out->end());
  covered.insert(covered.end(), body.begin(), body.end());
  put32(out, crc32(covered.data(), covered.size()));
  out->insert(out->end(), body.begin(), body.end());
}

bool decodeBlock(const std::vector<uint8_t>& in, BlockHeader* h, std::vector<Sample>* samples) {
  if (in.size() < (size_t)kBlockHeaderBytes || get32(in.data()) != kMagic) return false;
  h->bootId = get32(in.data() + 4);
  h->utc = in[8] != 0;
  h->count = get16(in.data() + 10);
  if (in.size() != (size_t)kBlockHeaderBytes + (size_t)h->count * kSampleBytes) return false;
  std::vector<uint8_t> covered(in.begin() + 4, in.begin() + 12);
  covered.insert(covered.end(), in.begin() + kBlockHeaderBytes, in.end());
  if (crc32(covered.data(), covered.size()) != get32(in.data() + 12)) return false;
  if (samples) {
    samples->clear();
    samples->reserve(h->count);
    const uint8_t* p = in.data() + kBlockHeaderBytes;
    for (uint16_t i = 0; i < h->count; i++, p += kSampleBytes) {
      Sample s;
      s.t = get32(p);
      s.l10 = (int16_t)get16(p + 4);
      s.r10 = (int16_t)get16(p + 6);
      s.lc = p[8];
      s.rc = p[9];
      samples->push_back(s);
    }
  }
  return true;
}

// ---------------------------------------------------------------- samples

SampleQueue::SampleQueue(const Config& cfg, BlockStore& store)
    : cfg_(cfg), store_(store), bootId_(0), nextId_(1), ramUtc_(false), seals_(0), dropped_(0), droppedTotal_(0), dropReason_("") {}

void SampleQueue::begin(uint32_t bootId) {
  bootId_ = bootId;
  ids_.clear();
  store_.list(&ids_);
  std::sort(ids_.begin(), ids_.end());
  nextId_ = ids_.empty() ? 1 : ids_.back() + 1;
  ram_.clear();
}

void SampleQueue::countDropped(uint32_t n, const char* reason) {
  dropped_ += n;
  droppedTotal_ += n;
  dropReason_ = reason;
}

uint32_t SampleQueue::takeDropped(const char** reason) {
  uint32_t n = dropped_;
  if (reason) *reason = dropReason_;
  dropped_ = 0;
  return n;
}

void SampleQueue::dropBlock(size_t index, const char* reason) {
  uint32_t id = ids_[index];
  std::vector<uint8_t> bytes;
  BlockHeader h;
  // A block that cannot be read still held about a block's worth of samples.
  uint32_t n = cfg_.samplesPerBlock;
  if (store_.get(id, &bytes) && decodeBlock(bytes, &h, 0)) n = h.count;
  store_.remove(id);
  ids_.erase(ids_.begin() + index);
  countDropped(n, reason);
}

bool SampleQueue::writeBlock(uint32_t id, const BlockHeader& h, const std::vector<Sample>& samples) {
  std::vector<uint8_t> bytes;
  encodeBlock(h, samples.data(), &bytes);
  return store_.put(id, bytes.data(), bytes.size());
}

void SampleQueue::add(const Sample& s, bool utc) {
  if (ram_.empty()) ramUtc_ = utc;
  // A block holds one kind of time. This only differs if the clock was set between two samples
  // without onClockSet(), which the app never does; seal first to stay correct anyway.
  if (utc != ramUtc_ || pendingFull()) { seal(); ramUtc_ = utc; }
  ram_.push_back(s);
}

void SampleQueue::seal() {
  if (ram_.empty()) return;
  BlockHeader h;
  h.bootId = bootId_;
  h.utc = ramUtc_;
  h.count = (uint16_t)ram_.size();
  // Full means: the block limit is reached, or the write fails. Then the oldest block goes.
  while (ids_.size() >= cfg_.maxStoredBlocks && !ids_.empty()) dropBlock(0, "full");
  uint32_t id = nextId_++;
  bool stored = writeBlock(id, h, ram_);
  while (!stored && !ids_.empty()) {
    dropBlock(0, "full");
    stored = writeBlock(id, h, ram_);
  }
  if (stored) ids_.push_back(id);
  else countDropped(h.count, "full");  // nothing left to make room with
  ram_.clear();
  seals_++;
}

bool SampleQueue::copyPending(std::vector<Sample>* out) const {
  out->clear();
  if (ram_.empty() || !ramUtc_) return false;   // nothing, or still in seconds since boot
  *out = ram_;
  return true;
}

void SampleQueue::rejectPending(size_t n) {
  if (n > ram_.size()) n = ram_.size();
  confirmPending(n);
  countDropped((uint32_t)n, "rejected");
}

void SampleQueue::confirmPending(size_t n) {
  if (n > ram_.size()) n = ram_.size();
  ram_.erase(ram_.begin(), ram_.begin() + n);
}

bool SampleQueue::loadOldest(uint32_t* id, std::vector<Sample>* samples) {
  size_t i = 0;
  while (i < ids_.size()) {
    std::vector<uint8_t> bytes;
    BlockHeader h;
    if (!store_.get(ids_[i], &bytes) || !decodeBlock(bytes, &h, samples)) {
      dropBlock(i, "damaged");
      continue;
    }
    if (h.utc) { *id = ids_[i]; return true; }
    i++;  // still in seconds since boot: waits for the clock
  }
  samples->clear();
  return false;
}

void SampleQueue::confirmOldest(uint32_t id) {
  std::vector<uint32_t>::iterator it = std::find(ids_.begin(), ids_.end(), id);
  if (it == ids_.end()) return;
  store_.remove(id);
  ids_.erase(it);
}

void SampleQueue::rejectOldest(uint32_t id) {
  std::vector<uint32_t>::iterator it = std::find(ids_.begin(), ids_.end(), id);
  if (it != ids_.end()) dropBlock((size_t)(it - ids_.begin()), "rejected");
}

void SampleQueue::onClockSet(const Clock& clock) {
  size_t i = 0;
  while (i < ids_.size()) {
    std::vector<uint8_t> bytes;
    BlockHeader h;
    std::vector<Sample> samples;
    if (!store_.get(ids_[i], &bytes) || !decodeBlock(bytes, &h, &samples)) { dropBlock(i, "damaged"); continue; }
    if (h.utc) { i++; continue; }
    if (h.bootId != bootId_) { dropBlock(i, "no_clock"); continue; }
    for (size_t k = 0; k < samples.size(); k++) samples[k].t = clock.utcFromUptimeSeconds(samples[k].t);
    h.utc = true;
    // Written back before it is ever sent, so a resend carries the same times.
    if (!writeBlock(ids_[i], h, samples)) { dropBlock(i, "full"); continue; }
    i++;
  }
  if (!ram_.empty() && !ramUtc_) {
    for (size_t k = 0; k < ram_.size(); k++) ram_[k].t = clock.utcFromUptimeSeconds(ram_[k].t);
  }
  ramUtc_ = true;
}

// ---------------------------------------------------------------- events

void EventQueue::add(Stamp at, const char* type, const std::string& data) {
  bool moved = true;
  while (moved) {
    moved = false;
    for (size_t i = 0; i < events_.size(); i++) {
      if (events_[i].at.utc == at.utc && events_[i].at.t == at.t && events_[i].type == type) { at.t++; moved = true; break; }
    }
  }
  Event e;
  e.at = at;
  e.type = type;
  e.data = data.empty() ? "{}" : data;
  if (capacity_ > 0 && events_.size() >= capacity_) { events_.erase(events_.begin()); lost_++; }
  events_.push_back(e);
}

void EventQueue::removeFirst(size_t n) {
  if (n > events_.size()) n = events_.size();
  events_.erase(events_.begin(), events_.begin() + n);
}

void EventQueue::onClockSet(const Clock& clock) {
  for (size_t i = 0; i < events_.size(); i++) {
    if (events_[i].at.utc) continue;
    events_[i].at.t = clock.utcFromUptimeSeconds(events_[i].at.t);
    events_[i].at.utc = true;
  }
}

// ---------------------------------------------------------------- commands

static const uint32_t kCommandMagic = 0x31444D43u;  // "CMD1"

CommandLog::CommandLog(KeyValue& kv) : kv_(kv) { memset(&saved_, 0, sizeof(saved_)); saved_.magic = kCommandMagic; }

void CommandLog::begin() {
  Saved s;
  if (kv_.load("commands", &s, sizeof(s)) && s.magic == kCommandMagic && s.next < (uint32_t)kSlots) saved_ = s;
}

bool CommandLog::find(const std::string& id, CommandResult* out) const {
  for (int i = 0; i < kSlots; i++) {
    const Slot& s = saved_.slots[i];
    if (!s.used || id != s.id) continue;
    if (out) { out->id = s.id; out->done = s.done != 0; out->result = s.result; }
    return true;
  }
  return false;
}

void CommandLog::record(const CommandResult& r) {
  if (find(r.id, 0)) return;
  Slot& s = saved_.slots[saved_.next];
  memset(&s, 0, sizeof(s));
  strncpy(s.id, r.id.c_str(), kIdChars);
  s.used = 1;
  s.done = r.done ? 1 : 0;
  // A result too long to keep is replaced, never cut in the middle of the JSON.
  if (r.result.size() <= (size_t)kResultChars) strncpy(s.result, r.result.c_str(), kResultChars);
  else strncpy(s.result, "{}", kResultChars);
  saved_.next = (saved_.next + 1) % kSlots;
  kv_.save("commands", &saved_, sizeof(saved_));
}

}  // namespace wl
