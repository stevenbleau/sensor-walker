// THE aggregation module (pure). Every view gets its numbers here.
//
// Plan section 5, used the same way everywhere:
//   average weight = weight sum over walking seconds / walking seconds
//   average speed  = distance / walking seconds
// NEVER average averages. Rows carry sums and walking seconds; they are added first and divided
// last, so a 2-minute walk never counts the same as a 40-minute one.
//
// Days are the walker's local days. Daily rows arrive already grouped by the database in the
// walker's zone; hours are cut here from minute rows with the walker's zone (lib/tz.ts).

import {
  comparison, customBucketKind, inRange, periodOf, rangeDays, shiftPeriod,
  type Comparison, type PeriodKind, type Range,
} from "./periods";
import {
  addDays, dayEndUtc, dayStartUtc, daysInMonth, diffDays, hourSlots, maxDate, minDate, parts, ymd,
  type DateStr, type HourSlot,
} from "./tz";

// ---------------------------------------------------------------- rows and totals

/** The sum columns shared by minute_summaries and daily_summaries. */
export interface SummaryRow {
  active_seconds: number;
  walking_seconds: number;
  weight_sum_left_lb: number;
  weight_sum_right_lb: number;
  peak_weight_lb: number | null;
  distance_mm: number;
}
export interface DailyRow extends SummaryRow { day: DateStr }
export interface MinuteRow extends SummaryRow { minute_start: string }

export interface Totals {
  walkingSeconds: number;
  activeSeconds: number;
  /** Left + right back leg, summed over walking seconds. Left and right are not shown separately. */
  weightSumLb: number;
  peakLb: number | null;
  distanceMm: number;
}

export const emptyTotals = (): Totals => ({ walkingSeconds: 0, activeSeconds: 0, weightSumLb: 0, peakLb: null, distanceMm: 0 });

/**
 * `factor` is walkers.weight_display_factor. It is 1.0 unless the owner supplies a value
 * (plan section 12); when it is not 1.0 the app labels every weight "estimated".
 */
export function toTotals(row: SummaryRow, factor = 1): Totals {
  return {
    walkingSeconds: Number(row.walking_seconds),
    activeSeconds: Number(row.active_seconds),
    weightSumLb: (Number(row.weight_sum_left_lb) + Number(row.weight_sum_right_lb)) * factor,
    peakLb: row.peak_weight_lb === null ? null : Number(row.peak_weight_lb) * factor,
    distanceMm: Number(row.distance_mm),
  };
}

export function addTotals(a: Totals, b: Totals): Totals {
  return {
    walkingSeconds: a.walkingSeconds + b.walkingSeconds,
    activeSeconds: a.activeSeconds + b.activeSeconds,
    weightSumLb: a.weightSumLb + b.weightSumLb,
    peakLb: a.peakLb === null ? b.peakLb : b.peakLb === null ? a.peakLb : Math.max(a.peakLb, b.peakLb),
    distanceMm: a.distanceMm + b.distanceMm,
  };
}

export const sumTotals = (list: Totals[]): Totals => list.reduce(addTotals, emptyTotals());

/** Average weight in pounds: sums first, then divide. Null with no walking (a gap, never zero). */
export function avgWeightLb(t: Totals): number | null {
  return t.walkingSeconds > 0 ? t.weightSumLb / t.walkingSeconds : null;
}

/** Average speed in millimeters a second: distance / walking seconds. Null with no walking. */
export function avgSpeedMmPerS(t: Totals): number | null {
  return t.walkingSeconds > 0 ? t.distanceMm / t.walkingSeconds : null;
}

/**
 * Distance for a chart: the total when anything was recorded (0 when the walker was used but did
 * not roll), null when there is no data at all. A bucket with no data is a gap, never a zero bar.
 */
export function distanceMmOrGap(t: Totals): number | null {
  return hasData(t) ? t.distanceMm : null;
}

/** Anything recorded at all in the period. */
export const hasData = (t: Totals) => t.walkingSeconds > 0 || t.activeSeconds > 0;

export const isEnough = (t: Totals, enoughSeconds: number) => t.walkingSeconds >= enoughSeconds;

// ---------------------------------------------------------------- buckets (chart points)

export interface Bucket {
  kind: "hour" | "day" | "month" | "minute";
  key: string;
  /** The dates the bucket covers (for an hour or a minute: its day). */
  range: Range;
  /** Set for hours and minutes. */
  startMs?: number;
  slot?: HourSlot;
  totals: Totals;
  /** Null when there was no walking: drawn as a gap. */
  avgLb: number | null;
  /** False when the bucket has under the "enough data" minutes of walking. */
  enough: boolean;
}

