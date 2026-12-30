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
import { errorWords, GuiControl, guiView, SessionMeter, timeLeftWords } from "../../lib/gui-control.mjs";
import { guiOptions, liveLink } from "../../lib/gui-options.mjs";
import { LiveDevice, livePhysical, liveReading, loopPlan } from "../../lib/live-device.mjs";
import { LiveRunner } from "../../lib/live-runner.mjs";

const START = Date.UTC(2026, 11, 29, 15, 0, 0);
const cfg = { ...deviceCfg, firmware: liveCfg.firmware, maxSamplesPerUpload: liveCfg.maxSamplesPerUpload };
const at = (s) => START + s * 1000;

/** The window's device, its control, and a server that accepts everything and keeps what it got. */
function rig({ limitMinutes = null, wheelSensors = 2, where = { kind: "local", address: "the local stack", liveUrl: guiCfg.localLiveUrl, assumedCount: false } } = {}) {
  const control = new GuiControl({ liveCfg, startMs: START, wheelSensors, limitMinutes });
  const device = new LiveDevice({ cfg, defs: definitions, physical: (t) => control.physical(t) });
  const meter = new SessionMeter({ distancePerCountMm: 50, wheelSensors, speedWindowSeconds: guiCfg.speedWindowSeconds, walkGapSeconds: definitions.walkGapSeconds, minWalkSeconds: definitions.minWalkSeconds });
  const uploads = [];
  let now = START;
  const runner = new LiveRunner({
    device, startMs: START,
    post: async (body) => { uploads.push({ s: (now - START) / 1000, body }); return { status: 200, json: { accepted: body.samples.length } }; },
    skipUpload: (d) => control.silent(d, now),
    onTick: (d) => meter.after(d),
  });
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
  assert.deepEqual(opt([]), { target: { mode: "local", walkerId: null, minutes: null, wheelSensors: null }, open: true, where: { kind: "local", address: "the local stack", liveUrl: "http://localhost:5173/#/live", assumedCount: false }, limitMinutes: null, noLimit: false });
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

test("--no-limit on a hosted project: it never ends by time, and the walker still sleeps and wakes by its own rules", async () => {
  const read = () => "a".repeat(64);
  const HOSTED = ["--url", "https://abcdefghijklmnopqrst.supabase.co", "--token-file", "t"];
  const options = guiOptions([...HOSTED, "--no-limit"], {}, read, guiCfg);
  assert.deepEqual([options.limitMinutes, options.noLimit, options.where.kind], [null, true, "hosted"]);

  // A day and a bit of the window left open, as the command runs it: 26 hours of seconds.
  const gui = rig({ limitMinutes: options.limitMinutes, where: { ...options.where, noLimit: options.noLimit } });
  const plan = loopPlan(liveCfg);
  const seconds = 26 * 3600;
  await gui.run(0, seconds);
  assert.equal(gui.control.endMs, null);
  for (const s of [0, 899, 900, 901, 3600, 86_400, seconds - 1]) assert.equal(gui.control.expired(at(s)), false, `second ${s}`);
  assert.equal(gui.control.silent(gui.device, at(seconds)), false);
  // It is still the loop, to the last second: exactly what the device with no window sends.
  const plain = new LiveDevice({ cfg, defs: definitions, physical: (t) => livePhysical(liveCfg, START, t, 2) });
  const expected = [];
  for (let s = 0; s < seconds; s++) {
    plain.tick(at(s));
    const body = plain.takeUpload(at(s));
    if (body) { expected.push({ s, body }); plain.confirm(body); }
  }
  assert.deepEqual(gui.uploads.length, expected.length);
  assert.deepEqual(gui.uploads.at(-1), expected.at(-1));
  assert.ok(gui.uploads.at(-1).s >= seconds - plan.seconds, "uploads went on to the end");
  // By the device's own rules: every loop it says it is asleep once, sends nothing while asleep,
  // and wakes with a wake event at the next wheel count.
  const loops = Math.floor(seconds / plan.seconds);
  const sleeps = gui.uploads.filter((u) => u.body.now.sleeping).length;
  const wakes = gui.uploads.flatMap((u) => u.body.events).filter((e) => e.type === "wake").length;
  assert.ok(loops >= 200, `${loops} loops`);
  assert.ok(sleeps >= loops - 1 && sleeps <= loops + 1, `${sleeps} sleeps in ${loops} loops`);
  assert.ok(wakes >= loops - 1 && wakes <= loops + 1, `${wakes} wakes in ${loops} loops`);
  assert.ok(gui.uploads.length < seconds, "nothing is sent while it sleeps");
  // The button and the switch keep working after any length of time.
  assert.equal(gui.control.apply("stop", at(seconds), 15), true);
  assert.equal(gui.control.apply("auto", at(seconds + 1), 15), true);
  // There is no time to add to.
  assert.equal(gui.control.apply("extend", at(seconds + 2), 15), false);

  // The window: "No time limit" where the countdown is, and nothing for a button to say.
  const v = gui.view(seconds - 1);
  assert.deepEqual(v.limit, { none: true, words: "No time limit" });
  assert.equal(v.mode, "auto");
  // The local stack with no limit is as it was: no row at all.
  assert.equal(rig().view(10).limit, null);
  assert.equal(guiOptions(["--no-limit"], {}, read, guiCfg).noLimit, false);
  assert.equal(guiOptions(["--no-limit"], {}, read, guiCfg).limitMinutes, null);
  // Without the option a hosted project keeps its 15 minutes.
  assert.deepEqual([guiOptions(HOSTED, {}, read, guiCfg).limitMinutes, guiOptions(HOSTED, {}, read, guiCfg).noLimit], [15, false]);
});

test("--no-limit together with --minutes is refused, on a hosted project and on the local stack", () => {
  const read = () => "a".repeat(64);
  const HOSTED = ["--url", "https://abcdefghijklmnopqrst.supabase.co", "--token-file", "t"];
  for (const argv of [
    [...HOSTED, "--no-limit", "--minutes", "30"],
    [...HOSTED, "--minutes=30", "--no-limit"],
    ["--minutes", "5", "--no-limit"],
  ]) assert.throws(() => guiOptions(argv, {}, read, guiCfg), /--no-limit and --minutes cannot be used together/, argv.join(" "));
});

test("the countdown's words: a clock under an hour, hours and minutes from an hour up, and the button still adds time", async () => {
  assert.deepEqual([0, 59, 60, 899, 3599].map((s) => timeLeftWords(s, false)), ["Time left 0:00", "Time left 0:59", "Time left 1:00", "Time left 14:59", "Time left 59:59"]);
  // From an hour up: never "600:00".
  assert.deepEqual([3600, 3659, 3660, 35_999, 36_000, 86_400, 172_799].map((s) => timeLeftWords(s, false)),
    ["Time left 1 h 0 min", "Time left 1 h 0 min", "Time left 1 h 1 min", "Time left 9 h 59 min", "Time left 10 h 0 min", "Time left 24 h 0 min", "Time left 47 h 59 min"]);
  assert.equal(timeLeftWords(0, true), "Time is up");
  assert.equal(timeLeftWords(null, false), "No time limit");

  // --minutes 600 on a hosted project: ten hours, read as hours and minutes; "15 more minutes" adds to it.
  const read = () => "a".repeat(64);
  const options = guiOptions(["--url", "https://abcdefghijklmnopqrst.supabase.co", "--token-file", "t", "--minutes", "600"], {}, read, guiCfg);
  assert.deepEqual([options.limitMinutes, options.noLimit], [600, false]);
  const gui = rig({ limitMinutes: options.limitMinutes, where: { ...options.where, noLimit: options.noLimit } });
  await gui.run(0, 61);
  assert.deepEqual([gui.view(0).limit.words, gui.view(60).limit.words, gui.view(60).limit.none], ["Time left 10 h 0 min", "Time left 9 h 59 min", undefined]);
  assert.equal(gui.control.apply("extend", at(60), guiCfg.extendMinutes), true);
  assert.deepEqual([gui.view(60).limit.words, gui.view(60).limit.secondsLeft, gui.view(60).limit.extendMinutes], ["Time left 10 h 14 min", 36_000 - 60 + 900, 15]);
  // At the end it still ends: he stops, the words say so.
  assert.equal(gui.control.expired(at(36_900)), true);
  assert.equal(gui.view(36_900).limit.words, "Time is up");
});

// ---------------------------------------------------------------- 4. the numbers shown

test("the window's numbers are the device's own readings: weight, speed, the session's feet", async () => {
  const gui = rig();
  await gui.run(0, 60);
  const v = gui.view(59), now = gui.during(59).now;
  assert.deepEqual([v.leftLb, v.rightLb], [now.l, now.r], "left and right are the reading that was uploaded");
  assert.deepEqual([v.state, v.moving, v.handsOn, v.inUse, v.asleep, v.simulated], ["walking", true, true, true, false, true]);
  // The session: one walk so far, so every sample uploaded, both wheels' counts averaged,
  // 50 mm a count, in feet. Worked out here from what the server got.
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
  assert.equal(asleep.sessionLabel, "Last session");
  // Walking again, long after the walk gap: a new session from zero.
  gui.control.start(at(329.8));
  await gui.run(330, 334);
  const fresh = gui.uploads.filter((u) => u.s >= 330).flatMap((u) => u.body.samples).reduce((a, s) => a + ((s.lc + s.rc) / 2) * 50, 0);
  assert.equal(gui.view(333).sessionFeet, Math.round(fresh / 304.8));
  assert.ok(gui.view(333).sessionFeet < 12);
  assert.equal(gui.view(333).sessionLabel, "This session");
});

test("the window's session is the Live page's: pauses under the walk gap join, a longer one ends it, under the minimum it is not one", async () => {
  // The database's rule, worked here from what the server got, with nothing of the window's own
  // code: a walking second is a sample with a wheel count in it or in the sample one second before;
  // walking seconds at most 60 s apart are one session; under 10 of them is not a session.
  const GAP = 60, MIN = 10;
  assert.deepEqual([definitions.walkGapSeconds, definitions.minWalkSeconds], [GAP, MIN]);
  function expected(gui, s) {
    const samples = gui.uploads.filter((u) => u.s <= s).flatMap((u) => u.body.samples).map((x) => ({ t: Date.parse(x.t), mm: ((x.lc + x.rc) / 2) * 50, counted: x.lc > 0 || x.rc > 0 }));
    const counted = new Set(samples.filter((x) => x.counted).map((x) => x.t));
    const walking = samples.filter((x) => counted.has(x.t) || counted.has(x.t - 1000));
    const groups = [];
    for (const w of walking) {
      const g = groups.at(-1);
      if (g && w.t - g.lastT <= GAP * 1000) { g.mm += w.mm; g.seconds += 1; g.lastT = w.t; } else groups.push({ mm: w.mm, seconds: 1, lastT: w.t });
    }
    const newest = groups.at(-1);
    if (newest && at(s) - newest.lastT <= GAP * 1000) return [Math.round(newest.mm / 304.8), "This session"];
    const over = groups.filter((g) => g.seconds >= MIN).at(-1);
    return over ? [Math.round(over.mm / 304.8), "Last session"] : [0, "This session"];
  }
  const gui = rig();
  const shown = (s) => [gui.view(s).sessionFeet, gui.view(s).sessionLabel];
  const check = (s, what) => assert.deepEqual(shown(s), expected(gui, s), `${what} (second ${s})`);

  assert.deepEqual(shown(0), [0, "This session"]);
  // Walk 20 s, hands off 40 s, walk 20 s: one session, and it never stops being "this session".
  gui.control.start(at(0));
  await gui.run(0, 20);
  check(19, "walking");
  gui.control.stop(at(19.5));
  await gui.run(20, 60);
  for (const s of [25, 40, 59]) { check(s, "paused under the gap"); assert.equal(shown(s)[1], "This session"); }
  const first = shown(59)[0];
  gui.control.start(at(59.5));
  await gui.run(60, 80);
  check(79, "walking again inside the gap");
  assert.ok(shown(79)[0] > first + 20, "the same session went on: more feet, not from zero");

  // Hands off for good. The last walking second is second 80 (the wheels' last count is in second
  // 79, and the second after it still counts as walking). 60 s later it is still this session; 61 s later it is the last one.
  gui.control.stop(at(79.5));
  await gui.run(80, 200);
  const whole = shown(100)[0];
  for (const s of [100, 139, 140]) { check(s, "inside the gap"); assert.deepEqual(shown(s), [whole, "This session"]); }
  for (const s of [141, 160, 199]) { check(s, "after the gap"); assert.deepEqual(shown(s), [whole, "Last session"]); }

  // A burst of 5 s: counted from its first second, from zero, as this session...
  gui.control.start(at(199.5));
  await gui.run(200, 205);
  check(204, "a burst");
  assert.equal(shown(204)[1], "This session");
  assert.ok(shown(204)[0] > 0 && shown(204)[0] < whole);
  // ...but it was under 10 s, so once the gap has passed the last session is the one before it.
  gui.control.stop(at(204.5));
  await gui.run(205, 300);
  check(299, "a burst is not a session");
  assert.deepEqual(shown(299), [whole, "Last session"]);

  // The first ten seconds of a walk never step back.
  gui.control.start(at(299.5));
  let before = 0;
  for (let s = 300; s < 315; s++) {
    await gui.run(s, s + 1);
    check(s, "the first seconds");
    assert.ok(shown(s)[0] >= before && shown(s)[1] === "This session", `second ${s}`);
    before = shown(s)[0];
  }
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
  const meter = new SessionMeter({ distancePerCountMm: 50, wheelSensors: 2, speedWindowSeconds: 5, walkGapSeconds: definitions.walkGapSeconds, minWalkSeconds: definitions.minWalkSeconds });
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
  assert.deepEqual(Object.keys(view(6)).sort(), ["asleep", "assumedCountMm", "error", "handsOn", "idleMinutes", "inUse", "inUseSeconds", "leftLb", "limit", "liveUrl", "mode", "moving", "rightLb", "sessionFeet", "sessionLabel", "simulated", "speedMph", "speedMps", "state", "stopped", "uploads", "walkingAsked", "where"]);
  assert.deepEqual(view(6).where, { kind: "hosted", address: "https://abcdefghijklmnopqrst.supabase.co" });
});
