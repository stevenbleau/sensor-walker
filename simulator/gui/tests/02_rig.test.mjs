// The walking man's arithmetic (simulator/gui/rig.js), checked without a browser: what a person
// would otherwise have to judge frame by frame.

import assert from "node:assert/strict";
import { test } from "node:test";
import { footAt, GAIT, JOINTS, Motion, pose, transformOf, twoBone, WALKER } from "../rig.js";

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const STEPS = 400;
const phases = Array.from({ length: STEPS }, (_, i) => i / STEPS);

test("a foot on the floor moves back at exactly the floor's speed, flat, until the heel lifts: it does not slide", () => {
  const perStep = GAIT.strideUnits / STEPS;
  for (let i = 0; i < STEPS - 1; i++) {
    const a = footAt(phases[i]), b = footAt(phases[i + 1]);
    if (!(a.onFloor && b.onFloor)) continue;
    if (phases[i + 1] <= GAIT.heelOffFrom) {
      assert.ok(Math.abs((a.ankle[0] - b.ankle[0]) - perStep) < 1e-9, `the ankle slid at ${phases[i]}`);
      assert.deepEqual([a.ankle[1], a.pitch, b.pitch], [0, 0, 0]);
    }
    // Heel up or not, the ball of the foot stays on the floor and goes back with it.
    const ball = (f) => { const c = Math.cos(f.pitch * Math.PI / 180), s = Math.sin(f.pitch * Math.PI / 180); return [f.ankle[0] + GAIT.ball[0] * c - GAIT.ball[1] * s, f.ankle[1] + GAIT.ball[0] * s + GAIT.ball[1] * c]; };
    assert.ok(Math.abs((ball(a)[0] - ball(b)[0]) - perStep) < 1e-6, `the ball of the foot slid at ${phases[i]}`);
    assert.ok(Math.abs(ball(a)[1] - GAIT.ball[1]) < 1e-6, `the ball of the foot left the floor at ${phases[i]}`);
  }
  // On the floor for the stance share of the cycle, so both feet are down twice a cycle.
  const down = phases.filter((p) => footAt(p).onFloor).length / STEPS;
  assert.ok(Math.abs(down - GAIT.stance) < 0.01);
  assert.ok(GAIT.stance > 0.5, "a walk, not a run: there is always a foot on the floor");
});

test("the swinging foot leaves and lands without a jump, never goes under the floor, and clears it", () => {
  let highest = 0;
  for (let i = 0; i < STEPS; i++) {
    const a = footAt(phases[i]), b = footAt(phases[(i + 1) % STEPS]);
    assert.ok(dist(a.ankle, b.ankle) < GAIT.strideUnits / STEPS * 4, `the foot jumped at ${phases[i]}`);
    assert.ok(Math.abs(a.pitch - b.pitch) < 1.5, `the foot snapped round at ${phases[i]}`);
    assert.ok(a.ankle[1] <= 1e-9, `the ankle went under its standing height at ${phases[i]}`);
    highest = Math.max(highest, -a.ankle[1]);
  }
  assert.ok(highest > 20 && highest < 80, `the foot lifts a little: ${highest}`);
});

test("in every frame the legs reach their feet, the knees bend forward, and no bone changes length", () => {
  const thigh = { R: dist(JOINTS.hip.R, JOINTS.knee.R), L: dist(JOINTS.hip.L, JOINTS.knee.L) };
  const calf = { R: dist(JOINTS.knee.R, JOINTS.ankle.R), L: dist(JOINTS.knee.L, JOINTS.ankle.L) };
  for (const walk of [0, 0.5, 1]) for (const hands of [0, 1]) for (const phase of phases) {
    const { points, parts } = pose({ phase, walk, hands });
    for (const side of ["R", "L"]) {
      assert.equal(points[`${side}_reached`], true, `${side} leg cannot reach its foot at phase ${phase}, walk ${walk}`);
      assert.ok(Math.abs(dist(points[`${side}_hip`], points[`${side}_knee`]) - thigh[side]) < 1e-6);
      assert.ok(Math.abs(dist(points[`${side}_knee`], points[`${side}_ankle`]) - calf[side]) < 1e-6);
      // The knee is never behind the line from hip to ankle (it would bend backwards).
      const [h, k, a] = [points[`${side}_hip`], points[`${side}_knee`], points[`${side}_ankle`]];
      const cross = (a[0] - h[0]) * (k[1] - h[1]) - (a[1] - h[1]) * (k[0] - h[0]);
      assert.ok(cross <= 1e-6, `${side} knee bends backwards at phase ${phase}`);
      // The calf's group is put where the thigh's knee is: the leg cannot come apart at the joint.
      const c = parts[`${side}_calf`];
      assert.ok(dist([c.pivot[0] + c.shift[0], c.pivot[1] + c.shift[1]], k) < 1e-6);
      const f = parts[`${side}_foot`];
      assert.ok(dist([f.pivot[0] + f.shift[0], f.pivot[1] + f.shift[1]], a) < 1e-6);
    }
    for (const part of Object.values(parts)) assert.match(transformOf(part), /^translate\(-?[\d.]+ -?[\d.]+\) rotate\(-?[\d.]+ [\d.]+ [\d.]+\)$/);
  }
});

