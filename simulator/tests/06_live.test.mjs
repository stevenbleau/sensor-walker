// The live fake device (`npm run sim:live`; Steven, 2026-12-29).
//   1. Pure: the loop (a walk, a pause leaning on the walker, standing idle, sleep, wake), `now` in
//      every upload, samples only while in use, nothing lost when uploads fail.
//   2. Pure: where it may send. Never a token on the command line, never a secret key.
//   3. The real command against the local stack, in real time: the default target (a simulated
//      walker on the local stack) and the remote path (any ingest URL plus a walker token in a
//      file or in the environment). Its data is flagged simulated and sim:delete's function removes it.
// The browser test that it feeds the Live page is web/tests/e2e/13-live.spec.ts.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { definitions, device as deviceCfg, live as liveCfg } from "../config.mjs";
import { LiveDevice, livePhysical, loopPlan, phaseAt } from "../lib/live-device.mjs";
import { checkToken, ingestUrl, parseArgs, resolveTarget } from "../lib/live-target.mjs";
import { connect, createSimulatedWalker, repoRoot, sha256Hex, stack } from "../lib/stack.mjs";

const START = Date.UTC(2026, 11, 29, 15, 0, 0);
const cfg = { ...deviceCfg, firmware: liveCfg.firmware, maxSamplesPerUpload: liveCfg.maxSamplesPerUpload };
const makeDevice = (wheelSensors = 2) => new LiveDevice({ cfg, defs: definitions, physical: (t) => livePhysical(liveCfg, START, t, wheelSensors) });

// ---------------------------------------------------------------- 1. the loop (pure)

test("the loop is a walk, a pause leaning, a walk, hands off; the readings are believable and repeatable", () => {
  const plan = loopPlan(liveCfg);
  assert.deepEqual(plan.phases.map((p) => p.kind), ["walk", "lean", "walk", "idle"]);
  assert.ok(plan.phases.at(-1).seconds > deviceCfg.sleepAfterIdleSeconds + definitions.inUseWindowSeconds + 20, "hands off must last long enough to sleep");
  assert.equal(phaseAt(liveCfg, plan.seconds + 3).kind, "walk", "the loop repeats");

  const at = (s, wheels = 2) => livePhysical(liveCfg, START, START + s * 1000, wheels);
  for (let s = 0; s < plan.seconds; s++) {
    const p = at(s);
    assert.deepEqual(p, at(s), "the same second gives the same reading");
    const total = p.l + p.r;
    if (p.phase === "walk") {
      assert.ok(total > 85 && total < 127, `walking weight ${total}`);
      assert.ok(p.lc >= 9 && p.lc <= 17 && p.rc >= 8 && p.rc <= 18, `counts ${p.lc} ${p.rc}`);
      assert.ok(p.l > p.r * 0.9 && p.l < p.r * 1.3);
    } else if (p.phase === "lean") {
      assert.ok(total > liveCfg.walkingLb * 1.05, "leaning reads higher than walking");
      assert.deepEqual([p.lc, p.rc], [0, 0]);
    } else {
      assert.ok(Math.abs(total) < 1, "hands off reads about zero");
      assert.deepEqual([p.lc, p.rc], [0, 0]);
    }
  }
  // One wheel sensor: the other count is always 0.
  for (let s = 0; s < 90; s++) assert.equal(at(s, 1).rc, 0);
});

