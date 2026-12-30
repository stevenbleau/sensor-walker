// The live fake device (`npm run sim:live`; Steven, 2026-12-29), with the sit-to-stand spikes of
// 2026-12-30: every stretch of use begins with a stand-up spike and ends with a sit-down spike.
//   1. Pure: the loop (a walk, a pause leaning on the walker, a sit-down, hands off, sleep, a
//      stand-up that wakes it), `now` in every upload, samples only while in use, nothing lost
//      when uploads fail; the spikes; the walks and the lean exactly as before the spikes.
//   2. Pure: where it may send. Never a token on the command line, never a secret key.
//   3. The real command against the local stack, in real time: the default target (a simulated
//      walker on the local stack) and the remote path (any ingest URL plus a walker token in a
//      file or in the environment). Its data is flagged simulated and sim:delete's function removes it.
//      A whole loop through the local `ingest`, and what the summaries make of the spikes.
// The browser test that it feeds the Live page is web/tests/e2e/13-live.spec.ts.

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { definitions, device as deviceCfg, live as liveCfg } from "../config.mjs";
import { LiveDevice, livePhysical, liveReading, loopLeadSeconds, loopPlan, loopSpikeAt, phaseAt, spikeOf, spikeSecondFactor, spikeShape } from "../lib/live-device.mjs";
import { checkToken, ingestUrl, parseArgs, resolveTarget } from "../lib/live-target.mjs";
import { connect, createSimulatedWalker, postIngest, repoRoot, sha256Hex, stack } from "../lib/stack.mjs";

const START = Date.UTC(2026, 11, 29, 15, 0, 0);
const cfg = { ...deviceCfg, firmware: liveCfg.firmware, maxSamplesPerUpload: liveCfg.maxSamplesPerUpload };
const makeDevice = (wheelSensors = 2) => new LiveDevice({ cfg, defs: definitions, physical: (t) => livePhysical(liveCfg, START, t, wheelSensors) });

// ---------------------------------------------------------------- 1. the loop (pure)

// The highest reading walking can give: the level, its slow rise and the most scatter (config.mjs, live).
const WALK_MAX_LB = liveCfg.walkingLb + 4 + 1.5 * liveCfg.scatterLb;   // 106 + 4 + 7.5 = 117.5
// One load cell's limits. The cell is a 200 kg cell, 441 lb (plan section 4); the firmware flags
// a reading beyond 600 lb as out of range (firmware/include/config.h); `ingest` refuses beyond
// 2,000 lb (supabase/functions/ingest/validate.ts). The bench test loads each cell to 110 lb
// (plan section 10, milestone 6), and the simulator stays inside that.
const CELL_LB = 441, BENCH_LB = 110;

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
    } else if (p.phase === "sit" || p.phase === "stand") {
      // The hands-off phase begins with the sit-down and ends with the next loop's stand-up.
      assert.equal(phaseAt(liveCfg, s).kind, "idle");
      assert.ok(total > 4 && total < 200, `a spike reads weight: ${total}`);
      assert.deepEqual([p.lc, p.rc], [0, 0]);
    } else {
      assert.ok(Math.abs(total) < 1, "hands off reads about zero");
      assert.deepEqual([p.lc, p.rc], [0, 0]);
    }
  }
  // In this loop the sit-down is seconds 170 to 174 and the stand-up 340 to 344; between them, hands off.
  const phases = [];
  for (let s = 0; s < plan.seconds; s++) { const k = at(s).phase; if (phases.at(-1)?.[0] !== k) phases.push([k, s]); }
  assert.deepEqual(phases, [["walk", 0], ["lean", 90], ["walk", 110], ["sit", 170], ["idle", 175], ["stand", 340]]);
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

  // One upload a second while awake, each with the current reading: from the start until it
  // falls asleep (second 298), and again from the wake (below).
  const awake = uploads.filter((u) => !u.body.now.sleeping);
  assert.ok(awake.length > 290);
  for (let i = 1; i < awake.length; i++) {
    if (awake[i].s < 298 || awake[i - 1].s >= 343) assert.equal(awake[i].s - awake[i - 1].s, 1, `no upload in second ${awake[i].s - 1}`);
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

  // The next loop's stand-up wakes it, by the device's own rule. The stand-up is seconds 340 to
  // 344. Asleep since 298, the device looks for weight every 5 seconds: 338 (nothing yet), 343.
  // So it wakes in second 343, by load, having missed 340 to 342, and the first wheel count comes
  // in second 345.
  const woke = uploads.find((u) => u.s > sleptAt);
  assert.equal(woke.s, 343);
  assert.deepEqual([woke.body.now.sleeping, woke.body.now.moving, woke.body.now.in_use, woke.body.samples.length], [false, false, true, 1]);
  assert.deepEqual(woke.body.events.map((e) => [e.type, e.data.source]), [["wake", "load"]]);
  assert.deepEqual([during(344).now.moving, during(plan.seconds).now.moving, during(plan.seconds).now.lc > 0], [false, true, true]);
  assert.equal(device.recorded, uploads.reduce((a, u) => a + u.body.samples.length, 0));
});

