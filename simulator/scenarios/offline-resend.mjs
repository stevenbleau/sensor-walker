// The fake device scenario: about 18 hours of simulated use across a local midnight, with an offline
// gap (batches queue up and arrive late) and a lost reply (the device resends a batch the server has).
//
// Local time (walker's zone). Day 1 is two days ago, day 2 is yesterday, so every timestamp is in the past.
//   day 1 19:50  power-up, first check-in
//         20:10  walk A, online: batches every 5 minutes
//         21:00  NETWORK GOES OFFLINE
//         22:15  walk B, offline: batches fail and queue up; hourly check-ins fail
//         23:55  walk C, offline, runs past midnight (so it belongs to two days)
//   day 2 08:00  walk D, offline
//         09:00  NETWORK BACK: the next hourly check-in (about 09:20) sends the whole backlog, late
//         10:00  walk E, online. The reply to its first batch is LOST, so the device sends it again
//         10:07  the app asks for a zero while the walker is in use: reported as failed
//         11:30  the app asks for a zero while idle: done at the next hourly check-in
//         13:30  end

import { buildSession } from "../lib/motion.mjs";
import { makeRandom } from "../lib/random.mjs";
import { addDays, localDate, localTimeToUtc } from "../lib/time.mjs";

export function buildOfflineResendScenario({ nowMs, timeZone, motionCfg, seed = 7 }) {
  const day1 = addDays(localDate(nowMs, timeZone), -2);
  const day2 = addDays(day1, 1);
  const at = (day, h, m = 0) => localTimeToUtc(day, timeZone, h, m);
  const rng = makeRandom(`${seed}:device-scenario`);

  const walkPlan = [
    { name: "A", startMs: at(day1, 20, 10), movingSeconds: 700 },
    { name: "B", startMs: at(day1, 22, 15), movingSeconds: 540 },
    { name: "C", startMs: at(day1, 23, 55), movingSeconds: 720 },
    { name: "D", startMs: at(day2, 8, 0), movingSeconds: 900 },
    { name: "E", startMs: at(day2, 10, 0), movingSeconds: 660 },
  ];
  const readings = new Map();
  for (const w of walkPlan) {
    for (const s of buildSession(rng, { ...w, meanLb: 118 }, motionCfg)) readings.set(s.t, s);
  }

  // The empty walker does not read exactly zero: a small offset that drifts slowly. Zeroing removes it.
  const startMs = at(day1, 19, 50);
  const idle = makeRandom(`${seed}:device-idle`);
  const physical = (t) => {
    const s = readings.get(t) ?? { l: idle.normal(0, 0.05), r: idle.normal(0, 0.05), lc: 0, rc: 0 };
    const hours = (t - startMs) / 3_600_000;
    return { l: s.l + 0.6 + 0.02 * hours, r: s.r - 0.4 + 0.01 * hours, lc: s.lc, rc: s.rc };
  };

  return {
    timeZone, day1, day2, startMs,
    endMs: at(day2, 13, 30),
    walkPlan,
    offline: [[at(day1, 21, 0), at(day2, 9, 0)]],
    loseReplyAfter: [at(day2, 10, 0)],
    zeroWhileInUseAt: at(day2, 10, 7),
    zeroWhileIdleAt: at(day2, 11, 30),
    physical,
  };
}
