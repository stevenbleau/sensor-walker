// Pure validation of the upload body (plan section 7). No I/O, so it can be tested on its own.

export const LIMITS = {
  maxBodyBytes: 1_000_000,
  maxSamples: 5000, // 5 minutes is 300; this leaves room for an offline backlog sent in chunks
  maxEvents: 500,
  maxCommandResults: 50,
  maxAbsPounds: 2000, // far beyond a 2 x 200 kg cell pair; rejects garbage, keeps negatives
  maxCountsPerSecond: 1000,
  maxFutureSeconds: 3600, // a sample stamped over an hour ahead of the server means a bad clock
};

export type Sample = { t: string; l: number; r: number; lc: number; rc: number };
export type DeviceEvent = { t: string; type: string; data: Record<string, unknown> };
export type CommandResult = { id: string; status: "done" | "failed"; result: Record<string, unknown> | null };
// The walker's current reading. Not a sample: the server keeps only the newest one per walker.
export type Now = {
  t: string; l: number; r: number; lc: number; rc: number;
  in_use: boolean; moving: boolean; sleeping: boolean;
};
export type Batch = {
  firmware: string;
  sent_at: string;
  samples: Sample[];
  events: DeviceEvent[];
  command_results: CommandResult[];
  now?: Now; // optional: older firmware does not send it
};

export type Validation = { ok: true; batch: Batch } | { ok: false; error: string };

// UTC only, as the plan requires: 2026-12-28T23:10:01Z, optional fraction.
const UTC_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;
const EVENT_TYPE = /^[a-z][a-z0-9_]{0,39}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseTime(v: unknown): number | null {
  if (typeof v !== "string" || !UTC_TIME.test(v)) return null;
  const ms = Date.parse(v);
  return Number.isNaN(ms) ? null : ms;
}

function isPounds(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= LIMITS.maxAbsPounds;
}

function isCount(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= LIMITS.maxCountsPerSecond;
}

export function validateBatch(body: unknown, nowMs: number): Validation {
  const fail = (error: string): Validation => ({ ok: false, error });
  if (!isObject(body)) return fail("body must be a JSON object");

  const { firmware, sent_at } = body;
  if (typeof firmware !== "string" || firmware.length < 1 || firmware.length > 40) {
    return fail("firmware must be a string of 1 to 40 characters");
  }
  if (parseTime(sent_at) === null) return fail("sent_at must be a UTC time like 2026-12-28T23:15:00Z");

  const samples = body.samples ?? [];
  const events = body.events ?? [];
  const results = body.command_results ?? [];
  if (!Array.isArray(samples)) return fail("samples must be an array");
  if (!Array.isArray(events)) return fail("events must be an array");
  if (!Array.isArray(results)) return fail("command_results must be an array");
  if (samples.length > LIMITS.maxSamples) return fail(`at most ${LIMITS.maxSamples} samples per upload`);
  if (events.length > LIMITS.maxEvents) return fail(`at most ${LIMITS.maxEvents} events per upload`);
  if (results.length > LIMITS.maxCommandResults) {
    return fail(`at most ${LIMITS.maxCommandResults} command_results per upload`);
  }

  const latest = nowMs + LIMITS.maxFutureSeconds * 1000;

  const outSamples: Sample[] = [];
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (!isObject(s)) return fail(`samples[${i}] must be an object`);
    const t = parseTime(s.t);
    if (t === null) return fail(`samples[${i}].t must be a UTC time`);
    if (t > latest) return fail(`samples[${i}].t is in the future`);
    if (!isPounds(s.l) || !isPounds(s.r)) return fail(`samples[${i}].l and .r must be pounds`);
    if (!isCount(s.lc) || !isCount(s.rc)) return fail(`samples[${i}].lc and .rc must be whole counts, 0 or more`);
    outSamples.push({ t: s.t as string, l: s.l, r: s.r, lc: s.lc, rc: s.rc });
  }

  const outEvents: DeviceEvent[] = [];
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (!isObject(e)) return fail(`events[${i}] must be an object`);
    const t = parseTime(e.t);
    if (t === null) return fail(`events[${i}].t must be a UTC time`);
    if (t > latest) return fail(`events[${i}].t is in the future`);
    if (typeof e.type !== "string" || !EVENT_TYPE.test(e.type)) {
      return fail(`events[${i}].type must be lower_snake_case, up to 40 characters`);
    }
    if (e.data !== undefined && !isObject(e.data)) return fail(`events[${i}].data must be an object`);
    outEvents.push({ t: e.t as string, type: e.type, data: (e.data as Record<string, unknown>) ?? {} });
  }

  const outResults: CommandResult[] = [];
  for (let i = 0; i < results.length; i++) {
    const c = results[i];
    if (!isObject(c)) return fail(`command_results[${i}] must be an object`);
    if (typeof c.id !== "string" || !UUID.test(c.id)) return fail(`command_results[${i}].id must be a command ID`);
    if (c.status !== "done" && c.status !== "failed") {
      return fail(`command_results[${i}].status must be "done" or "failed"`);
    }
    if (c.result !== undefined && c.result !== null && !isObject(c.result)) {
      return fail(`command_results[${i}].result must be an object`);
    }
    outResults.push({ id: c.id, status: c.status, result: (c.result as Record<string, unknown>) ?? null });
  }

  const batch: Batch = { firmware, sent_at: sent_at as string, samples: outSamples, events: outEvents, command_results: outResults };

  // Optional. Checked as strictly as a sample; unknown keys are dropped.
  const now = body.now;
  if (now !== undefined && now !== null) {
    if (!isObject(now)) return fail("now must be an object");
    const t = parseTime(now.t);
    if (t === null) return fail("now.t must be a UTC time");
    if (t > latest) return fail("now.t is in the future");
    if (!isPounds(now.l) || !isPounds(now.r)) return fail("now.l and .r must be pounds");
    if (!isCount(now.lc) || !isCount(now.rc)) return fail("now.lc and .rc must be whole counts, 0 or more");
    for (const key of ["in_use", "moving", "sleeping"] as const) {
      if (typeof now[key] !== "boolean") return fail(`now.${key} must be true or false`);
    }
    batch.now = {
      t: now.t as string, l: now.l, r: now.r, lc: now.lc, rc: now.rc,
      in_use: now.in_use as boolean, moving: now.moving as boolean, sleeping: now.sleeping as boolean,
    };
  }

  return { ok: true, batch };
}