// ---------------------------------------------------------------- 1b. the sit-to-stand spikes (pure)

const fixture = JSON.parse(readFileSync(new URL("./fixtures/main-loop.json", import.meta.url), "utf8"));

test("the loop's walks, its lean and its hands-off seconds read exactly as before the spikes (main's own values)", () => {
  // The fixture is main's livePhysical for one loop, written out before the spikes existed.
  const plan = loopPlan(liveCfg);
  assert.equal(fixture.twoWheelSensors.length, plan.seconds);
  for (const key of Object.keys(fixture.live)) assert.deepEqual(liveCfg[key], fixture.live[key], `config live.${key} is main's`);
  for (const [wheels, rows] of [[2, fixture.twoWheelSensors], [1, fixture.oneWheelSensor]]) {
    let same = 0;
    const changed = [];
    for (let s = 0; s < plan.seconds; s++) {
      const p = livePhysical(liveCfg, START, START + s * 1000, wheels);
      const [l, r, lc, rc, phase] = rows[s];
      if (p.phase === "sit" || p.phase === "stand") { changed.push(s); assert.equal(phase, "idle", `second ${s} was hands off on main`); continue; }
      assert.deepEqual([p.l, p.r, p.lc, p.rc, p.phase], [l, r, lc, rc, phase], `second ${s}, ${wheels} wheel sensor(s)`);
      same += 1;
    }
    // Every walking and leaning second (0 to 169) is main's, and so is hands off (175 to 339).
    assert.deepEqual(changed, [170, 171, 172, 173, 174, 340, 341, 342, 343, 344]);
    assert.equal(same, 335);
  }
  // In every later loop too: seconds 0 to 169 of the loop never hold a spike, and neither does the lean.
  for (let s = 0; s < plan.seconds * 50; s++) {
    const inLoop = s % plan.seconds, p = livePhysical(liveCfg, START, START + s * 1000, 2);
    if (inLoop < 170) assert.equal(p.phase, fixture.twoWheelSensors[inLoop][4], `second ${s}`);
    if (p.phase === "lean") assert.equal(loopSpikeAt(liveCfg, s), null);
  }
  // Manual walking is still that walking: the same function for any second.
  for (const s of [0, 45, 89, 110, 169]) {
    const p = liveReading(liveCfg, s, "walk", 2);
    assert.deepEqual([p.l, p.r, p.lc, p.rc], fixture.twoWheelSensors[s].slice(0, 4));
  }
});

