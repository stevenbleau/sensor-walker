// Calendar periods and "compare like with like" (pure). Plan section 8.

import { config } from "../config";
import { addDays, daysInMonth, diffDays, minDate, parts, weekday, ymd, type DateStr } from "./tz";

export type PeriodKind = "day" | "week" | "month" | "year" | "custom";

/** Inclusive on both ends. */
export interface Range { start: DateStr; end: DateStr }

export const rangeDays = (r: Range) => diffDays(r.start, r.end) + 1;
export const inRange = (d: DateStr, r: Range) => d >= r.start && d <= r.end;
export const overlaps = (a: Range, b: Range) => a.start <= b.end && a.end >= b.start;

/** The calendar period of this kind that contains the date. */
export function periodOf(kind: Exclude<PeriodKind, "custom">, date: DateStr, weekStartsOn = config.weekStartsOn): Range {
  const { year, month } = parts(date);
  switch (kind) {
    case "day":
      return { start: date, end: date };
    case "week": {
      const back = (weekday(date) - weekStartsOn + 7) % 7;
      const start = addDays(date, -back);
      return { start, end: addDays(start, 6) };
    }
    case "month":
      return { start: ymd(year, month, 1), end: ymd(year, month, daysInMonth(year, month)) };
    case "year":
      return { start: ymd(year, 1, 1), end: ymd(year, 12, 31) };
  }
}

/** The period just before or after (step -1 or +1). */
export function shiftPeriod(kind: Exclude<PeriodKind, "custom">, range: Range, step: number): Range {
  const { year, month } = parts(range.start);
  switch (kind) {
    case "day":
      return periodOf("day", addDays(range.start, step));
    case "week":
      return { start: addDays(range.start, 7 * step), end: addDays(range.end, 7 * step) };
    case "month": {
      const index = year * 12 + (month - 1) + step;
      return periodOf("month", ymd(Math.floor(index / 12), (index % 12) + 1, 1));
    }
    case "year":
      return periodOf("year", ymd(year + step, 1, 1));
  }
}

export interface Comparison {
  /** The part of the period that has happened: the whole period, or its start up to today. */
  current: Range;
  /** The same part of the previous period. */
  previous: Range;
  /** The whole previous period, for the grey series on the chart. */
  previousWhole: Range;
  /** True when the period is still in progress, so only its first days are compared. */
  partial: boolean;
  /** True when the whole period lies after today. */
  future: boolean;
}

/**
 * Like with like. For a finished period: the whole period against the whole previous one.
 * For the period in progress: its start up to today against the same days of the previous period
 * (Monday to Wednesday against last Monday to Wednesday; the 1st to the 12th against the 1st to the
 * 12th; 1 January to today's date against the same dates last year).
 */
export function comparison(kind: "week" | "month" | "year", range: Range, today: DateStr): Comparison {
  const previousWhole = shiftPeriod(kind, range, -1);
  const future = range.start > today;
  const partial = !future && today < range.end;
  if (!partial) return { current: range, previous: previousWhole, previousWhole, partial, future };

  const current = { start: range.start, end: today };
  let previousEnd: DateStr;
  if (kind === "week") {
    previousEnd = addDays(previousWhole.start, diffDays(range.start, today));
  } else if (kind === "month") {
    const p = parts(previousWhole.start);
    previousEnd = ymd(p.year, p.month, Math.min(parts(today).day, daysInMonth(p.year, p.month)));
  } else {
    const t = parts(today);
    const y = parts(previousWhole.start).year;
    previousEnd = ymd(y, t.month, Math.min(t.day, daysInMonth(y, t.month)));
  }
  return {
    current,
    previous: { start: previousWhole.start, end: minDate(previousEnd, previousWhole.end) },
    previousWhole, partial, future,
  };
}

/** Next week, the default dates for a new goal. */
export function nextWeek(today: DateStr): Range {
  return shiftPeriod("week", periodOf("week", today), 1);
}

/** Custom ranges chart by day, or by month when longer than about 3 months. */
export function customBucketKind(range: Range): "day" | "month" {
  return rangeDays(range) > config.customMonthlyAboveDays ? "month" : "day";
}
