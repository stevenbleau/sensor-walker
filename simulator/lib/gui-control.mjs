// What the man in the window is doing, and what the window says about the device (pure: no clock,
// no network, no DOM). `npm run sim:gui` gives this to the same LiveDevice and upload loop that
// `npm run sim:live` uses.
//
//   automatic   the loop of sim:live, unchanged: stand up, walk, lean, walk, sit down, hands off,
//               sleep, wake
//   manual      after the button. Start: he stands up (a spike of weight, wheels still), then walks
//               until stopped. Stop: he sits down (a spike), then hands off the walker. The device
//               then does what the firmware does: not in use, asleep after its idle time, awake
//               again at a wheel count or at its 5-second check for weight
//   time is up  a limit was set (a hosted project): he sits down, hands off, so the device goes to
//               sleep by its own rule and its uploads stop
//
// Manual walking is the loop's walking phase (liveReading "walk"), and a manual spike is the loop's
// spike (liveReading "stand" or "sit"): the same speed, weight, shape and scatter. These are
// made-up readings. They describe no real person.

import { liveReading, loopLeadSeconds, loopSpikeAt, phaseAt, spikeOf } from "./live-device.mjs";

/** The next second to be read: a press never changes the second it falls in, which the device has read already. */
const wholeSecond = (ms) => Math.floor(ms / 1000) * 1000 + 1000;
/** On his feet with his hands on the walker: nothing to stand up from. */
const UP = new Set(["walk", "lean"]);

