// Activity (Steven, 2026-12-29) with no database and no browser: the time of activity, the number
// of sessions and each session, for a day, a week, a month and a year. Every expected number is
// worked out by hand here. A session is one row of public.walks; nothing here decides what a walk is.

import { describe, expect, test } from "vitest";
import { config } from "../../src/config";
import {
  activityChartUnit, averageSessionSeconds, buildActivityView, sessionAvgLb, sessionSpeedMmPerS, toSession, walkingSecondsOrGap,
} from "../../src/lib/activity";
import type { DailyRow, WalkRow } from "../../src/lib/aggregate";
import { activityTimeText, fmtActivityTime, sessionCountText } from "../../src/lib/format";

const ZONE = "America/Chicago";

let nextId = 1;
/** A walk that starts at `startIso` (UTC) with `seconds` of walking at 0.5 m a second and a steady `lb`. */
function walk(startIso: string, seconds: number, lb = 100, spanSeconds = seconds): WalkRow {
  const start = Date.parse(startIso);
  return {
    id: nextId++, started_at: new Date(start).toISOString(), ended_at: new Date(start + (spanSeconds - 1) * 1000).toISOString(),
    walking_seconds: seconds, weight_sum_lb: seconds * lb, peak_weight_lb: lb + 10, distance_mm: seconds * 500,
  };
}
/** A daily row: `active` seconds in use, of which `walking` were walking. */
function daily(day: string, active: number, walking: number): DailyRow {
  return { day, active_seconds: active, walking_seconds: walking, weight_sum_left_lb: walking * 50, weight_sum_right_lb: walking * 50, peak_weight_lb: walking ? 110 : null, distance_mm: walking * 500 };
}
const view = (kind: "day" | "week" | "month" | "year" | "custom", start: string, end: string, walks: WalkRow[], rows: DailyRow[], today = "2027-12-31", factor = 1) =>
  buildActivityView({ kind, range: { start, end }, today, walks, daily: rows, timeZone: ZONE, factor });

describe("the time of activity as text", () => {
  test("hours and minutes; under a minute says so; never seconds", () => {
    expect(activityTimeText(4320)).toBe("1 h 12 min");
    expect(activityTimeText(480)).toBe("8 min");
    expect(activityTimeText(59)).toBe("under 1 min");
    expect(activityTimeText(1)).toBe("under 1 min");
    expect(activityTimeText(60)).toBe("1 min");
    expect(activityTimeText(0)).toBe("0 min");
    expect(activityTimeText(3600)).toBe("1 h");
    expect(activityTimeText(7200)).toBe("2 h");
    // 59 min 31 s rounds to the hour: "1 h", never "60 min".
    expect(activityTimeText(3571)).toBe("1 h");
    expect(activityTimeText(3540)).toBe("59 min");
    // 119 minutes is "1 h 59 min" here (the older duration text says "119 min").
    expect(activityTimeText(119 * 60)).toBe("1 h 59 min");
    expect(activityTimeText(26 * 3600 + 5 * 60)).toBe("26 h 5 min");
  });

  test("the number and its unit come apart for the big headline", () => {
    expect(fmtActivityTime(4320)).toEqual({ value: "1 h 12", unit: "min" });
    expect(fmtActivityTime(30)).toEqual({ value: "under 1", unit: "min" });
    expect(fmtActivityTime(7200)).toEqual({ value: "2", unit: "h" });
  });

  test("the count uses the one word kept in config", () => {
    expect(config.sessionWord).toEqual({ one: "session", many: "sessions" });
    expect(sessionCountText(1)).toBe("1 session");
    expect(sessionCountText(0)).toBe("0 sessions");
    expect(sessionCountText(12)).toBe("12 sessions");
    expect(sessionCountText(1234)).toBe("1,234 sessions");
  });
});

