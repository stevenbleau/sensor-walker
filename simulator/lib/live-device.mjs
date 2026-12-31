// The live fake device (logic only: no clock, no network). It behaves like firmware 0.5.0 with
// UPLOAD_INTERVAL_S 1 (docs/firmware.md):
//   - one reading a second; a sample is recorded only while in use (plan section 6)
//   - while awake, one upload a second: the samples not yet confirmed, the events, and `now`, the
//     current reading, in use or not
//   - samples are deleted only after the server confirms them; a failed upload loses nothing
//   - after 2 minutes with no use: one last upload that says `sleeping`, then no uploads
//   - asleep: wake on a wheel, or on over 4 lb at a 5-second check; an hourly check-in. So a
//     stand-up from a sleeping walker is recorded only from the first check that falls inside it
// The caller owns time and the network: tick(t) once a second, takeUpload(t) for the body to post,
// then confirm() or failed().
//
// These are made-up readings. They describe no real person.

import { roundTo } from "./motion.mjs";
import { iso } from "./time.mjs";

/** A repeatable number in [0, 1) for a second and a channel: the loop needs no random state. */
export function noise(second, channel) {
  let x = (Math.imul(second | 0, 0x9e3779b1) ^ Math.imul(channel + 1, 0x85ebca6b)) >>> 0;
  x ^= x >>> 15; x = Math.imul(x, 0x2c1b3c6d) >>> 0;
  x ^= x >>> 12; x = Math.imul(x, 0x297a2d39) >>> 0;
  x ^= x >>> 15;
  return (x >>> 0) / 4294967296;
}

/** The phases of one loop with their start offsets, and the loop's length in seconds. */
export function loopPlan(liveCfg) {
  let at = 0;
  const phases = liveCfg.loop.map((p) => {
    const phase = { ...p, from: at, to: at + p.seconds };
    at += p.seconds;
    return phase;
  });
  return { phases, seconds: at };
}

export function phaseAt(liveCfg, secondsSinceStart) {
  const plan = loopPlan(liveCfg);
  const s = ((secondsSinceStart % plan.seconds) + plan.seconds) % plan.seconds;
  return plan.phases.find((p) => s >= p.from && s < p.to);
}

/** Whole seconds from `lo` to `hi`, and a factor from `pLo` to `pHi`: repeatable for one occurrence. */
function spikeNumbers(liveCfg, kind, key) {
  const { seconds: [lo, hi], peakFactor: [pLo, pHi] } = liveCfg.spike;
  const k = key * 2 + (kind === "sit" ? 1 : 0);
  return { seconds: lo + Math.floor(noise(k, 30) * (hi - lo + 1)), peak: pLo + noise(k, 31) * (pHi - pLo) };
}

/**
 * One sit-to-stand spike: {kind: "stand" | "sit", from, seconds, peak}. `from` is its first second
 * and `key` says which occurrence it is: the same key always gives the same length (3 to 8 whole
 * seconds) and the same peak (a factor of the walking weight). No random state.
 */
export function spikeOf(liveCfg, kind, from, key) {
  return { kind, from, ...spikeNumbers(liveCfg, kind, key) };
}

/**
 * The weight at one moment of a spike, as a factor of the walking weight. `x` runs from 0 (its
 * start) to 1 (its end).
 *   stand   from hands off (0): a fast rise to the peak, then an easing fall to the walking level (1)
 *   sit     from the walking level (1): an easing rise to the peak as he lowers himself, then a
 *           fast drop to hands off (0)
 */
export function spikeShape(liveCfg, kind, peak, x) {
  const { standPeakAt, sitPeakAt } = liveCfg.spike;
  if (kind === "stand") {
    if (x < standPeakAt) return peak * Math.sin((Math.PI / 2) * (x / standPeakAt));
    return 1 + (peak - 1) * (1 + Math.cos(Math.PI * ((x - standPeakAt) / (1 - standPeakAt)))) / 2;
  }
  if (x < sitPeakAt) return 1 + (peak - 1) * (1 - Math.cos(Math.PI * (x / sitPeakAt))) / 2;
  return peak * Math.cos((Math.PI / 2) * ((x - sitPeakAt) / (1 - sitPeakAt)));
}

/**
 * The factor a one-second sample carries in second `i` (0-based) of a spike: the mean of that
 * second's readings, as the firmware averages its load cell readings into one sample a second.
 * So the highest sample is a little under the push's own highest moment.
 */
export function spikeSecondFactor(liveCfg, spike, i) {
  const n = liveCfg.spike.readingsPerSecond;
  let sum = 0;
  for (let j = 0; j < n; j++) sum += spikeShape(liveCfg, spike.kind, spike.peak, (i + (j + 0.5) / n) / spike.seconds);
  return sum / n;
}

