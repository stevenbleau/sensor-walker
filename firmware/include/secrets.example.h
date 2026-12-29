// Copy this file to secrets.h (same folder) and fill in the four values.
// secrets.h is ignored by git. Never commit it, and never put real values in this example file.
//
// Where the values come from:
//   WIFI_SSID, WIFI_PASSWORD   your 2.4 GHz Wi-Fi (the ESP32 cannot use 5 GHz)
//   SUPABASE_URL               `npm run walker:add` prints it. It must start with https://
//   WALKER_TOKEN               `npm run walker:add` prints it once. Only its hash is stored in the database
//
// The Supabase secret (service role) key never goes in this file or anywhere in the firmware.
#pragma once

#define WIFI_SSID "your-wifi-name"
#define WIFI_PASSWORD "your-wifi-password"
#define SUPABASE_URL "https://your-project-ref.supabase.co"
#define WALKER_TOKEN "paste-the-token-printed-by-walker-add"
