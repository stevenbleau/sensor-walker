#include "storage_littlefs.h"

#include <LITTLEFS.h>

static void pathFor(uint32_t id, char* out, size_t size) { snprintf(out, size, "/q/%08lu.blk", (unsigned long)id); }

bool LittleFsBlocks::begin() {
  if (!LITTLEFS.begin(true)) return false;   // true: format if it cannot be mounted (first boot)
  if (!LITTLEFS.exists("/q")) LITTLEFS.mkdir("/q");
  return true;
}

bool LittleFsBlocks::put(uint32_t id, const uint8_t* data, size_t size) {
  char path[24];
  pathFor(id, path, sizeof(path));
  File f = LITTLEFS.open(path, "w");
  if (!f) return false;
  size_t written = f.write(data, size);
  f.close();
  if (written != size) {
    LITTLEFS.remove(path);   // no room: leave no half file behind
    return false;
  }
  return true;
}

bool LittleFsBlocks::get(uint32_t id, std::vector<uint8_t>* out) {
  char path[24];
  pathFor(id, path, sizeof(path));
  File f = LITTLEFS.open(path, "r");
  if (!f) return false;
  out->resize(f.size());
  size_t n = out->empty() ? 0 : f.read(out->data(), out->size());
  f.close();
  return n == out->size();
}

bool LittleFsBlocks::remove(uint32_t id) {
  char path[24];
  pathFor(id, path, sizeof(path));
  return LITTLEFS.remove(path);
}

void LittleFsBlocks::list(std::vector<uint32_t>* ids) {
  ids->clear();
  File dir = LITTLEFS.open("/q");
  if (!dir || !dir.isDirectory()) return;
  for (File f = dir.openNextFile(); f; f = dir.openNextFile()) {
    // The name may or may not include the folder, depending on the library version.
    const char* name = f.name();
    const char* slash = strrchr(name, '/');
    const char* base = slash ? slash + 1 : name;
    char* end = 0;
    unsigned long id = strtoul(base, &end, 10);
    if (end && end != base && strcmp(end, ".blk") == 0) ids->push_back((uint32_t)id);
    f.close();
  }
  dir.close();
}