function bucket(kind: Bucket["kind"], key: string, range: Range, totals: Totals, enoughSeconds: number, extra: Partial<Bucket> = {}): Bucket {
  return { kind, key, range, totals, avgLb: avgWeightLb(totals), enough: isEnough(totals, enoughSeconds), ...extra };
}

function indexDaily(rows: DailyRow[], factor: number): Map<DateStr, Totals> {
  const map = new Map<DateStr, Totals>();
  for (const r of rows) map.set(r.day, addTotals(map.get(r.day) ?? emptyTotals(), toTotals(r, factor)));
  return map;
}

/** Totals over a range of local days. */
export function rangeTotals(rows: DailyRow[], range: Range, factor = 1): Totals {
  let total = emptyTotals();
  for (const r of rows) if (inRange(r.day, range)) total = addTotals(total, toTotals(r, factor));
  return total;
}

/** One bucket per local day of the range. Days with no row stay empty (a gap). */
export function byDay(rows: DailyRow[], range: Range, enoughSeconds: number, factor = 1): Bucket[] {
  const map = indexDaily(rows, factor);
  const out: Bucket[] = [];
  for (let d = range.start; d <= range.end; d = addDays(d, 1)) {
    out.push(bucket("day", d, { start: d, end: d }, map.get(d) ?? emptyTotals(), enoughSeconds));
  }
  return out;
}

/** One bucket per calendar month, cut to the range at both ends. */
export function byMonth(rows: DailyRow[], range: Range, enoughSeconds: number, factor = 1): Bucket[] {
  const out: Bucket[] = [];
  let { year, month } = parts(range.start);
  for (;;) {
    const first = ymd(year, month, 1);
    if (first > range.end) break;
    const r = { start: maxDate(first, range.start), end: minDate(ymd(year, month, daysInMonth(year, month)), range.end) };
    out.push(bucket("month", first.slice(0, 7), r, rangeTotals(rows, r, factor), enoughSeconds));
    month += 1;
    if (month > 12) { month = 1; year += 1; }
  }
  return out;
}

/**
 * One bucket per hour of the walker's local day: 24, or 23 and 25 on the daylight saving days.
 * A minute belongs to the hour that contains its start.
 */
export function byHour(rows: MinuteRow[], date: DateStr, timeZone: string, enoughSeconds: number, factor = 1): Bucket[] {
  const slots = hourSlots(date, timeZone);
  const totals = slots.map(() => emptyTotals());
  const dayStart = slots[0].startMs;
  const dayEnd = slots[slots.length - 1].endMs;
  for (const r of rows) {
    const t = Date.parse(r.minute_start);
    if (t < dayStart || t >= dayEnd) continue;
    let i = Math.min(slots.length - 1, Math.floor((t - dayStart) / 3_600_000));
    while (i > 0 && t < slots[i].startMs) i -= 1;
    totals[i] = addTotals(totals[i], toTotals(r, factor));
  }
  return slots.map((slot, i) =>
    bucket("hour", String(slot.startMs), { start: date, end: date }, totals[i], enoughSeconds, { startMs: slot.startMs, slot }));
}

/** Totals of the minute rows that fall inside one local day. */
export function dayTotalsFromMinutes(rows: MinuteRow[], date: DateStr, timeZone: string, factor = 1): Totals {
  const start = dayStartUtc(date, timeZone);
  const end = dayEndUtc(date, timeZone);
  let total = emptyTotals();
  for (const r of rows) {
    const t = Date.parse(r.minute_start);
    if (t >= start && t < end) total = addTotals(total, toTotals(r, factor));
  }
  return total;
}

// ---------------------------------------------------------------- the views

export interface Summary {
  range: Range;
  totals: Totals;
  avgLb: number | null;
  enough: boolean;
  hasData: boolean;
}

export function summarize(range: Range, totals: Totals, enoughSeconds: number): Summary {
  return { range, totals, avgLb: avgWeightLb(totals), enough: isEnough(totals, enoughSeconds), hasData: hasData(totals) };
}

export interface CompareView {
  /** "previous": the period before, like with like. "range": a second range the user picked. */
  source: "previous" | "range";
  /** True when only the first days of the period are compared (the period is in progress). */
  partial: boolean;
  /** The days this average covers. */
  summary: Summary;
  /** Chart series, lined up with the main buckets by position. */
  buckets: Bucket[];
}