describe("a day", () => {
  // 2026-06-01 in Chicago is UTC-5: local 08:00 is 13:00Z.
  const walks = [walk("2026-06-01T13:00:00Z", 600, 100), walk("2026-06-01T15:30:00Z", 90, 120), walk("2026-06-01T22:10:00Z", 45, 80)];
  const v = view("day", "2026-06-01", "2026-06-01", walks, [daily("2026-06-01", 1500, 760)]);

  test("the time is the sum of the sessions' walking seconds, and the count is the number of walks", () => {
    expect(v.totals.sessions).toBe(3);
    expect(v.totals.walkingSeconds).toBe(600 + 90 + 45);
    // Not the day's own walking seconds (760: walking outside a walk is not a session).
    expect(v.totals.walkingSeconds).not.toBe(760);
    expect(v.sessions.reduce((sum, s) => sum + s.walkingSeconds, 0)).toBe(v.totals.walkingSeconds);
    expect(v.totals.distanceMm).toBe(735 * 500);
  });

  test("average and longest session: total seconds / sessions, never a mean of anything smaller", () => {
    expect(averageSessionSeconds(v.totals)).toBeCloseTo(735 / 3, 9);
    expect(v.totals.longestSeconds).toBe(600);
  });

  test("the time in use is the summaries' active seconds, a separate figure", () => {
    expect(v.totals.inUseSeconds).toBe(1500);
    expect(v.totals.inUseSeconds).not.toBe(v.totals.walkingSeconds);
  });

  test("each session: start, length, distance, average speed and average weight", () => {
    expect(v.bucketKind).toBeNull();
    expect(v.sessions.map((s) => s.walkingSeconds)).toEqual([600, 90, 45]);
    expect(v.sessions.map((s) => s.day)).toEqual(["2026-06-01", "2026-06-01", "2026-06-01"]);
    expect(v.sessions[0].startMs).toBe(Date.parse("2026-06-01T13:00:00Z"));
    expect(sessionSpeedMmPerS(v.sessions[1])).toBeCloseTo(500, 9);
    expect(sessionAvgLb(v.sessions[1])).toBeCloseTo(120, 9);
    expect(sessionAvgLb(v.sessions[2])).toBeCloseTo(80, 9);
  });

  test("sessions are listed earliest first whatever order the rows arrive in", () => {
    const shuffled = view("day", "2026-06-01", "2026-06-01", [walks[2], walks[0], walks[1]], []);
    expect(shuffled.sessions.map((s) => s.walkingSeconds)).toEqual([600, 90, 45]);
  });

  test("the display factor scales the weight and nothing else", () => {
    const s = toSession(walks[1], ZONE, 1.25);
    expect(sessionAvgLb(s)).toBeCloseTo(150, 9);
    expect(s.walkingSeconds).toBe(90);
    expect(s.distanceMm).toBe(45_000);
  });

  test("a session with a pause inside counts its walking seconds, not its span", () => {
    // 300 s of walking over 340 s from first to last walking second (a 40 s pause joins under the 60 s rule).
    const paused = view("day", "2026-06-01", "2026-06-01", [walk("2026-06-01T13:00:00Z", 300, 100, 340)], []);
    expect(paused.totals.walkingSeconds).toBe(300);
    expect(paused.sessions[0].endMs - paused.sessions[0].startMs).toBe(339_000);
  });
});

