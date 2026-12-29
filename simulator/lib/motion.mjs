// What the sensors would read, second by second, while someone uses the walker (pure).
// Used by both the fake device and the history generator, so both produce the same kind of data.
// These are made-up readings. They describe no real person.

import { flags } from "./definitions.mjs";

/** Round to the device's resolution (a tenth of a pound), never "-0". */
export function roundTo(x, step) {
  return Math.round(x / step) * step === 0 ? 0 : Number((Math.round(x / step) * step).toFixed(4));
}

/**
 * One session: grip, walk in bouts with short stops (and now and then a stop long enough to split
 * the walk), stand, let go. Returns one reading per second from startMs: {t, l, r, lc, rc}.
 * `movingSeconds` is the time the wheels turn; `meanLb` is the aimed average weight while walking.
 */
export function buildSession(rng, { startMs, movingSeconds, meanLb }, cfg) {
  const out = [];
  let t = startMs;
  const level = meanLb + rng.normal(0, cfg.sessionNoiseSdLb);
  const share = 0.5 + rng.normal(0, 0.03); // left leg's share of the weight
  const speed = rng.int(11, 17); // counts a second per wheel: about 1.2 to 1.9 mph at 50 mm a count
  const push = (l, r, lc, rc) => {
    out.push({ t, l, r, lc, rc });
    t += 1000;
  };
  const stand = (seconds) => {
    for (let i = 0; i < seconds; i++) {
      const w = level * cfg.standingFactor + rng.normal(0, 2);
      push(w * share, w * (1 - share), 0, 0);
    }
  };

  stand(rng.int(2, 5));
  let left = movingSeconds;
  while (left > 0) {
    const bout = Math.min(left, rng.int(60, 400));
    for (let i = 0; i < bout; i++) {
      if (rng.uniform() < cfg.liftChance) {
        // Back legs lifted: about zero or slightly negative, wheels still turning.
        push(rng.normal(-0.3, 0.3), rng.normal(-0.3, 0.3), speed, speed);
        continue;
      }
      const stalled = rng.uniform() < cfg.stalledSecondChance;
      const w = Math.max(level + rng.normal(0, cfg.secondNoiseSdLb), 8);
      const s = share + rng.normal(0, 0.02);
      push(w * s, w * (1 - s), stalled ? 0 : speed + rng.int(-1, 1), stalled ? 0 : speed + rng.int(-1, 1));
    }
    left -= bout;
    if (left > 0) stand(rng.uniform() < 0.15 ? rng.int(70, 110) : rng.int(5, 40));
  }
  stand(rng.int(2, 4));
  for (let i = 0; i < 12; i++) push(rng.normal(0, 0.15), rng.normal(0, 0.15), 0, 0); // hands off
  return out;
}

/**
 * Plan section 6: "Record a sample only while in use." Rounds the readings to the device's
 * resolution and keeps the seconds in which the walker is in use.
 */
export function recordInUse(readings, defs, poundsStep) {
  const rounded = readings.map((s) => ({ ...s, l: roundTo(s.l, poundsStep), r: roundTo(s.r, poundsStep) }));
  const fl = flags(rounded, defs);
  return rounded.filter((_, i) => fl[i].inUse);
}