export interface PeriodView {
  kind: PeriodKind;
  range: Range;
  bucketKind: "hour" | "day" | "month";
  /** The whole period, or its start up to today while it is in progress. */
  summary: Summary;
  partial: boolean;
  future: boolean;
  buckets: Bucket[];
  compare: CompareView | null;
}

export interface PeriodInput {
  kind: "week" | "month" | "year" | "custom";
  range: Range;
  today: DateStr;
  /** daily_summaries rows covering the range and whatever it is compared with. */
  daily: DailyRow[];
  enoughSeconds: number;
  factor?: number;
  /** Custom range only: the second range to put alongside. */
  compareRange?: Range | null;
}

/** Week, month, year and custom range. */
export function buildPeriodView(input: PeriodInput): PeriodView {
  const { kind, range, today, daily, enoughSeconds, factor = 1 } = input;
  const bucketKind = kind === "year" ? "month" : kind === "custom" ? customBucketKind(range) : "day";
  const cut = bucketKind === "month" ? byMonth : byDay;
  const buckets = cut(daily, range, enoughSeconds, factor);

  if (kind === "custom") {
    const b = input.compareRange ?? null;
    return {
      kind, range, bucketKind, buckets, partial: false, future: range.start > today,
      summary: summarize(range, rangeTotals(daily, range, factor), enoughSeconds),
      compare: b && {
        source: "range", partial: false,
        summary: summarize(b, rangeTotals(daily, b, factor), enoughSeconds),
        buckets: (bucketKind === "month" ? byMonth : byDay)(daily, b, enoughSeconds, factor),
      },
    };
  }

  const c: Comparison = comparison(kind, range, today);
  const previous = summarize(c.previous, rangeTotals(daily, c.previous, factor), enoughSeconds);
  return {
    kind, range, bucketKind, buckets, partial: c.partial, future: c.future,
    summary: summarize(c.current, rangeTotals(daily, c.current, factor), enoughSeconds),
    compare: {
      source: "previous", partial: c.partial, summary: previous,
      buckets: cut(daily, c.previousWhole, enoughSeconds, factor),
    },
  };
}

/** The dates a period view needs daily rows for. */
export function neededRange(kind: "week" | "month" | "year" | "custom", range: Range, compareRange?: Range | null): Range[] {
  if (kind === "custom") return compareRange ? [range, compareRange] : [range];
  return [{ start: shiftPeriod(kind, range, -1).start, end: range.end }];
}

/** Day: by hour, from minute rows. */
export function buildDayView(date: DateStr, timeZone: string, minutes: MinuteRow[], today: DateStr, enoughSeconds: number, factor = 1): PeriodView {
  const range = periodOf("day", date);
  return {
    kind: "day", range, bucketKind: "hour", partial: date === today, future: date > today,
    buckets: byHour(minutes, date, timeZone, enoughSeconds, factor),
    summary: summarize(range, dayTotalsFromMinutes(minutes, date, timeZone, factor), enoughSeconds),
    compare: null,
  };
}

// ---------------------------------------------------------------- distance: running total and dots

export interface RunningPoint {
  /** Distance so far, in millimeters, at the end of this bucket. Null for a bucket that has not started. */
  totalMm: number | null;
  /** True when the walker sent nothing in this bucket: the total stays where it was. A gap, not a zero. */
  noData: boolean;
}

/**
 * The running total of distance across a period's buckets. A bucket with no data adds nothing and
 * is flagged, so the line stays level across it and the chart marks it. Buckets that have not
 * started (after today, or a later hour of today) have no total at all.
 */
export function runningTotals(buckets: Bucket[], today: DateStr, nowMs = Infinity): RunningPoint[] {
  let total = 0;
  return buckets.map((b) => {
    // Not started yet: a later day, or a later hour of today.
    if (b.range.start > today || (b.startMs !== undefined && b.startMs > nowMs)) return { totalMm: null, noData: false };
    const noData = !hasData(b.totals);
    if (!noData) total += b.totals.distanceMm;
    return { totalMm: total, noData };
  });
}

/** One dot is a round number: 1, 2, 2.5 or 5 times a power of ten. */
const DOT_STEPS = [1, 2, 2.5, 5];

/**
 * What one dot of the dot matrix stands for, in the chart's unit: the round step (1, 2, 2.5 or 5
 * times a power of ten) that puts the tallest column nearest to `minDots`..`maxDots` dots. Round
 * steps are up to a factor of two apart, so the tallest column can be a dot or so outside that
 * band (7 to 13 for 8..12). Never under `smallest` (1 ft or 0.01 mi: what the app's distance text
 * can show). Of two equally good steps the smaller one wins.
 */
