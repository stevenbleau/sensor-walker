// production mode: the full behavior of plan section 6. All of it is wl::App in lib/walker_logic;
// this file only connects it to the real pins, flash and Wi-Fi.

#include <Arduino.h>
#include <config.h>
#include <walker_logic.h>

#include "../hal/board.h"
#include "../hal/kv_nvs.h"
#include "../hal/net_wifi.h"
#include "../hal/storage_littlefs.h"

// Wi-Fi details and the walker token (plan section 9). secrets.h is ignored by git.
// Without it the build still compiles, with the placeholders, and refuses to run.
#if __has_include("secrets.h")
#include "secrets.h"
#define HAVE_SECRETS 1
#else
#include "secrets.example.h"
#define HAVE_SECRETS 0
#endif

static wl::Config cfg = makeConfig();
static BoardHal hal;
static NvsKeyValue kv;
static LittleFsBlocks blocks;
static WifiNet net(WIFI_SSID, WIFI_PASSWORD, SUPABASE_URL, WALKER_TOKEN);
static wl::App app(cfg, hal, net, blocks, kv);
static bool running = false;

static void stopWith(const char* why) {
  while (true) {
    Serial.println(why);
    delay(5000);
  }
}

void setup() {
  Serial.begin(SERIAL_BAUD);
  delay(300);
  Serial.println();
  Serial.printf("Sensor walker %s, production mode. %d wheel sensor(s).\n", FIRMWARE_VERSION, WHEEL_SENSORS);

  if (!HAVE_SECRETS || strcmp(WALKER_TOKEN, "paste-the-token-printed-by-walker-add") == 0 || strcmp(WIFI_SSID, "your-wifi-name") == 0) {
    stopWith("STOPPED: firmware/include/secrets.h is missing or still holds the example values. See docs/bench.md, \"Make the secrets file\".");
  }
  // The upload must be HTTPS, with the server's certificate verified.
  if (strncmp(SUPABASE_URL, "https://", 8) != 0) {
    stopWith("STOPPED: SUPABASE_URL in secrets.h must start with https://");
  }
  if (!blocks.begin()) stopWith("STOPPED: could not mount or format the data partition (LittleFS).");

  board::begin(cfg);
  app.begin();
  running = true;
  Serial.printf("Boot %lu done. Clock %s. Zero raw: left %ld, right %ld.\n", (unsigned long)app.bootId(),
                app.clock().isSet() ? "set" : "NOT set (no Wi-Fi or no time server yet)",
                (long)app.scale().zero.raw[0], (long)app.scale().zero.raw[1]);
}

void loop() {
  if (running) app.step();
}
