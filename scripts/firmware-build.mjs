#!/usr/bin/env node
// Plan section 10, milestone 4: "All build modes compile."
// Compiles bench, calibrate, powerbank_test and production for the ESP32, three times: with two
// wheel sensors and the plan's 5-minute uploads, with two wheel sensors and live uploads, and with
// firmware/include/config.h as it is (one sensor, live uploads), so every setting is known to build.
// Compiling proves nothing about how the firmware behaves on a board.
//
// Usage: node scripts/firmware-build.mjs

import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const firmwareDir = join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "firmware");
const MODES = ["bench", "calibrate", "powerbank_test", "production"];

function build(label, extraEnv) {
  const args = ["run", "-d", firmwareDir, ...MODES.flatMap((m) => ["-e", m])];
  const r = spawnSync("pio", args, { encoding: "utf8", env: { ...process.env, ...extraEnv }, maxBuffer: 256 * 1024 * 1024 });
  if (r.error) {
    console.error(`Could not run PlatformIO (pio): ${r.error.message}. Install it first (docs/bench.md).`);
    process.exit(1);
  }
  const out = `${r.stdout}\n${r.stderr}`;
  const results = MODES.map((m) => ({ mode: m, ok: new RegExp(`^${m}\\s+SUCCESS`, "m").test(out) }));
  for (const x of results) console.log(`  ${x.ok ? "compiled" : "FAILED  "}  ${x.mode}  (${label})`);
  if (r.status !== 0 || results.some((x) => !x.ok)) {
    console.error(out.split("\n").filter((l) => /error|Error|FAILED/.test(l)).slice(0, 40).join("\n"));
    process.exit(1);
  }
}

console.log("Compiling every build mode for esp32dev:");
// The config.h build goes last, so the build folder is left holding what would be flashed.
build("WHEEL_SENSORS=2, UPLOAD_INTERVAL_S=300", { PLATFORMIO_BUILD_FLAGS: "-DWHEEL_SENSORS=2 -DUPLOAD_INTERVAL_S=300" });
build("WHEEL_SENSORS=2", { PLATFORMIO_BUILD_FLAGS: "-DWHEEL_SENSORS=2" });
build("config.h as it is", {});
console.log("All four modes compile with one and with two wheel sensors, with live and with 5-minute uploads.");
