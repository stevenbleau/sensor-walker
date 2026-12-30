// What the man in the window is doing, and what the window says about the device (pure: no clock,
// no network, no DOM). `npm run sim:gui` gives this to the same LiveDevice and upload loop that
// `npm run sim:live` uses.
//
//   automatic   the loop of sim:live, unchanged: walk, lean, walk, hands off, sleep, wake
//   manual      after the button: walking until stopped, or hands off the walker. The device then
//               does what the firmware does: not in use, asleep after its idle time, awake again
//               (a wake event) at the next wheel count
//   time is up  a limit was set (a hosted project): hands off, so the device goes to sleep by its
//               own rule and its uploads stop
//
// Manual walking is the loop's walking phase (liveReading "walk"): the same speed, weight and
// scatter. These are made-up readings. They describe no real person.

import { liveReading, phaseAt } from "./live-device.mjs";

const wholeSecond = (ms) => Math.ceil(ms / 1000) * 1000;

export class GuiControl {
  /**
   * @param liveCfg       `live` from config.mjs
   * @param startMs       the device's first second
   * @param wheelSensors  1 or 2
   * @param limitMinutes  null for no limit
   */
  constructor({ liveCfg, startMs, wheelSensors = 2, limitMinutes = null }) {
    Object.assign(this, { liveCfg, startMs, wheelSensors });
    this.mode = "auto";
    this.walking = false;          // manual mode: is he walking
    this.loopStartMs = startMs;    // automatic mode: when the loop began
    this.endMs = limitMinutes === null ? null : startMs + limitMinutes * 60_000;
    this.halted = false;           // the server refused the token or the address: nothing more to do
  }

  /** The uploads were refused for good: he stops, and the button does nothing more. */
  halt() {
    this.halted = true;
  }

  expired(tMs) {
    return this.endMs !== null && tMs >= this.endMs;
  }

  /** What he is doing in the second at tMs: "walk", "lean" or "idle". */
  kindAt(tMs) {
    if (this.expired(tMs) || this.halted) return "idle";
    if (this.mode === "manual") return this.walking ? "walk" : "idle";
    return phaseAt(this.liveCfg, Math.floor((tMs - this.loopStartMs) / 1000)).kind;
  }

  /** The device's `physical`: what the sensors read in the second at tMs. */
  physical(tMs) {
    if (this.mode === "auto" && !this.expired(tMs) && !this.halted) {
      // Exactly sim:live's reading: the scatter runs with the loop's own seconds.
      const second = Math.floor((tMs - this.loopStartMs) / 1000);
      return liveReading(this.liveCfg, second, phaseAt(this.liveCfg, second).kind, this.wheelSensors);
    }
    return liveReading(this.liveCfg, Math.floor((tMs - this.startMs) / 1000), this.kindAt(tMs), this.wheelSensors);
  }

  /** The button. Takes over from the loop. Does nothing once the time is up. */
  start(nowMs) {
    if (this.expired(nowMs)) return false;
    this.mode = "manual";
    this.walking = true;
    return true;
  }

  stop(nowMs) {
    if (this.expired(nowMs)) return false;
    this.mode = "manual";
    this.walking = false;
    return true;
  }

  /** The switch: back to the loop, from its beginning (a walk). */
  auto(nowMs) {
    if (this.expired(nowMs)) return false;
    this.mode = "auto";
    this.walking = false;
    this.loopStartMs = wholeSecond(nowMs);
    return true;
  }

  /** "15 more minutes". After the time was up, the loop starts again if it was running; a stopped man stays stopped. */
  extend(nowMs, minutes) {
    if (this.endMs === null) return false;
    if (this.expired(nowMs)) {
      this.endMs = nowMs + minutes * 60_000;
      if (this.mode === "auto") this.loopStartMs = wholeSecond(nowMs);
      else this.walking = false;
    } else {
      this.endMs += minutes * 60_000;
    }
    return true;
  }

  /**
   * True when nothing more may be sent: the time is up and the device has said it is asleep. Its
   * hourly check-in is held back too, so a window left open costs nothing.
   */
  silent(device, nowMs) {
    return this.expired(nowMs) && device.asleep && !device.sayAsleep;
  }

  /** One of the page's four requests. Returns false for anything else. */
  apply(action, nowMs, extendMinutes) {
    if (this.halted) return false;
    if (action === "start") return this.start(nowMs);
    if (action === "stop") return this.stop(nowMs);
    if (action === "auto") return this.auto(nowMs);
    if (action === "extend") return this.extend(nowMs, extendMinutes);
    return false;
  }
}

/**
 * The session's distance and the speed, added up from the samples the device records: the same
 * numbers it uploads. A session is what it is on the Live page and in Activity (docs/web.md): one
 * walk. Walking seconds at most `walkGapSeconds` apart are one session; a longer break ends it;
 * under `minWalkSeconds` of walking it is not a session. The two values are the simulator's copies
 * of app_config's (config.mjs, `definitions`): the device has no way to read the database.
 */
export class SessionMeter {
  constructor({ distancePerCountMm, wheelSensors, speedWindowSeconds, walkGapSeconds, minWalkSeconds }) {
    Object.assign(this, { distancePerCountMm, wheelSensors, speedWindowSeconds, walkGapSeconds, minWalkSeconds });
    this.current = null;       // the newest stretch of walking: {lastT, mm, seconds}
    this.last = null;          // the latest stretch before it that was long enough to be a session
    this.recent = [];          // the last seconds' readings: {t, mm, moving}
    this.seen = 0;             // device.recorded when last looked
  }

  mmOf(reading) {
    return ((reading.lc + reading.rc) / this.wheelSensors) * this.distancePerCountMm;
  }

