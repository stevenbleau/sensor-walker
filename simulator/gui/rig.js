// The walking man: how the drawing's parts move. Pure arithmetic (no DOM), so it is tested in Node
// (simulator/gui/tests/rig.test.mjs) and used as is by the page (scene.js).
//
// The drawing (man.svg) is a rig: head, torso, upper and lower arms, thighs, calves, feet, each a
// group drawn around its joints. Nothing is redrawn here. Each part gets one rotation about its own
// joint and one shift, worked out from where the feet and hands have to be:
//   - a foot on the floor moves back at exactly the floor's speed, so it does not slide;
//   - the knee and the elbow follow from the two bone lengths (two-bone inverse kinematics);
//   - a hand on the walker stays on its grip while the body bobs.
// Coordinates are the drawing's own (about 1 unit to a millimetre: the 5 inch wheel is 124 units).
// Angles are in degrees, clockwise on screen, as in an SVG `rotate()`.

const RAD = Math.PI / 180;

// Joint centres, read off the drawing: each is the centre of the circle the artwork is built on.
export const JOINTS = {
  hip: { R: [1820, 1076], L: [1822, 1073] },
  knee: { R: [1808.3, 1458.4], L: [1838, 1455] },
  ankle: { R: [1760.5, 1742.5], L: [1811.1, 1745.2] },
  shoulder: [1755.8, 653.9],
  elbowUpper: [1762.4, 837.5],   // the elbow as drawn on the upper arm
  elbowLower: [1765.8, 845.1],   // the same elbow as drawn on the lower arm
  wrist: [1902, 990.5],          // the middle of the cuff
  palm: [1966, 1016],            // the middle of the fist: what sits on a grip
  neck: [1815, 548],
};

// The walker (walker.svg), in the same coordinates.
export const WALKER = {
  grip: [1992, 1004],            // the middle of the near hand grip
  farOffset: [34, 0],            // the far side frame: the same shape, drawn a little further along
  wheel: [2226, 1815.4],
  wheelRadius: 62,
  mmPerUnit: 127 / 124,          // plan section 4: front wheels of about 5 inches
};

// The walk: a slow, short-stepping walk behind a walker. [assumed] all of it: chosen by eye.
export const GAIT = {
  strideUnits: 680,              // floor covered in one full cycle (two steps): about 0.70 m
  stance: 0.62,                  // share of the cycle a foot is on the floor (both feet for 12%, twice)
  centre: -8,                    // where the ankle is mid-stance, relative to the hip above it
  heelOffFrom: 0.42,             // the heel starts to rise at this point of the cycle
  heelOffDeg: 14,
  ball: [122, 126],              // the ball of the foot, from the ankle
  lift: 30,                      // how high the ankle swings
  drop: 38,                      // the hips sit this much lower while striding (the legs must reach)
  bob: 6,
  leanDeg: 6,                  // forward lean while walking with the walker
  leanStandingDeg: 4.5,          // standing with the hands on the grips
  swayDeg: 0.7,
  handDeg: 6,                    // the fist's turn while it is on the grip
};

const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const len = (a) => Math.hypot(a[0], a[1]);
const lerp = (a, b, t) => a + (b - a) * t;
const lerp2 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t)];
const angle = (v) => Math.atan2(v[1], v[0]) / RAD;
const rotate = (v, deg) => {
  const c = Math.cos(deg * RAD), s = Math.sin(deg * RAD);
  return [v[0] * c - v[1] * s, v[0] * s + v[1] * c];
};
const rotateAbout = (p, pivot, deg) => add(pivot, rotate(sub(p, pivot), deg));
const smooth = (x) => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };
const frac = (x) => x - Math.floor(x);
/** The shortest way round from one angle to another. */
const turn = (from, to) => ((to - from + 540) % 360) - 180;

/**
 * Two bones from `root` to `target`. Returns the middle joint and whether the target was in reach.
 * `forward` picks the bend: true puts the middle joint on the +x side (a knee), false on the -x side (an elbow).
 */
export function twoBone(root, target, l1, l2, forward) {
  const to = sub(target, root);
  const want = len(to);
  const d = Math.min(Math.max(want, Math.abs(l1 - l2) + 0.001), l1 + l2 - 0.001);
  const base = Math.atan2(to[1], to[0]);
  const inner = Math.acos(Math.min(1, Math.max(-1, (l1 * l1 + d * d - l2 * l2) / (2 * l1 * d))));
  const a = [root[0] + l1 * Math.cos(base - inner), root[1] + l1 * Math.sin(base - inner)];
  const b = [root[0] + l1 * Math.cos(base + inner), root[1] + l1 * Math.sin(base + inner)];
  const mid = (a[0] > b[0]) === forward ? a : b;
  const end = [root[0] + d * Math.cos(base), root[1] + d * Math.sin(base)];
  return { mid, end, reached: Math.abs(want - d) < 0.01 };
}