test("every spike lasts 3 to 8 seconds, the lengths and peaks differ from one to the next, and the same occurrence repeats exactly", () => {
  const plan = loopPlan(liveCfg);
  const at = (s) => livePhysical(liveCfg, START, START + s * 1000, 2);
  const LOOPS = 300;
  // Found by reading the loop second by second, not by asking the code how long its spikes are.
  const spikes = [];
  let open = null;
  for (let s = -10; s < plan.seconds * LOOPS; s++) {
    const p = at(s);
    if (open && open.kind !== p.phase) { spikes.push(open); open = null; }
    if (p.phase !== "sit" && p.phase !== "stand") continue;
    open ??= { kind: p.phase, from: s, readings: [] };
    open.readings.push(p);
  }
  const stands = spikes.filter((x) => x.kind === "stand"), sits = spikes.filter((x) => x.kind === "sit");
  assert.deepEqual([stands.length, sits.length], [LOOPS, LOOPS], "one stand-up and one sit-down in every loop");
  assert.deepEqual([liveCfg.spike.seconds, liveCfg.spike.peakFactor], [[3, 8], [1.4, 1.8]]);

  for (const group of [stands, sits]) {
    const lengths = group.map((x) => x.readings.length);
    for (const n of lengths) assert.ok(n >= 3 && n <= 8, `a spike of ${n} seconds`);
    assert.deepEqual([...new Set(lengths)].sort(), [3, 4, 5, 6, 7, 8], "every length from 3 to 8 seconds occurs");
    // Not a fixed pattern: neighbours differ more often than not, and no length takes over.
    const changes = lengths.filter((n, i) => i && n !== lengths[i - 1]).length;
    assert.ok(changes > LOOPS * 0.7, `${changes} of ${LOOPS - 1} neighbours differ in length`);
    for (const n of [3, 4, 5, 6, 7, 8]) assert.ok(lengths.filter((x) => x === n).length > LOOPS / 12, `length ${n} is not rare`);
  }
  // Where they are: the sit-down right after the last walking second, the stand-up right before the first.
  for (const x of sits) assert.equal(((x.from % plan.seconds) + plan.seconds) % plan.seconds, 170);
  for (const x of stands) assert.equal((((x.from + x.readings.length) % plan.seconds) + plan.seconds) % plan.seconds, 0);

  const peaks = [];
  for (const x of spikes) {
    const totals = x.readings.map((p) => p.l + p.r);
    const peak = Math.max(...totals);
    peaks.push(peak);
    // The peak is above anything walking reads, and each cell stays inside its limits.
    assert.ok(peak > WALK_MAX_LB, `${x.kind} at ${x.from}: peak ${peak} lb`);
    assert.ok(peak < liveCfg.walkingLb * liveCfg.spike.peakFactor[1] + 1.5 * liveCfg.scatterLb, `peak ${peak} lb is within the configured factor`);
    for (const p of x.readings) {
      assert.deepEqual([p.lc, p.rc], [0, 0], "the wheels do not turn during a spike");
      assert.ok(p.l < BENCH_LB && p.r < BENCH_LB && BENCH_LB < CELL_LB, `a cell reads ${Math.max(p.l, p.r)} lb`);
      assert.ok(p.l > p.r * 0.9 && p.l < p.r * 1.3, "the usual left and right share");
    }
    // A stand-up ends near the walking level; a sit-down starts near it and ends in a drop.
    if (x.kind === "stand") assert.ok(totals.at(-1) > 95 && totals.at(-1) < peak, `a stand-up ends at ${totals.at(-1)} lb`);
    else assert.ok(totals[0] > 95 && totals[0] < 140 && totals.at(-1) < peak - 30, `a sit-down goes ${totals[0]} ... ${totals.at(-1)} lb`);
    // The same occurrence gives the same spike, to the last digit.
    assert.deepEqual(x.readings, x.readings.map((_, i) => at(x.from + i)));
  }
  const rounded = new Set(peaks.map((p) => Math.round(p)));
  assert.ok(rounded.size > 30, `the peaks vary: ${rounded.size} different whole pounds`);
  assert.ok(Math.min(...peaks) < 140 && Math.max(...peaks) > 180, `from ${Math.min(...peaks)} to ${Math.max(...peaks)} lb`);

  // The second-to-second scatter is the usual one: against the smooth push, readings sit within 1.5 x scatterLb.
  for (const x of spikes.slice(0, 100)) {
    const spike = loopSpikeAt(liveCfg, x.from);
    assert.deepEqual([spike.kind, spike.from, spike.seconds], [x.kind, x.from, x.readings.length]);
    x.readings.forEach((p, i) => {
      const off = p.l + p.r - liveCfg.walkingLb * spikeSecondFactor(liveCfg, spike, i);
      assert.ok(Math.abs(off) <= 1.5 * liveCfg.scatterLb, `scatter ${off}`);
    });
  }
  // A restarted loop (the window's switch) has spikes of its own, and repeats them too.
  assert.notDeepEqual([0, 1, 2, 3, 4, 5].map((k) => loopSpikeAt(liveCfg, 170 + k * plan.seconds, 1000).seconds), [0, 1, 2, 3, 4, 5].map((k) => loopSpikeAt(liveCfg, 170 + k * plan.seconds).seconds));
  assert.deepEqual(loopSpikeAt(liveCfg, 171, 1000), loopSpikeAt(liveCfg, 171, 1000));
  assert.deepEqual(spikeOf(liveCfg, "stand", 400, 400), spikeOf(liveCfg, "stand", 400, 400));
});

