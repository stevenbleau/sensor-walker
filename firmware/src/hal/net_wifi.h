// Wi-Fi, time and the HTTPS upload. The server's certificate is always verified against the roots
// in roots.h; there is no option to turn that off.
#pragma once

#include <walker_logic.h>

// Asks the time servers and waits up to NTP_TIMEOUT_MS. Wi-Fi must be joined. Also used by the live
// upload task (uplink_task.cpp); the two never run at the same time.
bool wifiFetchUtc(int64_t* utcMs);

class WifiNet : public wl::Net {
 public:
  // url must start with https://
  WifiNet(const char* ssid, const char* password, const char* url, const char* token);
  bool connect() override;
  bool utcNow(int64_t* utcMs) override;
  int post(const std::string& body, std::string* reply) override;
  void disconnect() override;

 private:
  const char* ssid_;
  const char* password_;
  const char* url_;
  const char* token_;
};
