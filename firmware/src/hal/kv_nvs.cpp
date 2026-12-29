#include "kv_nvs.h"

#include <Preferences.h>

static const char* kNamespace = "walker";

bool NvsKeyValue::load(const char* key, void* data, size_t size) {
  Preferences p;
  if (!p.begin(kNamespace, true)) return false;
  bool ok = p.getBytesLength(key) == size && p.getBytes(key, data, size) == size;
  p.end();
  return ok;
}

bool NvsKeyValue::save(const char* key, const void* data, size_t size) {
  Preferences p;
  if (!p.begin(kNamespace, false)) return false;
  bool ok = p.putBytes(key, data, size) == size;
  p.end();
  return ok;
}