export class GuiControl {
  /**
   * @param liveCfg       `live` from config.mjs
   * @param startMs       the device's first second
   * @param wheelSensors  1 or 2
   * @param limitMinutes  null for no limit
   * @param loopStartMs   the loop's first walking second. The command sets it `loopLeadSeconds`
   *                      after startMs, so the run begins with the stand-up, as sim:live does
   */
  constructor({ liveCfg, startMs, wheelSensors = 2, limitMinutes = null, loopStartMs = startMs }) {
    Object.assign(this, { liveCfg, startMs, wheelSensors });
    this.mode = "auto";
    this.walking = false;          // manual mode: is he walking (or standing up to walk)
    this.spike = null;             // manual mode: the stand-up or sit-down, in seconds since startMs
    this.loopStartMs = loopStartMs;   // automatic mode: the loop's first walking second
    this.salt = 0;                 // automatic mode: which loop this is, for its spikes
    this.before = null;            // {untilMs, state}: what held until the last press took effect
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

  secondOf(tMs) {
    return Math.floor((tMs - this.startMs) / 1000);
  }

  /**
   * What he does in the second at tMs if no limit has ended: {kind, second, spike, offset}.
   * `second` picks the scatter and is what `spike.from` is counted in; `offset` turns it into
   * seconds since startMs. A press takes effect at the next whole second; until then the state
   * before it holds, so a second whose reading is asked for late still gets what happened in it.
   */
  free(tMs) {
    const state = this.before && tMs < this.before.untilMs ? this.before.state : this;
    if (state.mode === "manual") {
      const second = this.secondOf(tMs);
      const spike = state.spike && second >= state.spike.from && second < state.spike.from + state.spike.seconds ? state.spike : null;
      return { kind: spike ? spike.kind : state.walking ? "walk" : "idle", second, spike, offset: 0 };
    }
    // Exactly sim:live's reading: the scatter runs with the loop's own seconds.
    const second = Math.floor((tMs - state.loopStartMs) / 1000);
    const spike = loopSpikeAt(this.liveCfg, second, state.salt);
    return { kind: spike ? spike.kind : phaseAt(this.liveCfg, second).kind, second, spike, offset: (state.loopStartMs - this.startMs) / 1000 };
  }

  /**
   * What he does in the second at tMs. When a limit ends he sits down if he was on his feet (or
   * finishes the sit-down he was in), then hands off.
   */
  at(tMs) {
    const second = this.secondOf(tMs);
    if (this.halted) return { kind: "idle", second, spike: null, offset: 0 };
    if (!this.expired(tMs)) return this.free(tMs);
    const endSecond = Math.ceil((this.endMs - this.startMs) / 1000);     // the first second after the limit
    const last = this.free(this.startMs + (endSecond - 1) * 1000);
    const spike = last.kind === "sit" ? { ...last.spike, from: last.spike.from + last.offset }
      : last.kind === "idle" ? null
        : spikeOf(this.liveCfg, "sit", endSecond, endSecond);
    const inSpike = spike && second < spike.from + spike.seconds;
    return { kind: inSpike ? "sit" : "idle", second, spike: inSpike ? spike : null, offset: 0 };
  }

  /** What he is doing in the second at tMs: "walk", "lean", "stand", "sit" or "idle". */
  kindAt(tMs) {
    return this.at(tMs).kind;
  }

  /** A press takes effect at the next whole second: the moment from which the window shows it, which is at once. */
  shownAt(nowMs) {
    return this.before && nowMs < this.before.untilMs && !this.expired(nowMs) ? this.before.untilMs : nowMs;
  }

  /** What the button would stop: he is walking, or standing up to walk. Changes the moment it is pressed. */
  walkingAsked(nowMs) {
    if (this.expired(nowMs) || this.halted) return false;
    if (this.mode === "manual") return this.walking;
    const kind = this.free(this.shownAt(nowMs)).kind;
    return kind === "walk" || kind === "stand";
  }

  /** "stand" or "sit" while he is in a spike (from the moment the button is pressed), else null. A note of the simulator's. */
  spikeNow(nowMs) {
    const t = this.shownAt(nowMs);
    const kind = t === nowMs ? this.kindAt(nowMs) : this.free(t).kind;
    return kind === "stand" || kind === "sit" ? kind : null;
  }

  /** The device's `physical`: what the sensors read in the second at tMs. */
  physical(tMs) {
    const { kind, second, spike } = this.at(tMs);
    return liveReading(this.liveCfg, second, kind, this.wheelSensors, spike);
  }

  /** Keeps what held until now, then changes the state from the next whole second. */
  press(nowMs, change) {
    const now = this.free(nowMs);
    const untilMs = wholeSecond(nowMs);
    // Pressed again within the same second: what held before the first press still holds until then.
    if (!this.before || this.before.untilMs !== untilMs) {
      const { mode, walking, spike, loopStartMs, salt } = this;
      this.before = { untilMs, state: { mode, walking, spike, loopStartMs, salt } };
    }
    change(now, this.secondOf(wholeSecond(nowMs)));
    return true;
  }

  /**
   * The button. Takes over from the loop. From hands off (or half way down) he stands up first: a
   * spike, wheels still, then walking. Already on his feet, he just walks. Does nothing once the
   * time is up.
   */
  start(nowMs) {
    if (this.expired(nowMs)) return false;
    return this.press(nowMs, (now, next) => {
      this.spike = UP.has(now.kind) ? null
        : now.kind === "stand" ? { ...now.spike, from: now.spike.from + now.offset }     // already standing up: he goes on
          : spikeOf(this.liveCfg, "stand", next, next);
      this.mode = "manual";
      this.walking = true;
    });
  }

  /** The button. On his feet (or half way up) he sits down: a spike, then hands off. */
  stop(nowMs) {
    if (this.expired(nowMs)) return false;
    return this.press(nowMs, (now, next) => {
      this.spike = now.kind === "idle" ? null
        : now.kind === "sit" ? { ...now.spike, from: now.spike.from + now.offset }       // already sitting down: he goes on
          : spikeOf(this.liveCfg, "sit", next, next);
      this.mode = "manual";
      this.walking = false;
    });
  }

  /** The loop from its beginning, at the next whole second: on his feet a walk, otherwise its stand-up first. */
  restartLoop(nowMs, standing) {
    const next = wholeSecond(nowMs);
    this.mode = "auto";
    this.walking = false;
    this.spike = null;
    this.salt = this.secondOf(next);
    this.loopStartMs = next + (standing ? 0 : loopLeadSeconds(this.liveCfg, this.salt) * 1000);
  }

  /** The switch: back to the loop, from its beginning. */
  auto(nowMs) {
    if (this.expired(nowMs)) return false;
    return this.press(nowMs, (now) => this.restartLoop(nowMs, UP.has(now.kind)));
  }

  /** "15 more minutes". After the time was up, the loop starts again if it was running; a stopped man stays stopped. */
  extend(nowMs, minutes) {
    if (this.endMs === null) return false;
    if (this.expired(nowMs)) {
      // He sat down when the time ran out, so the loop begins with its stand-up.
      // Until the next whole second he is as the limit left him: off the walker.
      this.before = { untilMs: wholeSecond(nowMs), state: { mode: "manual", walking: false, spike: null, loopStartMs: this.loopStartMs, salt: this.salt } };
      this.endMs = nowMs + minutes * 60_000;
      if (this.mode === "auto") this.restartLoop(nowMs, false);
      else { this.walking = false; this.spike = null; }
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
  const doing = control.spikeNow(nowMs);
  const speed = meter.speedMmPerSecond();
  const awake = !!r && !device.asleep;
  const moving = awake && (r.lc > 0 || r.rc > 0);
  const session = meter.shown(nowMs);
  return {
    simulated: true,
    state: device.state(),                       // the device's own word for it
    mode: expired || control.halted ? "ended" : control.mode,
    walkingAsked: control.walkingAsked(nowMs),   // what the button would stop: it answers the moment it is pressed
    // The simulator's own note, not the device's: "stand" or "sit" while he pushes himself up or
    // lowers himself. A sleeping walker does not know it until its next check for weight.
    doing,
    loadPollSeconds: deviceCfg.loadPollSeconds,
    asleep: device.asleep,
    // The picture follows the readings: wheels counting, weight on the back legs. In a spike his
    // hands are on the grips whatever the device has noticed so far.
    moving,
    handsOn: doing !== null || (awake && (r.l > defs.inUseMinLb || r.r > defs.inUseMinLb || r.lc > 0 || r.rc > 0)),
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