const LEG = Object.fromEntries(["R", "L"].map((side) => {
  const hip = JOINTS.hip[side], knee = JOINTS.knee[side], ankle = JOINTS.ankle[side];
  return [side, { hip, knee, ankle, thigh: len(sub(knee, hip)), calf: len(sub(ankle, knee)), thighRest: angle(sub(knee, hip)), calfRest: angle(sub(ankle, knee)) }];
}));
const ARM = {
  upper: len(sub(JOINTS.elbowUpper, JOINTS.shoulder)),
  lower: len(sub(JOINTS.wrist, JOINTS.elbowLower)),
  upperRest: angle(sub(JOINTS.elbowUpper, JOINTS.shoulder)),
  lowerRest: angle(sub(JOINTS.wrist, JOINTS.elbowLower)),
  palm: sub(JOINTS.palm, JOINTS.wrist),
};

/**
 * Where one foot is at point `p` (0 to 1) of its own cycle, relative to where it is drawn:
 * {ankle: [dx, dy], pitch, onFloor}. p = 0 is the moment the foot lands. `centre` is the ankle's
 * shift mid-stance.
 */
export function footAt(p, gait = GAIT, centre = gait.centre) {
  const { strideUnits: L, stance: beta, ball } = gait;
  const reach = (beta * L) / 2;                       // the ankle travels 2 x reach while on the floor
  const flatX = (q) => centre + reach - L * q;        // moving back at the floor's speed
  const onFloor = (q) => {
    const pitch = gait.heelOffDeg * smooth((q - gait.heelOffFrom) / (beta - gait.heelOffFrom));
    // The ball of the foot stays on the floor and the foot turns about it.
    const turned = rotate(ball, pitch);
    return { ankle: [flatX(q) + ball[0] - turned[0], ball[1] - turned[1]], pitch };
  };
  if (p < beta) return { ...onFloor(p), onFloor: true };
  // In the air: from where it left the floor to where it lands, leaving and arriving at the
  // floor's own speed so that it neither jerks away nor skids in.
  const s = (p - beta) / (1 - beta);
  const from = onFloor(beta), to = [flatX(0), 0];
  const slope = -L * (1 - beta);
  const s2 = s * s, s3 = s2 * s;
  const x = (2 * s3 - 3 * s2 + 1) * from.ankle[0] + (s3 - 2 * s2 + s) * slope + (-2 * s3 + 3 * s2) * to[0] + (s3 - s2) * slope;
  const y = lerp(from.ankle[1], 0, smooth(s)) - gait.lift * Math.sin(Math.PI * s) ** 2;
  // The toe comes up a little before the foot lands flat.
  const pitch = from.pitch * (1 - smooth(s / 0.55)) - 5 * Math.sin(Math.PI * smooth((s - 0.45) / 0.55));
  return { ankle: [x, y], pitch, onFloor: false };
}

/**
 * The whole figure.
 * @param phase  where the walk is in its cycle, 0 to 1 (the near leg lands at 0, the far leg at 0.5)
 * @param walk   0 standing .. 1 striding
 * @param hands  0 hanging at his sides .. 1 on the grips
 * @returns {parts, points}: for each group of the drawing {rot, pivot, shift}; and the joints in
 *          the drawing's coordinates, for the tests.
 */