/**
 * What the sensors read in one second of one kind: "walk", "lean" (standing with weight on the
 * walker), "stand" or "sit" (a sit-to-stand spike, which needs `spike`), or anything else (hands
 * off). `second` picks the scatter, so the same second always gives the same reading. Used by the
 * loop below and by the window's Start and Stop (gui-control.mjs), so walking is the same walking
 * either way.
 */
export function liveReading(liveCfg, second, kind, wheelSensors = 2, spike = null) {
  const n = (channel) => noise(second, channel) + noise(second, channel + 10) + noise(second, channel + 20) - 1.5; // about -1.5 to 1.5, bell-shaped
  const share = liveCfg.leftShare + n(3) * 0.02;
  let weight = 0, counts = 0;
  if (kind === "walk") {
    // A slow rise and fall across the walk, plus second-to-second scatter.
    weight = liveCfg.walkingLb + 4 * Math.sin(second / 9) + n(1) * liveCfg.scatterLb;
    counts = Math.max(1, Math.round(liveCfg.countsPerSecond + 1.5 * Math.sin(second / 13) + n(2)));
  } else if (kind === "lean") {
    weight = liveCfg.walkingLb * liveCfg.standingFactor + n(1) * 2;
  } else if ((kind === "stand" || kind === "sit") && spike) {
    // A push with the wheels still: the usual scatter and the usual left and right share.
    weight = liveCfg.walkingLb * spikeSecondFactor(liveCfg, spike, second - spike.from) + n(1) * liveCfg.scatterLb;
  } else {
    weight = n(1) * 0.2; // hands off: about zero
  }
  const l = weight * share, r = weight * (1 - share);
  return {
    l, r,
    lc: counts,
    rc: wheelSensors === 2 ? Math.max(0, counts + (counts ? Math.round(n(4) * 0.6) : 0)) : 0,
    phase: kind,
  };
}

/**
 * The spike the loop is in at `second` (counted from the loop's first walking second; it may be
 * negative), or null. Each hands-off phase begins with a sit-down and ends with the stand-up of
 * the use that follows it, so the loop's walks and its lean keep their seconds. The lean is a
 * standing pause: no spike there. `salt` gives a restarted loop spikes of its own.
 */
export function loopSpikeAt(liveCfg, second, salt = 0) {
  const plan = loopPlan(liveCfg);
  const loop = Math.floor(second / plan.seconds);
  const s = second - loop * plan.seconds;
  const index = plan.phases.findIndex((p) => s >= p.from && s < p.to);
  const phase = plan.phases[index];
  if (phase.kind !== "idle") return null;
  const occurrence = loop * plan.phases.length + index;
  const sit = spikeOf(liveCfg, "sit", loop * plan.seconds + phase.from, salt + occurrence);
  if (second < sit.from + sit.seconds) return sit;
  // The stand-up belongs to the use it begins: the next phase's occurrence.
  const { seconds } = spikeNumbers(liveCfg, "stand", salt + occurrence + 1);
  const stand = spikeOf(liveCfg, "stand", loop * plan.seconds + phase.to - seconds, salt + occurrence + 1);
  return second >= stand.from ? stand : null;
}

/** How many seconds of stand-up come before the loop's first walking second. */
export function loopLeadSeconds(liveCfg, salt = 0) {
  return -loopSpikeAt(liveCfg, -1, salt).from;
}

/** The loop's reading in `second`, counted from its first walking second (negative: the stand-up before it). */
export function loopReading(liveCfg, second, wheelSensors = 2, salt = 0) {
  const spike = loopSpikeAt(liveCfg, second, salt);
  return liveReading(liveCfg, second, spike ? spike.kind : phaseAt(liveCfg, second).kind, wheelSensors, spike);
}

/**
 * What the sensors read in the second at tMs: {l, r, lc, rc, phase}. `startMs` is the loop's first
 * walking second. A walk, a pause leaning on the walker, a second walk, a sit-down spike, hands
 * off for long enough that the device goes to sleep, then the stand-up spike of the next loop,
 * which wakes it at the device's next 5-second check for weight (or the first wheel count does).
 */
export function livePhysical(liveCfg, startMs, tMs, wheelSensors = 2) {
  return loopReading(liveCfg, Math.floor((tMs - startMs) / 1000), wheelSensors);
}

export class LiveDevice {
  /**
   * @param cfg       `device` from config.mjs (timings), with `firmware` set to the live version
   * @param defs      `definitions` from config.mjs
   * @param physical  (tMs) => {l, r, lc, rc}
   */
  constructor({ cfg, defs, physical }) {
    Object.assign(this, { cfg, defs, physical });
    this.asleep = false;         // a device that was just plugged in is awake
    this.sleptAt = null;
    this.lastWheelAt = -Infinity;
    this.lastUseAt = null;
    this.nextCheckInAt = Infinity;
    this.queue = [];             // samples not yet confirmed by the server
    this.pendingEvents = [];
    this.reading = null;         // the newest reading: what `now` carries
    this.sayAsleep = false;      // the next upload is the one that says "going to sleep"
    this.checkInDue = false;
    this.recorded = 0;
    this.failed = 0;
  }

