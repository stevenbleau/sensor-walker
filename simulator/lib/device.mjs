// The fake device (logic only: the sensors and the network are passed in).
// It follows plan section 6 the way the real firmware will:
//   - one sample a second, recorded only while in use
//   - an upload every 5 minutes during use; samples are deleted only after the server confirms them
//   - if an upload fails, samples stay queued and are sent again at the next interval
//   - after 2 minutes with no use: upload what is left, then sleep
//   - asleep: wake on a wheel, or on over 4 lb at a 5-second check; connect once an hour (check-in)
//   - commands come back in the upload reply; the result (zero: done or failed) is reported straight away
// Simulated time is a loop over seconds, so a day takes a moment. Timestamps are real UTC times.
//
// The device keeps a ledger of everything it recorded and every upload it tried. The ledger is the
// device's own account: tests compare the database with it.

import { roundTo } from "./motion.mjs";
import { iso } from "./time.mjs";

const wire = (s) => ({ t: iso(s.t), l: s.l, r: s.r, lc: s.lc, rc: s.rc });

export class FakeDevice {
  /**
   * @param cfg       `device` from config.mjs
   * @param defs      `definitions` from config.mjs
   * @param physical  (tMs) => {l, r, lc, rc}: what the sensors read before zeroing, called once a second in order
   * @param transport async (body, tMs) => {status, json}; throws when the upload or its reply is lost
   */
  constructor({ cfg, defs, physical, transport }) {
    Object.assign(this, { cfg, defs, physical, transport });
    this.zero = [0, 0];
    this.asleep = true;
    this.sleptAt = null;
    this.wakeAt = -Infinity;
    this.lastWheelAt = -Infinity;
    this.lastUseAt = -Infinity;
    this.lastZeroAt = -Infinity;
    this.nextUploadAt = Infinity;
    this.nextCheckInAt = null;
    this.failedStreak = 0;
    this.recent = []; // last few raw readings, for "steady"
    this.queue = []; // samples not yet confirmed by the server (the flash file)
    this.pendingEvents = [];
    this.pendingResults = [];
    this.ran = new Map(); // command id -> result, so a command handed out twice runs once
    this.ledger = { samples: [], events: [], uploads: [], commands: [] };
  }

  event(t, type, data = {}) {
    const e = { t, type, data };
    this.pendingEvents.push(e);
    this.ledger.events.push(e);
  }

  steady() {
    const { steadyRangeLb } = this.cfg.autoZero;
    if (this.recent.length < 5 || this.recent.some((x) => x.lc > 0 || x.rc > 0)) return false;
    const range = (key) => Math.max(...this.recent.map((x) => x[key])) - Math.min(...this.recent.map((x) => x[key]));
    return range("l") < steadyRangeLb && range("r") < steadyRangeLb;
  }

  /** Sets the zero to the current steady reading. Every zero is logged with the old and new values. */
  doZero(t, source, extra = {}) {
    const mean = (key) => Number((this.recent.reduce((a, x) => a + x[key], 0) / this.recent.length).toFixed(2));
    const old = [...this.zero];
    this.zero = [mean("l"), mean("r")];
    this.lastZeroAt = t;
    this.event(t, "zero", { source, old, new: [...this.zero], ...extra });
    return { old, new: [...this.zero] };
  }

  runCommand(command, t) {
    if (this.ran.has(command.id)) return this.ran.get(command.id); // already run: report the same result again
    let outcome;
    if (command.type !== "zero") outcome = { status: "failed", result: { reason: "unknown command" } };
    else if (!this.steady()) outcome = { status: "failed", result: { reason: "readings not steady" } };
    else if (this.lastZeroAt === t) outcome = { status: "done", result: { old: [...this.zero], new: [...this.zero] } };
    else outcome = { status: "done", result: this.doZero(t, "command", { command_id: command.id }) };
    const result = { id: command.id, ...outcome };
    this.ran.set(command.id, result);
    this.ledger.commands.push({ t, type: command.type, ...result });
    return result;
  }

  /** One connection: send what is queued (in several uploads if it is a backlog), run commands, report results. */
  async connect(t, reason) {
    for (let round = 0; round < 50; round++) {
      const samples = this.queue.slice(0, this.cfg.maxSamplesPerUpload);
      const events = this.pendingEvents.slice(0, this.cfg.maxEventsPerUpload);
      const results = [...this.pendingResults];
      const body = {
        firmware: this.cfg.firmware,
        sent_at: iso(t),
        samples: samples.map(wire),
        events: events.map((e) => ({ t: iso(e.t), type: e.type, data: e.data })),
        command_results: results,
      };
      let res = null;
      try {
        res = await this.transport(body, t);
      } catch { /* no reply: treated like any failed upload */ }
      const ok = res?.status === 200 && res.json?.accepted === samples.length;
      this.ledger.uploads.push({
        t, reason, ok, status: res?.status ?? null,
        samples: samples.length, events: events.length, command_results: results.length,
        first_sample: samples[0]?.t ?? null, last_sample: samples[samples.length - 1]?.t ?? null,
      });
      if (!ok) {
        // Keep everything and try again at the next interval. Failed uploads are reported as a fault.
        this.failedStreak += 1;
        this.event(t, "fault", { flag: "upload_failed", streak: this.failedStreak });
        return false;
      }
      this.failedStreak = 0;
      this.queue.splice(0, samples.length); // delete local samples only after the server confirms them
      this.pendingEvents.splice(0, events.length);
      this.pendingResults.splice(0, results.length);
      for (const command of res.json.commands ?? []) this.pendingResults.push(this.runCommand(command, t));
      if (!this.queue.length && !this.pendingEvents.length && !this.pendingResults.length) return true;
    }
    return false;
  }

