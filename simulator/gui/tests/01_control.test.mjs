// The window's control of the live fake device (`npm run sim:gui`), with no clock, no network and
// no browser: simulated seconds through the real LiveDevice and the real upload loop.
//   1. Left alone, it is sim:live: the same uploads, byte for byte.
//   2. Start and Stop change what the device samples and uploads: Stop is a sit-down spike and
//      then hands off, Start a stand-up spike and then walking. The device behaves as the firmware
//      does: not in use, asleep after its idle time, awake again at a wheel count or at its
//      5-second check for weight, so a sleeping walker misses the first seconds of a stand-up.
//   3. A time limit (a hosted project) ends in sleep and silence; more time starts it again.
//   4. The numbers the window shows are the device's own.

import assert from "node:assert/strict";
import { test } from "node:test";
import { definitions, device as deviceCfg, gui as guiCfg, live as liveCfg } from "../../config.mjs";
import { errorWords, GuiControl, guiView, SessionMeter, timeLeftWords } from "../../lib/gui-control.mjs";
import { guiOptions, liveLink } from "../../lib/gui-options.mjs";
import { LiveDevice, livePhysical, liveReading, loopLeadSeconds, loopPlan, spikeOf, spikeSecondFactor } from "../../lib/live-device.mjs";
import { LiveRunner } from "../../lib/live-runner.mjs";

const START = Date.UTC(2026, 11, 29, 15, 0, 0);
const cfg = { ...deviceCfg, firmware: liveCfg.firmware, maxSamplesPerUpload: liveCfg.maxSamplesPerUpload };
const at = (s) => START + s * 1000;

