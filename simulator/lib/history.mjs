// The one-year history, generated from a seed (pure: no database, no network, no clock).
// The same seed, end date and "now" always give the same days.

import { enoughData, summarize, walks } from "./definitions.mjs";
import { buildSession, recordInUse } from "./motion.mjs";
import { makeRandom } from "./random.mjs";
import { addDays, iso, localMidnightUtc, localTimeToUtc } from "./time.mjs";

/** THE KNOWN TREND: the aimed average walking weight in pounds on day `index` (0 = first day). */
export function targetLb(cfg, index) {
  const { startLb, endLb } = cfg.trend;
  return cfg.days === 1 ? startLb : startLb + ((endLb - startLb) * index) / (cfg.days - 1);
}

export function trendDescription(cfg) {
  const slope = cfg.days === 1 ? 0 : (cfg.trend.endLb - cfg.trend.startLb) / (cfg.days - 1);
  return {
    description:
      `Average weight while walking (left + right back leg) is aimed at a straight line from ` +
      `${cfg.trend.startLb} lb on the first day to ${cfg.trend.endLb} lb on the last. Each day's own level ` +
      `is the line plus random day-to-day noise.`,
    formula: "target_lb(day_index) = start_lb + slope_lb_per_day * day_index",
    start_lb: cfg.trend.startLb,
    end_lb: cfg.trend.endLb,
    slope_lb_per_day: slope,
    day_noise_sd_lb: cfg.dayNoiseSdLb,
    session_noise_sd_lb: cfg.sessionNoiseSdLb,
    second_noise_sd_lb: cfg.secondNoiseSdLb,
  };
}

/** Which days are normal, quiet (too little walking) or missing (no data). Index 0 is the first day. */
export function planDays(cfg) {
  const rng = makeRandom(`${cfg.seed}:schedule`);
  const n = cfg.days;
  const block = n >= 120 ? cfg.missingBlockDays : 0;
  const blockStart = Math.floor(n * 0.4) + rng.int(0, Math.floor(n * 0.25));
  const kinds = [];
  for (let i = 0; i < n; i++) {
    const u = rng.uniform(); // drawn for every day, so one day's kind never shifts another's
    if (i === 0 || i >= n - 3) kinds.push("normal"); // the year has a clear first day and a recent end
    else if (i >= blockStart && i < blockStart + block) kinds.push("missing");
    else if (u < cfg.missingDayShare) kinds.push("missing");
    else if (u < cfg.missingDayShare + cfg.quietDayShare) kinds.push("quiet");
    else kinds.push("normal");
  }
  return kinds;
}

function sessionDurations(rng, kind, cfg) {
  if (kind === "quiet") {
    const total = rng.int(...cfg.quietWalkingSeconds);
    if (rng.int(1, 2) === 1) return [total];
    const first = Math.floor(total * rng.between(0.3, 0.7));
    return [first, total - first];
  }
  const count = rng.int(...cfg.sessionsPerDay);
  const [lo, hi] = cfg.sessionSecondsRange;
  const out = [];
  for (let i = 0; i < count; i++) {
    const s = Math.round(Math.exp(rng.normal(Math.log(cfg.sessionMedianSeconds), cfg.sessionSpread)));
    out.push(Math.min(Math.max(s, lo), hi));
  }
  const total = out.reduce((a, b) => a + b, 0);
  if (total < cfg.normalDayMinWalkingSeconds) out[out.length - 1] += cfg.normalDayMinWalkingSeconds - total + rng.int(0, 120);
  return out;
}

/**
 * One day of samples and events, as the device would have recorded them.
 * `nowMs` only matters for the last day: sessions that would not have finished yet are left out.
 */
