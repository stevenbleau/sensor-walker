// The window's control of the live fake device (`npm run sim:gui`), with no clock, no network and
// no browser: simulated seconds through the real LiveDevice and the real upload loop.
//   1. Left alone, it is sim:live: the same uploads, byte for byte.
//   2. Start and Stop change what the device samples and uploads, and then the device behaves as
//      the firmware does: not in use, asleep after its idle time, a wake event at the next Start.
//   3. A time limit (a hosted project) ends in sleep and silence; more time starts it again.
//   4. The numbers the window shows are the device's own.

import assert from "node:assert/strict";
import { test } from "node:test";
import { definitions, device as deviceCfg, gui as guiCfg, live as liveCfg } from "../../config.mjs";
import { errorWords, GuiControl, guiView, SessionMeter } from "../../lib/gui-control.mjs";
import { guiOptions, liveLink } from "../../lib/gui-options.mjs";
import { LiveDevice, livePhysical, liveReading, loopPlan } from "../../lib/live-device.mjs";
import { LiveRunner } from "../../lib/live-runner.mjs";

const START = Date.UTC(2026, 11, 29, 15, 0, 0);
const cfg = { ...deviceCfg, firmware: liveCfg.firmware, maxSamplesPerUpload: liveCfg.maxSamplesPerUpload };
const at = (s) => START + s * 1000;

/** The window's device, its control, and a server that accepts everything and keeps what it got. */
function rig({ limitMinutes = null, wheelSensors = 2 } = {}) {
  const control = new GuiControl({ liveCfg, startMs: START, wheelSensors, limitMinutes });
  const device = new LiveDevice({ cfg, defs: definitions, physical: (t) => control.physical(t) });
  const meter = new SessionMeter({ distancePerCountMm: 50, wheelSensors, speedWindowSeconds: guiCfg.speedWindowSeconds });
  const uploads = [];
  let now = START;
  const runner = new LiveRunner({
    device, startMs: START,
    post: async (body) => { uploads.push({ s: (now - START) / 1000, body }); return { status: 200, json: { accepted: body.samples.length } }; },
    skipUpload: (d) => control.silent(d, now),
    onTick: (d) => meter.after(d),
  });
  const where = { kind: "local", address: "the local stack", liveUrl: guiCfg.localLiveUrl, assumedCount: false };
  return {
    control, device, meter, runner, uploads,
    /** Runs the seconds from..to (to not included), one upload a second as the command does. */
    async run(from, to) { for (let s = from; s < to; s++) { now = at(s); await runner.second(now); } },
    view: (s) => guiView({ nowMs: at(s), control, device, runner, meter, where, guiCfg, defs: definitions, deviceCfg }),
    during: (s) => uploads.find((u) => u.s === s)?.body ?? null,
  };
}

// ---------------------------------------------------------------- 1. left alone, it is sim:live

test("the automatic loop sends exactly what sim:live sends", async () => {
  const plan = loopPlan(liveCfg);
  // sim:live's device, as simulator/run-live.mjs builds it.
  const plain = new LiveDevice({ cfg, defs: definitions, physical: (t) => livePhysical(liveCfg, START, t, 2) });
  const expected = [];
  for (let s = 0; s < plan.seconds + 40; s++) {
    plain.tick(at(s));
    const body = plain.takeUpload(at(s));
    if (body) { expected.push({ s, body }); plain.confirm(body); }
  }
  const gui = rig();
  await gui.run(0, plan.seconds + 40);
  assert.equal(gui.control.mode, "auto");
  assert.deepEqual(gui.uploads, expected);
  assert.ok(expected.length > 300 && expected.some((u) => u.body.now.sleeping) && expected.at(-1).body.now.moving, "a whole loop, a sleep and a wake were compared");
  assert.equal(gui.device.recorded, plain.recorded);
});

// ---------------------------------------------------------------- 2. Start and Stop