  /** Call after every device.tick(). */
  after(device) {
    const reading = device.reading;
    if (!reading || device.asleep) { this.recent = []; this.seen = device.recorded; return; }
    const recorded = device.recorded > this.seen;                // this second became a sample
    this.seen = device.recorded;
    const mm = recorded ? this.mmOf(reading) : 0;
    const walking = recorded && reading.moving;                  // a walking second, as the database flags it
    if (walking) {
      if (!this.current || reading.t - this.current.lastT > this.walkGapSeconds * 1000) {
        if (this.current && this.current.seconds >= this.minWalkSeconds) this.last = this.current;
        this.current = { lastT: reading.t, mm: 0, seconds: 0 };
      }
      this.current.mm += mm;
      this.current.seconds += 1;
      this.current.lastT = reading.t;
    }
    this.recent.push({ t: reading.t, mm, moving: walking });
    const from = reading.t - (this.speedWindowSeconds - 1) * 1000;
    this.recent = this.recent.filter((s) => s.t >= from);
  }

  /**
   * What the window shows at nowMs, as the Live page does: the stretch going on (also in its
   * first seconds), else the last one that was a session, else nothing yet.
   * @returns {{mm: number, going: boolean}}
   */
  shown(nowMs) {
    const c = this.current;
    if (c && nowMs - c.lastT <= this.walkGapSeconds * 1000) return { mm: c.mm, going: true };
    const over = c && c.seconds >= this.minWalkSeconds ? c : this.last;
    return over ? { mm: over.mm, going: false } : { mm: 0, going: true };
  }

  /**
   * Millimetres a second, as the Live page works it out: the distance of the walking seconds looked
   * back on, divided by how many they are. Null when the newest second is not a walking second.
   */
  speedMmPerSecond() {
    if (!this.recent.length || !this.recent.at(-1).moving) return null;
    const walking = this.recent.filter((s) => s.moving);
    return walking.reduce((a, s) => a + s.mm, 0) / walking.length;   // sums first, divide last
  }
}

const ERRORS = {
  401: "The project refused the walker's token. Uploads have stopped.",
  404: "There is no ingest function at that address. Uploads have stopped.",
};

/** The last upload failure in plain words, or null. Never contains the token or a key. */
export function errorWords(failure) {
  if (!failure) return null;
  if (failure.kind === "timeout") return "No answer in time. Readings are kept and sent again.";
  if (failure.kind === "network") return "Could not reach the address. Readings are kept and sent again.";
  return ERRORS[failure.status] ?? `The server answered with an error (status ${failure.status}). Readings are kept and sent again.`;
}

/**
 * The words where the countdown is. Under an hour a clock ("Time left 14:59"); from an hour up,
 * hours and minutes ("Time left 9 h 59 min", never "599:59"); no limit at all says so.
 * @param secondsLeft  null for no limit
 */
export function timeLeftWords(secondsLeft, expired) {
  if (secondsLeft === null) return "No time limit";
  if (expired) return "Time is up";
  if (secondsLeft < 3600) return `Time left ${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, "0")}`;
  return `Time left ${Math.floor(secondsLeft / 3600)} h ${Math.floor((secondsLeft % 3600) / 60)} min`;
}

/**
 * Everything the page shows, as plain data. Nothing secret goes in: no token, no key.
 * @param where  {kind: "local" | "hosted", address, liveUrl, assumedCount, noLimit?}
 */
export function guiView({ nowMs, control, device, runner, meter, where, guiCfg, defs, deviceCfg }) {
  const r = device.reading;
  const expired = control.expired(nowMs);
  const kind = control.kindAt(nowMs);
  const speed = meter.speedMmPerSecond();
  const awake = !!r && !device.asleep;
  const moving = awake && (r.lc > 0 || r.rc > 0);
  const session = meter.shown(nowMs);
  return {
    simulated: true,
    state: device.state(),                       // the device's own word for it
    mode: expired || control.halted ? "ended" : control.mode,
    walkingAsked: kind === "walk",               // what the button would stop
    asleep: device.asleep,
    // The picture follows the readings: wheels counting, weight on the back legs.
    moving,
    handsOn: awake && (r.l > defs.inUseMinLb || r.r > defs.inUseMinLb || r.lc > 0 || r.rc > 0),
    inUse: awake && r.in_use,
    leftLb: awake ? Math.max(0, r.l) : null,
    rightLb: awake ? Math.max(0, r.r) : null,
    speedMph: awake && r.in_use ? ((speed ?? 0) * 3600) / guiCfg.mmPerMile : null,
    speedMps: moving ? (speed ?? meter.mmOf(r)) / 1000 : 0,   // sets the stride rate
    idleMinutes: deviceCfg.sleepAfterIdleSeconds / 60,
    inUseSeconds: defs.inUseWindowSeconds,
    sessionFeet: Math.round(session.mm / guiCfg.mmPerFoot),
    sessionLabel: session.going ? "This session" : "Last session",
    where: { kind: where.kind, address: where.address },
    assumedCountMm: where.assumedCount ? meter.distancePerCountMm : null,
    liveUrl: where.liveUrl ?? null,
    uploads: { sent: runner.sent, failed: device.failed, waiting: device.queue.length },
    error: errorWords(runner.failure),
    stopped: runner.refused,
    // A limit: the time left and the button for more. A hosted project with --no-limit: the row
    // says so and has no button. The local stack with no limit: no row, as before.
    limit: control.endMs === null
      ? (where.noLimit ? { none: true, words: timeLeftWords(null, false) } : null)
      : {
        secondsLeft: Math.max(0, Math.ceil((control.endMs - nowMs) / 1000)),
        expired,
        extendMinutes: guiCfg.extendMinutes,
        words: timeLeftWords(Math.max(0, Math.ceil((control.endMs - nowMs) / 1000)), expired),
      },
  };
}
