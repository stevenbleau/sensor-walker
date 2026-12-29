// powerbank_test mode (plan section 6 and milestone 5): the ESP32 alone, no sensors.
// It light-sleeps, wakes every 10 minutes, adds one to a wake counter in flash, and sleeps again,
// which is about the current the real walker draws while idle. If the power bank switches itself
// off at that low current, the counter stops. At the next boot on USB the last runs are printed.
//
// A new run starts at every boot. Opening the serial monitor reboots the board, so the long run
// you care about is usually "1 run ago" or "2 runs ago" in the list.

#include <Arduino.h>
#include <Preferences.h>
#include <config.h>
#include <esp_sleep.h>
#include <walker_logic.h>

static wl::RunHistory history;

static void save() {
  Preferences p;
  if (!p.begin("pbtest", false)) return;
  p.putBytes("runs", &history, sizeof(history));
  p.end();
}

static void printRun(const char* label, uint32_t wakes) {
  uint32_t minutes = wl::runMinutes(wakes, POWERBANK_WAKE_INTERVAL_S);
  Serial.printf("  %-12s %4lu wakes = at least %lu h %02lu min powered\n", label, (unsigned long)wakes,
                (unsigned long)(minutes / 60), (unsigned long)(minutes % 60));
}

void setup() {
  Serial.begin(SERIAL_BAUD);
  delay(300);
  memset(&history, 0, sizeof(history));
  Preferences p;
  if (p.begin("pbtest", true)) {
    if (p.getBytesLength("runs") == sizeof(history)) p.getBytes("runs", &history, sizeof(history));
    p.end();
  }
  Serial.println();
  Serial.printf("Sensor walker %s, powerbank_test mode. Wakes every %d minutes and counts the wakes.\n",
                FIRMWARE_VERSION, POWERBANK_WAKE_INTERVAL_S / 60);
  if (history.runNumber == 0 || history.magic == 0) {
    Serial.println("No earlier runs saved.");
  } else {
    Serial.println("Earlier runs (a run ends when power is lost or the board restarts):");
    char label[20];
    for (int i = 0; i < wl::RunHistory::kRuns - 1; i++) {
      if ((uint32_t)i >= history.runNumber) break;
      snprintf(label, sizeof(label), "%d run%s ago:", i + 1, i == 0 ? "" : "s");
      printRun(label, history.wakes[i]);
    }
  }
  wl::runHistoryStart(&history);
  save();
  Serial.printf("Starting run %lu now. Move the board to the power bank and leave it.\n", (unsigned long)history.runNumber);
  Serial.flush();
}

void loop() {
  esp_sleep_enable_timer_wakeup((uint64_t)POWERBANK_WAKE_INTERVAL_S * 1000000ULL);
  esp_light_sleep_start();
  wl::runHistoryWake(&history);
  save();
  Serial.printf("wake %lu of run %lu\n", (unsigned long)history.wakes[0], (unsigned long)history.runNumber);
  Serial.flush();
}