test("Stop and Start: samples and wheel counts only while walking, not in use, asleep after the idle time, a wake event", async () => {
  const gui = rig();
  await gui.run(0, 20);                       // the loop: walking
  assert.equal(gui.view(19).walkingAsked, true);
  assert.equal(gui.control.stop(at(19.4)), true);   // the button, between two seconds
  assert.equal(gui.control.mode, "manual");
  assert.equal(gui.view(19.4).walkingAsked, false, "the button changes at once");
  await gui.run(20, 400);

  // While walking: every second a sample with wheel counts, moving and in use.
  for (let s = 1; s < 20; s++) {
    const b = gui.during(s);
    assert.deepEqual([b.samples.length, b.now.moving, b.now.in_use], [1, true, true], `second ${s}`);
    assert.ok(b.samples[0].lc >= 9 && b.samples[0].l + b.samples[0].r > 85);
  }
  // After Stop: hands off at once (about zero pounds, no counts). The wheel still counts as recent
  // for the in-use window, so samples go on that long, with no counts in them.
  const inUseTail = definitions.inUseWindowSeconds - 1;      // 9 more seconds
  for (let s = 20; s < 400; s++) {
    const b = gui.during(s);
    if (!b) continue;
    assert.deepEqual([b.now.lc, b.now.rc], [0, 0], `no wheel count in second ${s}`);
    assert.ok(Math.abs(b.now.l + b.now.r) < 1, `hands off in second ${s}`);
    for (const smp of b.samples) assert.deepEqual([smp.lc, smp.rc], [0, 0]);
    assert.equal(b.now.in_use, s <= 19 + inUseTail, `in use at second ${s}`);
    assert.equal(b.samples.length, s <= 19 + inUseTail ? 1 : 0, `samples at second ${s}`);
    if (s >= 21) assert.equal(b.now.moving, false);
  }
  // Asleep after the idle time, said once, then silence.
  const sleptAt = 19 + inUseTail + deviceCfg.sleepAfterIdleSeconds;
  assert.deepEqual([gui.during(sleptAt).now.sleeping, gui.during(sleptAt - 1).now.sleeping], [true, false]);
  assert.ok(gui.during(sleptAt).events.some((e) => e.type === "sleep"));
  assert.equal(gui.uploads.filter((u) => u.s > sleptAt).length, 0, "no uploads while asleep");
  assert.deepEqual([gui.view(399).state, gui.view(399).asleep, gui.view(399).mode], ["asleep", true, "manual"]);
  const walkingSamples = (from, to) => gui.uploads.filter((u) => u.s >= from && u.s < to).flatMap((u) => u.body.samples).filter((s) => s.lc > 0 || s.rc > 0).length;
  assert.equal(walkingSamples(20, 400), 0);

  // Start: the next wheel count wakes it, with the wake event the firmware sends, and he walks until stopped.
  assert.equal(gui.control.start(at(399.5)), true);
  await gui.run(400, 1000);
  const woke = gui.during(400);
  assert.deepEqual(woke.events.map((e) => [e.type, e.data.source]), [["wake", "wheel"]]);
  assert.deepEqual([woke.now.sleeping, woke.now.moving, woke.samples.length], [false, true, 1]);
  assert.equal(walkingSamples(400, 1000), 600, "walking every second for ten minutes: far past the loop's 90 seconds");
  // Manual walking is the loop's walking: the same model, second for second.
  for (const s of [400, 555, 999]) {
    const model = liveReading(liveCfg, s, "walk", 2);
    const sent = gui.during(s).now;
    assert.deepEqual([sent.lc, sent.rc], [model.lc, model.rc]);
    assert.ok(Math.abs(sent.l - model.l) <= 0.05 && Math.abs(sent.r - model.r) <= 0.05);
    assert.ok(sent.l + sent.r > 85 && sent.l + sent.r < 127 && sent.lc >= 9 && sent.lc <= 17, "inside the loop's walking range");
  }
  assert.equal(gui.device.queue.length, 0);
  assert.equal(gui.device.recorded, gui.uploads.reduce((a, u) => a + u.body.samples.length, 0), "every recorded second was uploaded once");
});

