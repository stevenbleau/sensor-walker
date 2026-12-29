// What is waiting to be sent: samples (in flash, in blocks), events and command results (in memory),
// and the list of commands already run (in flash). Plan section 6, normal operation.
#pragma once

#include <stddef.h>
#include <stdint.h>
#include <string>
#include <vector>

#include "wl_config.h"
#include "wl_core.h"

namespace wl {

// One second. Pounds are kept in tenths, which is what is sent.
struct Sample {
  uint32_t t;    // UTC seconds, or seconds since boot in a block that is not converted yet
  int16_t l10;   // left back leg, tenths of a pound, signed
  int16_t r10;
  uint8_t lc;    // left wheel counts in this second
  uint8_t rc;
};

int16_t toTenths(float pounds);     // rounds, and limits to what 16 bits hold
uint8_t toCount8(uint32_t counts);  // limits to 255

// ---- Flash, as the logic sees it. The device implements this on LittleFS, the tests in memory. ----
class BlockStore {
 public:
  virtual ~BlockStore() {}
  virtual bool put(uint32_t id, const uint8_t* data, size_t size) = 0;   // false: no room, or the write failed
  virtual bool get(uint32_t id, std::vector<uint8_t>* out) = 0;
  virtual bool remove(uint32_t id) = 0;
  virtual void list(std::vector<uint32_t>* ids) = 0;                    // any order
};

class KeyValue {
 public:
  virtual ~KeyValue() {}
  virtual bool load(const char* key, void* data, size_t size) = 0;       // false when missing or a different size
  virtual bool save(const char* key, const void* data, size_t size) = 0;
};

// A block as stored: 16-byte header, then 10 bytes per sample, all little-endian.
struct BlockHeader {
  uint32_t bootId;   // which boot recorded it (matters only while the times are seconds since boot)
  bool utc;          // false: times are seconds since boot
  uint16_t count;
};
enum { kBlockHeaderBytes = 16, kSampleBytes = 10 };

void encodeBlock(const BlockHeader& h, const Sample* samples, std::vector<uint8_t>* out);
// False when the bytes are not a whole, undamaged block.
bool decodeBlock(const std::vector<uint8_t>& in, BlockHeader* h, std::vector<Sample>* samples);
uint32_t crc32(const uint8_t* data, size_t size);

// Samples waiting for the server. The newest (up to one block) are in memory; seal() writes them to
// flash. A block is removed only by confirmOldest(), which the caller runs after the server said it
// has the samples. When flash is full the OLDEST block is dropped and the loss is counted.
class SampleQueue {
 public:
  SampleQueue(const Config& cfg, BlockStore& store);

  void begin(uint32_t bootId);                 // finds the blocks left in flash by earlier runs

  void add(const Sample& s, bool utc);
  size_t pending() const { return ram_.size(); }   // samples in memory, not sealed yet
  bool pendingFull() const { return ram_.size() >= cfg_.samplesPerBlock; }
  void seal();                                 // memory -> one block in flash

  // Live uploads send the samples in memory without writing them to flash first.
  // copyPending() gives them when they can be sent (UTC times); confirmPending(n) removes the first
  // n once the server has them. seals() changes whenever memory was written to flash, so a caller
  // that copied before a seal knows its copy is no longer the front of the memory.
  bool copyPending(std::vector<Sample>* out) const;
  void confirmPending(size_t n);
  void rejectPending(size_t n);                // the server will never take them: remove and count them
  uint32_t seals() const { return seals_; }

  size_t blockCount() const { return ids_.size(); }
  // The oldest block that has UTC times. False when there is none.
  bool loadOldest(uint32_t* id, std::vector<Sample>* samples);
  void confirmOldest(uint32_t id);             // the server has it: delete it
  void rejectOldest(uint32_t id);              // the server will never take it: delete it and count it

  // The clock was set for the first time. Blocks (and samples in memory) recorded by this boot in
  // seconds since boot become UTC. Blocks from an earlier boot that never got a clock cannot be
  // placed in time, so they are dropped and counted.
  void onClockSet(const Clock& clock);

  // Samples lost since the last call, and why the most recent ones were ("full", "no_clock",
  // "rejected", "damaged"). Reported as a fault event.
  uint32_t takeDropped(const char** reason);
  uint32_t droppedTotal() const { return droppedTotal_; }

 private:
  void dropBlock(size_t index, const char* reason);
  void countDropped(uint32_t n, const char* reason);
  bool writeBlock(uint32_t id, const BlockHeader& h, const std::vector<Sample>& samples);

  const Config& cfg_;
  BlockStore& store_;
  uint32_t bootId_;
  std::vector<uint32_t> ids_;   // ascending: oldest first
  uint32_t nextId_;
  std::vector<Sample> ram_;
  bool ramUtc_;
  uint32_t seals_;
  uint32_t dropped_, droppedTotal_;
  const char* dropReason_;
};

// ---- Events ----
struct Event {
  Stamp at;
  std::string type;   // lower_snake_case
  std::string data;   // a JSON object as text, e.g. {"source":"wheel"}
};

class EventQueue {
 public:
  explicit EventQueue(size_t capacity) : capacity_(capacity), lost_(0) {}
  // The server keeps one event per time and type, so a second event of the same type in the same
  // second is moved on a second rather than lost.
  void add(Stamp at, const char* type, const std::string& data);
  size_t size() const { return events_.size(); }
  const Event& at(size_t i) const { return events_[i]; }
  void removeFirst(size_t n);
  void onClockSet(const Clock& clock);   // seconds since boot -> UTC, once
  uint32_t lost() const { return lost_; }  // events pushed out because the queue was full

 private:
  size_t capacity_;
  std::vector<Event> events_;
  uint32_t lost_;
};

// ---- Commands ----
struct CommandResult {
  std::string id;
  bool done;            // false: failed
  std::string result;   // a JSON object as text
};

// Remembers the commands already run, in flash, so that a command the server hands out again
// (it does until it gets the result) is reported again and not run again, also after a restart.
class CommandLog {
 public:
  enum { kSlots = 8, kIdChars = 36, kResultChars = 110 };
  explicit CommandLog(KeyValue& kv);
  void begin();
  bool find(const std::string& id, CommandResult* out) const;
  void record(const CommandResult& r);

 private:
  struct Slot { char id[kIdChars + 1]; uint8_t used; uint8_t done; char result[kResultChars + 1]; };
  struct Saved { uint32_t magic; uint32_t next; Slot slots[kSlots]; };
  KeyValue& kv_;
  Saved saved_;
};

}  // namespace wl