  event(t, type, data = {}) {
    this.pendingEvents.push({ t, type, data });
  }

  /** One second. Call it every second, whether or not an upload is on its way. */
  tick(t) {
    const { cfg, defs } = this;
    if (this.lastUseAt === null) {
      this.lastUseAt = t;
      this.event(t, "boot", { firmware: cfg.firmware, simulated: true });
    }
    const raw = this.physical(t);
    const l = roundTo(raw.l, cfg.poundsStep), r = roundTo(raw.r, cfg.poundsStep);
    const wheel = raw.lc > 0 || raw.rc > 0;
    if (wheel) this.lastWheelAt = t;
    const loaded = l > defs.inUseMinLb || r > defs.inUseMinLb;
    const sinceWheel = t - this.lastWheelAt;
    const moving = sinceWheel <= (defs.movingWindowSeconds - 1) * 1000;
    const inUse = loaded || sinceWheel <= (defs.inUseWindowSeconds - 1) * 1000;

    if (this.asleep) {
      const loadCheck = ((t - this.sleptAt) / 1000) % cfg.loadPollSeconds === 0;
      if (wheel) this.wake(t, "wheel");
      else if (loadCheck && loaded) this.wake(t, "load");
      else if (loadCheck) this.reading = { t, l, r, lc: 0, rc: 0, in_use: false, moving: false };  // what a check-in reports
      if (this.asleep && t >= this.nextCheckInAt) {
        this.event(t, "check_in");
        this.checkInDue = true;
        this.nextCheckInAt = t + cfg.checkInIntervalSeconds * 1000;
      }
      if (this.asleep) return;
    }

    this.reading = { t, l, r, lc: raw.lc, rc: raw.rc, in_use: inUse, moving };
    if (inUse) {
      // Record a sample only while in use.
      this.queue.push({ t, l, r, lc: raw.lc, rc: raw.rc });
      this.recorded += 1;
      this.lastUseAt = t;
    } else if (t - this.lastUseAt >= cfg.sleepAfterIdleSeconds * 1000) {
      this.event(t, "sleep");
      this.asleep = true;
      this.sleptAt = t;
      this.sayAsleep = true;     // upload what is left, and say so
      this.nextCheckInAt = t + cfg.checkInIntervalSeconds * 1000;
    }
  }

  wake(t, source) {
    this.asleep = false;
    this.sayAsleep = false;
    this.lastUseAt = t;
    this.event(t, "wake", { source });
  }

  /**
   * The body to post now, or null when the device is asleep with nothing to say. Awake: one every
   * second. Asleep: the upload that says so (repeated until it is confirmed), and the check-ins.
   */
  takeUpload(t) {
    if (this.reading === null) return null;
    if (this.asleep && !this.sayAsleep && !this.checkInDue) return null;
    const samples = this.queue.slice(0, this.cfg.maxSamplesPerUpload);
    const events = this.pendingEvents.slice(0, this.cfg.maxEventsPerUpload);
    return {
      firmware: this.cfg.firmware,
      sent_at: iso(t),
      samples: samples.map((s) => ({ t: iso(s.t), l: s.l, r: s.r, lc: s.lc, rc: s.rc })),
      events: events.map((e) => ({ t: iso(e.t), type: e.type, data: e.data })),
      command_results: [],
      now: { ...this.reading, t: iso(this.reading.t), sleeping: this.asleep },
    };
  }

  /** The server answered 200 with every sample accepted: only now are they deleted. */
  confirm(body) {
    const sent = new Set(body.samples.map((s) => Date.parse(s.t)));
    this.queue = this.queue.filter((s) => !sent.has(s.t));
    const events = new Set(body.events.map((e) => `${Date.parse(e.t)} ${e.type}`));
    this.pendingEvents = this.pendingEvents.filter((e) => !events.has(`${e.t} ${e.type}`));
    if (body.now.sleeping) { this.sayAsleep = false; this.checkInDue = false; }
  }

  /** The upload failed or its reply never came: everything stays queued and goes with the next one. */
  failedUpload() {
    this.failed += 1;
  }

  /** In words, for the status line. */
  state() {
    if (this.asleep) return "asleep";
    if (!this.reading) return "starting";
    if (this.reading.moving) return "walking";
    if (this.reading.in_use) return "in use, not moving";
    return "awake, not in use";
  }
}
