// A laptop build of the firmware logic for the contract test (supabase/tests/09_firmware_contract.test.mjs).
// It runs the real controller (wl::App) on fake pins and prints the upload bodies it produces, so a
// node test can post them to the real ingest function.
//
//   program walk <utc seconds at boot> <walking seconds> <wheel sensors: 1 or 2>
//       Boots, walks at 10 counts a second with 30 and 25 lb on the back legs, stops and goes to
//       sleep. Prints one line per upload:   UPLOAD <json>
//       and at the end:                      SUMMARY <left counts> <right counts> <samples>
//
//   program command <utc seconds at boot>      (the server's reply on standard input)
//       Parses the reply with the firmware's own parser, boots, receives those commands at the first
//       connection, runs them and reports. Prints the uploads the same way.
//
// Built by `pio run -e native` to .pio/build/native/program. Nothing here runs on the ESP32.

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <iostream>
#include <iterator>
#include <string>

#include <config.h>
#include <walker_logic.h>

#include "../../test/test_logic/fakes.h"

static void printUploads(const FakeNet& net) {
  for (size_t i = 0; i < net.bodies.size(); i++) printf("UPLOAD %s\n", net.bodies[i].c_str());
}

int main(int argc, char** argv) {
  if (argc < 3) {
    fprintf(stderr, "usage: program walk <utc> <seconds> <wheel sensors> | program command <utc>\n");
    return 2;
  }
  std::string mode = argv[1];
  wl::Config cfg = makeConfig();
  FakeHal hal;
  FakeNet net(hal);
  FakeBlocks blocks;
  FakeKv kv;
  FakeUplink uplink(hal, net);   // live uploads (the default interval): the bodies carry "now"
  wl::Calibration cal;
  cal.countsPerLb[0] = cal.countsPerLb[1] = 1000.0f;
  cal.calibrated[0] = cal.calibrated[1] = 1;
  kv.save("cal", &cal, sizeof(cal));
  net.utcBaseMs = (int64_t)strtoll(argv[2], 0, 10) * 1000;

  if (mode == "walk" && argc >= 5) {
    int seconds = atoi(argv[3]);
    cfg.wheelSensors = (uint8_t)atoi(argv[4]);
    if (seconds < 1 || (cfg.wheelSensors != 1 && cfg.wheelSensors != 2)) return 2;
    wl::App app(cfg, hal, net, blocks, kv, &uplink);
    app.begin();
    hal.lb[0] = 30; hal.lb[1] = 25; hal.rate[0] = 10; hal.rate[1] = cfg.wheelSensors == 2 ? 10 : 0;
    uint64_t end = hal.now + (uint64_t)seconds * 1000u;
    while (hal.now < end) app.step();
    hal.lb[0] = hal.lb[1] = 0; hal.rate[0] = hal.rate[1] = 0;
    while (!app.asleep()) app.step();
    printUploads(net);
    printf("SUMMARY %u %u %u\n", (unsigned)hal.delivered[0], (unsigned)hal.delivered[1], (unsigned)net.samples.size());
    return app.storedBlocks() == 0 ? 0 : 1;
  }

  if (mode == "command") {
    std::string text((std::istreambuf_iterator<char>(std::cin)), std::istreambuf_iterator<char>());
    wl::Reply reply;
    if (!wl::parseReply(text, &reply)) {
      fprintf(stderr, "the firmware's parser refused the reply\n");
      return 1;
    }
    printf("PARSED %u %u\n", (unsigned)reply.accepted, (unsigned)reply.commands.size());
    net.commands = reply.commands;          // the stand-in server hands them out at the first connection
    wl::App app(cfg, hal, net, blocks, kv, &uplink);
    app.begin();
    printUploads(net);
    return net.commands.empty() ? 0 : 1;    // every command got a result
  }

  fprintf(stderr, "unknown mode\n");
  return 2;
}