test("the device: `now` in every upload, samples only in use, a sleeping upload, then silence, then a wake", () => {
  const device = makeDevice();
  const plan = loopPlan(liveCfg);
  const uploads = [];
  const states = new Set();
  let sleptAt = null, silent = 0;
  for (let s = 0; s < plan.seconds + 30; s++) {
    const t = START + s * 1000;
    device.tick(t);
    states.add(device.state());
    const body = device.takeUpload(t);
    if (!body) { silent++; continue; }
    uploads.push({ s, body });
    device.confirm(body);
    if (body.now.sleeping && sleptAt === null) sleptAt = s;
  }
  // Every state of the Live page is visited.
  assert.deepEqual([...states].sort(), ["asleep", "awake, not in use", "in use, not moving", "walking"]);

  // One upload a second while awake, each with the current reading.
  const awake = uploads.filter((u) => !u.body.now.sleeping);
  assert.ok(awake.length > 290);
  for (let i = 1; i < awake.length; i++) {
    if (awake[i].s < plan.seconds) assert.equal(awake[i].s - awake[i - 1].s, 1, `no upload in second ${awake[i].s - 1}`);
  }
  for (const { body } of uploads) {
    assert.deepEqual(Object.keys(body), ["firmware", "sent_at", "samples", "events", "command_results", "now"]);
    assert.equal(body.firmware, "0.5.0-sim");
    assert.deepEqual(Object.keys(body.now), ["t", "l", "r", "lc", "rc", "in_use", "moving", "sleeping"]);
    assert.match(body.now.t, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  }

  // Walking: moving and in use, with that second's sample. Leaning: in use, not moving. Hands off: neither, and no sample.
  const during = (s) => uploads.find((u) => u.s === s).body;
  assert.deepEqual([during(40).now.in_use, during(40).now.moving, during(40).samples.length], [true, true, 1]);
  assert.deepEqual(during(40).samples[0], { t: during(40).now.t, l: during(40).now.l, r: during(40).now.r, lc: during(40).now.lc, rc: during(40).now.rc });
  assert.deepEqual([during(100).now.in_use, during(100).now.moving, during(100).samples.length], [true, false, 1]);
  assert.deepEqual([during(200).now.in_use, during(200).now.moving, during(200).samples.length], [false, false, 0]);
  assert.ok(Math.abs(during(200).now.l + during(200).now.r) < 1);

  // Asleep 2 minutes after the last second in use (second 169 is the last walking one; the wheel counts as recent for 9 s more).
  assert.equal(sleptAt, 169 + definitions.inUseWindowSeconds - 1 + deviceCfg.sleepAfterIdleSeconds);
  const asleep = uploads.filter((u) => u.body.now.sleeping);
  assert.equal(asleep.length, 1, "exactly one upload says it is going to sleep");
  assert.deepEqual([asleep[0].body.now.in_use, asleep[0].body.now.moving], [false, false]);
  assert.ok(asleep[0].body.events.some((e) => e.type === "sleep"));
  assert.ok(silent > 30, "no uploads while asleep");

  // The next loop's first wheel count wakes it.
  const woke = uploads.find((u) => u.s >= plan.seconds);
  assert.equal(woke.s, plan.seconds);
  assert.deepEqual([woke.body.now.sleeping, woke.body.now.moving], [false, true]);
  assert.deepEqual(woke.body.events.map((e) => [e.type, e.data.source]), [["wake", "wheel"]]);
  assert.equal(device.recorded, uploads.reduce((a, u) => a + u.body.samples.length, 0));
});

test("failed uploads lose nothing: samples wait, go with the next upload, and are deleted only when confirmed", () => {
  const device = makeDevice();
  const stored = new Map();
  let failedBodies = 0;
  for (let s = 0; s < 80; s++) {
    const t = START + s * 1000;
    device.tick(t);
    const body = device.takeUpload(t);
    assert.ok(body);
    assert.equal(Date.parse(body.now.t), t, "`now` is always this second, however long the backlog");
    if (s >= 10 && s < 50) { device.failedUpload(); failedBodies++; continue; }   // the network is down for 40 s
    for (const smp of body.samples) stored.set(smp.t, smp);
    device.confirm(body);
    if (s === 50) assert.equal(body.samples.length, 41, "the backlog went in one upload");
  }
  assert.equal(failedBodies, 40);
  assert.equal(device.failed, 40);
  assert.equal(stored.size, 80, "every second reached the server once");
  assert.equal(device.queue.length, 0);
  // The sleeping upload is repeated until it is confirmed.
  const sleeper = makeDevice();
  let t = START;
  for (; !sleeper.asleep; t += 1000) { sleeper.tick(t); const b = sleeper.takeUpload(t); if (b) sleeper.confirm(b); }
  const again = makeDevice();
  let said = 0;
  for (let u = START; u < t + 5000; u += 1000) {
    again.tick(u);
    const b = again.takeUpload(u);
    if (!b) continue;
    if (b.now.sleeping) { said++; if (said < 3) { again.failedUpload(); continue; } }
    again.confirm(b);
  }
  assert.equal(said, 3, "sent again until the server has it, then silence");
});

// ---------------------------------------------------------------- 2. where it may send (pure)

test("the target: local by default; a URL needs a token from a file or the environment, never from the command line", () => {
  const read = (path) => { if (path === "/tmp/token") return "a".repeat(64) + "\n"; throw new Error("missing"); };
  const resolve = (argv, env = {}) => resolveTarget(parseArgs(argv), env, read);

  assert.deepEqual(resolve([]), { mode: "local", walkerId: null, minutes: null, wheelSensors: null });
  assert.deepEqual(resolve(["--minutes", "2.5", "--walker", "abc"]), { mode: "local", walkerId: "abc", minutes: 2.5, wheelSensors: null });

  const remote = resolve(["--url", "https://abcdefghijklmnopqrst.supabase.co", "--token-file", "/tmp/token", "--wheel-sensors=1"]);
  assert.deepEqual(remote, {
    mode: "remote", url: "https://abcdefghijklmnopqrst.supabase.co/functions/v1/ingest", local: false,
    token: "a".repeat(64), tokenFrom: "the file /tmp/token", minutes: null, wheelSensors: 1,
  });
  const fromEnv = resolve(["--url=https://abcdefghijklmnopqrst.supabase.co/functions/v1/ingest/"], { WALKER_TOKEN: "b".repeat(64) });
  assert.equal(fromEnv.token, "b".repeat(64));
  assert.equal(fromEnv.url, "https://abcdefghijklmnopqrst.supabase.co/functions/v1/ingest");
  assert.equal(fromEnv.wheelSensors, 2);
  // A file wins over the environment, so a stale variable cannot redirect the data.
  assert.equal(resolve(["--url", "http://127.0.0.1:54321", "--token-file", "/tmp/token"], { WALKER_TOKEN: "b".repeat(64) }).token, "a".repeat(64));
  assert.equal(ingestUrl("http://localhost:54321").local, true);

  for (const [argv, env, message] of [
    [["--url", "https://x.supabase.co", "--token", "a".repeat(64)], {}, /no --token option.*shell's history/],
    [["--token=" + "a".repeat(64)], {}, /no --token option/],
    [["--url", "https://x.supabase.co", "--secret-key", "sb_secret_x"], {}, /Never give the simulator a secret key/],
    [["--url", "https://x.supabase.co", "--service-role-key", "x"], {}, /Never give the simulator a secret key/],
    [["--url", "https://x.supabase.co"], {}, /--token-file <path> or in the WALKER_TOKEN environment variable/],
    [["--url", "https://x.supabase.co", "--token-file", "/tmp/none"], {}, /could not read/],
    [["--url", "http://x.supabase.co", "--token-file", "/tmp/token"], {}, /must start with https/],
    [["--url", "https://user:pw@x.supabase.co", "--token-file", "/tmp/token"], {}, /plain address/],
    [["--url", "https://x.supabase.co/rest/v1/walkers", "--token-file", "/tmp/token"], {}, /functions\/v1\/ingest/],
    [["--url", "not a url", "--token-file", "/tmp/token"], {}, /must be an address/],
    [["--token-file", "/tmp/token"], {}, /needs --url/],
    [["--url", "https://x.supabase.co", "--token-file", "/tmp/token", "--walker", "abc"], {}, /--walker is for the local stack/],
    [["--minutes", "0"], {}, /--minutes/],
    [["--wheel-sensors", "3"], {}, /1 or 2/],
    [["--delete-everything", "yes"], {}, /unknown option/],
  ]) {
    assert.throws(() => resolve(argv, env), message, argv.join(" "));
  }
  // A Supabase key where the token should be is refused, and never echoed.
  // Made-up values in the shape of a secret key, put together here so that no key-shaped text sits
  // in a tracked file (`npm run firmware:secrets` would rightly flag it).
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const jwt = [b64({ alg: "HS256" }), b64({ role: ["service", "role"].join("_") }), "abcdefghijklmnop"].join(".");
  for (const key of [["sb", "secret", "N7UND0UgjKTVK"].join("_"), jwt]) {
    assert.throws(() => checkToken(key, "the file t"), (e) => /looks like a Supabase key/.test(e.message) && !e.message.includes(key));
    assert.throws(() => resolve(["--url", "https://x.supabase.co"], { WALKER_TOKEN: key }), /looks like a Supabase key/);
  }
  assert.throws(() => checkToken("  \n", "the file t"), /is empty/);
  assert.throws(() => checkToken("short", "the file t"), /does not hold a walker token/);
});

// ---------------------------------------------------------------- 3. the real command, in real time

let db, tmp;
before(async () => { db = await connect(); tmp = mkdtempSync(join(tmpdir(), "sim-live-")); });
after(async () => { await db?.end(); rmSync(tmp, { recursive: true }); });

function runLive(args, { env = {}, seconds }) {
  return new Promise((resolve) => {
    const child = spawn("node", ["simulator/run-live.mjs", ...args], { cwd: repoRoot, env: { ...process.env, ...env } });
    let out = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { out += d; });
    const timer = seconds ? setTimeout(() => child.kill("SIGINT"), seconds * 1000) : null;
    child.on("close", (status) => { clearTimeout(timer); resolve({ status, out }); });
  });
}
const liveRow = async (id) => (await db.query("select * from public.walker_live where walker_id = $1", [id])).rows[0] ?? null;
const sampleRows = async (id) => (await db.query("select t, l, r, lc, rc from public.samples where walker_id = $1 order by t", [id])).rows;
const snapshot = async (id) => (await db.query(
  `select (select count(*) from public.samples where walker_id = $1)::int as samples,
          (select count(*) from public.walker_live where walker_id = $1)::int as live`, [id])).rows[0];

test("sim:live on the local stack: once a second, in real time, `now` and samples arrive, flagged simulated", async () => {
  const walker = await createSimulatedWalker(db, { label: `Simulated live test ${Date.now()}`, timeZone: "America/Chicago" });
  const other = await createSimulatedWalker(db, { label: `Simulated live bystander ${Date.now()}`, timeZone: "UTC" });
  const started = Date.now();
  const run = await runLive(["--walker", walker.id, "--minutes", "0.2"], {});
  assert.equal(run.status, 0, run.out);
  const took = (Date.now() - started) / 1000;
  assert.ok(took >= 11 && took < 20, `--minutes 0.2 should run about 12 s in real time, took ${took}`);
  assert.match(run.out, /^SIMULATED DATA\./m);
  assert.match(run.out, /on the local stack/);
  assert.match(run.out, /walking/);

  const live = await liveRow(walker.id);
  assert.ok(live, "no live row");
  assert.ok(Date.now() - live.received_at.getTime() < 5000, "the live row is fresh");
  assert.deepEqual([live.in_use, live.moving, live.sleeping], [true, true, false]);
  assert.ok(live.l + live.r > 85 && live.lc >= 9);

  const samples = await sampleRows(walker.id);
  assert.ok(samples.length >= 11 && samples.length <= 14, `about one sample a second, got ${samples.length}`);
  for (let i = 1; i < samples.length; i++) assert.equal(samples[i].t - samples[i - 1].t, 1000, "a second is missing");
  assert.ok(Date.now() - samples.at(-1).t.getTime() < 5000, "stamped with the real time");
  // The newest sample is the live reading.
  assert.deepEqual([samples.at(-1).t.getTime(), samples.at(-1).l, samples.at(-1).lc], [live.t.getTime(), live.l, live.lc]);
  const m = /(\d+) uploads sent, (\d+) samples confirmed, 0 uploads failed, 0 samples not yet confirmed/.exec(run.out);
  assert.ok(m, run.out);
  assert.ok(Number(m[1]) >= 11 && Number(m[1]) <= 14);
  assert.equal(Number(m[2]), samples.length);

  // It is the simulated walker's data, the firmware says so, and nobody else's walker was touched.
  const { rows } = await db.query("select is_simulated, firmware_version, token_hash from public.walkers where id = $1", [walker.id]);
  assert.deepEqual([rows[0].is_simulated, rows[0].firmware_version], [true, "0.5.0-sim"]);
  assert.notEqual(rows[0].token_hash, sha256Hex(walker.token), "the local run uses a fresh token of its own");
  assert.deepEqual(await snapshot(other.id), { samples: 0, live: 0 });

  // sim:delete's function removes it all, the live row included.
  const { rows: real } = await db.query(
    "insert into public.walkers (label, token_hash) values ($1, $2) returning id", [`real bystander ${Date.now()}`, sha256Hex(`x${Date.now()}`)]);
  await db.query("select public.delete_simulated_walkers()");
  assert.deepEqual(await snapshot(walker.id), { samples: 0, live: 0 });
  assert.equal((await db.query("select count(*)::int as n from public.walkers where id = any($1)", [[walker.id, other.id]])).rows[0].n, 0);
  assert.equal((await db.query("select count(*)::int as n from public.walkers where id = $1", [real[0].id])).rows[0].n, 1);
  await db.query("delete from public.walkers where id = $1", [real[0].id]);
});

test("sim:live refuses a local walker that is not flagged simulated", async () => {
  const { rows } = await db.query(
    "insert into public.walkers (label, token_hash) values ($1, $2) returning id, token_hash", [`real walker ${Date.now()}`, sha256Hex(`y${Date.now()}`)]);
  const run = await runLive(["--walker", rows[0].id, "--minutes", "0.1"], {});
  assert.equal(run.status, 1, run.out);
  assert.match(run.out, /not flagged as simulated/);
  const after_ = await db.query("select token_hash from public.walkers where id = $1", [rows[0].id]);
  assert.equal(after_.rows[0].token_hash, rows[0].token_hash, "a real walker's token was changed");
  assert.deepEqual(await snapshot(rows[0].id), { samples: 0, live: 0 });
  await db.query("delete from public.walkers where id = $1", [rows[0].id]);
});

test("sim:live by URL and token (the hosted path, here against the local stack): a token file, then the environment", async () => {
  const s = stack();
  // A walker the way `walker:add -- --simulated` makes one; the simulator gets nothing but its token.
  const walker = await createSimulatedWalker(db, { label: `Simulated hosted-path walker ${Date.now()}`, timeZone: "UTC" });
  await db.query("update public.walkers set wheel_sensors = 1 where id = $1", [walker.id]);
  const tokenFile = join(tmp, "walker-token");
  writeFileSync(tokenFile, walker.token + "\n", { mode: 0o600 });

  const byFile = await runLive(["--url", s.API_URL, "--token-file", tokenFile, "--wheel-sensors", "1", "--minutes", "0.1"], {});
  assert.equal(byFile.status, 0, byFile.out);
  assert.match(byFile.out, new RegExp(`Uploads to ${s.API_URL}/functions/v1/ingest`));
  assert.ok(!byFile.out.includes(walker.token), "the token was printed");
  for (const key of [s.SERVICE_ROLE_KEY, s.SECRET_KEY].filter(Boolean)) assert.ok(!byFile.out.includes(key));
  let samples = await sampleRows(walker.id);
  assert.ok(samples.length >= 5 && samples.length <= 8, String(samples.length));
  assert.ok(samples.every((x) => x.rc === 0 && x.lc >= 9), "one wheel sensor: the other count is 0");
  const first = await liveRow(walker.id);
  assert.ok(first && Date.now() - first.received_at.getTime() < 5000);
  // The token was not changed: the remote path has no database access at all.
  assert.equal((await db.query("select token_hash from public.walkers where id = $1", [walker.id])).rows[0].token_hash, sha256Hex(walker.token));

  // The same with the token in the environment, and the full ingest address.
  const byEnv = await runLive(["--url", `${s.API_URL}/functions/v1/ingest`, "--wheel-sensors", "1", "--minutes", "0.1"], { env: { WALKER_TOKEN: walker.token } });
  assert.equal(byEnv.status, 0, byEnv.out);
  assert.ok(!byEnv.out.includes(walker.token));
  samples = await sampleRows(walker.id);
  assert.ok(samples.length >= 10, String(samples.length));
  assert.ok((await liveRow(walker.id)).t > first.t);

  // A wrong token: it stops and says why, and nothing is stored.
  const wrongFile = join(tmp, "wrong-token");
  writeFileSync(wrongFile, "f".repeat(64));
  const before_ = await snapshot(walker.id);
  const wrong = await runLive(["--url", s.API_URL, "--token-file", wrongFile, "--minutes", "0.5"], {});
  assert.equal(wrong.status, 1, wrong.out);
  assert.match(wrong.out, /401: the token is not this project's walker token/);
  assert.deepEqual(await snapshot(walker.id), before_);

  // A token on the command line, or a secret key anywhere, is refused before anything is sent.
  for (const [args, env, message] of [
    [["--url", s.API_URL, "--token", walker.token], {}, /no --token option/],
    [["--url", s.API_URL, "--secret-key", "x"], {}, /Never give the simulator a secret key/],
    [["--url", s.API_URL], { WALKER_TOKEN: s.SERVICE_ROLE_KEY }, /looks like a Supabase key/],
  ]) {
    const r = spawnSync("node", ["simulator/run-live.mjs", ...args], { cwd: repoRoot, encoding: "utf8", env: { ...process.env, ...env } });
    assert.equal(r.status, 1);
    assert.match(r.stderr, message);
    assert.ok(!r.stderr.includes(s.SERVICE_ROLE_KEY) && !r.stderr.includes(walker.token), "a secret was echoed");
  }
  assert.deepEqual(await snapshot(walker.id), before_);
  await db.query("delete from public.walkers where id = $1", [walker.id]);
});
