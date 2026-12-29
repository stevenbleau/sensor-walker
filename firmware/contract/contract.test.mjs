// Contract test: the firmware's own code against the real ingest function (local stack).
//
// A laptop build of the firmware logic (firmware/src/native_cli, built by `pio run -e native`) runs
// the real controller on fake pins and prints the upload bodies it produces. This test posts them
// to the local `ingest` function exactly as the board would, and checks docs/database.md:
//   1. every upload is answered 200 with all its samples accepted
//   2. repeating the same uploads does not double the distance
//   3. the current reading (`now`) is in every upload and the server keeps the newest (live feed)
//   4. a `zero` command comes back, the firmware's own parser reads it, and the result the firmware
//      builds for it is accepted
// No board is involved. This is not a hardware test.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { connect, createUser, createWalker, grantAccess, ingest, repoRoot, rest, totals } from "../../supabase/tests/helpers.mjs";

// The same folder as workspace_dir in firmware/platformio.ini.
const program = join(homedir(), ".cache", "sensor-walker", "pio", "build", "native", "program");
const firmwareDir = join(repoRoot, "firmware");
const VERSION = /#define FIRMWARE_VERSION "([^"]+)"/;

let db, version;
before(async () => {
  const build = spawnSync("pio", ["run", "-e", "native", "-d", firmwareDir], { encoding: "utf8" });
  assert.equal(build.status, 0, `the laptop build of the firmware failed:\n${build.stdout}\n${build.stderr}`);
  assert.ok(existsSync(program), `no program at ${program}`);
  const { readFileSync } = await import("node:fs");
  version = VERSION.exec(readFileSync(join(firmwareDir, "include", "config.h"), "utf8"))[1];
  db = await connect();
});
after(async () => { await db?.end(); });

function firmware(args, input) {
  const r = spawnSync(program, args.map(String), { encoding: "utf8", input, maxBuffer: 64 * 1024 * 1024 });
  assert.equal(r.status, 0, `firmware tool failed: ${r.stdout}\n${r.stderr}`);
  const lines = r.stdout.split("\n").filter(Boolean);
  return {
    uploads: lines.filter((l) => l.startsWith("UPLOAD ")).map((l) => l.slice(7)),
    summary: lines.find((l) => l.startsWith("SUMMARY "))?.split(" ").slice(1).map(Number),
    parsed: lines.find((l) => l.startsWith("PARSED "))?.split(" ").slice(1).map(Number),
  };
}

// Whole seconds, safely in the past and inside the retention period.
const bootTime = (secondsAgo) => Math.floor(Date.now() / 1000) - secondsAgo;

async function postAll(walker, uploads) {
  const replies = [];
  for (const body of uploads) {
    const sent = JSON.parse(body);
    const res = await ingest(walker.token, body);   // the text exactly as the firmware built it
    assert.equal(res.status, 200, `${res.text}\n${body.slice(0, 400)}`);
    assert.equal(res.json.accepted, sent.samples.length, "not every sample was accepted");
    assert.ok(Array.isArray(res.json.commands));
    replies.push(res);
  }
  return replies;
}