export function generateDay({ cfg, defs, deviceCfg, index, date, kind, nowMs }) {
  const rng = makeRandom(`${cfg.seed}:day:${index}`);
  const day = { index, date, kind, target_lb: targetLb(cfg, index), samples: [], events: [] };
  if (kind === "missing") return day;

  const dayStart = localMidnightUtc(date, cfg.timeZone);
  const dayEnd = localMidnightUtc(addDays(date, 1), cfg.timeZone);
  const level = day.target_lb + rng.normal(0, cfg.dayNoiseSdLb);
  const durations = sessionDurations(rng, kind, cfg);
  const windowStart = localTimeToUtc(date, cfg.timeZone, cfg.dayWindowHours[0]);
  const slot = Math.floor(((cfg.dayWindowHours[1] - cfg.dayWindowHours[0]) * 3600) / durations.length);

  const awake = []; // [wake, sleep] spans
  let earliest = windowStart;
  let zeroed = false;
  durations.forEach((movingSeconds, k) => {
    const startMs = Math.max(windowStart + (k * slot + rng.int(0, Math.floor(slot / 2))) * 1000, earliest);
    const recorded = recordInUse(buildSession(rng, { startMs, movingSeconds, meanLb: level }, cfg), defs, deviceCfg.poundsStep);
    const last = recorded[recorded.length - 1].t;
    const sleepAt = last + deviceCfg.sleepAfterIdleSeconds * 1000;
    const zeroAt = last + 50_000;
    const zero = [rng.normal(0, 0.2), rng.normal(0, 0.2), rng.normal(0, 0.2), rng.normal(0, 0.2)].map((x) => Number(x.toFixed(2)));
    earliest = sleepAt + 300_000;
    if (sleepAt > nowMs - 60_000) return; // today: this session has not finished yet
    if (sleepAt >= dayEnd) throw new Error(`generated session runs past midnight on ${date}`);
    for (const s of recorded) day.samples.push(s);
    day.events.push({ t: recorded[0].t, type: "wake", data: { source: recorded[0].lc + recorded[0].rc > 0 ? "wheel" : "load" } });
    if (!zeroed) {
      // Plan section 6: every zero is logged with the old and new values.
      day.events.push({ t: zeroAt, type: "zero", data: { source: "auto", old: zero.slice(0, 2), new: zero.slice(2) } });
      zeroed = true;
    }
    day.events.push({ t: sleepAt, type: "sleep", data: {} });
    awake.push([recorded[0].t, sleepAt]);
  });

  // Asleep, the device checks in once an hour.
  const offset = rng.int(60, 3500) * 1000;
  for (let t = dayStart + offset; t < dayEnd; t += 3_600_000) {
    if (t > nowMs - 60_000) break;
    if (awake.some(([a, b]) => t >= a - 1000 && t <= b + 1000)) continue;
    day.events.push({ t, type: "check_in", data: {} });
  }
  day.events.sort((a, b) => a.t - b.t);
  return day;
}

/** Every day of the history, oldest first. A generator, so a year never sits in memory at once. */
export function* generateDays({ cfg, defs, deviceCfg, endDate, nowMs }) {
  const kinds = planDays(cfg);
  const startDate = addDays(endDate, -(cfg.days - 1));
  for (let index = 0; index < cfg.days; index++) {
    yield generateDay({ cfg, defs, deviceCfg, index, date: addDays(startDate, index), kind: kinds[index], nowMs });
  }
}

/** What the generator says it produced for one day. Computed here, never read from the database. */
export function manifestDay(day, defs, distancePerCountMm) {
  const total = summarize(day.samples, defs, distancePerCountMm);
  return {
    date: day.date,
    index: day.index,
    kind: day.kind,
    target_lb: Number(day.target_lb.toFixed(4)),
    ...total,
    enough_data: enoughData(total, defs),
    events: day.events.length,
    walks: walks(day.samples, defs, distancePerCountMm).map((w) => ({
      started_at: iso(w.started_at), ended_at: iso(w.ended_at), walking_seconds: w.walking_seconds,
      weight_sum_lb: w.weight_sum_lb, peak_weight_lb: w.peak_weight_lb, distance_mm: w.distance_mm,
    })),
  };
}

/**
 * The uploads a device would make for one day: a batch every `batchIntervalSeconds` during use,
 * with the events that happened up to then, and one last upload for what is left.
 */
export function toUploads(day, deviceCfg) {
  const uploads = [];
  let chunk = [];
  const flush = () => {
    if (chunk.length) uploads.push({ sentAt: chunk[chunk.length - 1].t + 1000, samples: chunk, events: [] });
    chunk = [];
  };
  for (const s of day.samples) {
    const sessionBreak = chunk.length && s.t - chunk[chunk.length - 1].t > deviceCfg.sleepAfterIdleSeconds * 1000;
    const full = chunk.length && s.t - chunk[0].t >= deviceCfg.batchIntervalSeconds * 1000;
    if (sessionBreak || full) flush();
    chunk.push(s);
  }
  flush();
  let left = [...day.events];
  for (const u of uploads) {
    u.events = left.filter((e) => e.t <= u.sentAt);
    left = left.filter((e) => e.t > u.sentAt);
  }
  if (left.length) uploads.push({ sentAt: left[left.length - 1].t, samples: [], events: left });
  return uploads.map((u) => ({
    firmware: deviceCfg.firmware,
    sent_at: iso(u.sentAt),
    samples: u.samples.map((s) => ({ t: iso(s.t), l: s.l, r: s.r, lc: s.lc, rc: s.rc })),
    events: u.events.map((e) => ({ t: iso(e.t), type: e.type, data: e.data })),
    command_results: [],
  }));
}
