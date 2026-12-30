// Activity, the fourth measurement (Steven, 2026-12-29): time of activity, number of sessions, and
// each session. Pure: no database, no browser.
//
// The definitions, each in this one place:
//   SESSION            one stored walk: a row of public.walks, built by the database under the plan's
//                      rules (walk_gap_seconds, min_walk_seconds in app_config). Nothing here decides
//                      what a walk is. The word shown on screen is config.sessionWord.
//   TIME OF ACTIVITY   the walking time: the sum of the sessions' walking seconds. The headline of a
//                      period is therefore exactly what its list of sessions adds up to.
//   TIME IN USE        active_seconds of the summaries (standing counts). A second figure, never the headline.
//   WHICH DAY          a session belongs to the walker's local day on which it STARTED. One that
//                      runs past midnight is counted whole on the day it started, as the walks list
//                      of a day already does. Days are 23 or 25 hours long on the daylight saving days.
// Sums first, divide last: the average session is total walking seconds / number of sessions.

import { hasData, toTotals, type DailyRow, type WalkRow } from "./aggregate";
import { customBucketKind, inRange, type PeriodKind, type Range } from "./periods";
import { addDays, daysInMonth, localDate, maxDate, minDate, parts, ymd, type DateStr } from "./tz";

export interface Session {
  id: number;
  startMs: number;
  endMs: number;
  /** The walker's local day the session started on. */
  day: DateStr;
  /** Its length: walking seconds. */
  walkingSeconds: number;
  distanceMm: number;
  /** Weight summed over its walking seconds (times the display factor). */
  weightSumLb: number;
}

export function toSession(w: WalkRow, timeZone: string, factor = 1): Session {
  const startMs = Date.parse(w.started_at);
  return {
    id: w.id, startMs, endMs: Date.parse(w.ended_at), day: localDate(startMs, timeZone),
    walkingSeconds: Number(w.walking_seconds), distanceMm: Number(w.distance_mm), weightSumLb: Number(w.weight_sum_lb) * factor,
  };
}

/** Average weight over a session's walking seconds. Null with no walking. */
export const sessionAvgLb = (s: Session): number | null => (s.walkingSeconds > 0 ? s.weightSumLb / s.walkingSeconds : null);
/** Average speed of a session in millimeters a second: distance / walking seconds. */
export const sessionSpeedMmPerS = (s: Session): number | null => (s.walkingSeconds > 0 ? s.distanceMm / s.walkingSeconds : null);

export interface ActivityTotals {
  /** Number of sessions. */
  sessions: number;
  /** Time of activity: the sessions' walking seconds, added up. */
  walkingSeconds: number;
  /** The longest session's walking seconds. Null with no session. */
  longestSeconds: number | null;
  /** The sessions' distance, added up. */
  distanceMm: number;
  /** Time in use, standing included (active_seconds of the daily rows). */
  inUseSeconds: number;
  /** Local days with at least one session. */
  daysWithSession: number;
  /** The walker sent anything at all in the period. False means no data: a gap, never a zero. */
  hasData: boolean;
}

/** Total walking seconds / number of sessions. Null with no session. */
export const averageSessionSeconds = (t: ActivityTotals): number | null => (t.sessions > 0 ? t.walkingSeconds / t.sessions : null);

function totalsOf(sessions: Session[], daily: DailyRow[]): ActivityTotals {
  let walkingSeconds = 0, distanceMm = 0, inUseSeconds = 0;
  let longestSeconds: number | null = null;
  let anyRow = false;
  const days = new Set<DateStr>();
  for (const s of sessions) {
    walkingSeconds += s.walkingSeconds;
    distanceMm += s.distanceMm;
    longestSeconds = longestSeconds === null ? s.walkingSeconds : Math.max(longestSeconds, s.walkingSeconds);
    days.add(s.day);
  }
  for (const r of daily) {
    const t = toTotals(r);
    inUseSeconds += t.activeSeconds;
    if (hasData(t)) anyRow = true;
  }
  return { sessions: sessions.length, walkingSeconds, longestSeconds, distanceMm, inUseSeconds, daysWithSession: days.size, hasData: anyRow || sessions.length > 0 };
}