test("the switch returns to the loop from its beginning, and one wheel sensor stays one", async () => {
  const gui = rig({ wheelSensors: 1 });
  gui.control.stop(at(0));
  await gui.run(0, 30);
  assert.equal(gui.view(29).mode, "manual");
  assert.equal(gui.control.auto(at(29.2)), true);
  const plan = loopPlan(liveCfg);
  await gui.run(30, 30 + plan.seconds);
  const kinds = [];
  for (let s = 30; s < 30 + plan.seconds; s++) { const k = gui.control.kindAt(at(s)); if (kinds.at(-1) !== k) kinds.push(k); }
  assert.deepEqual(kinds, ["walk", "lean", "walk", "idle"]);
  assert.deepEqual([gui.during(30).now.moving, gui.during(30 + 100).now.moving, gui.during(30 + 100).now.in_use], [true, false, true]);
  for (const u of gui.uploads) assert.equal(u.body.now.rc, 0);
  assert.equal(gui.control.apply("dance", at(500), 15), false);
});

// ---------------------------------------------------------------- 3. the time limit

test("a time limit: he stops, the walker goes to sleep, the uploads stop for good; more time starts the loop again", async () => {
  const gui = rig({ limitMinutes: 1 });
  await gui.run(0, 60 * 60 * 3);     // three hours with the window left open
  const idle = definitions.inUseWindowSeconds - 1 + deviceCfg.sleepAfterIdleSeconds;   // 129 s: the firmware's own way to sleep
  const last = gui.uploads.at(-1);
  assert.equal(last.s, 59 + idle, "the last upload is the one that says it is asleep");
  assert.equal(last.body.now.sleeping, true);
  assert.ok(last.s <= 60 + 130);
  assert.equal(gui.uploads.filter((u) => u.s >= 60).flatMap((u) => u.body.samples).filter((s) => s.lc > 0).length, 0, "no walking after the limit");
  assert.equal(gui.uploads.length, last.s + 1, "one upload a second until then, and not one after: no hourly check-in either");
  const v = gui.view(3000);
  assert.deepEqual([v.limit.expired, v.limit.secondsLeft, v.mode, v.walkingAsked, v.asleep], [true, 0, "ended", false, true]);
  // The button does nothing once the time is up.
  assert.equal(gui.control.start(at(3000)), false);
  assert.equal(gui.control.auto(at(3000)), false);
  assert.equal(gui.view(30).limit.secondsLeft, 30);

  // "15 more minutes": the loop starts again, the walker wakes on the first wheel count.
  const before = gui.uploads.length;
  const from = 60 * 60 * 3;
  assert.equal(gui.control.apply("extend", at(from - 0.5), 15), true);
  await gui.run(from, from + 30);
  assert.equal(gui.uploads.length, before + 30);
  assert.deepEqual(gui.during(from).events.map((e) => e.type).filter((t) => t === "wake"), ["wake"]);
  assert.deepEqual([gui.view(from + 29).limit.expired, gui.view(from + 29).mode, gui.view(from + 29).state], [false, "auto", "walking"]);
  assert.equal(gui.view(from + 29).limit.secondsLeft, 15 * 60 - 29, "pressed half a second before `from`: 870.5 s left, shown as 871");
  // Before the end, the button adds to the time left.
  gui.control.extend(at(from + 30), 15);
  assert.equal(gui.view(from + 30).limit.secondsLeft, 30 * 60 - 30);
  // No limit: nothing to extend.
  assert.equal(rig().control.extend(at(5), 15), false);
  assert.equal(rig().view(0).limit, null);
});

