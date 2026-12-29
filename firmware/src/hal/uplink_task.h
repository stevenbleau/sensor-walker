// Live uploads in the background (Steven, 2026-12-29: one upload a second while awake).
//
// The sampling loop must read both load cells ten times a second, every second. An HTTPS upload
// takes far longer than that, so in live mode it does not run in the loop. This class owns a second
// FreeRTOS task, pinned to the other core, that keeps Wi-Fi joined and ONE TLS connection open and
// sends whatever body the loop hands it. The loop only ever copies a string in or out under a
// mutex, which takes microseconds.
//
// Like everything in this folder it compiles and has never run on a board (docs/firmware.md).
#pragma once

#include <Arduino.h>
#include <string>
#include <walker_logic.h>

class LiveUplink : public wl::Uplink {
 public:
  // url must start with https://. The server's certificate is verified against roots.h, always.
  LiveUplink(const char* ssid, const char* password, const char* url, const char* token);

  bool begin();   // once, from setup(): makes the task. It idles until start()

  void start() override;
  void stop() override;
  bool online() override;
  bool takeTime(int64_t* utcMs, uint64_t* uptimeMs) override;
  bool send(const std::string& body) override;
  bool takeResult(int* status, std::string* reply) override;

 private:
  static void taskEntry(void* self);
  void run();
  void closeConnection();
  int postNow(const std::string& body, std::string* reply);

  const char* ssid_;
  const char* password_;
  const char* url_;
  const char* token_;

  SemaphoreHandle_t lock_;
  TaskHandle_t task_;

  // Shared with the loop, always under lock_.
  bool wanted_;          // the loop wants live uploads
  bool idle_;            // the task has seen wanted_ == false and closed its connection
  bool online_;
  bool havePending_;
  std::string pending_;
  bool haveResult_;
  int resultStatus_;
  std::string resultReply_;
  bool haveTime_;
  int64_t timeUtcMs_;
  uint64_t timeAtMs_;
};