test("a spike is a push, not a square block: a fast rise, a peak, an easing fall (stand-up); an easing rise, a peak, a fast drop (sit-down)", () => {
  // The smooth curve, without scatter, for every length and the lowest and highest peak.
  for (const seconds of [3, 4, 5, 6, 7, 8]) for (const peak of liveCfg.spike.peakFactor) {
    for (const kind of ["stand", "sit"]) {
      const spike = { kind, from: 0, seconds, peak };
      const f = Array.from({ length: seconds }, (_, i) => spikeSecondFactor(liveCfg, spike, i));
      const top = f.indexOf(Math.max(...f));
      // One hump: up to the highest second, down after it, and no two neighbouring seconds equal.
      for (let i = 1; i <= top; i++) assert.ok(f[i] > f[i - 1], `${kind} ${seconds} s rises to its peak: ${f}`);
      for (let i = top + 1; i < seconds; i++) assert.ok(f[i] < f[i - 1], `${kind} ${seconds} s falls after its peak: ${f}`);
      // A one-second sample is the mean of that second, so it is a little under the push's own highest moment.
      assert.ok(f[top] <= peak && f[top] > 1 + (peak - 1) * 0.7, `${kind} ${seconds} s: highest second ${f[top]} of a peak ${peak}`);
      assert.ok(f[top] * liveCfg.walkingLb - 1.5 * liveCfg.scatterLb > WALK_MAX_LB, "even with the most scatter against it, over any walking reading");
      if (kind === "stand") {
        assert.ok(top < seconds / 2, `the peak comes early: second ${top} of ${seconds}`);
        assert.ok(f.at(-1) >= 1 && f.at(-1) < 1.12, `it eases down to the walking level: ${f.at(-1)}`);
        assert.ok(f[0] > 0.3, "the first second already reads far over 4 lb on a leg");
      } else {
        assert.ok(top >= (seconds - 1) / 2, `the peak comes late: second ${top} of ${seconds}`);
        assert.ok(f[0] >= 1 && f[0] < 1.2, `it starts at the walking level: ${f[0]}`);
        assert.ok(f.at(-1) < f[top] * 0.75, `it ends in a drop: ${f.at(-1)} after ${f[top]}`);
      }
    }
    // The curve itself: 0 to the peak to 1 (stand-up), 1 to the peak to 0 (sit-down).
    const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
    near(spikeShape(liveCfg, "stand", peak, 0), 0);
    near(spikeShape(liveCfg, "stand", peak, liveCfg.spike.standPeakAt), peak);
    near(spikeShape(liveCfg, "stand", peak, 1), 1);
    near(spikeShape(liveCfg, "sit", peak, 0), 1);
    near(spikeShape(liveCfg, "sit", peak, liveCfg.spike.sitPeakAt), peak);
    near(spikeShape(liveCfg, "sit", peak, 1), 0);
  }
});