describe("which day a session belongs to: the walker's local day of its start", () => {
  test("a session that runs past midnight is counted whole on the day it started", () => {
    // Starts 23:50 local on June 1 (04:50Z on June 2) and walks for 20 minutes, to 00:10 local on June 2.
    const across = walk("2026-06-02T04:50:00Z", 1200);
    const one = view("day", "2026-06-01", "2026-06-01", [across], []);
    const two = view("day", "2026-06-02", "2026-06-02", [across], []);
    expect(one.totals.sessions).toBe(1);
    expect(one.totals.walkingSeconds).toBe(1200);
    expect(two.totals.sessions).toBe(0);
    expect(two.totals.walkingSeconds).toBe(0);
    // Its UTC date is June 2: a UTC day would put it on the wrong day.
    expect(across.started_at.slice(0, 10)).toBe("2026-06-02");
    expect(one.sessions[0].day).toBe("2026-06-01");
  });

  test("in a week it lands in the bucket of the day it started, once", () => {
    const across = walk("2026-06-02T04:50:00Z", 1200);
    const w = view("week", "2026-06-01", "2026-06-07", [across], []);
    expect(w.buckets.map((b) => b.totals.sessions)).toEqual([1, 0, 0, 0, 0, 0, 0]);
    expect(w.buckets.reduce((sum, b) => sum + b.totals.walkingSeconds, 0)).toBe(w.totals.walkingSeconds);
  });

  test("a session that started the evening before the range is left out; one that starts on its last evening is in", () => {
    const before = walk("2026-06-01T04:59:59Z", 100); // May 31, 23:59:59 local
    const first = walk("2026-06-01T05:00:00Z", 200);  // June 1, 00:00 local
    const last = walk("2026-06-08T04:59:00Z", 300);   // June 7, 23:59 local
    const after = walk("2026-06-08T05:00:00Z", 400);  // June 8, 00:00 local
    const w = view("week", "2026-06-01", "2026-06-07", [before, first, last, after], []);
    expect(w.totals.sessions).toBe(2);
    expect(w.totals.walkingSeconds).toBe(500);
  });

  test("the 23 hour day: clocks go forward on 2026-03-08", () => {
    // Before the change Chicago is UTC-6, after it UTC-5. The day runs 06:00Z on the 8th to 05:00Z on the 9th.
    const eveBefore = walk("2026-03-08T05:30:00Z", 100); // Mar 7, 23:30 CST
    const atMidnight = walk("2026-03-08T06:00:00Z", 200); // Mar 8, 00:00 CST
    const lateEvening = walk("2026-03-09T04:59:00Z", 300); // Mar 8, 23:59 CDT
    const nextDay = walk("2026-03-09T05:00:00Z", 400); // Mar 9, 00:00 CDT
    const all = [eveBefore, atMidnight, lateEvening, nextDay];
    const d = view("day", "2026-03-08", "2026-03-08", all, []);
    expect(d.sessions.map((s) => s.walkingSeconds)).toEqual([200, 300]);
    expect(d.totals.walkingSeconds).toBe(500);
    expect(view("day", "2026-03-07", "2026-03-07", all, []).totals.walkingSeconds).toBe(100);
    expect(view("day", "2026-03-09", "2026-03-09", all, []).totals.walkingSeconds).toBe(400);
  });

  test("the 25 hour day: clocks go back on 2026-11-01", () => {
    // The day runs 05:00Z on the 1st (00:00 CDT) to 06:00Z on the 2nd (00:00 CST).
    const eveBefore = walk("2026-11-01T04:59:00Z", 100); // Oct 31, 23:59 CDT
    const atMidnight = walk("2026-11-01T05:00:00Z", 200); // Nov 1, 00:00 CDT
    const repeatedHour = walk("2026-11-01T07:30:00Z", 250); // Nov 1, 01:30 CST, the second 1 am
    const lateEvening = walk("2026-11-02T05:59:00Z", 300); // Nov 1, 23:59 CST
    const nextDay = walk("2026-11-02T06:00:00Z", 400); // Nov 2, 00:00 CST
    const all = [eveBefore, atMidnight, repeatedHour, lateEvening, nextDay];
    const d = view("day", "2026-11-01", "2026-11-01", all, []);
    expect(d.sessions.map((s) => s.walkingSeconds)).toEqual([200, 250, 300]);
    expect(d.totals.walkingSeconds).toBe(750);
    expect(view("day", "2026-10-31", "2026-10-31", all, []).totals.sessions).toBe(1);
    expect(view("day", "2026-11-02", "2026-11-02", all, []).totals.sessions).toBe(1);
  });
});

