// Stored sample blocks as files on LittleFS: /q/<id>.blk
#pragma once

#include <walker_logic.h>

class LittleFsBlocks : public wl::BlockStore {
 public:
  bool begin();   // mounts; formats the data partition the first time
  bool put(uint32_t id, const uint8_t* data, size_t size) override;
  bool get(uint32_t id, std::vector<uint8_t>* out) override;
  bool remove(uint32_t id) override;
  void list(std::vector<uint32_t>* ids) override;
};