test("a hosted project gets 15 minutes unless told otherwise; the local stack has no limit", () => {
  const read = () => "a".repeat(64);
  const opt = (argv, env = {}) => guiOptions(argv, env, read, guiCfg);
  assert.deepEqual(opt([]), { target: { mode: "local", walkerId: null, minutes: null, wheelSensors: null }, open: true, where: { kind: "local", address: "the local stack", liveUrl: "http://localhost:5173/#/live", assumedCount: false }, limitMinutes: null });
  assert.equal(opt(["--minutes", "3", "--no-open"]).limitMinutes, 3);
  assert.equal(opt(["--no-open"]).open, false);

  const hosted = opt(["--url", "https://abcdefghijklmnopqrst.supabase.co", "--token-file", "t", "--site", "https://someone.github.io/sensor-walker"]);
  assert.equal(hosted.limitMinutes, 15);
  assert.equal(guiCfg.hostedMinutes, 15);
  assert.deepEqual(hosted.where, { kind: "hosted", address: "https://abcdefghijklmnopqrst.supabase.co", liveUrl: "https://someone.github.io/sensor-walker/#/live", assumedCount: true });
  assert.equal(opt(["--url", "https://abcdefghijklmnopqrst.supabase.co", "--token-file", "t", "--minutes=40"]).limitMinutes, 40);
  assert.equal(opt(["--url", "https://abcdefghijklmnopqrst.supabase.co", "--token-file", "t"]).where.liveUrl, null, "no link without --site");
  // This machine by address (the tests' stand-in server) is not a hosted project.
  const byAddress = opt(["--url", "http://127.0.0.1:54321", "--token-file", "t"]);
  assert.deepEqual([byAddress.limitMinutes, byAddress.where.kind, byAddress.where.address], [null, "local", "http://127.0.0.1:54321"]);

  assert.equal(liveLink("http://localhost:5174"), "http://localhost:5174/#/live");
  for (const [argv, message] of [
    [["--site", "https://x.example"], /--site is for a hosted project/],
    [["--url", "https://x.supabase.co", "--token-file", "t", "--site", "http://x.example"], /must start with https/],
    [["--url", "https://x.supabase.co", "--token-file", "t", "--site", "nonsense"], /--site must be the web app's address/],
    [["--url", "https://x.supabase.co", "--token-file", "t", "--site"], /--site needs a value/],
    [["--url", "https://x.supabase.co", "--token", "a".repeat(64)], /no --token option/],
    [["--port", "80"], /unknown option/],
  ]) assert.throws(() => opt(argv), message, argv.join(" "));
  assert.deepEqual(opt(["--help"]), { help: true });
});

// ---------------------------------------------------------------- 4. the numbers shown

test("the window's numbers are the device's own readings: weight, speed, the session's feet", async () => {
  const gui = rig();
  await gui.run(0, 60);
  const v = gui.view(59), now = gui.during(59).now;
  assert.deepEqual([v.leftLb, v.rightLb], [now.l, now.r], "left and right are the reading that was uploaded");
  assert.deepEqual([v.state, v.moving, v.handsOn, v.inUse, v.asleep, v.simulated], ["walking", true, true, true, false, true]);
  // The session: every sample uploaded since the device was switched on, both wheels' counts
  // averaged, 50 mm a count, in feet. Worked out here from what the server got.
  const samples = gui.uploads.flatMap((u) => u.body.samples);
  assert.equal(samples.length, 60);
  const mm = samples.reduce((a, s) => a + ((s.lc + s.rc) / 2) * 50, 0);
  assert.equal(v.sessionFeet, Math.round(mm / 304.8));
  assert.ok(v.sessionFeet > 110 && v.sessionFeet < 140, `about 1.45 mph for a minute, got ${v.sessionFeet} ft`);
  // Speed: the last 5 seconds' distance over their 5 walking seconds, in mph.
  const last5 = samples.slice(-5).reduce((a, s) => a + ((s.lc + s.rc) / 2) * 50, 0);
  assert.ok(Math.abs(v.speedMph - ((last5 / 5) * 3600) / 1_609_344) < 1e-9);
  assert.ok(Math.abs(v.speedMps - last5 / 5 / 1000) < 1e-9);
  assert.deepEqual(v.uploads, { sent: 60, failed: 0, waiting: 0 });

  // Hands off: no speed. Asleep: no readings shown, and the session's feet stay as the last session's.
  await gui.run(60, 330);
  const all = gui.uploads.flatMap((u) => u.body.samples).reduce((a, s) => a + ((s.lc + s.rc) / 2) * 50, 0);
  const stopped = rig();
  await stopped.run(0, 30); stopped.control.stop(at(29.5)); await stopped.run(30, 45);
  const off = stopped.view(44);
  assert.deepEqual([off.state, off.moving, off.handsOn, off.inUse, off.speedMph, off.speedMps], ["awake, not in use", false, false, false, null, 0]);
  assert.ok(off.leftLb + off.rightLb < 1);
  const asleep = gui.view(329);
  assert.deepEqual([asleep.state, asleep.asleep, asleep.leftLb, asleep.rightLb, asleep.speedMph, asleep.moving, asleep.handsOn], ["asleep", true, null, null, null, false, false]);
  assert.equal(asleep.sessionFeet, Math.round(all / 304.8));
  // A wake starts a new session from zero.
  gui.control.start(at(329.8));
  await gui.run(330, 334);
  const fresh = gui.uploads.filter((u) => u.s >= 330).flatMap((u) => u.body.samples).reduce((a, s) => a + ((s.lc + s.rc) / 2) * 50, 0);
  assert.equal(gui.view(333).sessionFeet, Math.round(fresh / 304.8));
  assert.ok(gui.view(333).sessionFeet < 12);
});

test("standing with weight on the walker: in use, hands on, speed 0.0", async () => {
  const gui = rig();
  await gui.run(0, 101);
  const v = gui.view(100);
  assert.deepEqual([v.state, v.moving, v.handsOn, v.inUse, v.speedMph, v.walkingAsked], ["in use, not moving", false, true, true, 0, false]);
  assert.ok(v.leftLb + v.rightLb > 110);
});

test("upload failures are put in plain words, and nothing in the view is a secret", async () => {
  assert.equal(errorWords(null), null);
  assert.match(errorWords({ kind: "timeout" }), /No answer in time/);
  assert.match(errorWords({ kind: "network", code: "ECONNREFUSED" }), /Could not reach the address/);
  assert.match(errorWords({ kind: "status", status: 401 }), /refused the walker's token/);
  assert.match(errorWords({ kind: "status", status: 404 }), /no ingest function/);
  assert.match(errorWords({ kind: "status", status: 500 }), /status 500/);

  // A server that fails, then refuses: the view says so; samples wait.
  const control = new GuiControl({ liveCfg, startMs: START });
  const device = new LiveDevice({ cfg, defs: definitions, physical: (t) => control.physical(t) });
  const meter = new SessionMeter({ distancePerCountMm: 50, wheelSensors: 2, speedWindowSeconds: 5 });
  let answer = { status: 500, json: { error: "boom" } };
  const runner = new LiveRunner({ device, startMs: START, post: async () => answer, onTick: (d) => meter.after(d) });
  const where = { kind: "hosted", address: "https://abcdefghijklmnopqrst.supabase.co", liveUrl: null, assumedCount: true };
  const view = (s) => guiView({ nowMs: at(s), control, device, runner, meter, where, guiCfg, defs: definitions, deviceCfg });
  for (let s = 0; s < 5; s++) await runner.second(at(s));
  assert.deepEqual(view(4).uploads, { sent: 5, failed: 5, waiting: 5 });
  assert.match(view(4).error, /status 500/);
  assert.equal(view(4).stopped, false);
  assert.equal(view(4).assumedCountMm, 50);
  answer = { status: 401, json: { error: "unknown walker token" } };
  await runner.second(at(5));
  assert.equal(view(5).stopped, true);
  await runner.second(at(6));
  assert.equal(runner.sent, 6, "a refused token is not tried again");
  assert.deepEqual(Object.keys(view(6)).sort(), ["asleep", "assumedCountMm", "error", "handsOn", "idleMinutes", "inUse", "inUseSeconds", "leftLb", "limit", "liveUrl", "mode", "moving", "rightLb", "sessionFeet", "simulated", "speedMph", "speedMps", "state", "stopped", "uploads", "walkingAsked", "where"]);
  assert.deepEqual(view(6).where, { kind: "hosted", address: "https://abcdefghijklmnopqrst.supabase.co" });
});