describe("a week", () => {
  // Monday 2026-06-01 to Sunday 2026-06-07. Today is Thursday the 4th.
  const walks = [
    walk("2026-06-01T13:00:00Z", 600), walk("2026-06-01T20:00:00Z", 60),
    walk("2026-06-03T14:00:00Z", 1800), walk("2026-06-03T15:00:00Z", 30), walk("2026-06-03T16:00:00Z", 270),
  ];
  // Monday and Wednesday have sessions. Tuesday: the walker was in use, with no session. Thursday: no data yet.
  const rows = [daily("2026-06-01", 900, 670), daily("2026-06-02", 240, 8), daily("2026-06-03", 2600, 2100)];
  const v = view("week", "2026-06-01", "2026-06-07", walks, rows, "2026-06-04");

  test("times add up, sessions are counted, and every bucket adds up to the headline", () => {
    expect(v.totals.walkingSeconds).toBe(660 + 2100);
    expect(v.totals.sessions).toBe(5);
    expect(v.bucketKind).toBe("day");
    expect(v.buckets).toHaveLength(7);
    expect(v.buckets.map((b) => b.totals.sessions)).toEqual([2, 0, 3, 0, 0, 0, 0]);
    expect(v.buckets.map((b) => b.totals.walkingSeconds)).toEqual([660, 0, 2100, 0, 0, 0, 0]);
    expect(v.buckets.reduce((sum, b) => sum + b.totals.sessions, 0)).toBe(v.totals.sessions);
  });

  test("average session is total / count (552 s), not the mean of the days' averages (515 s)", () => {
    expect(averageSessionSeconds(v.totals)).toBeCloseTo(2760 / 5, 9);
    const meanOfDays = (660 / 2 + 2100 / 3) / 2;
    expect(averageSessionSeconds(v.totals)).not.toBeCloseTo(meanOfDays, 0);
    expect(v.totals.longestSeconds).toBe(1800);
    expect(v.buckets[0].totals.longestSeconds).toBe(600);
  });

  test("days with a session, out of the days so far", () => {
    expect(v.totals.daysWithSession).toBe(2);
    expect(v.daysSoFar).toBe(4);
    expect(view("week", "2026-06-01", "2026-06-07", walks, rows, "2026-06-20").daysSoFar).toBe(7);
  });

  test("time in use adds the daily rows of the week", () => {
    expect(v.totals.inUseSeconds).toBe(900 + 240 + 2600);
    expect(v.buckets[1].totals.inUseSeconds).toBe(240);
  });

  test("on the chart: in use with no session is 0, no data is a gap, a day not started is a gap", () => {
    expect(v.buckets.map(walkingSecondsOrGap)).toEqual([660, 0, 2100, null, null, null, null]);
    expect(v.buckets.map((b) => b.started)).toEqual([true, true, true, true, false, false, false]);
    expect(v.buckets.map((b) => b.totals.hasData)).toEqual([true, true, true, false, false, false, false]);
  });

  test("each day keeps its own sessions for the list", () => {
    expect(v.buckets[2].sessions.map((s) => s.walkingSeconds)).toEqual([1800, 30, 270]);
    expect(v.buckets[1].sessions).toEqual([]);
    expect(v.buckets[2].key).toBe("2026-06-03");
  });
});

