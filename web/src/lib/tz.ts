// Time zone and calendar arithmetic (pure, no dependencies).
// Days are the WALKER's local days (walkers.time_zone), never the browser's. A day in a daylight
// saving change is 23 or 25 hours long. Dates are "YYYY-MM-DD" strings; instants are UTC milliseconds.

export type DateStr = string;

const formatters = new Map<string, Intl.DateTimeFormat>();
function partsFormatter(timeZone: string) {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone, hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
    formatters.set(timeZone, f);
  }
  return f;
}

interface Wall { year: number; month: number; day: number; hour: number; minute: number; second: number }
export function wallClock(ms: number, timeZone: string): Wall {
  const p: Record<string, number> = {};
  for (const part of partsFormatter(timeZone).formatToParts(new Date(ms))) p[part.type] = Number(part.value);
  return p as unknown as Wall;
}

/** Minutes the zone is ahead of UTC at this instant (negative in the Americas). */
export function offsetMinutes(ms: number, timeZone: string): number {
  const p = wallClock(ms, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60_000);
}

const pad = (n: number) => String(n).padStart(2, "0");

/** The local calendar date of an instant. */
export function localDate(ms: number, timeZone: string): DateStr {
  const p = wallClock(ms, timeZone);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/** The instant at which a local wall-clock time happens. */
export function localTimeToUtc(date: DateStr, timeZone: string, hours = 0): number {
  const [y, m, d] = date.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d, hours);
  let t = guess - offsetMinutes(guess, timeZone) * 60_000;
  const again = offsetMinutes(t, timeZone);
  if (guess - again * 60_000 !== t) t = guess - again * 60_000;
  return t;
}

/** Local midnight at the start of a date. */
export const dayStartUtc = (date: DateStr, timeZone: string) => localTimeToUtc(date, timeZone);
/** Local midnight at the end of a date (the start of the next). */
export const dayEndUtc = (date: DateStr, timeZone: string) => localTimeToUtc(addDays(date, 1), timeZone);

export function isDate(s: unknown): s is DateStr {
  if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

export function addDays(date: DateStr, n: number): DateStr {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** Whole days from a to b (b - a). */
export function diffDays(a: DateStr, b: DateStr): number {
  return Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86_400_000);
}

/** 0 = Sunday … 6 = Saturday. */
export function weekday(date: DateStr): number {
  return new Date(date + "T00:00:00Z").getUTCDay();
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export const ymd = (y: number, m: number, d: number): DateStr => `${y}-${pad(m)}-${pad(d)}`;
export const parts = (date: DateStr) => {
  const [year, month, day] = date.split("-").map(Number);
  return { year, month, day };
};

export const minDate = (a: DateStr, b: DateStr) => (a < b ? a : b);
export const maxDate = (a: DateStr, b: DateStr) => (a > b ? a : b);

export interface HourSlot {
  startMs: number;
  endMs: number;
  /** Local wall-clock hour, 0 to 23. On the autumn change one hour appears twice. */
  hour: number;
  /** True for the two slots that share a wall-clock hour on the autumn change. */
  repeated: boolean;
  /** Short zone name ("CDT", "CST"), used to tell the repeated hours apart. */
  zone: string;
}

const zoneNameFormatters = new Map<string, Intl.DateTimeFormat>();
function zoneName(ms: number, timeZone: string): string {
  let f = zoneNameFormatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "short", hour: "numeric" });
    zoneNameFormatters.set(timeZone, f);
  }
  return f.formatToParts(new Date(ms)).find((p) => p.type === "timeZoneName")?.value ?? "";
}

/**
 * The hours of one local day, in order. 24 on a normal day, 23 when clocks go forward (the skipped
 * hour is simply absent), 25 when they go back (the repeated hour appears twice).
 */
export function hourSlots(date: DateStr, timeZone: string): HourSlot[] {
  const start = dayStartUtc(date, timeZone);
  const end = dayEndUtc(date, timeZone);
  const slots: HourSlot[] = [];
  for (let t = start; t < end; t += 3_600_000) {
    slots.push({ startMs: t, endMs: Math.min(t + 3_600_000, end), hour: wallClock(t, timeZone).hour, repeated: false, zone: zoneName(t, timeZone) });
  }
  const seen = new Map<number, number>();
  for (const s of slots) seen.set(s.hour, (seen.get(s.hour) ?? 0) + 1);
  for (const s of slots) s.repeated = (seen.get(s.hour) ?? 0) > 1;
  return slots;
}
