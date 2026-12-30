// The Live page's arithmetic and rules (pure: no clock, no network, no DOM).
// Definitions are the plan's (section 5), the same as everywhere else: a walking second is one with
// a wheel count in it or within the moving window before it; speed is distance divided by walking
// seconds (sums first, divide last); a walk ends after the walk gap with no walking.

import type { SampleRow, SecondPoint } from "./aggregate";

/** public.walker_live: the newest reading a walker sent (docs/database.md). */
export interface LiveRow {
  t: string;
  l: number;
  r: number;
  lc: number;
  rc: number;
  in_use: boolean;
  moving: boolean;
  sleeping: boolean;
  asleep_since: string | null;
  /** When the database took it, on the database's clock. */
  received_at: string;
}

export interface LiveWalk { started_at: string; ended_at: string; walking_seconds: number; distance_mm: number }

export interface LiveToday {
  date: string;
  active_seconds: number;
  walking_seconds: number;
  weight_sum_left_lb: number;
  weight_sum_right_lb: number;
  distance_mm: number;
}

/**
 * One stretch of the walker being awake (docs/database.md): from its latest wake or boot (or its
 * first reading after the last sleep) to its sleep. It can hold several walks and the pauses
 * between them. `ended_at` is null until the walker goes to sleep.
 */
export interface LiveSession { started_at: string; ended_at: string | null; distance_mm: number }

/** What public.live_feed returns. */
export interface LiveFeed {
  server_now: string;
  walk_gap_seconds: number;
  last_seen_at: string | null;
  live: LiveRow | null;
  samples: SampleRow[];
  walk: LiveWalk | null;
  session: LiveSession | null;
  today: LiveToday;
}

export type LiveState = "live" | "awake" | "asleep" | "stale" | "never" | "unreachable";

/**
 * The one state the page is in.
 * `ageSeconds`: how long ago the database took the newest reading, on the database's clock.
 * `silentSeconds`: how long this page has gone without an answer from the database (0 when the last read worked).
 * A reading is current only while it is at most `freshSeconds` old and the page is still being answered.
 */
export function liveState(live: LiveRow | null, ageSeconds: number, silentSeconds: number, freshSeconds: number): LiveState {
  if (silentSeconds > freshSeconds) return "unreachable";
  if (!live) return "never";
  if (live.sleeping) return "asleep";
  if (ageSeconds > freshSeconds) return "stale";
  return live.in_use ? "live" : "awake";
}

/** Only these two states show numbers as current. Every other state marks them as the last known reading. */
export const isCurrent = (state: LiveState) => state === "live" || state === "awake";

/** "42 seconds", "1 second", "3 minutes", "2 hours": how long, in whole units, rounded down. */
export function agoWords(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const say = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;
  if (s < 120) return say(s, "second");
  if (s < 7200) return say(Math.floor(s / 60), "minute");
  return say(Math.floor(s / 3600), "hour");
}

/**
 * The session's distance is always in feet: whole feet with a thousands separator ("1,204"),
 * never switched to miles, so the number only ever counts up while the walker is awake.
 */
export function feetText(mm: number, mmPerFoot: number): string {
  return Math.round(Math.max(0, mm) / mmPerFoot).toLocaleString("en-US");
}

/**
 * Whether the session is going on now: the reading is current and the walker has not gone to sleep
 * since the session started. Otherwise its number is the last session's and is marked as last known.
 */
export const sessionInProgress = (session: LiveSession | null, state: LiveState) => !!session && session.ended_at === null && isCurrent(state);

/**
 * A few words under the session number that say what it counts, so it is not mistaken for "This walk":
 * the walker's time awake. `started` and `ended` are clock times as text. Short enough for a stat
 * tile on a phone.
 */
export function sessionNote(session: LiveSession | null, inProgress: boolean, started: string | null, ended: string | null): string | null {
  if (!session || !started) return null;
  if (inProgress) return `awake since ${started}`;
  return ended ? `${started} to ${ended}` : `from ${started}`;
}

/** Said once under the stats when there is no session to show. */
export const SESSION_MEANING = "A session is the walker's time awake.";

/** Walking time as a running clock: 0:45, 12:05, 1:02:09. */
export function clockText(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const two = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}

/**
 * Adds newly read samples to the ones already held: one per second (a repeat replaces the old
 * copy), in time order, and nothing older than `fromMs`.
 */