describe("a month and a year", () => {
  const walks = [
    walk("2026-01-15T15:00:00Z", 300), walk("2026-02-01T06:00:00Z", 400), // Feb 1, 00:00 CST
    walk("2026-02-28T20:00:00Z", 500), walk("2026-03-01T05:59:00Z", 600), // Feb 28, 23:59 CST
    walk("2026-12-31T23:00:00Z", 700), walk("2027-01-01T05:59:00Z", 800), // Dec 31, 23:59 CST
    walk("2027-01-01T06:00:00Z", 900), // Jan 1, 2027: outside the year
  ];
  const rows = [daily("2026-01-15", 400, 300), daily("2026-02-01", 500, 400), daily("2026-02-28", 1300, 1100), daily("2026-07-04", 120, 0), daily("2026-12-31", 1700, 1500)];

  test("a month: by day, 28 buckets in February, times and counts add up", () => {
    const m = view("month", "2026-02-01", "2026-02-28", walks, rows);
    expect(m.bucketKind).toBe("day");
    expect(m.buckets).toHaveLength(28);
    expect(m.totals.sessions).toBe(3);
    expect(m.totals.walkingSeconds).toBe(400 + 500 + 600);
    expect(m.buckets[0].totals.walkingSeconds).toBe(400);
    expect(m.buckets[27].totals.sessions).toBe(2);
    expect(m.buckets[27].totals.walkingSeconds).toBe(1100);
    expect(m.totals.longestSeconds).toBe(600);
    expect(m.totals.daysWithSession).toBe(2);
    expect(m.daysSoFar).toBe(28);
  });

  test("a year: by month, 12 buckets, each month's sessions by the local day they started", () => {
    const y = view("year", "2026-01-01", "2026-12-31", walks, rows);
    expect(y.bucketKind).toBe("month");
    expect(y.buckets.map((b) => b.key)).toEqual(["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"]);
    expect(y.buckets.map((b) => b.totals.sessions)).toEqual([1, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2]);
    expect(y.buckets.map((b) => b.totals.walkingSeconds)).toEqual([300, 1500, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1500]);
    expect(y.totals.sessions).toBe(6);
    expect(y.totals.walkingSeconds).toBe(3300);
    expect(averageSessionSeconds(y.totals)).toBeCloseTo(550, 9);
    expect(y.totals.longestSeconds).toBe(800);
    expect(y.totals.daysWithSession).toBe(4);
    expect(y.daysSoFar).toBe(365);
    // March has no data: a gap. July was in use with no session: zero. Never the other way round.
    expect(walkingSecondsOrGap(y.buckets[2])).toBeNull();
    expect(walkingSecondsOrGap(y.buckets[6])).toBe(0);
    expect(y.buckets[6].totals.inUseSeconds).toBe(120);
  });

  test("a custom range charts by day, or by month when it is longer than about three months", () => {
    expect(view("custom", "2026-02-01", "2026-02-10", walks, rows).buckets).toHaveLength(10);
    const long = view("custom", "2026-01-10", "2026-12-31", walks, rows);
    expect(long.bucketKind).toBe("month");
    expect(long.buckets[0].range).toEqual({ start: "2026-01-10", end: "2026-01-31" });
    expect(long.totals.sessions).toBe(6);
  });
});

describe("an empty period is not a period with data", () => {
  test("no rows at all: no data, nothing to show as a number", () => {
    const v = view("week", "2026-06-01", "2026-06-07", [], []);
    expect(v.totals.sessions).toBe(0);
    expect(v.totals.hasData).toBe(false);
    expect(v.totals.longestSeconds).toBeNull();
    expect(averageSessionSeconds(v.totals)).toBeNull();
    expect(v.buckets.every((b) => walkingSecondsOrGap(b) === null)).toBe(true);
    expect(v.future).toBe(false);
  });

  test("in use with no session: data, zero sessions, and the time in use is known", () => {
    const v = view("day", "2026-06-02", "2026-06-02", [], [daily("2026-06-02", 240, 8)]);
    expect(v.totals.sessions).toBe(0);
    expect(v.totals.hasData).toBe(true);
    expect(v.totals.inUseSeconds).toBe(240);
  });

  test("rows of other days do not count", () => {
    const v = view("day", "2026-06-02", "2026-06-02", [walk("2026-06-01T13:00:00Z", 600)], [daily("2026-06-01", 900, 670)]);
    expect(v.totals.hasData).toBe(false);
    expect(v.totals.inUseSeconds).toBe(0);
  });

  test("a period that has not started", () => {
    const v = view("week", "2026-06-08", "2026-06-14", [], [], "2026-06-04");
    expect(v.future).toBe(true);
    expect(v.daysSoFar).toBe(0);
    expect(v.buckets.every((b) => !b.started)).toBe(true);
  });
});

describe("one unit for the chart of walking time", () => {
  test("minutes until the largest bucket reaches two hours, then hours", () => {
    expect(activityChartUnit(119 * 60, 120)).toEqual({ unit: "min", seconds: 60 });
    expect(activityChartUnit(120 * 60, 120)).toEqual({ unit: "h", seconds: 3600 });
    expect(activityChartUnit(0, 120)).toEqual({ unit: "min", seconds: 60 });
    expect(config.activityHoursFromMinutes).toBe(120);
  });
});