test("standing still is the drawing as drawn: nothing is moved or turned", () => {
  const { parts } = pose({ phase: 0.3, walk: 0, hands: 0 });
  for (const id of ["R_thigh", "R_calf", "R_foot", "L_thigh", "L_calf", "L_foot", "torso", "head", "R_ankle"]) {
    assert.ok(Math.abs(parts[id].rot) < 1e-6 && Math.hypot(...parts[id].shift) < 1e-6, id);
  }
});

test("both hands stay on the grips through the whole walk and while standing; hanging, they are at his sides", () => {
  for (const walk of [0, 1]) for (const phase of phases) {
    const { points } = pose({ phase, walk, hands: 1 });
    for (const side of ["R", "L"]) {
      assert.equal(points[`${side}_arm_reached`], true, `${side} arm cannot reach the grip at phase ${phase}, walk ${walk}`);
      assert.ok(dist(points[`${side}_palm`], points[`${side}_grip`]) < 1e-6, `${side} hand is off its grip at phase ${phase}`);
      assert.ok(points[`${side}_elbow`][0] < points[`${side}_wrist`][0], "the elbow is behind the hand");
    }
    assert.deepEqual(points.R_grip, WALKER.grip);
    assert.deepEqual(points.L_grip, [WALKER.grip[0] + WALKER.farOffset[0], WALKER.grip[1] + WALKER.farOffset[1]]);
  }
  const { points } = pose({ phase: 0, walk: 0, hands: 0 });
  for (const side of ["R", "L"]) {
    assert.ok(points[`${side}_wrist`][1] > points[`${side}_shoulder`][1] + 330, "the arm hangs down");
    assert.ok(Math.abs(points[`${side}_wrist`][0] - points[`${side}_shoulder`][0]) < 60, "beside the body");
    assert.ok(dist(points[`${side}_palm`], points[`${side}_grip`]) > 150, "off the grip");
  }
});

test("the stride rate comes from the speed, and the wheels turn with the floor", () => {
  const strideMetres = (GAIT.strideUnits * WALKER.mmPerUnit) / 1000;
  const run = (speedMps, seconds) => {
    const m = new Motion();
    for (let i = 0; i < 300; i++) m.step(0.05, { moving: true, speedMps, handsOn: true });   // settle into the walk
    const floor = m.floor, wheel = m.wheelDeg;
    let cycles = 0, last = m.phase, turned = 0, lastWheel = wheel;
    for (let i = 0; i < seconds * 50; i++) {
      m.step(0.02, { moving: true, speedMps, handsOn: true });
      cycles += (m.phase - last + 1) % 1; last = m.phase;
      turned += (m.wheelDeg - lastWheel + 360) % 360; lastWheel = m.wheelDeg;
    }
    return { cycles, floor: m.floor - floor, turned, m };
  };
  const slow = run(0.5, 10), usual = run(0.65, 10);
  assert.ok(Math.abs(usual.cycles - (0.65 / strideMetres) * 10) < 0.05, `0.65 m/s is ${0.65 / strideMetres} strides a second`);
  assert.ok(Math.abs(usual.cycles / slow.cycles - 0.65 / 0.5) < 0.01, "faster speed, faster steps, in proportion");
  const period = 10 / usual.cycles;
  assert.ok(period > 0.9 && period < 1.6, `one full cycle takes ${period.toFixed(2)} s at 1.45 mph: slow, not hurried`);
  // The floor went by one stride for each cycle, and the wheel rolled that far without slipping.
  assert.ok(Math.abs(usual.floor - usual.cycles * GAIT.strideUnits) < 1e-6);
  assert.ok(Math.abs(usual.turned * Math.PI / 180 * WALKER.wheelRadius - usual.floor) < 1e-3);
  // Stopping: he eases to a stand, the hands come off, the wheels and the floor stop.
  const m = usual.m;
  for (let i = 0; i < 200; i++) m.step(0.05, { moving: false, speedMps: 0, handsOn: false });
  const still = { floor: m.floor, wheel: m.wheelDeg, phase: m.phase };
  m.step(0.05, { moving: false, speedMps: 0, handsOn: false });
  assert.ok(m.walk < 1e-3 && m.hands < 1e-3);
  assert.ok(Math.abs(m.floor - still.floor) < 1e-3 && Math.abs(m.wheelDeg - still.wheel) < 1e-3);
  // Reduced motion: one still pose for each state.
  const fixed = new Motion();
  assert.deepEqual([fixed.still({ moving: true, handsOn: true }).walk, fixed.hands], [1, 1]);
  assert.deepEqual([fixed.still({ moving: false, handsOn: true }).walk, fixed.hands], [0, 1]);
  assert.deepEqual([fixed.still({ moving: false, handsOn: false }).walk, fixed.hands], [0, 0]);
});

test("two bones: the joint is at both lengths, on the side asked for; out of reach is reported", () => {
  const knee = twoBone([0, 0], [30, 90], 60, 50, true);
  assert.ok(Math.abs(Math.hypot(...knee.mid) - 60) < 1e-9 && Math.abs(dist(knee.mid, [30, 90]) - 50) < 1e-9 && knee.reached);
  const elbow = twoBone([0, 0], [30, 90], 60, 50, false);
  assert.ok(knee.mid[0] > elbow.mid[0]);
  assert.equal(twoBone([0, 0], [0, 200], 60, 50, true).reached, false);
});