test("one wheel sensor: the firmware's uploads are accepted and give the right distance", async () => {
  const walker = await createWalker(db, { wheelSensors: 1 });
  const fw = firmware(["walk", bootTime(3600), 90, 1]);
  assert.ok(fw.uploads.length >= 2, "a boot upload and at least one with samples");
  const [leftCounts, rightCounts, sampleCount] = fw.summary;
  assert.ok(leftCounts >= 890 && leftCounts <= 910, `about 900 pulses in 90 s, got ${leftCounts}`);
  assert.equal(rightCounts, 0);

  // The body is exactly the documented shape.
  for (const body of fw.uploads) {
    const b = JSON.parse(body);
    assert.deepEqual(Object.keys(b), ["firmware", "sent_at", "samples", "events", "command_results", "now"]);
    // The current reading (live feed): in every upload, in use or not.
    assert.deepEqual(Object.keys(b.now), ["t", "l", "r", "lc", "rc", "in_use", "moving", "sleeping"]);
    assert.match(b.now.t, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    for (const key of ["in_use", "moving", "sleeping"]) assert.equal(typeof b.now[key], "boolean");
    assert.equal(b.now.rc, 0);
    assert.equal(b.firmware, version);
    assert.match(b.sent_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    for (const s of b.samples) {
      assert.deepEqual(Object.keys(s), ["t", "l", "r", "lc", "rc"]);
      assert.match(s.t, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
      assert.equal(s.rc, 0, "the wheel with no sensor is sent as 0");
    }
  }

  await postAll(walker, fw.uploads);
  const first = await totals(db, walker.id);
  assert.equal(first.samples[0].n, sampleCount);
  assert.equal(first.samples[0].lc, leftCounts);
  assert.equal(first.samples[0].rc, 0);
  // One sensor: every count is 50 mm. Not halved.
  const distance = first.minutes.reduce((a, m) => a + m.distance_mm, 0);
  assert.equal(distance, leftCounts * 50);
  assert.equal(first.walks.length, 1);
  assert.equal(first.walks[0].distance_mm, leftCounts * 50);
  // 30 lb + 25 lb on the back legs while walking.
  const avg = first.days.reduce((a, d) => a + d.weight_sum_left_lb + d.weight_sum_right_lb, 0) / first.days.reduce((a, d) => a + d.walking_seconds, 0);
  // (The second after the last wheel count still counts as walking, with the load already off, so
  // the average sits a little under 55.)
  assert.ok(avg > 54 && avg <= 55.05, `average weight ${avg}`);
  // The firmware version and the events arrived.
  const w = (await db.query("select firmware_version, last_seen_at from public.walkers where id = $1", [walker.id])).rows[0];
  assert.equal(w.firmware_version, version);
  assert.ok(w.last_seen_at);
  const types = first.events.map((e) => e.type);
  for (const type of ["boot", "zero", "sleep"]) assert.ok(types.includes(type), `no ${type} event stored`);
  assert.equal(first.events.find((e) => e.type === "boot").data.wheel_sensors, 1);

  // Live uploads: about one a second while awake, each with the samples since the last one.
  assert.ok(fw.uploads.length >= 150, `one upload a second for 90 s of walking and 2 minutes idle, got ${fw.uploads.length}`);
  const sizes = fw.uploads.map((u) => JSON.parse(u).samples.length);
  assert.ok(sizes.filter((n) => n === 1).length >= 85, "most uploads during the walk carry that second's one sample");
  // The server keeps the newest current reading, and the last upload said the walker was going to sleep.
  const nows = fw.uploads.map((u) => JSON.parse(u).now);
  assert.equal(nows.at(-1).sleeping, true);
  assert.ok(nows.slice(0, -1).every((n) => n.sleeping === false));
  assert.ok(nows.some((n) => n.moving && n.in_use && n.lc >= 9 && n.l > 29));
  const live = (await db.query("select * from public.walker_live where walker_id = $1", [walker.id])).rows[0];
  assert.equal(live.t.getTime(), Date.parse(nows.at(-1).t));
  assert.deepEqual([live.sleeping, live.in_use, live.moving], [true, false, false]);
  assert.equal(live.asleep_since.getTime(), Date.parse(nows.at(-1).t));

  // The same uploads again (the walker missed the replies): still 200, nothing changes.
  await postAll(walker, fw.uploads);
  const again = await totals(db, walker.id);
  assert.deepEqual(again, first);
  assert.equal(again.walks[0].distance_mm, leftCounts * 50, "a repeat doubled the distance");
  // Replaying old readings never puts an older one back as the current reading.
  const liveAgain = (await db.query("select t, sleeping, asleep_since from public.walker_live where walker_id = $1", [walker.id])).rows[0];
  assert.deepEqual(liveAgain, { t: live.t, sleeping: true, asleep_since: live.asleep_since });
});

test("two wheel sensors: both counts are sent and the distance is their average", async () => {
  const walker = await createWalker(db, { wheelSensors: 2 });
  const fw = firmware(["walk", bootTime(7200), 60, 2]);
  const [leftCounts, rightCounts] = fw.summary;
  assert.ok(leftCounts > 590 && rightCounts > 590);
  await postAll(walker, fw.uploads);
  const t = await totals(db, walker.id);
  assert.equal(t.samples[0].lc, leftCounts);
  assert.equal(t.samples[0].rc, rightCounts);
  assert.equal(t.walks[0].distance_mm, (leftCounts + rightCounts) / 2 * 50);
});

test("a zero command comes back, the firmware parses it, and its result is accepted", async () => {
  const walker = await createWalker(db, { wheelSensors: 1 });
  const user = await createUser();
  await grantAccess(db, user.id, walker.id);

  // The app asks for a zero.
  const asked = await rest("commands", { jwt: user.jwt, method: "POST", body: { walker_id: walker.id, type: "zero" } });
  assert.equal(asked.status, 201, asked.text);
  const commandId = asked.json[0].id;

  // The walker's next connection: a firmware-built check-in. The reply carries the command.
  const checkIn = firmware(["walk", bootTime(5400), 1, 1]).uploads[0];
  const reply = await ingest(walker.token, checkIn);
  assert.equal(reply.status, 200, reply.text);
  assert.deepEqual(reply.json.commands, [{ id: commandId, type: "zero" }]);

  // The server's reply text, byte for byte, goes through the firmware's own parser and controller.
  const fw = firmware(["command", bootTime(1800)], reply.text);
  assert.deepEqual(fw.parsed, [reply.json.accepted, 1]);
  const withResult = fw.uploads.map((u) => JSON.parse(u)).filter((u) => u.command_results.length);
  assert.equal(withResult.length, 1);
  const result = withResult[0].command_results[0];
  assert.equal(result.id, commandId);
  assert.equal(result.status, "done");
  assert.equal(result.result.old.length, 2);
  assert.equal(result.result.new.length, 2);

  // The firmware's uploads are accepted and the command is recorded as done, with the result.
  const replies = await postAll(walker, fw.uploads);
  const row = (await db.query("select status, result, completed_at from public.commands where id = $1", [commandId])).rows[0];
  assert.equal(row.status, "done");
  assert.deepEqual(row.result, result.result);
  assert.ok(row.completed_at);
  // Once the result is in, the command is not handed out again.
  assert.deepEqual(replies.at(-1).json.commands, []);
  const later = await ingest(walker.token, checkIn);
  assert.deepEqual(later.json.commands, []);
  // The zero is in the event log with its old and new values.
  const zero = (await db.query("select data from public.events where walker_id = $1 and type = 'zero' and data->>'source' = 'command'", [walker.id])).rows;
  assert.equal(zero.length, 1);
  assert.equal(zero[0].data.command_id, commandId);
  assert.ok(Array.isArray(zero[0].data.old) && Array.isArray(zero[0].data.new));

  // The app sees it as done.
  const seen = await rest(`commands?id=eq.${commandId}&select=status,result`, { jwt: user.jwt });
  assert.equal(seen.json[0].status, "done");
});