export function dotStep(largest: number, smallest: number, minDots: number, maxDots: number): number {
  if (!(largest > 0)) return smallest;
  let best = smallest;
  let bestMiss = Infinity;
  const first = Math.floor(Math.log10(largest / maxDots)) - 1;
  for (let e = first; e <= first + 3; e++) {
    for (const m of DOT_STEPS) {
      const step = Number((m * Math.pow(10, e)).toPrecision(6));
      if (step < smallest) continue;
      const dots = Math.max(1, Math.round(largest / step));
      const miss = dots > maxDots ? dots - maxDots : dots < minDots ? minDots - dots : 0;
      if (miss < bestMiss) { best = step; bestMiss = miss; }
    }
  }
  return best;
}

/** Dots for a value: rounded to the nearest dot, but any distance at all shows at least one. */
export function dotCount(value: number | null, step: number): number {
  if (value === null || value <= 0) return 0;
  return Math.max(1, Math.round(value / step));
}

// ---------------------------------------------------------------- walks

export interface WalkRow {
  id: number;
  started_at: string;
  ended_at: string;
  walking_seconds: number;
  weight_sum_lb: number;
  peak_weight_lb: number;
  distance_mm: number;
}

export function walkTotals(w: WalkRow, factor = 1): Totals {
  return {
    walkingSeconds: Number(w.walking_seconds),
    activeSeconds: Number(w.walking_seconds),
    weightSumLb: Number(w.weight_sum_lb) * factor,
    peakLb: Number(w.peak_weight_lb) * factor,
    distanceMm: Number(w.distance_mm),
  };
}

// ---------------------------------------------------------------- latest walk, per second

export interface SampleRow { t: string; l: number; r: number; lc: number; rc: number }

export interface SecondPoint {
  tMs: number;
  /** Left + right, each leg below zero counted as zero. */
  weightLb: number;
  /** A walking second: a wheel counted in this second or within the moving window before it. */
  moving: boolean;
  distanceMm: number;
}

/** Per-second points of a walk, with the plan's "moving" rule applied the way the database applies it. */
export function secondPoints(samples: SampleRow[], movingWindowSeconds: number, distancePerCountMm: number, factor = 1, wheelSensors = 2): SecondPoint[] {
  const reach = (movingWindowSeconds - 1) * 1000;
  let lastCount = -Infinity;
  return samples.map((s) => {
    const tMs = Date.parse(s.t);
    if (s.lc > 0 || s.rc > 0) lastCount = tMs;
    return {
      tMs,
      weightLb: (Math.max(Number(s.l), 0) + Math.max(Number(s.r), 0)) * factor,
      moving: tMs - lastCount <= reach,
      // The same rule as the database: the summed counts divided by the walker's number of wheel sensors.
      distanceMm: ((Number(s.lc) + Number(s.rc)) / wheelSensors) * distancePerCountMm,
    };
  });
}

/**
 * Speed along a walk, in millimeters a second, one value per second point.
 * Each value is the distance over a short window centered on that second, divided by the walking
 * seconds in the window (sums first, divide last). A second that is not a walking second has no
 * value: no walking means no point. A window of 1 gives the plain per-second speed.
 */
export function rollingSpeedMmPerS(points: SecondPoint[], windowSeconds: number): (number | null)[] {
  const half = Math.floor(Math.max(1, windowSeconds) / 2) * 1000;
  let lo = 0;
  let hi = 0; // points[lo, hi) lie inside the window
  let distance = 0;
  let walking = 0;
  return points.map((p) => {
    while (hi < points.length && points[hi].tMs <= p.tMs + half) {
      if (points[hi].moving) { distance += points[hi].distanceMm; walking += 1; }
      hi += 1;
    }
    while (points[lo].tMs < p.tMs - half) {
      if (points[lo].moving) { distance -= points[lo].distanceMm; walking -= 1; }
      lo += 1;
    }
    return p.moving && walking > 0 ? distance / walking : null;
  });
}

/** The walk cut into minutes from its first second: the table behind the per-second chart. */
export function byWalkMinute(points: SecondPoint[], date: DateStr): Bucket[] {
  if (!points.length) return [];
  const start = points[0].tMs;
  const totals: Totals[] = [];
  for (const p of points) {
    const i = Math.floor((p.tMs - start) / 60_000);
    while (totals.length <= i) totals.push(emptyTotals());
    const t = totals[i];
    t.activeSeconds += 1;
    t.distanceMm += p.distanceMm;
    if (p.moving) {
      t.walkingSeconds += 1;
      t.weightSumLb += p.weightLb;
      t.peakLb = Math.max(t.peakLb ?? -Infinity, p.weightLb);
    }
  }
  return totals.map((t, i) =>
    bucket("minute", String(start + i * 60_000), { start: date, end: date }, t, 0, { startMs: start + i * 60_000 }));
}

