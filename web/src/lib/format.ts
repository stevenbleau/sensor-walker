// Numbers and dates as text (pure). Units: pounds, feet and miles, mph (plan section 5).
// Wording here is neutral: "more" and "less", never better or worse.

import { config } from "../config";
import type { Bucket, Direction, Goal } from "./aggregate";
import { periodOf, shiftPeriod, type PeriodKind, type Range } from "./periods";
import { addDays, parts, wallClock, type DateStr } from "./tz";

export const DASH = "–";

export function fmtLb(lb: number | null | undefined, decimals = config.weightDecimals): string {
  return lb === null || lb === undefined ? DASH : lb.toFixed(decimals);
}

/** A goal target the way it was typed: 120, or 117.5. */
export function fmtTarget(lb: number): string {
  return String(Math.round(lb * 10) / 10);
}

export const mmPerSToMph = (v: number) => (v * 3600) / (config.mmPerFoot * config.feetPerMile);

export function fmtSpeed(mmPerS: number | null): string {
  return mmPerS === null ? DASH : mmPerSToMph(mmPerS).toFixed(config.speedDecimals);
}

export function fmtDistance(mm: number | null): { value: string; unit: string } {
  if (mm === null) return { value: DASH, unit: "" };
  const feet = mm / config.mmPerFoot;
  if (feet < config.feetBelow) return { value: Math.round(feet).toLocaleString("en-US"), unit: "ft" };
  const miles = feet / config.feetPerMile;
  return { value: miles.toFixed(miles < 10 ? 2 : 1), unit: "mi" };
}

export const distanceText = (mm: number | null) => {
  const d = fmtDistance(mm);
  return d.unit ? `${d.value} ${d.unit}` : d.value;
};

// A chart or a pair of figures uses ONE distance unit, picked by the same rule from its largest value.
export type DistanceUnit = "ft" | "mi";

export function distanceUnitFor(largestMm: number): DistanceUnit {
  return largestMm / config.mmPerFoot < config.feetBelow ? "ft" : "mi";
}

/** Millimeters as a number in the given unit (for plotting). */
export function distanceIn(mm: number, unit: DistanceUnit): number {
  const feet = mm / config.mmPerFoot;
  return unit === "ft" ? feet : feet / config.feetPerMile;
}

/** "602 ft" · "0.55 mi", in the unit given rather than the one the value would pick for itself. */
export function distanceTextIn(mm: number, unit: DistanceUnit): string {
  const v = distanceIn(mm, unit);
  return unit === "ft" ? `${Math.round(v).toLocaleString("en-US")} ft` : `${v.toFixed(v < 10 ? 2 : 1)} mi`;
}

/** 45 s, 23 min, 1 h 47 min. */
export function fmtDuration(seconds: number): { value: string; unit: string } {
  if (seconds < 60) return { value: String(Math.round(seconds)), unit: "s" };
  const minutes = Math.round(seconds / 60);
  if (minutes < 120) return { value: String(minutes), unit: "min" };
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return { value: m ? `${h} h ${m}` : String(h), unit: m ? "min" : "h" };
}

export const durationText = (seconds: number) => {
  const d = fmtDuration(seconds);
  return `${d.value} ${d.unit}`;
};

/**
 * One session's length, to the second: "40 s", "3 min 40 s", "3 min", "1 h 2 min 5 s". The rows of
 * a day's sessions use it, so that they visibly add up to the day's walking time, and so does the
 * Live page's last session.
 */
export function lengthText(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return [h ? `${h} h` : "", m ? `${m} min` : "", s % 60 || s === 0 ? `${s % 60} s` : ""].filter(Boolean).join(" ");
}

/**
 * Time of activity for a period, as hours and minutes: "1 h 12 min", "8 min", "2 h"; under a
 * minute "under 1 min"; nothing at all "0 min". Seconds are never shown: a period's total is not
 * known to the second in any way that matters.
 */
export function fmtActivityTime(seconds: number): { value: string; unit: string } {
  if (seconds <= 0) return { value: "0", unit: "min" };
  if (seconds < 60) return { value: "under 1", unit: "min" };
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return { value: String(minutes), unit: "min" };
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return { value: m ? `${h} h ${m}` : String(h), unit: m ? "min" : "h" };
}

export const activityTimeText = (seconds: number) => {
  const d = fmtActivityTime(seconds);
  return `${d.value} ${d.unit}`;
};