/** The window's device, its control, and a server that accepts everything and keeps what it got. */
function rig({ limitMinutes = null, wheelSensors = 2, loopStartMs = START, where = { kind: "local", address: "the local stack", liveUrl: guiCfg.localLiveUrl, assumedCount: false } } = {}) {
  const control = new GuiControl({ liveCfg, startMs: START, wheelSensors, limitMinutes, loopStartMs });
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

// The highest reading walking can give: the level, its slow rise and the most scatter (config.mjs, live).
const WALK_MAX_LB = liveCfg.walkingLb + 4 + 1.5 * liveCfg.scatterLb;   // 106 + 4 + 7.5 = 117.5

test("Stop and Start: a sit-down spike then hands off, asleep after the idle time; a stand-up spike that the sleeping walker joins at its 5-second check", async () => {
  const gui = rig();
  await gui.run(0, 20);                       // the loop: walking
  assert.equal(gui.view(19).walkingAsked, true);
  assert.equal(gui.control.stop(at(19.4)), true);   // the button, between two seconds
  assert.equal(gui.control.mode, "manual");
  assert.equal(gui.view(19.4).walkingAsked, false, "the button changes at once");
  assert.equal(gui.view(19.4).doing, "sit", "and the window says what he is doing at once");
  await gui.run(20, 400);

  // While walking: every second a sample with wheel counts, moving and in use.
  for (let s = 1; s < 20; s++) {
    const b = gui.during(s);
    assert.deepEqual([b.samples.length, b.now.moving, b.now.in_use], [1, true, true], `second ${s}`);
    assert.ok(b.samples[0].lc >= 9 && b.samples[0].l + b.samples[0].r > 85);
  }
  // After Stop: the sit-down, from the next whole second (20). This occurrence (the one that
  // begins in second 20) is 7 seconds long: seconds 20 to 26. The wheels are still at once; the
  // weight goes over anything walking gives and then drops to hands off.
  const SIT = 7;
  assert.equal(spikeOf(liveCfg, "sit", 20, 20).seconds, SIT);
  const sitTotals = [];
  for (let s = 20; s < 20 + SIT; s++) {
    const b = gui.during(s);
    assert.deepEqual([b.now.lc, b.now.rc, b.now.in_use, b.samples.length], [0, 0, true, 1], `sitting down in second ${s}`);
    assert.equal(gui.control.kindAt(at(s)), "sit");
    sitTotals.push(b.now.l + b.now.r);
  }
  assert.ok(Math.max(...sitTotals) > WALK_MAX_LB, `the sit-down's highest second, ${Math.max(...sitTotals)} lb, is over any walking reading`);
  assert.ok(sitTotals.at(-1) < Math.max(...sitTotals) - 30, "it ends in a drop");
  // Then hands off (about zero pounds, no counts). The wheel still counts as recent for the
  // in-use window, so samples go on that long, with no counts in them.
  const inUseTail = definitions.inUseWindowSeconds - 1;      // 9 more seconds after the last count in second 19
  for (let s = 20; s < 400; s++) {
    const b = gui.during(s);
    if (!b) continue;
    assert.deepEqual([b.now.lc, b.now.rc], [0, 0], `no wheel count in second ${s}`);
    if (s >= 20 + SIT) assert.ok(Math.abs(b.now.l + b.now.r) < 1, `hands off in second ${s}`);
    for (const smp of b.samples) assert.deepEqual([smp.lc, smp.rc], [0, 0]);
    assert.equal(b.now.in_use, s <= 19 + inUseTail, `in use at second ${s}`);
    assert.equal(b.samples.length, s <= 19 + inUseTail ? 1 : 0, `samples at second ${s}`);
    if (s >= 21) assert.equal(b.now.moving, false);
  }
  // Asleep after the idle time, said once, then silence. The sit-down ended (second 26) before
  // the wheel stopped counting as recent (second 28), so the idle time runs from second 28: 148.
  const sleptAt = 19 + inUseTail + deviceCfg.sleepAfterIdleSeconds;
  assert.equal(sleptAt, 148);
  assert.deepEqual([gui.during(sleptAt).now.sleeping, gui.during(sleptAt - 1).now.sleeping], [true, false]);
  assert.ok(gui.during(sleptAt).events.some((e) => e.type === "sleep"));
  assert.equal(gui.uploads.filter((u) => u.s > sleptAt).length, 0, "no uploads while asleep");
  assert.deepEqual([gui.view(399).state, gui.view(399).asleep, gui.view(399).mode], ["asleep", true, "manual"]);
  const walkingSamples = (from, to) => gui.uploads.filter((u) => u.s >= from && u.s < to).flatMap((u) => u.body.samples).filter((s) => s.lc > 0 || s.rc > 0).length;
  assert.equal(walkingSamples(20, 400), 0);

  // Start: he stands up first. This stand-up (it begins in second 400) is 4 seconds long: 400 to
  // 403, wheels still. The walker is asleep and looks for weight every 5 seconds from when it
  // fell asleep: 148, 153, ... 398, 403. So it misses seconds 400 to 402 and wakes in second 403,
  // by load, with the wake event the firmware sends. It recorded 1 second of the 4.
  assert.equal(gui.control.start(at(399.5)), true);
  assert.deepEqual([gui.view(399.5).walkingAsked, gui.view(399.5).doing, gui.view(399.5).state], [true, "stand", "asleep"], "the button answers at once; the device's own word stays");
  assert.equal(spikeOf(liveCfg, "stand", 400, 400).seconds, 4);
  await gui.run(400, 1000);
  for (const s of [400, 401, 402]) assert.equal(gui.during(s), null, `asleep and not looking in second ${s}`);
  const woke = gui.during(403);
  assert.deepEqual(woke.events.map((e) => [e.type, e.data.source]), [["wake", "load"]]);
  assert.deepEqual([woke.now.sleeping, woke.now.moving, woke.now.in_use, woke.now.lc, woke.samples.length], [false, false, true, 0, 1]);
  assert.equal(gui.control.kindAt(at(403)), "stand");
  // He walks from second 404 until stopped: 596 walking seconds to second 999.
  assert.equal(gui.control.kindAt(at(404)), "walk");
  assert.equal(walkingSamples(400, 1000), 596, "walking every second for nearly ten minutes: far past the loop's 90 seconds");
  // Manual walking is the loop's walking: the same model, second for second.
  for (const s of [404, 555, 999]) {
    const model = liveReading(liveCfg, s, "walk", 2);
    const sent = gui.during(s).now;
    assert.deepEqual([sent.lc, sent.rc], [model.lc, model.rc]);
    assert.ok(Math.abs(sent.l - model.l) <= 0.05 && Math.abs(sent.r - model.r) <= 0.05);
    assert.ok(sent.l + sent.r > 85 && sent.l + sent.r < 127 && sent.lc >= 9 && sent.lc <= 17, "inside the loop's walking range");
  }
  assert.equal(gui.device.queue.length, 0);
  assert.equal(gui.device.recorded, gui.uploads.reduce((a, u) => a + u.body.samples.length, 0), "every recorded second was uploaded once");
});

test("a manual spike is the loop's spike: 3 to 8 seconds, the same press the same spike, a push and not a block, no wheel counts", async () => {
  // Start pressed in 60 different seconds, each from hands off with the walker awake (so every
  // second of the stand-up is recorded), then Stop.
  const lengths = { stand: new Set(), sit: new Set() };
  for (let k = 0; k < 60; k++) {
    const press = 40 + k;
    const run = async () => {
      const gui = rig();
      gui.control.stop(at(0));                    // from the loop's walk: a sit-down, then hands off
      await gui.run(0, press);
      gui.control.start(at(press - 0.5));
      await gui.run(press, press + 20);
      gui.control.stop(at(press + 19.5));
      await gui.run(press + 20, press + 32);
      return gui;
    };
    const gui = await run();
    const kinds = Array.from({ length: 32 }, (_, i) => gui.control.kindAt(at(press + i)));
    const standSeconds = kinds.indexOf("walk"), sitSeconds = kinds.lastIndexOf("sit") - 19;
    assert.deepEqual(kinds.slice(0, standSeconds), Array(standSeconds).fill("stand"));
    assert.deepEqual(kinds.slice(standSeconds, 20), Array(20 - standSeconds).fill("walk"));
    assert.deepEqual(kinds.slice(20, 20 + sitSeconds), Array(sitSeconds).fill("sit"));
    assert.deepEqual(kinds.slice(20 + sitSeconds), Array(12 - sitSeconds).fill("idle"));
    for (const n of [standSeconds, sitSeconds]) assert.ok(n >= 3 && n <= 8, `a spike of ${n} seconds`);
    lengths.stand.add(standSeconds); lengths.sit.add(sitSeconds);

    const total = (s) => { const n = gui.during(s).now; return n.l + n.r; };
    const stand = Array.from({ length: standSeconds }, (_, i) => total(press + i));
    const sit = Array.from({ length: sitSeconds }, (_, i) => total(press + 20 + i));
    for (const [name, spike] of [["stand-up", stand], ["sit-down", sit]]) {
      assert.ok(Math.max(...spike) > WALK_MAX_LB, `${name} at ${press}: peak ${Math.max(...spike)} lb is over any walking reading`);
    }
    for (let i = 0; i < 32; i++) {
      const b = gui.during(press + i), spiking = kinds[i] === "stand" || kinds[i] === "sit";
      if (spiking) assert.deepEqual([b.now.lc, b.now.rc, b.now.moving && i !== 20, b.samples.length], [0, 0, false, 1], `second ${press + i}`);
      // Each load cell stays inside what the bench test loads it to, far inside the cell's range.
      assert.ok(b.now.l < 110 && b.now.r < 110 && b.now.l > -2 && b.now.r > -2, `second ${press + i}: ${b.now.l} ${b.now.r}`);
    }
    // The second after the last wheel count still counts as moving (the 2-second window): it is the sit-down's first second.
    assert.equal(gui.during(press + 20).now.moving, true);
    // The same press gives the same spike, to the last digit.
    assert.deepEqual((await run()).uploads, gui.uploads);
  }
  assert.deepEqual([...lengths.stand].sort(), [3, 4, 5, 6, 7, 8], "stand-ups of every length from 3 to 8 seconds");
  assert.deepEqual([...lengths.sit].sort(), [3, 4, 5, 6, 7, 8], "sit-downs of every length from 3 to 8 seconds");
});

test("a sleeping walker and a stand-up: it wakes only at its 5-second check for weight or at a wheel count, so it misses up to 4 seconds", async () => {
  // He stops in second 20; the walker falls asleep in second 148 (the test above) and then looks
  // for weight in seconds 153, 158, ... Start is pressed so that the stand-up begins 0 to 4
  // seconds after a look, in 40 different seconds.
  const seen = [];
  for (let from = 400; from < 440; from++) {
    const gui = rig();
    await gui.run(0, 20);
    gui.control.stop(at(19.5));
    await gui.run(20, from);
    assert.equal(gui.device.asleep, true);
    gui.control.start(at(from - 0.5));
    await gui.run(from, from + 12);
    const spike = spikeOf(liveCfg, "stand", from, from);
    // Worked here from the rule, not from the device: the first look at or after `from`.
    const look = from + ((148 - from) % 5 + 5) % 5;
    const wakeBy = look < from + spike.seconds ? "load" : "wheel";
    const wakeAt = wakeBy === "load" ? look : from + spike.seconds;       // else the first wheel count
    const first = gui.uploads.find((u) => u.s >= from);
    assert.equal(first.s, wakeAt, `stand-up from ${from} for ${spike.seconds} s`);
    assert.deepEqual(first.body.events.map((e) => [e.type, e.data.source]), [["wake", wakeBy]]);
    const recorded = gui.uploads.filter((u) => u.s >= from && u.s < from + spike.seconds).flatMap((u) => u.body.samples).length;
    assert.equal(recorded, from + spike.seconds - Math.min(wakeAt, from + spike.seconds));
    // Was the highest second of the push among those recorded?
    const factors = Array.from({ length: spike.seconds }, (_, i) => spikeSecondFactor(liveCfg, spike, i));
    const peakSecond = factors.indexOf(Math.max(...factors));
    seen.push({ seconds: spike.seconds, missed: spike.seconds - recorded, recorded, peak: wakeAt <= from + peakSecond });
  }
  const missed = seen.map((x) => x.missed);
  assert.equal(Math.min(...missed), 0, "best case: the stand-up begins in a second the walker looks in, and all of it is recorded");
  assert.equal(Math.max(...missed), 4, "worst case: it begins just after a look, and 4 seconds go by unseen");
  assert.ok(seen.some((x) => x.recorded === 0), "a stand-up of 3 or 4 seconds can be missed whole: then the first wheel count wakes it");
  assert.ok(seen.filter((x) => x.recorded === 0).every((x) => x.seconds <= 4));
  assert.ok(seen.some((x) => x.missed === 0 && x.peak) && seen.some((x) => x.recorded > 0 && !x.peak), "with a late look the push's highest second is gone and only its easing tail is recorded");
  // Awake, nothing is missed: the same stand-ups, pressed 60 s after Stop (asleep comes at 148).
  for (let from = 80; from < 85; from++) {
    const gui = rig();
    await gui.run(0, 20);
    gui.control.stop(at(19.5));
    await gui.run(20, from);
    gui.control.start(at(from - 0.5));
    await gui.run(from, from + 12);
    const spike = spikeOf(liveCfg, "stand", from, from);
    assert.equal(gui.uploads.filter((u) => u.s >= from && u.s < from + spike.seconds).flatMap((u) => u.body.samples).length, spike.seconds);
  }
});

test("pressing again in the middle of a spike, and on his feet already", async () => {
  // Start while he leans on the walker in the loop (second 95): he is on his feet, so no stand-up.
  const leaning = rig();
  await leaning.run(0, 96);
  assert.equal(leaning.control.kindAt(at(95)), "lean");
  leaning.control.start(at(95.5));
  await leaning.run(96, 100);
  assert.deepEqual([96, 97].map((s) => leaning.control.kindAt(at(s))), ["walk", "walk"]);
  assert.ok(leaning.during(96).now.lc >= 9);
  // Stop from the lean: a sit-down all the same.
  const sitting = rig();
  await sitting.run(0, 96);
  sitting.control.stop(at(95.5));
  assert.equal(sitting.control.kindAt(at(96)), "sit");

  // Stop half way through a stand-up: he sits back down, a new sit-down spike from the next second.
  const back = rig();
  back.control.stop(at(-0.5));             // pressed just before the first second
  await back.run(0, 60);
  back.control.start(at(59.5));            // the stand-up that begins in second 60 is 5 s long
  await back.run(60, 62);
  assert.deepEqual([back.view(61).doing, back.view(61).walkingAsked], ["stand", true]);
  back.control.stop(at(61.5));
  assert.deepEqual([back.view(61.5).doing, back.view(61.5).walkingAsked], ["sit", false]);
  await back.run(62, 80);
  const sit = spikeOf(liveCfg, "sit", 62, 62);
  assert.deepEqual([61, 62, 62 + sit.seconds - 1, 62 + sit.seconds].map((s) => back.control.kindAt(at(s))), ["stand", "sit", "sit", "idle"]);
  assert.equal(back.uploads.flatMap((u) => u.body.samples).filter((x) => x.lc > 0).length, 0, "he never walked");
  // Start half way through a sit-down: he pushes up again and walks.
  const up = rig();
  await up.run(0, 20);
  up.control.stop(at(19.5));               // the sit-down that begins in second 20 is 7 s long
  await up.run(20, 23);
  up.control.start(at(22.5));
  await up.run(23, 40);
  const stand = spikeOf(liveCfg, "stand", 23, 23);
  assert.deepEqual([22, 23, 23 + stand.seconds - 1, 23 + stand.seconds].map((s) => up.control.kindAt(at(s))), ["sit", "stand", "stand", "walk"]);
  // Stop pressed twice: the sit-down under way goes on, it does not start again.
  const twice = rig();
  await twice.run(0, 20);
  twice.control.stop(at(19.5));
  await twice.run(20, 23);
  twice.control.stop(at(22.5));
  await twice.run(23, 40);
  assert.deepEqual([26, 27].map((s) => twice.control.kindAt(at(s))), ["sit", "idle"], "7 seconds from second 20, as without the second press");
  // A second whose reading is asked for late still gets what happened in it: pressed at 19.4,
  // the sit-down begins in second 20 and second 19 was walking.
  const late = rig();
  await late.run(0, 19);
  late.control.stop(at(19.4));
  assert.equal(late.control.kindAt(at(19)), "walk");
  assert.ok(late.control.physical(at(19)).lc >= 9);
});

test("the switch returns to the loop from its beginning, the stand-up first when he is off the walker, and one wheel sensor stays one", async () => {
  const gui = rig({ wheelSensors: 1 });
  gui.control.stop(at(0));
  await gui.run(0, 30);
  assert.equal(gui.view(29).mode, "manual");
  assert.equal(gui.control.auto(at(29.2)), true);
  // He is off the walker, so the loop begins with its stand-up. The loop restarted in second 30
  // has its own spikes; its stand-up is 8 seconds long, so its first walking second is 38.
  const lead = loopLeadSeconds(liveCfg, 30);
  assert.equal(lead, 8);
  assert.equal(gui.control.loopStartMs, at(38));
  const plan = loopPlan(liveCfg);
  await gui.run(30, 38 + plan.seconds);
  const kinds = [];
  for (let s = 30; s < 38 + plan.seconds; s++) { const k = gui.control.kindAt(at(s)); if (kinds.at(-1) !== k) kinds.push(k); }
  assert.deepEqual(kinds, ["stand", "walk", "lean", "walk", "sit", "idle", "stand"]);
  assert.deepEqual([gui.during(30).now.moving, gui.during(30).now.in_use, gui.during(38).now.moving, gui.during(38 + 100).now.moving, gui.during(38 + 100).now.in_use], [false, true, true, false, true]);
  for (const u of gui.uploads) assert.equal(u.body.now.rc, 0);
  assert.equal(gui.control.apply("dance", at(500), 15), false);

  // Switched back on while he is walking: on his feet, so the loop's walk begins at once, as before.
  const walking = rig();
  await walking.run(0, 10);
  walking.control.start(at(9.5));
  await walking.run(10, 20);
  walking.control.auto(at(19.5));
  assert.equal(walking.control.loopStartMs, at(20));
  await walking.run(20, 25);
  assert.deepEqual([19, 20, 21].map((s) => walking.control.kindAt(at(s))), ["walk", "walk", "walk"]);
});

test("the command's run begins with the loop's stand-up, as sim:live's does", async () => {
  // run-gui.mjs and run-live.mjs both put the loop's first walking second `loopLeadSeconds` after the start: 7 seconds.
  const lead = loopLeadSeconds(liveCfg);
  assert.equal(lead, 7);
  const gui = rig({ loopStartMs: at(lead) });
  await gui.run(0, 1);
  assert.deepEqual([gui.view(0).doing, gui.view(0).walkingAsked, gui.view(0).state, gui.view(0).handsOn], ["stand", true, "in use, not moving", true]);
  await gui.run(1, lead + 1);
  assert.deepEqual([gui.view(lead).doing, gui.view(lead).state], [null, "walking"]);
  await gui.run(lead + 1, lead + 30);
  assert.deepEqual(Array.from({ length: lead + 2 }, (_, s) => gui.control.kindAt(at(s))), [...Array(lead).fill("stand"), "walk", "walk"]);
  // The device was just plugged in, so it is awake and records the whole stand-up.
  const plain = new LiveDevice({ cfg, defs: definitions, physical: (t) => livePhysical(liveCfg, at(lead), t, 2) });
  for (let s = 0; s < lead + 30; s++) {
    plain.tick(at(s));
    const body = plain.takeUpload(at(s));
    plain.confirm(body);
    assert.deepEqual(gui.during(s), body, `second ${s}`);
    assert.equal(body.samples.length, 1);
    assert.deepEqual([body.now.lc > 0, body.now.moving], [s >= lead, s >= lead]);
  }
});

// ---------------------------------------------------------------- 3. the time limit

test("a time limit: he sits down, the walker goes to sleep, the uploads stop for good; more time starts the loop again with its stand-up", async () => {
  const gui = rig({ limitMinutes: 1 });
  await gui.run(0, 60 * 60 * 3);     // three hours with the window left open
  const idle = definitions.inUseWindowSeconds - 1 + deviceCfg.sleepAfterIdleSeconds;   // 129 s: the firmware's own way to sleep
  const last = gui.uploads.at(-1);
  assert.equal(last.s, 59 + idle, "the last upload is the one that says it is asleep");
  assert.equal(last.body.now.sleeping, true);
  assert.ok(last.s <= 60 + 130);
  assert.equal(gui.uploads.filter((u) => u.s >= 60).flatMap((u) => u.body.samples).filter((s) => s.lc > 0).length, 0, "no walking after the limit");
  // He was walking when the minute ended, so he sits down: the sit-down that begins in second 60
  // is 7 seconds long (60 to 66), then hands off. It is over before the wheel stops counting as
  // recent (second 68), so the walker falls asleep when it did before: second 188.
  assert.equal(spikeOf(liveCfg, "sit", 60, 60).seconds, 7);
  assert.deepEqual([59, 60, 66, 67].map((s) => gui.control.kindAt(at(s))), ["walk", "sit", "sit", "idle"]);
  const sitDown = [60, 61, 62, 63, 64, 65, 66].map((s) => gui.during(s).now.l + gui.during(s).now.r);
  assert.ok(Math.max(...sitDown) > WALK_MAX_LB && gui.during(67).now.l + gui.during(67).now.r < 1);
  assert.equal(gui.view(62).doing, "sit");
  assert.equal(gui.uploads.length, last.s + 1, "one upload a second until then, and not one after: no hourly check-in either");
  const v = gui.view(3000);
  assert.deepEqual([v.limit.expired, v.limit.secondsLeft, v.mode, v.walkingAsked, v.asleep], [true, 0, "ended", false, true]);
  // The button does nothing once the time is up.
  assert.equal(gui.control.start(at(3000)), false);
  assert.equal(gui.control.auto(at(3000)), false);
  assert.equal(gui.view(30).limit.secondsLeft, 30);

  // "15 more minutes": the loop starts again with its stand-up, 5 seconds long (seconds `from` to
  // from + 4). The walker has been asleep since second 188 and looks for weight every 5 seconds
  // from then: 10,798 and 10,803 are the looks around `from` (10,800). So it wakes in from + 3, by
  // load, and uploads from then on: 27 uploads. One more went in second `from` itself: the hourly
  // check-ins of seconds 3,788 and 7,388, held back while the time was up (still asleep, no samples).
  const before = gui.uploads.length;
  const from = 60 * 60 * 3;
  assert.equal(gui.control.apply("extend", at(from - 0.5), 15), true);
  assert.equal(loopLeadSeconds(liveCfg, from), 5);
  await gui.run(from, from + 30);
  assert.equal(gui.uploads.length, before + 1 + 27);
  assert.deepEqual([gui.during(from).now.sleeping, gui.during(from).samples.length, gui.during(from).events.map((e) => e.type)], [true, 0, ["check_in", "check_in"]]);
  assert.deepEqual([gui.during(from + 1), gui.during(from + 2)], [null, null]);
  assert.deepEqual(gui.during(from + 3).events.map((e) => [e.type, e.data.source]), [["wake", "load"]]);
  assert.deepEqual([from + 3, from + 4, from + 5].map((s) => [gui.control.kindAt(at(s)), gui.during(s).now.lc > 0]), [["stand", false], ["stand", false], ["walk", true]]);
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
  // and wakes with a wake event at the next stand-up (at its 5-second check for weight).
  const loops = Math.floor(seconds / plan.seconds);
  const sleeps = gui.uploads.filter((u) => u.body.now.sleeping).length;
  const wakes = gui.uploads.flatMap((u) => u.body.events).filter((e) => e.type === "wake").length;
  assert.ok(gui.uploads.flatMap((u) => u.body.events).filter((e) => e.type === "wake").every((e) => e.data.source === "load"), "in the loop the stand-up always wakes it before the first wheel count");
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
  // Walking again, long after the walk gap: a new session from zero. The stand-up that begins in
  // second 330 is 3 seconds long (330 to 332); the walker, asleep since 298, looks for weight in
  // 328 and 333, so it misses all of it and the first wheel count, in second 333, wakes it.
  gui.control.start(at(329.8));
  await gui.run(330, 334);
  assert.deepEqual([330, 331, 332].map((s) => gui.during(s)), [null, null, null]);
  assert.deepEqual(gui.during(333).events.map((e) => [e.type, e.data.source]), [["wake", "wheel"]]);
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
  // Walk 20 s, sit down and hands off 40 s, stand up (5 s, seconds 60 to 64) and walk 15 s: one
  // session, and it never stops being "this session". Spike seconds have no wheel counts, so they
  // add no distance; only the second after the last count is still a walking second.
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

  // A burst of 5 s of walking, after a stand-up of 8 s (seconds 200 to 207, no wheel counts: the
  // window still shows the last session during it). Counted from its first walking second, 208,
  // from zero, as this session...
  assert.equal(spikeOf(liveCfg, "stand", 200, 200).seconds, 8);
  gui.control.start(at(199.5));
  await gui.run(200, 208);
  check(207, "standing up is not walking");
  assert.deepEqual(shown(207), [whole, "Last session"]);
  await gui.run(208, 213);
  check(212, "a burst");
  assert.equal(shown(212)[1], "This session");
  assert.ok(shown(212)[0] > 0 && shown(212)[0] < whole);
  // ...but it was under 10 s (6 walking seconds: 208 to 212 and the second after the last count),
  // so once the gap has passed the last session is the one before it.
  gui.control.stop(at(212.5));
  await gui.run(213, 300);
  check(299, "a burst is not a session");
  assert.deepEqual(shown(299), [whole, "Last session"]);

  // The first ten seconds of a walk never step back. The stand-up before it is 3 s (300 to 302).
  assert.equal(spikeOf(liveCfg, "stand", 300, 300).seconds, 3);
  gui.control.start(at(299.5));
  await gui.run(300, 303);
  check(302, "standing up");
  assert.deepEqual(shown(302), [whole, "Last session"]);
  let before = 0;
  for (let s = 303; s < 318; s++) {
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
  assert.deepEqual(Object.keys(view(6)).sort(), ["asleep", "assumedCountMm", "doing", "error", "handsOn", "idleMinutes", "inUse", "inUseSeconds", "leftLb", "limit", "liveUrl", "loadPollSeconds", "mode", "moving", "rightLb", "sessionFeet", "sessionLabel", "simulated", "speedMph", "speedMps", "state", "stopped", "uploads", "walkingAsked", "where"]);
  assert.deepEqual(view(6).where, { kind: "hosted", address: "https://abcdefghijklmnopqrst.supabase.co" });
});