export function pose({ phase = 0, walk = 0, hands = 0 }, gait = GAIT) {
  const parts = {}, points = {};
  const doubleSupport = (gait.stance - 0.5) / 2;
  const body = [0, walk * (gait.drop + gait.bob * Math.cos(4 * Math.PI * (phase - doubleSupport)))];

  // Legs.
  for (const [side, offset] of [["R", 0], ["L", 0.5]]) {
    const leg = LEG[side];
    // The drawn ankles are not under the hips (he stands with one foot ahead), so each leg has its own centre.
    const step = footAt(frac(phase + offset), gait, leg.hip[0] - leg.ankle[0] + gait.centre);
    const hip = add(leg.hip, body);
    const ankleTarget = add(leg.ankle, [step.ankle[0] * walk, step.ankle[1] * walk]);
    const { mid: knee, end: ankle, reached } = twoBone(hip, ankleTarget, leg.thigh, leg.calf, true);
    parts[`${side}_thigh`] = { rot: turn(leg.thighRest, angle(sub(knee, hip))), pivot: leg.hip, shift: sub(hip, leg.hip) };
    parts[`${side}_calf`] = { rot: turn(leg.calfRest, angle(sub(ankle, knee))), pivot: leg.knee, shift: sub(knee, leg.knee) };
    parts[`${side}_foot`] = { rot: step.pitch * walk, pivot: leg.ankle, shift: sub(ankle, leg.ankle) };
    points[`${side}_hip`] = hip; points[`${side}_knee`] = knee; points[`${side}_ankle`] = ankle;
    points[`${side}_reached`] = reached; points[`${side}_onFloor`] = step.onFloor;
    points[`${side}_pitch`] = step.pitch * walk;
  }
  parts.R_ankle = parts.R_foot;   // the near ankle's skin is its own group in the drawing

  // Torso and head. The torso turns about the hips; the head stays more upright than the torso.
  const hipMid = JOINTS.hip.R;
  const lean = hands * lerp(gait.leanStandingDeg, gait.leanDeg, walk) + walk * gait.swayDeg * Math.sin(4 * Math.PI * phase);
  parts.torso = { rot: lean, pivot: hipMid, shift: body };
  const onTorso = (p) => add(rotateAbout(p, hipMid, lean), body);
  const neck = onTorso(JOINTS.neck);
  parts.head = { rot: lean * 0.45 + walk * 0.8 * Math.sin(4 * Math.PI * phase + 1), pivot: JOINTS.neck, shift: sub(neck, JOINTS.neck) };

  // Arms. The far arm is the same artwork, a little further along the far grip.
  const shoulder = onTorso(JOINTS.shoulder);
  for (const [side, far] of [["R", 0], ["L", 1]]) {
    const grip = add(WALKER.grip, far ? WALKER.farOffset : [0, 0]);
    const root = add(shoulder, far ? [10, -4] : [0, 0]);
    // Hanging: the wrist almost straight under the shoulder. The arms swing a little only when walking hands-off, which never happens here.
    const hangWrist = add(root, [far ? 30 : 16, ARM.upper + ARM.lower - 6]);
    const gripWrist = sub(grip, rotate(ARM.palm, gait.handDeg));
    const wristTarget = lerp2(hangWrist, gripWrist, hands);
    const { mid: elbow, end: wrist, reached } = twoBone(root, wristTarget, ARM.upper, ARM.lower, false);
    const upperRot = turn(ARM.upperRest, angle(sub(elbow, root)));
    const lowerRot = turn(ARM.lowerRest, angle(sub(wrist, elbow)));
    const handRot = lerp(lowerRot, gait.handDeg, hands);
    parts[`${side}_upper_arm`] = { rot: upperRot, pivot: JOINTS.shoulder, shift: sub(root, JOINTS.shoulder) };
    parts[`${side}_lower_arm`] = { rot: lowerRot, pivot: JOINTS.elbowLower, shift: sub(elbow, JOINTS.elbowLower) };
    // The hand is drawn inside the lower arm's group, so its turn is relative to the lower arm.
    parts[`${side}_hand`] = { rot: handRot - lowerRot, pivot: JOINTS.wrist, shift: [0, 0] };
    points[`${side}_shoulder`] = root; points[`${side}_elbow`] = elbow; points[`${side}_wrist`] = wrist;
    points[`${side}_palm`] = add(wrist, rotate(ARM.palm, handRot));
    points[`${side}_grip`] = grip; points[`${side}_arm_reached`] = reached;
  }
  return { parts, points };
}

/** `transform` for a part: turn about its joint, then shift. */
export function transformOf({ rot, pivot, shift }) {
  const n = (x) => Number(x.toFixed(2));
  return `translate(${n(shift[0])} ${n(shift[1])}) rotate(${n(rot)} ${pivot[0]} ${pivot[1]})`;
}

/**
 * What moves from frame to frame. `want` is what the device says: {moving, speedMps, handsOn}.
 * Everything eases, so a change of state is a short movement and never a jump.
 */
export class Motion {
  constructor(gait = GAIT) {
    Object.assign(this, { gait, phase: 0.08, walk: 0, hands: 0, speed: 0, wheelDeg: 0, floor: 0 });
  }

  /** The pose shown when movement is switched off (prefers-reduced-motion): one still pose per state. */
  still({ moving, handsOn }) {
    Object.assign(this, { phase: 0.08, walk: moving ? 1 : 0, hands: handsOn || moving ? 1 : 0, speed: 0 });
    return this;
  }

  step(dtSeconds, { moving, speedMps, handsOn }) {
    const dt = Math.min(Math.max(dtSeconds, 0), 0.1);
    // Eases towards `to` and then arrives, so a figure that has stopped is still.
    const ease = (now, to, perSecond) => {
      const next = now + (to - now) * (1 - Math.exp(-perSecond * dt));
      return Math.abs(to - next) < 0.002 ? to : next;
    };
    this.walk = ease(this.walk, moving ? 1 : 0, 4.5);
    this.hands = ease(this.hands, handsOn || moving ? 1 : 0, 3.2);
    this.speed = ease(this.speed, moving ? speedMps : 0, 2.5);
    // Stride rate from the walker's own speed: metres a second over metres a stride.
    const strideMetres = (this.gait.strideUnits * WALKER.mmPerUnit) / 1000;
    const cycles = (this.speed / strideMetres) * this.walk * dt;
    this.phase = frac(this.phase + cycles);
    const floorUnits = cycles * this.gait.strideUnits;      // how far the floor went by
    this.floor += floorUnits;
    this.wheelDeg = (this.wheelDeg + (floorUnits / WALKER.wheelRadius) / RAD) % 360;
    return this;
  }
}
