// Plan section 5 worked out in JavaScript (pure, no I/O). This is the simulator's own arithmetic:
// the ledger and the manifest are computed here, never read back from the database, so a test can
// compare the two.
//
// A sample is {t, l, r, lc, rc}: t in UTC milliseconds on a whole second, l and r in pounds
// (signed), lc and rc wheel counts in that second. Lists must be sorted by t with no repeats.

import { localDate } from "./time.mjs";

// The database keeps pounds as 4-byte floats. Summing what it stores, not what was typed.
const f = Math.fround;
const leg = (x) => Math.max(f(x), 0); // negatives count as zero in sums and peaks
const both = (s) => f(leg(s.l) + leg(s.r));

/** Per-sample flags: moving (a walking second) and in use. */
export function flags(samples, defs) {
  const moveReach = (defs.movingWindowSeconds - 1) * 1000;
  const useReach = (defs.inUseWindowSeconds - 1) * 1000;
  let lastCount = -Infinity;
  return samples.map((s) => {
    if (s.lc > 0 || s.rc > 0) lastCount = s.t;
    return {
      moving: s.t - lastCount <= moveReach,
      inUse: s.l > defs.inUseMinLb || s.r > defs.inUseMinLb || s.t - lastCount <= useReach,
    };
  });
}

function emptyTotals() {
  return {
    samples: 0, active_seconds: 0, walking_seconds: 0,
    weight_sum_left_lb: 0, weight_sum_right_lb: 0, peak_weight_lb: null, distance_mm: 0,
  };
}

function add(total, s, flag, distancePerCountMm) {
  total.samples += 1;
  if (flag.inUse) total.active_seconds += 1;
  if (flag.moving) {
    total.walking_seconds += 1;
    total.weight_sum_left_lb += leg(s.l);
    total.weight_sum_right_lb += leg(s.r);
    total.peak_weight_lb = Math.max(total.peak_weight_lb ?? -Infinity, both(s));
  }
  total.distance_mm += ((s.lc + s.rc) / 2) * distancePerCountMm;
}

/** Totals for a list of samples. Sums and walking seconds, never averages. */
export function summarize(samples, defs, distancePerCountMm) {
  const fl = flags(samples, defs);
  const total = emptyTotals();
  samples.forEach((s, i) => add(total, s, fl[i], distancePerCountMm));
  return total;
}

/** Totals per local day: Map of YYYY-MM-DD to totals, in date order. */
export function summarizeByDay(samples, defs, distancePerCountMm, timeZone) {
  const fl = flags(samples, defs);
  const days = new Map();
  samples.forEach((s, i) => {
    const day = localDate(s.t, timeZone);
    if (!days.has(day)) days.set(day, emptyTotals());
    add(days.get(day), s, fl[i], distancePerCountMm);
  });
  return new Map([...days].sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** Walks: walking seconds joined across gaps up to walkGapSeconds, kept from minWalkSeconds walking seconds. */
export function walks(samples, defs, distancePerCountMm) {
  const fl = flags(samples, defs);
  const out = [];
  let cur = null;
  const close = () => {
    if (cur && cur.walking_seconds >= defs.minWalkSeconds) out.push(cur);
    cur = null;
  };
  samples.forEach((s, i) => {
    if (!fl[i].moving) return;
    if (cur && s.t - cur.ended_at > defs.walkGapSeconds * 1000) close();
    if (!cur) cur = { started_at: s.t, ended_at: s.t, walking_seconds: 0, weight_sum_lb: 0, peak_weight_lb: 0, distance_mm: 0 };
    cur.ended_at = s.t;
    cur.walking_seconds += 1;
    cur.weight_sum_lb += both(s);
    cur.peak_weight_lb = Math.max(cur.peak_weight_lb, both(s));
    cur.distance_mm += ((s.lc + s.rc) / 2) * distancePerCountMm;
  });
  close();
  return out;
}

/** Average weight in pounds from totals: sums first, then divide. Null with no walking. */
export function averageWeight(total) {
  if (!total.walking_seconds) return null;
  return (total.weight_sum_left_lb + total.weight_sum_right_lb) / total.walking_seconds;
}

export function enoughData(total, defs) {
  return total.walking_seconds >= defs.enoughDataMinutes * 60;
}