/** "1 session", "12 sessions": the word comes from config.sessionWord. */
export const sessionCountText = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? config.sessionWord.one : config.sessionWord.many}`;

/** "4 minutes", "1 minute", "under a minute": for the "based on only …" note. */
export function minutesWords(seconds: number): string {
  const m = Math.floor(seconds / 60);
  if (m < 1) return "under a minute";
  return m === 1 ? "1 minute" : `${m} minutes`;
}

/** More or less, in pounds, with a small percentage. Neutral wording. */
export function differenceText(now: number, before: number): string {
  const diff = now - before;
  const shown = Math.abs(diff).toFixed(config.weightDecimals);
  if (Number(shown) === 0) return "The same";
  const pct = before > 0 ? ` (${Math.abs((diff / before) * 100).toFixed(0)}%)` : "";
  return `${shown} lb ${diff > 0 ? "more" : "less"}${pct}`;
}

/** A difference in distance, in the unit its own size picks: "660 ft more", "0.42 mi less", or the same. */
export function distanceDifference(nowMm: number, beforeMm: number): { text: string; same: boolean } {
  const diff = nowMm - beforeMm;
  const d = fmtDistance(Math.abs(diff));
  if (Number(d.value.replace(/,/g, "")) === 0) return { text: "The same", same: true };
  return { text: `${d.value} ${d.unit} ${diff > 0 ? "more" : "less"}`, same: false };
}

/**
 * A distance inside a list, a table column or a chart, where every value shares ONE unit:
 * feet are whole numbers, miles always keep two decimals ("364 ft" · "0.07 mi" · "12.40 mi").
 */
export function distanceListText(mm: number, unit: DistanceUnit): string {
  const v = distanceIn(mm, unit);
  return unit === "ft" ? `${Math.round(v).toLocaleString("en-US")} ft` : `${v.toFixed(2)} mi`;
}

/** A difference in distance in the unit of the list it sits in: "120 ft more", "0.30 mi less", or the same. */
export function distanceDifferenceIn(nowMm: number, beforeMm: number, unit: DistanceUnit): { text: string; same: boolean } {
  const diff = nowMm - beforeMm;
  const shown = distanceListText(Math.abs(diff), unit);
  if (Number(shown.split(" ")[0].replace(/,/g, "")) === 0) return { text: "The same", same: true };
  return { text: `${shown} ${diff > 0 ? "more" : "less"}`, same: false };
}

/** "5 goals", "1 goal": how many, and nothing about how they went. */
export const goalCountText = (n: number) => `${n} ${n === 1 ? "goal" : "goals"}`;

/** A difference in speed, in mph. Neutral wording, as for pounds. */
export function speedDifference(nowMmPerS: number, beforeMmPerS: number): { text: string; same: boolean } {
  const diff = mmPerSToMph(nowMmPerS) - mmPerSToMph(beforeMmPerS);
  const shown = Math.abs(diff).toFixed(config.speedDecimals);
  if (Number(shown) === 0) return { text: "The same", same: true };
  return { text: `${shown} mph ${diff > 0 ? "more" : "less"}`, same: false };
}

// ---------------------------------------------------------------- dates

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAYS_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const dow = (d: DateStr) => new Date(d + "T00:00:00Z").getUTCDay();

/** Dec 28 */
export const fmtMonthDay = (d: DateStr) => `${MONTHS[parts(d).month - 1]} ${parts(d).day}`;
/** Mon, Dec 28 */
export const fmtDay = (d: DateStr) => `${DAYS[dow(d)]}, ${fmtMonthDay(d)}`;
/** Monday, December 28, 2026 */
export const fmtDayLong = (d: DateStr) => `${DAYS_LONG[dow(d)]}, ${MONTHS_LONG[parts(d).month - 1]} ${parts(d).day}, ${parts(d).year}`;
/** Dec 28, 2026 */
export const fmtDate = (d: DateStr) => `${fmtMonthDay(d)}, ${parts(d).year}`;
export const fmtWeekday = (d: DateStr) => DAYS[dow(d)];
export const fmtMonth = (d: DateStr) => `${MONTHS_LONG[parts(d).month - 1]} ${parts(d).year}`;
export const fmtMonthShort = (d: DateStr) => MONTHS[parts(d).month - 1];

/** Dec 22 – 28, 2026 · Nov 30 – Dec 6, 2026 · Dec 29, 2025 – Jan 4, 2026 */
export function fmtRange(r: Range, withYear = true): string {
  const a = parts(r.start);
  const b = parts(r.end);
  if (r.start === r.end) return withYear ? fmtDate(r.start) : fmtMonthDay(r.start);
  if (a.year !== b.year) return `${fmtDate(r.start)} ${DASH} ${fmtDate(r.end)}`;
  const tail = withYear ? `, ${b.year}` : "";
  if (a.month === b.month) return `${MONTHS[a.month - 1]} ${a.day} ${DASH} ${b.day}${tail}`;
  return `${fmtMonthDay(r.start)} ${DASH} ${fmtMonthDay(r.end)}${tail}`;
}

/** 8:12 am, in the walker's zone. */
export function fmtTime(ms: number, timeZone: string): string {
  const w = wallClock(ms, timeZone);
  const h = w.hour % 12 === 0 ? 12 : w.hour % 12;
  return `${h}:${String(w.minute).padStart(2, "0")} ${w.hour < 12 ? "am" : "pm"}`;
}

export function fmtHour(hour: number): string {
  const h = hour % 12 === 0 ? 12 : hour % 12;
  return `${h} ${hour < 12 ? "am" : "pm"}`;
}

/** Today 8:12 am · Yesterday 8:12 am · Dec 20, 8:12 am */
export function fmtWhen(ms: number, timeZone: string, today: DateStr): string {
  const w = wallClock(ms, timeZone);
  const date = `${w.year}-${String(w.month).padStart(2, "0")}-${String(w.day).padStart(2, "0")}`;
  const time = fmtTime(ms, timeZone);
  if (date === today) return `Today ${time}`;
  if (date === addDays(today, -1)) return `Yesterday ${time}`;
  return `${parts(date).year === parts(today).year ? fmtMonthDay(date) : fmtDate(date)}, ${time}`;
}

// ---------------------------------------------------------------- periods

const NAMES: Record<Exclude<PeriodKind, "custom">, [string, string]> = {
  day: ["Today", "Yesterday"],
  week: ["This week", "Last week"],
  month: ["This month", "Last month"],
  year: ["This year", "Last year"],
};

/** "This week", "Last week", or null for any other period. */
export function relativeName(kind: PeriodKind, range: Range, today: DateStr): string | null {
  if (kind === "custom") return null;
  const now = periodOf(kind, today);
  if (range.start === now.start) return NAMES[kind][0];
  if (range.start === shiftPeriod(kind, now, -1).start) return NAMES[kind][1];
  return null;
}

/** The exact dates of a period, for the date control and headings. */
export function periodTitle(kind: PeriodKind, range: Range): string {
  switch (kind) {
    case "day": return fmtDay(range.start) + `, ${parts(range.start).year}`;
    case "month": return fmtMonth(range.start);
    case "year": return String(parts(range.start).year);
    default: return fmtRange(range);
  }
}

/** Lower-case name used inside a sentence: "this week", "Dec 14 – 20, 2026". */
export function periodPhrase(kind: PeriodKind, range: Range, today: DateStr): string {
  const rel = relativeName(kind, range, today);
  if (rel) return rel.toLowerCase();
  if (kind === "day") return `on ${fmtDay(range.start)}`;
  if (kind === "month") return `in ${fmtMonth(range.start)}`;
  if (kind === "year") return `in ${parts(range.start).year}`;
  return fmtRange(range);
}

/** The label of the previous period's number, like with like. */
export function previousLabel(kind: "week" | "month" | "year", range: Range, previous: Range, partial: boolean, today: DateStr): string {
  const current = relativeName(kind, range, today) === NAMES[kind][0];
  if (partial) {
    if (kind === "week") {
      const days = previous.start === previous.end ? fmtWeekday(previous.start) : `${fmtWeekday(previous.start)} to ${fmtWeekday(previous.end)}`;
      return `Same days last week (${days})`;
    }
    return `Same ${kind === "month" ? "days last month" : "dates last year"} (${fmtRange(previous, false)})`;
  }
  if (current) return NAMES[kind][1];
  if (kind === "week") return `Week before (${fmtRange(previous, false)})`;
  if (kind === "month") return `Month before (${fmtMonth(previous.start)})`;
  return `Year before (${parts(previous.start).year})`;
}

/** The previous period inside a sentence: "the same days last week", "last month", "the year before". */
export function previousPhrase(kind: "week" | "month" | "year", range: Range, partial: boolean, today: DateStr): string {
  if (partial) return kind === "year" ? "the same dates last year" : `the same days last ${kind}`;
  return relativeName(kind, range, today) === NAMES[kind][0] ? `last ${kind}` : `the ${kind} before`;
}

// ---------------------------------------------------------------- chart points

/** What a chart label needs of a bucket (an activity bucket has these too). */
type Labelled = Pick<Bucket, "kind" | "range" | "slot" | "startMs">;

export function bucketLabel(b: Labelled, timeZone: string): string {
  switch (b.kind) {
    case "hour": return fmtHour(b.slot!.hour);
    case "minute": return fmtTime(b.startMs!, timeZone);
    case "day": return String(parts(b.range.start).day);
    case "month": return fmtMonthShort(b.range.start);
  }
}

export function bucketLongLabel(b: Labelled, timeZone: string): string {
  switch (b.kind) {
    case "hour": return b.slot!.repeated ? `${fmtHour(b.slot!.hour)} ${b.slot!.zone}` : fmtHour(b.slot!.hour);
    case "minute": return fmtTime(b.startMs!, timeZone);
    case "day": return fmtDay(b.range.start);
    case "month": {
      const whole = parts(b.range.start).day === 1 && periodOf("month", b.range.start).end === b.range.end;
      return whole ? `${fmtMonthShort(b.range.start)} ${parts(b.range.start).year}` : fmtRange(b.range, false);
    }
  }
}

// ---------------------------------------------------------------- goals

/** "120 lb or under" · "at least 120 lb" */
export function goalPhrase(direction: Direction, targetLb: number): string {
  return direction === "at_or_under" ? `${fmtTarget(targetLb)} lb or under` : `at least ${fmtTarget(targetLb)} lb`;
}

export const directionLabel: Record<Direction, string> = {
  at_or_under: "Stay at or under",
  at_least: "Reach at least",
};

export const goalDates = (g: Pick<Goal, "start_date" | "end_date">) => fmtRange({ start: g.start_date, end: g.end_date });