  wake(t, source) {
    this.asleep = false;
    this.wakeAt = t;
    this.lastUseAt = t;
    this.nextUploadAt = t + this.cfg.batchIntervalSeconds * 1000;
    this.event(t, "wake", { source });
  }

  /** One simulated second. */
  async tick(t) {
    const { cfg, defs } = this;
    if (this.nextCheckInAt === null) this.nextCheckInAt = t; // first second after power-up: check in
    const raw = this.physical(t);
    this.recent.push(raw);
    if (this.recent.length > 5) this.recent.shift();
    const wheel = raw.lc > 0 || raw.rc > 0;
    if (wheel) this.lastWheelAt = t;
    const l = roundTo(raw.l - this.zero[0], cfg.poundsStep);
    const r = roundTo(raw.r - this.zero[1], cfg.poundsStep);
    const loaded = l > defs.inUseMinLb || r > defs.inUseMinLb;
    const inUse = loaded || t - this.lastWheelAt <= (defs.inUseWindowSeconds - 1) * 1000;

    if (this.asleep) {
      // Do not zero on waking: hands may already be on the grips.
      const loadCheck = ((t - (this.sleptAt ?? t)) / 1000) % cfg.loadPollSeconds === 0;
      if (wheel) this.wake(t, "wheel");
      else if (loadCheck && loaded) this.wake(t, "load");
    }

    if (!this.asleep) {
      const goingToSleep = !inUse && t - this.lastUseAt >= cfg.sleepAfterIdleSeconds * 1000;
      if (!goingToSleep && t >= this.nextUploadAt) {
        // The 5-minute upload carries the samples up to, not including, this second.
        await this.connect(t, "batch");
        this.nextUploadAt += cfg.batchIntervalSeconds * 1000;
      }
      if (inUse) {
        const sample = { t, l, r, lc: raw.lc, rc: raw.rc };
        this.queue.push(sample);
        this.ledger.samples.push(sample);
        this.lastUseAt = t;
      }
      const still = t - Math.max(this.lastWheelAt, this.wakeAt);
      if (still === cfg.autoZero.stillSeconds * 1000 && this.steady()
        && Math.abs(l) < cfg.autoZero.withinLb && Math.abs(r) < cfg.autoZero.withinLb) {
        this.doZero(t, "auto");
      }
      if (goingToSleep) {
        this.event(t, "sleep");
        await this.connect(t, "sleep"); // upload what is left
        this.asleep = true;
        this.sleptAt = t;
        this.nextUploadAt = Infinity;
        this.nextCheckInAt = t + cfg.checkInIntervalSeconds * 1000;
      }
    } else if (t >= this.nextCheckInAt) {
      this.event(t, "check_in");
      await this.connect(t, "check_in");
      this.nextCheckInAt = t + cfg.checkInIntervalSeconds * 1000;
    }
  }

  /** Runs every second from `fromMs` up to (not including) `toMs`. `actions` are [{at, run}] hooks, e.g. the app asking for a zero. */
  async run(fromMs, toMs, actions = []) {
    const todo = [...actions].sort((a, b) => a.at - b.at);
    for (let t = fromMs; t < toMs; t += 1000) {
      while (todo.length && todo[0].at <= t) await todo.shift().run(t);
      await this.tick(t);
    }
  }
}

/**
 * The network between the device and the server, for playing out failures on purpose.
 *   offline:        [[fromMs, toMs], ...]  uploads in these spans never reach the server
 *   loseReplyAfter: [tMs, ...]             the first upload with samples at or after each time reaches
 *                                          the server, but its reply is lost, so the device resends
 * `log` records what really happened to every attempt.
 */
export function makeNetwork({ send, offline = [], loseReplyAfter = [] }) {
  const log = [];
  const toLose = [...loseReplyAfter].sort((a, b) => a - b);
  const transport = async (body, t) => {
    let mode = "ok";
    if (offline.some(([a, b]) => t >= a && t < b)) mode = "offline";
    else if (toLose.length && t >= toLose[0] && body.samples.length) {
      mode = "lost_reply";
      toLose.shift();
    }
    const entry = { t, mode, delivered: false, status: null, samples: body.samples.map((s) => Date.parse(s.t)) };
    log.push(entry);
    if (mode === "offline") throw new Error("offline");
    const res = await send(body);
    entry.delivered = true;
    entry.status = res.status;
    if (mode === "lost_reply") throw new Error("reply lost");
    return res;
  };
  return { transport, log };
}