test("asleep when he stands up: the device wakes only at its 5-second check for weight, so it misses the first seconds of the spike", () => {
  // 300 loops through the real device. Nothing here asks the device when it woke: the expected
  // second comes from its rule. Asleep in loop second 298 (2 minutes after second 178, the last
  // in use), it looks in loop seconds 303, 308, ... 338, 343. A stand-up of n seconds begins in
  // loop second 345 - n:
  //   n = 8 begins 337, seen 338: misses 1      n = 5 begins 340, seen 343: misses 3
  //   n = 7 begins 338, seen 338: misses 0      n = 4 begins 341, seen 343: misses 2
  //   n = 6 begins 339, seen 343: misses 4      n = 3 begins 342, seen 343: misses 1
  const MISSED = { 8: 1, 7: 0, 6: 4, 5: 3, 4: 2, 3: 1 };
  const device = makeDevice();
  const plan = loopPlan(liveCfg);
  const LOOPS = 300;
  const sent = new Map();
  let sleptAt = null;
  const sleeps = [], wakes = [];
  for (let s = 0; s < plan.seconds * LOOPS; s++) {
    const t = START + s * 1000;
    device.tick(t);
    const body = device.takeUpload(t);
    if (!body) continue;
    device.confirm(body);
    for (const smp of body.samples) sent.set((Date.parse(smp.t) - START) / 1000, smp);
    if (body.now.sleeping && sleptAt === null) { sleptAt = s; sleeps.push(s); }
    for (const e of body.events) if (e.type === "wake") { wakes.push({ s, source: e.data.source, sleptAt }); sleptAt = null; }
  }
  assert.equal(wakes.length, LOOPS, "one wake in every loop, at the stand-up that ends it");
  const seen = new Set();
  wakes.forEach((w, i) => {
    const loop = i + 1, origin = loop * plan.seconds;
    assert.equal(w.sleptAt, origin - plan.seconds + 298, "asleep 2 minutes after the last second in use");
    const spike = loopSpikeAt(liveCfg, origin - 1);
    const from = origin - spike.seconds;
    const missed = MISSED[spike.seconds];
    assert.equal(w.s, from + missed, `loop ${loop}: a stand-up of ${spike.seconds} s from ${from}`);
    assert.equal((w.s - w.sleptAt) % deviceCfg.loadPollSeconds, 0, "it woke in a second in which it looks");
    assert.equal(w.source, "load");
    // Recorded: every second of the stand-up from the wake on, and none before it.
    for (let s = from; s < origin; s++) assert.equal(sent.has(s), s >= w.s, `second ${s} of the stand-up`);
    seen.add(spike.seconds);
  });
  assert.deepEqual([...seen].sort(), [3, 4, 5, 6, 7, 8]);
  // The sit-down is recorded whole every time: the device is awake and in use when it begins.
  for (let loop = 0; loop < LOOPS; loop++) {
    const spike = loopSpikeAt(liveCfg, loop * plan.seconds + 170);
    for (let i = 0; i < spike.seconds; i++) assert.ok(sent.has(spike.from + i));
  }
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
  // The run begins with the loop's stand-up: 7 seconds with weight and no wheel counts, the device
  // awake from the start so that every second of it is recorded, then walking.
  assert.equal(loopLeadSeconds(liveCfg), 7);
  assert.deepEqual(samples.map((x) => x.lc > 0), samples.map((_, i) => i >= 7));
  assert.ok(samples.slice(0, 7).every((x) => x.rc === 0 && x.l > 4));
  assert.ok(Math.max(...samples.slice(0, 7).map((x) => x.l + x.r)) > WALK_MAX_LB, "the stand-up's highest second is over any walking reading");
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

  // 12 seconds: the stand-up (7 s, no wheel counts) and then walking.
  const byFile = await runLive(["--url", s.API_URL, "--token-file", tokenFile, "--wheel-sensors", "1", "--minutes", "0.2"], {});
  assert.equal(byFile.status, 0, byFile.out);
  assert.match(byFile.out, new RegExp(`Uploads to ${s.API_URL}/functions/v1/ingest`));
  assert.ok(!byFile.out.includes(walker.token), "the token was printed");
  for (const key of [s.SERVICE_ROLE_KEY, s.SECRET_KEY].filter(Boolean)) assert.ok(!byFile.out.includes(key));
  let samples = await sampleRows(walker.id);
  assert.ok(samples.length >= 11 && samples.length <= 14, String(samples.length));
  assert.ok(samples.every((x) => x.rc === 0), "one wheel sensor: the other count is 0");
  assert.deepEqual(samples.map((x) => x.lc >= 9), samples.map((_, i) => i >= 7), "seven seconds of standing up, then walking");
  const first = await liveRow(walker.id);
  assert.ok(first && Date.now() - first.received_at.getTime() < 5000);
  // The token was not changed: the remote path has no database access at all.
  assert.equal((await db.query("select token_hash from public.walkers where id = $1", [walker.id])).rows[0].token_hash, sha256Hex(walker.token));

  // The same with the token in the environment, and the full ingest address.
  const byEnv = await runLive(["--url", `${s.API_URL}/functions/v1/ingest`, "--wheel-sensors", "1", "--minutes", "0.1"], { env: { WALKER_TOKEN: walker.token } });
  assert.equal(byEnv.status, 0, byEnv.out);
  assert.ok(!byEnv.out.includes(walker.token));
  samples = await sampleRows(walker.id);
  assert.ok(samples.length >= 16, String(samples.length));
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

test("a whole loop through the local ingest: every upload is accepted, and the summaries count the spikes by the plan's own rules", async () => {
  const walker = await createSimulatedWalker(db, { label: `Simulated spike loop ${Date.now()}`, timeZone: "UTC" });
  const plan = loopPlan(liveCfg);
  const lead = loopLeadSeconds(liveCfg);                      // 7: the run begins with the stand-up
  // The loop's first walking second, 6 minutes ago, so that nothing is stamped in the future.
  const origin = Math.floor(Date.now() / 1000) * 1000 - 360_000;
  const device = new LiveDevice({ cfg, defs: definitions, physical: (t) => livePhysical(liveCfg, origin, t, 2) });
  const samples = [];
  let uploads = 0;
  for (let s = -lead; s < plan.seconds; s++) {
    const t = origin + s * 1000;
    device.tick(t);
    const body = device.takeUpload(t);
    if (!body) continue;
    const res = await postIngest(walker.token, body);
    assert.equal(res.status, 200, `second ${s}: ${res.text}`);
    assert.equal(res.json.accepted, body.samples.length, `second ${s}`);
    device.confirm(body);
    uploads += 1;
    for (const smp of body.samples) samples.push({ s: (Date.parse(smp.t) - origin) / 1000, ...smp, total: Math.max(smp.l, 0) + Math.max(smp.r, 0) });
  }
  // Awake from second -7 to the sleeping upload in 298, then awake again from 343: 306 + 2 uploads.
  assert.equal(uploads, 308);
  const stored = await sampleRows(walker.id);
  assert.equal(stored.length, samples.length);
  assert.deepEqual(stored.map((x) => [x.t.getTime(), x.l, x.r, x.lc, x.rc]), samples.map((x) => [Date.parse(x.t), x.l, x.r, x.lc, x.rc]));
  // Recorded: the first stand-up whole (-7 to -1), seconds 0 to 169, the sit-down (170 to 174),
  // hands off while the wheel still counts as recent (175 to 178), and of the second stand-up
  // (340 to 344) only 343 and 344: 7 + 170 + 5 + 4 + 2.
  assert.deepEqual(samples.map((x) => x.s), [...Array.from({ length: 186 }, (_, i) => i - 7), 343, 344]);
  assert.ok(stored.every((x) => x.l < BENCH_LB && x.r < BENCH_LB), "every cell reading is inside the bench range");

  // Plan section 5, worked here by hand from what was sent. Moving: a wheel counted in this second
  // or the one before. So the walking seconds are 0 to 89, 90 (the lean's first second), 110 to
  // 169 and 170: the sit-down's FIRST second, because the last wheel count was one second before.
  const counted = new Set(samples.filter((x) => x.lc > 0 || x.rc > 0).map((x) => x.s));
  const walking = samples.filter((x) => counted.has(x.s) || counted.has(x.s - 1));
  assert.deepEqual(walking.map((x) => x.s), [...Array.from({ length: 91 }, (_, i) => i), ...Array.from({ length: 61 }, (_, i) => 110 + i)]);
  const spikeSeconds = samples.filter((x) => x.s < 0 || (x.s >= 170 && x.s <= 174) || x.s >= 340);
  assert.equal(spikeSeconds.length, 7 + 5 + 2);
  assert.deepEqual(walking.filter((x) => spikeSeconds.includes(x)).map((x) => x.s), [170], "of the spikes' seconds exactly one is a walking second");

  const walks = (await db.query("select started_at, ended_at, walking_seconds, weight_sum_lb, peak_weight_lb, distance_mm from public.walks where walker_id = $1 order by started_at", [walker.id])).rows;
  assert.equal(walks.length, 1, "the lean (20 s) is under the walk gap: one walk");
  const [walk] = walks;
  // The session's length: from the first wheel count to the second after the last. The stand-up before it is not in it.
  assert.deepEqual([walk.started_at.getTime(), walk.ended_at.getTime(), walk.walking_seconds], [origin, origin + 170_000, 152]);
  const sum = walking.reduce((a, x) => a + x.total, 0);
  assert.ok(Math.abs(walk.weight_sum_lb - sum) < 0.05, `the average weight's sum: ${walk.weight_sum_lb} against ${sum}`);
  // Peak weight is the highest WALKING second, so the spikes' peaks are not in it ...
  const walkingPeak = Math.max(...walking.map((x) => x.total));
  assert.ok(Math.abs(walk.peak_weight_lb - walkingPeak) < 0.05);
  const spikePeak = Math.max(...spikeSeconds.map((x) => x.total));
  assert.ok(spikePeak > walk.peak_weight_lb + 20, `the highest spike second, ${spikePeak} lb, is not the peak weight (${walk.peak_weight_lb} lb)`);
  // ... except for that one second, 170, which reads about the walking level (the sit-down has only begun).
  const s170 = samples.find((x) => x.s === 170).total;
  assert.ok(s170 > 95 && s170 < 140, `second 170 reads ${s170} lb`);
  // Without the spikes that second was hands off (about 0 lb, main's value) and counted all the
  // same, so the average was 151 walking readings and a zero over 152; now it is 152 readings.
  assert.ok(Math.abs(fixture.twoWheelSensors[170][0] + fixture.twoWheelSensors[170][1]) < 1);
  const before = (sum - s170) / 152, now = sum / 152;
  assert.ok(now - before > 0.6 && now - before < 0.95, `this walk's average is ${now.toFixed(2)} lb; with a hands-off second 170 it was ${before.toFixed(2)} lb`);

  // Active time counts every second in use, so it holds all 14 recorded spike seconds: 188 in all.
  const minutes = (await db.query(
    "select sum(active_seconds)::int as active, sum(walking_seconds)::int as walking, sum(weight_sum_left_lb + weight_sum_right_lb)::float8 as weight, max(peak_weight_lb)::float8 as peak from public.minute_summaries where walker_id = $1", [walker.id])).rows[0];
  assert.deepEqual([minutes.active, minutes.walking], [188, 152]);
  assert.ok(Math.abs(minutes.weight - sum) < 0.05 && Math.abs(minutes.peak - walkingPeak) < 0.05);
  await db.query("delete from public.walkers where id = $1", [walker.id]);
});
