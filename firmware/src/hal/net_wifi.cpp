#include "net_wifi.h"

#include <Arduino.h>
#include <HTTPClient.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <config.h>
#include <esp_timer.h>
#include <sys/time.h>

#include "roots.h"

namespace {
// One TLS connection is kept for all the uploads of one connection to Wi-Fi.
WiFiClientSecure* tls = 0;
const time_t kPlausibleTime = 1700000000;   // any real clock reads later than this (November 2023)
}

WifiNet::WifiNet(const char* ssid, const char* password, const char* url, const char* token)
    : ssid_(ssid), password_(password), url_(url), token_(token) {}

bool WifiNet::connect() {
  // Live mode leaves Wi-Fi joined when it hands over for the upload before sleep: use it as it is.
  if (WiFi.status() != WL_CONNECTED) {
    WiFi.persistent(false);
    WiFi.mode(WIFI_STA);
    WiFi.begin(ssid_, password_);
  }
  uint32_t start = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - start < WIFI_CONNECT_TIMEOUT_MS) delay(100);
  if (WiFi.status() != WL_CONNECTED) return false;
  tls = new WiFiClientSecure();
  tls->setCACert(TRUSTED_ROOTS_PEM);   // verification is on; setInsecure() is never called
  return true;
}

// Asks the time servers again at every connection. The certificate check needs a correct date,
// so this runs before any upload.
bool WifiNet::utcNow(int64_t* utcMs) { return wifiFetchUtc(utcMs); }

bool wifiFetchUtc(int64_t* utcMs) {
  // Remember the clock we have, then clear it so that a fresh answer can be told from the old value.
  struct timeval old;
  gettimeofday(&old, 0);
  int64_t t0 = esp_timer_get_time();
  struct timeval zero = {0, 0};
  settimeofday(&zero, 0);
  configTime(0, 0, NTP_SERVER_1, NTP_SERVER_2);   // UTC; restarts the time client, which asks at once

  uint32_t start = millis();
  struct timeval now;
  gettimeofday(&now, 0);
  while (now.tv_sec < kPlausibleTime && millis() - start < NTP_TIMEOUT_MS) {
    delay(50);
    gettimeofday(&now, 0);
  }
  if (now.tv_sec >= kPlausibleTime) {
    *utcMs = (int64_t)now.tv_sec * 1000 + now.tv_usec / 1000;
    return true;
  }
  // No answer. Put the old clock back, moved on by the time spent waiting, if there was one.
  if (old.tv_sec >= kPlausibleTime) {
    int64_t us = (int64_t)old.tv_sec * 1000000LL + old.tv_usec + (esp_timer_get_time() - t0);
    struct timeval back = {(time_t)(us / 1000000LL), (suseconds_t)(us % 1000000LL)};
    settimeofday(&back, 0);
  }
  return false;
}

int WifiNet::post(const std::string& body, std::string* reply) {
  if (!tls || WiFi.status() != WL_CONNECTED) return -1;
  HTTPClient http;
  http.setReuse(true);
  http.setConnectTimeout(HTTP_TIMEOUT_MS);
  http.setTimeout(HTTP_TIMEOUT_MS);
  String url = String(url_) + INGEST_PATH;
  if (!http.begin(*tls, url)) return -1;
  http.addHeader("content-type", "application/json");
  http.addHeader("x-walker-token", token_);
  int status = http.POST((uint8_t*)body.data(), body.size());
  if (status > 0) *reply = http.getString().c_str();
  http.end();
  return status;   // HTTPClient gives a negative number when nothing came back
}

void WifiNet::disconnect() {
  if (tls) {
    tls->stop();
    delete tls;
    tls = 0;
  }
  WiFi.disconnect(true);
  WiFi.mode(WIFI_OFF);
}
