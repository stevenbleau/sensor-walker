#include "uplink_task.h"

#include <HTTPClient.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <config.h>

#include "board.h"
#include "net_wifi.h"
#include "roots.h"

namespace {

// Used only by the upload task.
WiFiClientSecure* tls = 0;
HTTPClient* http = 0;

struct Locked {
  explicit Locked(SemaphoreHandle_t m) : m_(m) { xSemaphoreTake(m_, portMAX_DELAY); }
  ~Locked() { xSemaphoreGive(m_); }
  SemaphoreHandle_t m_;
};

}  // namespace

LiveUplink::LiveUplink(const char* ssid, const char* password, const char* url, const char* token)
    : ssid_(ssid), password_(password), url_(url), token_(token), lock_(0), task_(0),
      wanted_(false), idle_(true), online_(false), havePending_(false), haveResult_(false), resultStatus_(0),
      haveTime_(false), timeUtcMs_(0), timeAtMs_(0) {}

bool LiveUplink::begin() {
  lock_ = xSemaphoreCreateMutex();
  if (!lock_) return false;
  // Core 0 is where the Wi-Fi stack runs; the Arduino loop (sampling) is on core 1.
  return xTaskCreatePinnedToCore(taskEntry, "uplink", LIVE_TASK_STACK_BYTES, this, 1, &task_, LIVE_TASK_CORE) == pdPASS;
}

void LiveUplink::taskEntry(void* self) { ((LiveUplink*)self)->run(); }

void LiveUplink::start() {
  Locked l(lock_);
  wanted_ = true;
  idle_ = false;
  havePending_ = false;
  haveResult_ = false;
}

// Called before the blocking upload that precedes sleep. Waits until the task has let go of the
// connection, at most one upload's timeout. Wi-Fi itself stays as it is: WifiNet switches it off.
void LiveUplink::stop() {
  {
    Locked l(lock_);
    wanted_ = false;
  }
  uint32_t start = millis();
  while (millis() - start < (uint32_t)LIVE_HTTP_TIMEOUT_MS + 3000u) {
    {
      Locked l(lock_);
      if (idle_) break;
    }
    delay(10);
  }
  Locked l(lock_);
  havePending_ = false;
  haveResult_ = false;
  online_ = false;
}

bool LiveUplink::online() {
  Locked l(lock_);
  return wanted_ && online_;
}

bool LiveUplink::takeTime(int64_t* utcMs, uint64_t* uptimeMs) {
  Locked l(lock_);
  if (!haveTime_) return false;
  haveTime_ = false;
  *utcMs = timeUtcMs_;
  *uptimeMs = timeAtMs_;
  return true;
}

bool LiveUplink::send(const std::string& body) {
  Locked l(lock_);
  if (!wanted_ || !online_ || havePending_ || haveResult_) return false;
  pending_ = body;
  havePending_ = true;
  return true;
}

bool LiveUplink::takeResult(int* status, std::string* reply) {
  Locked l(lock_);
  if (!haveResult_) return false;
  haveResult_ = false;
  *status = resultStatus_;
  *reply = resultReply_;
  return true;
}

void LiveUplink::closeConnection() {
  if (http) { http->end(); delete http; http = 0; }
  if (tls) { tls->stop(); delete tls; tls = 0; }
}

// One upload on the kept connection. The first one (and the first after any error) makes the TLS
// handshake; the following ones reuse the connection when the server allows keep-alive.
int LiveUplink::postNow(const std::string& body, std::string* reply) {
  if (!tls) {
    tls = new WiFiClientSecure();
    tls->setCACert(TRUSTED_ROOTS_PEM);   // verification is on; setInsecure() is never called
    tls->setHandshakeTimeout(LIVE_HTTP_TIMEOUT_MS / 1000);
  }
  if (!http) {
    http = new HTTPClient();
    http->setReuse(true);
    http->setConnectTimeout(LIVE_HTTP_TIMEOUT_MS);
    http->setTimeout(LIVE_HTTP_TIMEOUT_MS);
  }
  String url = String(url_) + INGEST_PATH;
  if (!http->begin(*tls, url)) { closeConnection(); return -1; }
  http->addHeader("content-type", "application/json");
  http->addHeader("x-walker-token", token_);
  int status = http->POST((uint8_t*)body.data(), body.size());
  if (status > 0) *reply = http->getString().c_str();
  http->end();                           // keeps the connection open when it can be reused
  if (status <= 0) closeConnection();    // start clean next time
  return status;
}

void LiveUplink::run() {
  uint32_t lastJoinMs = 0;
  bool joining = false;
  bool timeKnown = false;
  uint32_t lastTimeMs = 0;

  for (;;) {
    bool wanted;
    {
      Locked l(lock_);
      wanted = wanted_;
    }
    if (!wanted) {
      closeConnection();
      joining = false;
      {
        Locked l(lock_);
        online_ = false;
        idle_ = true;
      }
      vTaskDelay(pdMS_TO_TICKS(20));
      continue;
    }

    if (WiFi.status() != WL_CONNECTED) {
      // Not joined (yet, or any more). Ask again every WIFI_CONNECT_TIMEOUT_MS; never wait here
      // longer than a tick, so a stop() is always seen quickly.
      closeConnection();
      {
        Locked l(lock_);
        online_ = false;
      }
      if (!joining || millis() - lastJoinMs > (uint32_t)WIFI_CONNECT_TIMEOUT_MS) {
        WiFi.persistent(false);
        WiFi.mode(WIFI_STA);
        WiFi.begin(ssid_, password_);
        joining = true;
        lastJoinMs = millis();
        timeKnown = false;   // ask the time servers again after every join
      }
      vTaskDelay(pdMS_TO_TICKS(100));
      continue;
    }
    joining = false;

    // The certificate check needs a correct date, so the time comes before any upload.
    if (!timeKnown || millis() - lastTimeMs > (uint32_t)LIVE_NTP_RESYNC_S * 1000u) {
      int64_t utcMs = 0;
      bool got = wifiFetchUtc(&utcMs);
      lastTimeMs = millis();
      if (got) {
        timeKnown = true;
        Locked l(lock_);
        haveTime_ = true;
        timeUtcMs_ = utcMs;
        timeAtMs_ = board::nowMs();
      } else if (!timeKnown) {
        vTaskDelay(pdMS_TO_TICKS(1000));
        continue;
      }
    }

    std::string body;
    bool have = false;
    {
      Locked l(lock_);
      online_ = true;
      if (havePending_) { body.swap(pending_); have = true; }
    }
    if (!have) {
      vTaskDelay(pdMS_TO_TICKS(10));
      continue;
    }

    std::string reply;
    int status = postNow(body, &reply);
    {
      Locked l(lock_);
      havePending_ = false;
      if (wanted_) {
        haveResult_ = true;
        resultStatus_ = status;
        resultReply_.swap(reply);
      }
    }
  }
}