// ---------------------------------------------------------------- goals

export type Direction = "at_or_under" | "at_least";
export type GoalResult = "met" | "not_met" | "not_enough_walking";

export interface Goal {
  id: string;
  walker_id: string;
  start_date: DateStr;
  end_date: DateStr;
  target_lb: number;
  direction: Direction;
  created_at: string;
  final_avg_lb: number | null;
  final_walking_seconds: number | null;
  result: GoalResult | null;
  recorded_at: string | null;
}

export type GoalPhase = "upcoming" | "active" | "ended";

export interface GoalProgress {
  phase: GoalPhase;
  /** The goal's dates, cut at today while it is running. */
  covered: Range;
  totals: Totals;
  avgLb: number | null;
  enough: boolean;
  /** Whether the average so far is on the goal's side of the target. Null with no walking. */
  onTarget: boolean | null;
  /** Ended goals only: the result, as recorded or as it will be recorded. */
  result: GoalResult | null;
  /** True when the result came from the database record. */
  recorded: boolean;
}

export function meets(direction: Direction, avgLb: number, targetLb: number): boolean {
  return direction === "at_or_under" ? avgLb <= targetLb : avgLb >= targetLb;
}

export const goalRange = (g: Pick<Goal, "start_date" | "end_date">): Range => ({ start: g.start_date, end: g.end_date });

/** Where a goal stands on a given day, from daily rows that cover its dates. */
export function goalProgress(goal: Goal, daily: DailyRow[], today: DateStr, enoughSeconds: number, factor = 1): GoalProgress {
  const phase: GoalPhase = today < goal.start_date ? "upcoming" : today <= goal.end_date ? "active" : "ended";
  const covered = { start: goal.start_date, end: phase === "active" ? today : goal.end_date };

  if (phase === "ended" && goal.result) {
    // Recorded by the database at the end (record_goal_result). Shown as recorded.
    const seconds = goal.final_walking_seconds ?? 0;
    const avg = goal.final_avg_lb === null ? null : goal.final_avg_lb * factor;
    const totals = { ...emptyTotals(), walkingSeconds: seconds, weightSumLb: avg === null ? 0 : avg * seconds };
    return {
      phase, covered, totals, avgLb: avg, enough: goal.result !== "not_enough_walking",
      onTarget: avg === null ? null : meets(goal.direction, avg, goal.target_lb * factor),
      result: goal.result, recorded: true,
    };
  }

  const totals = phase === "upcoming" ? emptyTotals() : rangeTotals(daily, covered, factor);
  const avgLb = avgWeightLb(totals);
  const enough = isEnough(totals, enoughSeconds) && totals.walkingSeconds > 0;
  const onTarget = avgLb === null ? null : meets(goal.direction, avgLb, goal.target_lb * factor);
  const result: GoalResult | null = phase !== "ended" ? null : !enough ? "not_enough_walking" : onTarget ? "met" : "not_met";
  return { phase, covered, totals, avgLb, enough, onTarget, result, recorded: false };
}

/** Plan section 8: only one goal can cover a given day. The goals a new one would collide with. */
export function overlappingGoals(goals: Goal[], range: Range): Goal[] {
  return goals.filter((g) => g.start_date <= range.end && g.end_date >= range.start);
}

// ---------------------------------------------------------------- lines across a chart

export interface Segment {
  /** Positions in bucket units: bucket i spans i to i + 1. */
  from: number;
  to: number;
}

/**
 * Where a range of dates sits along a chart's buckets, so a goal is drawn for its dates only.
 * Null when the dates are outside the chart.
 */
export function dateSegment(buckets: Bucket[], dates: Range): Segment | null {
  if (!buckets.length) return null;
  if (buckets[0].kind === "hour" || buckets[0].kind === "minute") {
    return inRange(buckets[0].range.start, dates) ? { from: 0, to: buckets.length } : null;
  }
  let from: number | null = null;
  let to: number | null = null;
  buckets.forEach((b, i) => {
    const start = maxDate(b.range.start, dates.start);
    const end = minDate(b.range.end, dates.end);
    if (start > end) return;
    const days = rangeDays(b.range);
    if (from === null) from = i + diffDays(b.range.start, start) / days;
    to = i + (diffDays(b.range.start, end) + 1) / days;
  });
  return from === null || to === null ? null : { from, to };
}