export interface ActivityBucket {
  kind: "day" | "month";
  key: string;
  range: Range;
  /** False for a day or month that lies after today: it has no figure at all. */
  started: boolean;
  totals: ActivityTotals;
  sessions: Session[];
}

export interface ActivityView {
  kind: PeriodKind;
  range: Range;
  /** Null on Day: a day is its list of sessions. */
  bucketKind: "day" | "month" | null;
  totals: ActivityTotals;
  /** Every session of the period, earliest first. */
  sessions: Session[];
  buckets: ActivityBucket[];
  /** Days of the period up to today (what "days with a session" is counted out of). */
  daysSoFar: number;
  /** The whole period lies after today. */
  future: boolean;
}

export interface ActivityInput {
  kind: PeriodKind;
  range: Range;
  today: DateStr;
  /** Rows of public.walks. Those that started outside the range's local days are left out here. */
  walks: WalkRow[];
  /** daily_summaries rows, for the time in use and for telling "no session" from "no data". */
  daily: DailyRow[];
  timeZone: string;
  factor?: number;
}

function monthRanges(range: Range): Range[] {
  const out: Range[] = [];
  let { year, month } = parts(range.start);
  for (;;) {
    const first = ymd(year, month, 1);
    if (first > range.end) break;
    out.push({ start: maxDate(first, range.start), end: minDate(ymd(year, month, daysInMonth(year, month)), range.end) });
    month += 1;
    if (month > 12) { month = 1; year += 1; }
  }
  return out;
}

/** The activity figures of a day, a week, a month, a year or a custom range. */
export function buildActivityView(input: ActivityInput): ActivityView {
  const { kind, range, today, timeZone, factor = 1 } = input;
  const sessions = input.walks.map((w) => toSession(w, timeZone, factor)).filter((s) => inRange(s.day, range)).sort((a, b) => a.startMs - b.startMs);
  const daily = input.daily.filter((r) => inRange(r.day, range));
  const bucketKind = kind === "day" ? null : kind === "year" ? "month" : kind === "custom" ? customBucketKind(range) : "day";

  let ranges: Range[] = [];
  if (bucketKind === "month") ranges = monthRanges(range);
  else if (bucketKind === "day") for (let d = range.start; d <= range.end; d = addDays(d, 1)) ranges.push({ start: d, end: d });
  const buckets: ActivityBucket[] = ranges.map((r) => {
    const own = sessions.filter((s) => inRange(s.day, r));
    return {
      kind: bucketKind as "day" | "month", key: bucketKind === "month" ? r.start.slice(0, 7) : r.start, range: r,
      started: r.start <= today, sessions: own, totals: totalsOf(own, daily.filter((row) => inRange(row.day, r))),
    };
  });

  const lastDay = minDate(range.end, today);
  const daysSoFar = lastDay < range.start ? 0 : Math.round((Date.parse(lastDay) - Date.parse(range.start)) / 86_400_000) + 1;
  return { kind, range, bucketKind, totals: totalsOf(sessions, daily), sessions, buckets, daysSoFar, future: range.start > today };
}

/** One unit for a chart of walking time: minutes, or hours once the largest bucket reaches `hoursFromMinutes`. */
export function activityChartUnit(largestSeconds: number, hoursFromMinutes: number): { unit: "min" | "h"; seconds: number } {
  return largestSeconds / 60 >= hoursFromMinutes ? { unit: "h", seconds: 3600 } : { unit: "min", seconds: 60 };
}

/**
 * Walking time for a chart: the total when the walker sent anything (0 when it was used with no
 * session), null when there is no data or the bucket has not started. A gap is never a zero bar.
 */
export function walkingSecondsOrGap(b: ActivityBucket): number | null {
  return b.started && b.totals.hasData ? b.totals.walkingSeconds : null;
}
