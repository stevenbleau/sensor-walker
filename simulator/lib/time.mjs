// Time zone arithmetic with no dependencies (pure). Days are the walker's local days, so a day in a
// daylight saving change is 23 or 25 hours long.

const partsFormatters = new Map();
function partsFormatter(timeZone) {
  let f = partsFormatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone, hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
    partsFormatters.set(timeZone, f);
  }
  return f;
}

function wallClock(ms, timeZone) {
  const p = {};
  for (const part of partsFormatter(timeZone).formatToParts(new Date(ms))) p[part.type] = Number(part.value);
  return p;
}

/** Minutes the zone is ahead of UTC at this instant (negative in the Americas). */
export function offsetMinutes(ms, timeZone) {
  const p = wallClock(ms, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60_000);
}

/** The local calendar date, YYYY-MM-DD, of an instant. */
export function localDate(ms, timeZone) {
  const p = wallClock(ms, timeZone);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/** The instant (UTC ms) at which a local wall-clock time happens. For a skipped or repeated hour it picks one side. */
export function localTimeToUtc(date, timeZone, hours = 0, minutes = 0, seconds = 0) {
  const [y, m, d] = date.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d, hours, minutes, seconds);
  let t = guess - offsetMinutes(guess, timeZone) * 60_000;
  const again = offsetMinutes(t, timeZone);
  if (guess - again * 60_000 !== t) t = guess - again * 60_000;
  return t;
}

/** Local midnight at the start of a date, as UTC ms. */
export function localMidnightUtc(date, timeZone) {
  return localTimeToUtc(date, timeZone);
}

/** Calendar arithmetic on YYYY-MM-DD strings. */
export function addDays(date, n) {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** UTC time the way the ingest function wants it: whole seconds, ending in Z. */
export function iso(ms) {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}
