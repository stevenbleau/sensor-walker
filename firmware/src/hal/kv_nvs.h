// Small saved values (zero, calibration, boot counter, commands already run) in the ESP32's NVS flash.
#pragma once

#include <walker_logic.h>

class NvsKeyValue : public wl::KeyValue {
 public:
  bool load(const char* key, void* data, size_t size) override;
  bool save(const char* key, const void* data, size_t size) override;
};
