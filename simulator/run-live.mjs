#!/usr/bin/env node
// npm run sim:live
// A live fake device: one upload a second, in real time, with the current reading (`now`) in every
// one, like firmware 0.5.0. It loops: a walk, a pause leaning on the walker, a second walk, hands
// off, sleep, wake. Runs until stopped (Ctrl+C), or for `-- --minutes N`.
//
// Default: the LOCAL stack, as the simulated walker the saved test login sees, so the Live page of
// `npm run web:dev` shows it. With `-- --url ... --token-file ...` it feeds any project's ingest
// as the walker that token belongs to (docs/hosted.md). It never takes a secret key.
//
// SIMULATED DATA. It describes no real person. On the local stack `npm run sim:delete` removes it.

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { definitions, device as deviceCfg, live as liveCfg } from "./config.mjs";
import { LiveDevice, livePhysical, loopPlan } from "./lib/live-device.mjs";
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
if (target.mode === "local") {
  // The local stack: we are the owner here, so the walker's token can simply be set. Only for a
  // walker flagged as simulated.
  const { connect, sha256Hex, stack } = await import("./lib/stack.mjs");
  const { loginFile } = await import("./lib/login.mjs");
  let walkerId = target.walkerId;
  if (!walkerId) {
    try {
      walkerId = JSON.parse(readFileSync(loginFile, "utf8")).walker_id;
    } catch { /* handled below */ }
    if (!walkerId) fail("no simulated walker yet. Run `npm run sim:year` first (it makes the walker and the local login).");
  }
  const db = await connect();
  try {
    const { rows } = await db.query(
      "select id, label, is_simulated, wheel_sensors from public.walkers where id::text = $1", [walkerId]);
    if (!rows.length) fail("the saved login's walker is not in the local database. Run `npm run sim:year` first.");
    if (!rows[0].is_simulated) fail(`the walker "${rows[0].label}" is not flagged as simulated. sim:live only feeds simulated walkers on the local stack.`);
    token = randomBytes(32).toString("hex");
    await db.query("update public.walkers set token_hash = $2 where id = $1", [rows[0].id, sha256Hex(token)]);
    wheelSensors = target.wheelSensors ?? rows[0].wheel_sensors;
    label = `"${rows[0].label}" on the local stack`;
  } finally {
    await db.end();
  }
  url = `${stack().FUNCTIONS_URL}/ingest`;
} else {
  ({ url, token, wheelSensors } = target);
  label = `the walker whose token is in ${target.tokenFrom}`;
}

const startMs = Math.floor(Date.now() / 1000) * 1000;
const device = new LiveDevice({
  cfg: { ...deviceCfg, firmware: liveCfg.firmware, maxSamplesPerUpload: liveCfg.maxSamplesPerUpload },
  defs: definitions,
  physical: (t) => livePhysical(liveCfg, startMs, t, wheelSensors),
});

console.log(`SIMULATED DATA. Live fake device, feeding ${label}.`);
console.log(`Uploads to ${url}`);
console.log(`One upload a second. The loop is ${Math.round(loopPlan(liveCfg).seconds / 60 * 10) / 10} minutes: walk, lean, walk, hands off, sleep, wake.`);
console.log(target.minutes ? `Stops after ${target.minutes} minute(s).` : "Runs until you press Ctrl+C.");
if (target.mode === "remote" && !target.local) {
  console.log("This is not the local stack: every upload counts against that project's limits (docs/hosted.md, \"What it costs to leave it running\").");
}

async function post(body) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", "x-walker-token": token },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(liveCfg.uploadTimeoutMs),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch { /* leave null */ }
  return { status: res.status, json };
}

let inFlight = false, sent = 0, accepted = 0, lastState = "", lastError = "", refused = false;
let lastTick = startMs - 1000;
const endMs = target.minutes ? startMs + target.minutes * 60_000 : Infinity;

function line(t, text) {
  console.log(`${new Date(t).toISOString().slice(11, 19)}Z  ${text}`);
}

function finish(code) {
  clearInterval(timer);
  console.log(`Stopped. ${sent} uploads sent, ${accepted} samples confirmed, ${device.failed} uploads failed, ${device.queue.length} samples not yet confirmed.`);
  if (target.mode === "local") console.log("Remove everything simulated with: npm run sim:delete");
  process.exit(code);
}

async function second() {
  const now = Math.floor(Date.now() / 1000) * 1000;
  if (now >= endMs) {
    // Time is up: no new second is recorded, so nothing is left unsent when the last upload is back.
    if (!inFlight) finish(refused ? 1 : 0);
    return;
  }
  // Every second gets its reading, also if the timer fired late.
  for (let t = lastTick + 1000; t <= now; t += 1000) device.tick(t);
  lastTick = now;
  const state = device.state();
  if (state !== lastState) { line(now, state); lastState = state; }
  if (inFlight) return;            // one upload at a time; samples wait and go with the next
  const body = device.takeUpload(now);
  if (!body) return;
  inFlight = true;
  try {
    const res = await post(body);
    sent += 1;
    if (res.status === 200 && res.json?.accepted === body.samples.length) {
      device.confirm(body);
      accepted += body.samples.length;
      if (lastError) { line(now, "uploads are getting through again"); lastError = ""; }
    } else {
      device.failedUpload();
      const why = res.status === 401 ? "401: the token is not this project's walker token" : `status ${res.status}${res.json?.error ? `: ${res.json.error}` : ""}`;
      if (why !== lastError) { line(now, `upload refused (${why}). Samples are kept and sent again.`); lastError = why; }
      if (res.status === 401 || res.status === 404) { refused = true; finish(1); }
    }
  } catch (e) {
    device.failedUpload();
    const why = e.name === "TimeoutError" ? "no answer in time" : (e.cause?.code ?? e.message);
    if (why !== lastError) { line(now, `upload failed (${why}). Samples are kept and sent again.`); lastError = why; }
  } finally {
    inFlight = false;
  }
}

const timer = setInterval(() => { void second(); }, 1000);
void second();
process.on("SIGINT", () => finish(0));
process.on("SIGTERM", () => finish(0));
