#!/usr/bin/env node
// npm run sim:live
// A live fake device: one upload a second, in real time, with the current reading (`now`) in every
// one, like firmware 0.5.0. It loops: a stand-up (a spike of weight), a walk, a pause leaning on
// the walker, a second walk, a sit-down (a spike), hands off, sleep, wake. Runs until stopped (Ctrl+C), or for `-- --minutes N`.
//
// Default: the LOCAL stack, as the simulated walker the saved test login sees, so the Live page of
// `npm run web:dev` shows it. With `-- --url ... --token-file ...` it feeds any project's ingest
// as the walker that token belongs to (docs/hosted.md). It never takes a secret key.
//
// SIMULATED DATA. It describes no real person. On the local stack `npm run sim:delete` removes it.

import { readFileSync } from "node:fs";
import { definitions, device as deviceCfg, live as liveCfg } from "./config.mjs";
import { LiveDevice, livePhysical, loopLeadSeconds, loopPlan } from "./lib/live-device.mjs";
import { ingestPoster, LiveRunner } from "./lib/live-runner.mjs";
import { prepareTarget } from "./lib/live-setup.mjs";
import { parseArgs, resolveTarget, USAGE } from "./lib/live-target.mjs";

function fail(message) {
  console.error(`sim:live: ${message}`);
  process.exit(1);
}

let target;
try {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { console.log(USAGE); process.exit(0); }
  target = resolveTarget(args, process.env, (path) => readFileSync(path, "utf8"));
} catch (e) {
  fail(`${e.message}\n\n${USAGE}`);
}

let url, token, wheelSensors, label;
try {
  ({ url, token, wheelSensors, label } = await prepareTarget(target, "sim:live"));
} catch (e) {
  fail(e.message);
}

const startMs = Math.floor(Date.now() / 1000) * 1000;
// The run begins with the loop's stand-up spike: its first walking second comes after it.
const loopStartMs = startMs + loopLeadSeconds(liveCfg) * 1000;
const device = new LiveDevice({
  cfg: { ...deviceCfg, firmware: liveCfg.firmware, maxSamplesPerUpload: liveCfg.maxSamplesPerUpload },
  defs: definitions,
  physical: (t) => livePhysical(liveCfg, loopStartMs, t, wheelSensors),
});

console.log(`SIMULATED DATA. Live fake device, feeding ${label}.`);
console.log(`Uploads to ${url}`);
console.log(`One upload a second. The loop is ${Math.round(loopPlan(liveCfg).seconds / 60 * 10) / 10} minutes: stand up, walk, lean, walk, sit down, hands off, sleep, wake.`);
console.log(target.minutes ? `Stops after ${target.minutes} minute(s).` : "Runs until you press Ctrl+C.");
if (target.mode === "remote" && !target.local) {
  console.log("This is not the local stack: every upload counts against that project's limits (docs/hosted.md, \"What it costs to leave it running\").");
}

const runner = new LiveRunner({
  device,
  post: ingestPoster(url, token, liveCfg.uploadTimeoutMs),
  startMs,
  log: (t, text) => console.log(`${new Date(t).toISOString().slice(11, 19)}Z  ${text}`),
});
const endMs = target.minutes ? startMs + target.minutes * 60_000 : Infinity;

function finish(code) {
  clearInterval(timer);
  console.log(`Stopped. ${runner.summary()}`);
  if (target.mode === "local") console.log("Remove everything simulated with: npm run sim:delete");
  process.exit(code);
}

async function second() {
  const now = Math.floor(Date.now() / 1000) * 1000;
  if (now >= endMs) {
    // Time is up: no new second is recorded, so nothing is left unsent when the last upload is back.
    if (!runner.inFlight) finish(runner.refused ? 1 : 0);
    return;
  }
  await runner.second(now);
  if (runner.refused) finish(1);
}

const timer = setInterval(() => { void second(); }, 1000);
void second();
process.on("SIGINT", () => finish(0));
process.on("SIGTERM", () => finish(0));