export function mergeSamples(held: SampleRow[], read: SampleRow[], fromMs: number): SampleRow[] {
  const bySecond = new Map<number, SampleRow>();
  for (const s of held) bySecond.set(Date.parse(s.t), s);
  for (const s of read) bySecond.set(Date.parse(s.t), s);
  return [...bySecond.entries()].filter(([t]) => t >= fromMs).sort((a, b) => a[0] - b[0]).map(([, s]) => s);
}

/**
 * Speed at each second, in millimeters a second, looking back only (a live reading has no future):
 * the distance in the `windowSeconds` ending at that second divided by the walking seconds in them.
 * A second that is not a walking second has no value.
 */
export function trailingSpeedMmPerS(points: SecondPoint[], windowSeconds: number): (number | null)[] {
  const reach = (Math.max(1, windowSeconds) - 1) * 1000;
  let lo = 0;
  let distance = 0;
  let walking = 0;
  return points.map((p, i) => {
    if (p.moving) { distance += p.distanceMm; walking += 1; }
    while (points[lo].tMs < p.tMs - reach) {
      if (points[lo].moving) { distance -= points[lo].distanceMm; walking -= 1; }
      lo += 1;
    }
    return points[i].moving && walking > 0 ? distance / walking : null;
  });
}

/**
 * The speed that belongs to the newest reading. The last recorded second must be that reading's
 * own second; then it is that second's speed, or 0 when the walker is in use and not walking.
 * Not in use, or the samples have not caught up with the reading: no value.
 */
export function currentSpeedMmPerS(live: LiveRow | null, points: SecondPoint[], speeds: (number | null)[]): number | null {
  if (!live || !live.in_use || !points.length) return null;
  const last = points.length - 1;
  if (Math.abs(points[last].tMs - Date.parse(live.t)) > 1500) return null;
  return speeds[last] ?? 0;
}

/**
 * The walk in progress at the newest reading, or null: the walker is in use and its latest walk
 * had walking within the walk gap before that reading.
 */
export function walkInProgress(walk: LiveWalk | null, live: LiveRow | null, walkGapSeconds: number): LiveWalk | null {
  if (!walk || !live || !live.in_use || live.sleeping) return null;
  return Date.parse(live.t) - Date.parse(walk.ended_at) <= walkGapSeconds * 1000 ? walk : null;
}

export interface TimePoint { tMs: number; value: number | null }

/**
 * Distance covered within the window, in millimeters: 0 at the window's left edge, then each
 * recorded second adds its own distance (the same per-second distance as everywhere else, from
 * `secondPoints`). It climbs while the wheels count and stays level while they do not. Only
 * recorded seconds get a point, so a second with no reading stays a gap in the line.
 */
export function windowDistanceMm(points: SecondPoint[], fromMs: number): { tMs: number; mm: number }[] {
  let mm = 0;
  const out: { tMs: number; mm: number }[] = [];
  for (const p of points) {
    if (p.tMs < fromMs) continue;
    mm += p.distanceMm;
    out.push({ tMs: p.tMs, mm });
  }
  return out;
}

/**
 * Runs of consecutive seconds that all have a value. A missing second, or a second with no value,
 * ends a run: the chart draws nothing there instead of joining across it.
 */
export function runs(points: TimePoint[], fromMs = -Infinity, maxStepMs = 1500): { tMs: number; value: number }[][] {
  const out: { tMs: number; value: number }[][] = [];
  let run: { tMs: number; value: number }[] = [];
  for (const p of points) {
    if (p.tMs < fromMs) continue;
    if (p.value === null) { if (run.length) out.push(run); run = []; continue; }
    if (run.length && p.tMs - run[run.length - 1].tMs > maxStepMs) { out.push(run); run = []; }
    run.push({ tMs: p.tMs, value: p.value });
  }
  if (run.length) out.push(run);
  return out;
}

/** An axis from zero to a round number at or above the largest value, in three or four steps. */
export function zeroScale(largest: number, atLeast: number): { max: number; ticks: number[] } {
  const top = Math.max(largest, atLeast, 1e-9);
  const rough = top / 3;
  const pow = Math.pow(10, Math.floor(Math.log10(rough)));
  const step = [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= rough * 0.999) ?? 10 * pow;
  const max = Math.ceil(top / step - 1e-9) * step;
  const ticks: number[] = [];
  for (let t = 0; t <= max + step / 2; t += step) ticks.push(Math.round(t * 1000) / 1000);
  return { max, ticks };
}
