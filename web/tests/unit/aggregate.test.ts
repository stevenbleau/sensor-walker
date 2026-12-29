// The aggregation module with no database and no browser. Every expected number is worked out by hand here.

import { describe, expect, test } from "vitest";
import {
  avgSpeedMmPerS, avgWeightLb, buildDayView, buildPeriodView, byDay, byHour, byMonth, byWalkMinute, dateSegment, distanceMmOrGap, dotCount, dotStep, goalProgress,
  neededRange, overlappingGoals, rangeTotals, rollingSpeedMmPerS, runningTotals, secondPoints, sumTotals, toTotals,
  type DailyRow, type Goal, type MinuteRow,
} from "../../src/lib/aggregate";
import { placeLineLabel } from "../../src/components/Chart";
import { distanceDifference, distanceDifferenceIn, distanceIn, distanceListText, distanceTextIn, distanceUnitFor, goalCountText, previousPhrase, speedDifference } from "../../src/lib/format";
import { comparison, customBucketKind, nextWeek, periodOf, shiftPeriod } from "../../src/lib/periods";
import { dayEndUtc, dayStartUtc, hourSlots, localDate } from "../../src/lib/tz";

const ZONE = "America/Chicago";
const ENOUGH = 600;

/** A day with `seconds` of walking at a steady `lb` (split 55/45 between the legs). */
function day(date: string, seconds: number, lb: number, extra: Partial<DailyRow> = {}): DailyRow {
  return {
    day: date, active_seconds: seconds + 30, walking_seconds: seconds,
    weight_sum_left_lb: seconds * lb * 0.55, weight_sum_right_lb: seconds * lb * 0.45,
    peak_weight_lb: lb + 12, distance_mm: seconds * 500, ...extra,
  };
}
function minute(iso: string, seconds: number, lb: number): MinuteRow {
  return {
    minute_start: iso, active_seconds: seconds, walking_seconds: seconds,
    weight_sum_left_lb: seconds * lb * 0.5, weight_sum_right_lb: seconds * lb * 0.5, peak_weight_lb: lb + 5, distance_mm: seconds * 400,
  };
}

describe("never average averages", () => {
  test("a 2-minute walk does not count the same as a 40-minute one", () => {
    const rows = [day("2026-06-01", 120, 100), day("2026-06-02", 2400, 120)];
    const total = rangeTotals(rows, { start: "2026-06-01", end: "2026-06-02" });
    const byHand = (120 * 100 + 2400 * 120) / (120 + 2400); // 119.047…
    expect(avgWeightLb(total)).toBeCloseTo(byHand, 9);
    expect(avgWeightLb(total)).not.toBeCloseTo((100 + 120) / 2, 1);
    expect(avgSpeedMmPerS(total)).toBeCloseTo(500, 9);
    expect(total.peakLb).toBe(132);
  });

  test("no walking gives no average: null, never zero", () => {
    expect(avgWeightLb(sumTotals([]))).toBeNull();
    expect(avgSpeedMmPerS(toTotals({ ...day("2026-06-01", 0, 0), active_seconds: 40, peak_weight_lb: null }))).toBeNull();
  });

  test("the display factor scales pounds and nothing else", () => {
    const t = rangeTotals([day("2026-06-01", 600, 100)], { start: "2026-06-01", end: "2026-06-01" }, 1.25);
    expect(avgWeightLb(t)).toBeCloseTo(125, 9);
    expect(t.peakLb).toBeCloseTo(140, 9);
    expect(t.distanceMm).toBe(300_000);
  });
});

describe("daylight saving days, in the walker's zone", () => {
  test("clocks forward: 23 hours, and 2 am does not exist", () => {
    const slots = hourSlots("2026-03-08", ZONE);
    expect(slots).toHaveLength(23);
    expect(slots.map((s) => s.hour)).toEqual([0, 1, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
    expect((dayEndUtc("2026-03-08", ZONE) - dayStartUtc("2026-03-08", ZONE)) / 3_600_000).toBe(23);
  });

  test("clocks back: 25 hours, and 1 am appears twice, told apart by zone name", () => {
    const slots = hourSlots("2026-11-01", ZONE);
    expect(slots).toHaveLength(25);
    expect(slots.slice(0, 4).map((s) => [s.hour, s.repeated, s.zone])).toEqual([[0, false, "CDT"], [1, true, "CDT"], [1, true, "CST"], [2, false, "CST"]]);
  });

  test("minutes land in the right hour on both days, and the hours add up to the day", () => {
    // Spring: 01:30 CST is 07:30Z; the next local hour is 03:00 CDT = 08:00Z.
    const spring = [minute("2026-03-08T07:30:00Z", 60, 110), minute("2026-03-08T08:00:00Z", 60, 120), minute("2026-03-08T05:59:00Z", 60, 999)];
    const s = byHour(spring, "2026-03-08", ZONE, ENOUGH);
    expect(s[1].slot?.hour).toBe(1);
    expect(s[1].avgLb).toBeCloseTo(110, 9);
    expect(s[2].slot?.hour).toBe(3);
    expect(s[2].avgLb).toBeCloseTo(120, 9);
    expect(s.filter((b) => b.avgLb !== null)).toHaveLength(2); // 05:59Z is 11:59 pm the day before: not this day

    // Autumn: the first 1 am is CDT (06:00Z to 07:00Z), the second is CST (07:00Z to 08:00Z).
    const autumn = [minute("2026-11-01T06:30:00Z", 60, 100), minute("2026-11-01T07:30:00Z", 30, 130), minute("2026-11-02T05:59:00Z", 60, 115)];
    const a = byHour(autumn, "2026-11-01", ZONE, ENOUGH);
    expect(a[1].avgLb).toBeCloseTo(100, 9);
    expect(a[2].avgLb).toBeCloseTo(130, 9);
    expect(a[24].avgLb).toBeCloseTo(115, 9); // 11:59 pm CST is the last hour of the 25
    const view = buildDayView("2026-11-01", ZONE, autumn, "2026-12-01", ENOUGH);
    const byHand = (60 * 100 + 30 * 130 + 60 * 115) / 150;
    expect(view.summary.avgLb).toBeCloseTo(byHand, 9);
    expect(avgWeightLb(sumTotals(view.buckets.map((b) => b.totals)))).toBeCloseTo(byHand, 9);
    expect(view.buckets).toHaveLength(25);
  });

  test("a day is the walker's day, whatever zone the browser is in", () => {
    // 04:30Z on 9 March is still 8 March in Chicago (11:30 pm), and already 9 March in Tokyo.
    expect(localDate(Date.parse("2026-03-09T04:30:00Z"), ZONE)).toBe("2026-03-08");
    expect(localDate(Date.parse("2026-03-09T04:30:00Z"), "Asia/Tokyo")).toBe("2026-03-09");
  });
});

describe("partial periods: like with like", () => {
  // Week of Mon 2026-06-08. Today is Wednesday the 10th.
  const week = periodOf("week", "2026-06-10");
  const rows = [
    day("2026-06-01", 600, 124), day("2026-06-02", 900, 122), day("2026-06-03", 300, 126), // last Mon to Wed
    day("2026-06-04", 1200, 100), day("2026-06-05", 1200, 100),                             // last Thu, Fri: must not count
    day("2026-06-08", 600, 118), day("2026-06-09", 600, 120), day("2026-06-10", 1200, 116), // this Mon to Wed
  ];

  test("weeks run Monday to Sunday", () => {
    expect(week).toEqual({ start: "2026-06-08", end: "2026-06-14" });
    expect(periodOf("week", "2026-06-14")).toEqual(week);
    expect(periodOf("week", "2026-06-15").start).toBe("2026-06-15");
  });

  test("on a Wednesday, Monday to Wednesday is compared with the same days last week", () => {
    const c = comparison("week", week, "2026-06-10");
    expect(c.partial).toBe(true);
    expect(c.current).toEqual({ start: "2026-06-08", end: "2026-06-10" });
    expect(c.previous).toEqual({ start: "2026-06-01", end: "2026-06-03" });

    const view = buildPeriodView({ kind: "week", range: week, today: "2026-06-10", daily: rows, enoughSeconds: ENOUGH });
    expect(view.summary.avgLb).toBeCloseTo((600 * 118 + 600 * 120 + 1200 * 116) / 2400, 9);
    const lastMonToWed = (600 * 124 + 900 * 122 + 300 * 126) / 1800;
    expect(view.compare?.summary.avgLb).toBeCloseTo(lastMonToWed, 9);
    expect(view.compare?.partial).toBe(true);
    // The grey series still shows the whole of last week.
    expect(view.compare?.buckets.map((b) => b.avgLb === null)).toEqual([false, false, false, false, false, true, true]);
    // Days that have not happened are gaps, not zeros.
    expect(view.buckets.slice(3).every((b) => b.avgLb === null)).toBe(true);
  });

  test("a finished week is compared with the whole week before", () => {
    const view = buildPeriodView({ kind: "week", range: week, today: "2026-06-20", daily: rows, enoughSeconds: ENOUGH });
    expect(view.partial).toBe(false);
    expect(view.compare?.summary.range).toEqual({ start: "2026-06-01", end: "2026-06-07" });
    expect(view.compare?.summary.avgLb).toBeCloseTo((600 * 124 + 900 * 122 + 300 * 126 + 2400 * 100) / 4200, 9);
  });

  test("months and years cut the previous period at the same date, and clamp short months", () => {
    expect(comparison("month", periodOf("month", "2026-03-31"), "2026-03-31").previous).toEqual({ start: "2026-02-01", end: "2026-02-28" });
    expect(comparison("month", periodOf("month", "2026-03-12"), "2026-03-12").previous).toEqual({ start: "2026-02-01", end: "2026-02-12" });
    expect(comparison("year", periodOf("year", "2028-02-29"), "2028-02-29").previous).toEqual({ start: "2027-01-01", end: "2027-02-28" });
    expect(shiftPeriod("month", periodOf("month", "2026-01-15"), -1)).toEqual({ start: "2025-12-01", end: "2025-12-31" });
    expect(neededRange("week", week)).toEqual([{ start: "2026-06-01", end: "2026-06-14" }]);
  });
});

describe("empty periods and gaps", () => {
  test("a period with no rows has no average and is not treated as zero", () => {
    const view = buildPeriodView({ kind: "week", range: periodOf("week", "2026-06-10"), today: "2026-07-01", daily: [], enoughSeconds: ENOUGH });
    expect(view.summary.hasData).toBe(false);
    expect(view.summary.avgLb).toBeNull();
    expect(view.buckets).toHaveLength(7);
    expect(view.buckets.every((b) => b.avgLb === null && b.totals.walkingSeconds === 0)).toBe(true);
    expect(view.compare?.summary.avgLb).toBeNull();
  });

  test("a missing day inside a month is a gap and does not pull the average down", () => {
    const rows = [day("2026-06-01", 600, 120), day("2026-06-03", 600, 110)];
    const view = buildPeriodView({ kind: "month", range: periodOf("month", "2026-06-01"), today: "2026-07-15", daily: rows, enoughSeconds: ENOUGH });
    expect(view.buckets).toHaveLength(30);
    expect(view.buckets[1].avgLb).toBeNull();
    expect(view.summary.avgLb).toBeCloseTo(115, 9); // not (120 + 0 + 110) / 3
  });

  test("a quiet day keeps its pounds and is flagged as not enough data", () => {
    const view = buildPeriodView({ kind: "week", range: periodOf("week", "2026-06-10"), today: "2026-07-01", daily: [day("2026-06-09", 240, 119)], enoughSeconds: ENOUGH });
    expect(view.summary.avgLb).toBeCloseTo(119, 9);
    expect(view.summary.enough).toBe(false);
    expect(view.summary.totals.walkingSeconds).toBe(240);
    expect(view.buckets[1].enough).toBe(false);
  });
});

describe("custom ranges", () => {
  const rows = [day("2026-01-30", 600, 124), day("2026-01-31", 60, 90), day("2026-02-02", 1800, 120), day("2026-05-10", 900, 110)];

  test("any range gives sum over sum, across quiet and missing days", () => {
    const view = buildPeriodView({ kind: "custom", range: { start: "2026-01-30", end: "2026-02-02" }, today: "2026-06-01", daily: rows, enoughSeconds: ENOUGH });
    expect(view.summary.avgLb).toBeCloseTo((600 * 124 + 60 * 90 + 1800 * 120) / 2460, 9);
    expect(view.bucketKind).toBe("day");
    expect(view.buckets.map((b) => b.avgLb === null)).toEqual([false, false, true, false]);
    expect(view.compare).toBeNull();
  });

  test("by month above three months, with the first and last month cut to the range", () => {
    const range = { start: "2026-01-31", end: "2026-05-10" };
    expect(customBucketKind(range)).toBe("month");
    expect(customBucketKind({ start: "2026-01-01", end: "2026-04-02" })).toBe("day"); // 92 days
    const b = byMonth(rows, range, ENOUGH);
    expect(b.map((x) => x.key)).toEqual(["2026-01", "2026-02", "2026-03", "2026-04", "2026-05"]);
    expect(b[0].range).toEqual({ start: "2026-01-31", end: "2026-01-31" });
    expect(b[0].avgLb).toBeCloseTo(90, 9); // 30 January is outside the range
    expect(b[2].avgLb).toBeNull();
    expect(b[4].range).toEqual({ start: "2026-05-01", end: "2026-05-10" });
  });

  test("two ranges side by side", () => {
    const view = buildPeriodView({
      kind: "custom", range: { start: "2026-02-01", end: "2026-02-07" }, compareRange: { start: "2026-01-25", end: "2026-01-31" },
      today: "2026-06-01", daily: rows, enoughSeconds: ENOUGH,
    });
    expect(view.summary.avgLb).toBeCloseTo(120, 9);
    expect(view.compare?.source).toBe("range");
    expect(view.compare?.summary.avgLb).toBeCloseTo((600 * 124 + 60 * 90) / 660, 9);
    expect(view.compare?.buckets).toHaveLength(7);
  });
});

describe("goals", () => {
  const goal = (over: Partial<Goal>): Goal => ({
    id: "g", walker_id: "w", start_date: "2026-06-08", end_date: "2026-06-14", target_lb: 120, direction: "at_or_under",
    created_at: "2026-06-01T00:00:00Z", final_avg_lb: null, final_walking_seconds: null, result: null, recorded_at: null, ...over,
  });
  const rows = [day("2026-06-08", 600, 118), day("2026-06-09", 600, 114), day("2026-06-12", 1200, 122)];
  const soFar = (600 * 118 + 600 * 114) / 1200; // 116
  const final = (600 * 118 + 600 * 114 + 1200 * 122) / 2400; // 119

  test("before it starts", () => {
    const p = goalProgress(goal({}), rows, "2026-06-05", ENOUGH);
    expect(p.phase).toBe("upcoming");
    expect(p.avgLb).toBeNull();
    expect(p.result).toBeNull();
  });

  test("mid-period: the average so far, in both directions", () => {
    const under = goalProgress(goal({}), rows, "2026-06-10", ENOUGH);
    expect(under.phase).toBe("active");
    expect(under.covered).toEqual({ start: "2026-06-08", end: "2026-06-10" });
    expect(under.avgLb).toBeCloseTo(soFar, 9);
    expect(under.onTarget).toBe(true);
    expect(under.result).toBeNull();
    const atLeast = goalProgress(goal({ direction: "at_least" }), rows, "2026-06-10", ENOUGH);
    expect(atLeast.avgLb).toBeCloseTo(soFar, 9);
    expect(atLeast.onTarget).toBe(false);
  });

  test("at the end: final average, met or not met, in both directions", () => {
    const cases: [Partial<Goal>, string][] = [
      [{ direction: "at_or_under", target_lb: 120 }, "met"], [{ direction: "at_or_under", target_lb: 118 }, "not_met"],
      [{ direction: "at_least", target_lb: 118 }, "met"], [{ direction: "at_least", target_lb: 120 }, "not_met"],
      [{ direction: "at_or_under", target_lb: 119 }, "met"], [{ direction: "at_least", target_lb: 119 }, "met"], // exactly on the target
    ];
    for (const [over, result] of cases) {
      const p = goalProgress(goal(over), rows, "2026-06-15", ENOUGH);
      expect(p.phase).toBe("ended");
      expect(p.avgLb).toBeCloseTo(final, 9);
      expect(p.result, JSON.stringify(over)).toBe(result);
    }
  });

  test("too little walking: said instead of met or not met", () => {
    const few = goalProgress(goal({}), [day("2026-06-09", 240, 110)], "2026-06-20", ENOUGH);
    expect(few.result).toBe("not_enough_walking");
    expect(few.avgLb).toBeCloseTo(110, 9);
    expect(few.totals.walkingSeconds).toBe(240);
    const none = goalProgress(goal({}), [], "2026-06-20", ENOUGH);
    expect(none.result).toBe("not_enough_walking");
    expect(none.avgLb).toBeNull();
    const midFew = goalProgress(goal({}), [day("2026-06-09", 240, 110)], "2026-06-10", ENOUGH);
    expect(midFew.enough).toBe(false);
    expect(midFew.avgLb).toBeCloseTo(110, 9);
  });

  test("a recorded result is shown as recorded", () => {
    const p = goalProgress(goal({ result: "not_met", final_avg_lb: 123.4, final_walking_seconds: 3000, recorded_at: "2026-06-15T05:00:00Z" }), [], "2026-07-01", ENOUGH);
    expect(p.recorded).toBe(true);
    expect(p.result).toBe("not_met");
    expect(p.avgLb).toBeCloseTo(123.4, 9);
  });

  test("one goal per day, and the default dates are next week", () => {
    const list = [goal({ id: "a" }), goal({ id: "b", start_date: "2026-06-15", end_date: "2026-06-21" })];
    expect(overlappingGoals(list, { start: "2026-06-14", end: "2026-06-14" }).map((g) => g.id)).toEqual(["a"]);
    expect(overlappingGoals(list, { start: "2026-06-22", end: "2026-06-28" })).toEqual([]);
    expect(nextWeek("2026-06-10")).toEqual({ start: "2026-06-15", end: "2026-06-21" });
    expect(nextWeek("2026-06-14")).toEqual({ start: "2026-06-15", end: "2026-06-21" });
  });

  test("a goal line covers its own dates only", () => {
    const month = buildPeriodView({ kind: "month", range: periodOf("month", "2026-06-01"), today: "2026-07-15", daily: rows, enoughSeconds: ENOUGH });
    expect(dateSegment(month.buckets, { start: "2026-06-08", end: "2026-06-14" })).toEqual({ from: 7, to: 14 });
    expect(dateSegment(month.buckets, { start: "2026-05-25", end: "2026-06-02" })).toEqual({ from: 0, to: 2 });
    expect(dateSegment(month.buckets, { start: "2026-07-01", end: "2026-07-07" })).toBeNull();
    const year = buildPeriodView({ kind: "year", range: periodOf("year", "2026-06-01"), today: "2027-01-15", daily: rows, enoughSeconds: ENOUGH });
    const seg = dateSegment(year.buckets, { start: "2026-06-16", end: "2026-06-30" });
    expect(seg?.from).toBeCloseTo(5.5, 9);
    expect(seg?.to).toBeCloseTo(6, 9);
  });
});

describe("the latest walk, every second", () => {
  test("walking seconds follow the moving window, legs below zero count as zero, and minutes add up", () => {
    const t0 = Date.parse("2026-06-10T15:00:00Z");
    const s = (i: number, l: number, r: number, lc: number, rc: number) => ({ t: new Date(t0 + i * 1000).toISOString(), l, r, lc, rc });
    const samples = [s(0, 60, 50, 2, 2), s(1, 62, 50, 0, 0), s(2, 80, 70, 0, 0), s(3, -1.5, 0.5, 3, 1), s(61, 55, 45, 1, 1)];
    const pts = secondPoints(samples, 2, 50);
    expect(pts.map((p) => p.moving)).toEqual([true, true, false, true, true]); // second 2: no count for 2 seconds
    expect(pts[3].weightLb).toBeCloseTo(0.5, 9);
    expect(pts[3].distanceMm).toBe(100);
    const minutes = byWalkMinute(pts, "2026-06-10");
    expect(minutes).toHaveLength(2);
    expect(minutes[0].totals.walkingSeconds).toBe(3);
    expect(minutes[0].avgLb).toBeCloseTo((110 + 112 + 0.5) / 3, 9);
    expect(minutes[0].totals.activeSeconds).toBe(4);
    expect(minutes[1].avgLb).toBeCloseTo(100, 9);
  });
});

// Milestone 3 addition: the speed and distance charts.
describe("speed and distance for the charts", () => {
  test("speed of a bucket is its distance over its walking seconds, never the mean of the days' speeds", () => {
    // 100 s at 1,000 mm/s and 900 s at 500 mm/s. By hand: 550,000 mm / 1,000 s = 550 mm/s, not (1000 + 500) / 2.
    const rows = [day("2026-06-01", 100, 100, { distance_mm: 100_000 }), day("2026-06-02", 900, 100, { distance_mm: 450_000 })];
    const [month] = byMonth(rows, { start: "2026-06-01", end: "2026-06-30" }, ENOUGH);
    expect(avgSpeedMmPerS(month.totals)).toBeCloseTo(550, 9);
    expect(month.totals.distanceMm).toBe(550_000);
  });

  test("distance: used but not rolled is 0, no data at all is a gap; speed with no walking is a gap", () => {
    const still: DailyRow = { day: "2026-06-02", active_seconds: 40, walking_seconds: 0, weight_sum_left_lb: 0, weight_sum_right_lb: 0, peak_weight_lb: null, distance_mm: 0 };
    const [walked, leaned, missing] = byDay([day("2026-06-01", 600, 100), still], { start: "2026-06-01", end: "2026-06-03" }, ENOUGH);
    expect(distanceMmOrGap(walked.totals)).toBe(300_000);
    expect(distanceMmOrGap(leaned.totals)).toBe(0);
    expect(avgSpeedMmPerS(leaned.totals)).toBeNull();
    expect(distanceMmOrGap(missing.totals)).toBeNull();
    expect(avgSpeedMmPerS(missing.totals)).toBeNull();
  });

  test("the rolling speed along a walk: distance in the window over walking seconds in the window", () => {
    // Seconds 0 to 5 roll 10, 12, 14, 12, 10 and 0 counts on both wheels at 50 mm a count; then 3 s still.
    const counts = [10, 12, 14, 12, 10, 0, 0, 0, 0];
    const samples = counts.map((c, i) => ({ t: new Date(Date.UTC(2026, 5, 1, 12, 0, i)).toISOString(), l: 50, r: 50, lc: c, rc: c }));
    const pts = secondPoints(samples, 2, 50);
    expect(pts.map((p) => p.moving)).toEqual([true, true, true, true, true, true, false, false, false]);
    const three = rollingSpeedMmPerS(pts, 3);
    // By hand, mm in the window / walking seconds in the window:
    expect(three[0]).toBeCloseTo((500 + 600) / 2, 9);
    expect(three[1]).toBeCloseTo((500 + 600 + 700) / 3, 9);
    expect(three[2]).toBeCloseTo((600 + 700 + 600) / 3, 9);
    expect(three[4]).toBeCloseTo((600 + 500 + 0) / 3, 9);
    expect(three[5]).toBeCloseTo((500 + 0) / 2, 9); // second 6 is not a walking second: it adds nothing to either sum
    expect(three.slice(6)).toEqual([null, null, null]); // no walking, no point
    // A window of 1 is the plain per-second speed, and over the walking seconds it adds up to the distance.
    const one = rollingSpeedMmPerS(pts, 1);
    expect(one.slice(0, 6)).toEqual([500, 600, 700, 600, 500, 0]);
    expect(one.reduce((a: number, v) => a + (v ?? 0), 0)).toBe(2900);
    expect(rollingSpeedMmPerS([], 5)).toEqual([]);
  });

  test("one distance unit for a whole chart: feet under 1,000 ft, miles from there", () => {
    expect(distanceUnitFor(304.8 * 999)).toBe("ft");
    expect(distanceUnitFor(304.8 * 1000)).toBe("mi");
    expect(distanceIn(304.8 * 250, "ft")).toBeCloseTo(250, 9);
    expect(distanceIn(1_609_344 / 2, "mi")).toBeCloseTo(0.5, 9);
    expect(distanceTextIn(304.8 * 1234, "ft")).toBe("1,234 ft");
    expect(distanceTextIn(304.8 * 528, "mi")).toBe("0.10 mi"); // a short day on a chart in miles keeps the chart's unit
    expect(distanceTextIn(0, "mi")).toBe("0.00 mi");
  });
});

describe("distance as the headline: running total, dots and neutral words", () => {
  test("the running total adds each day's distance; a missing day adds nothing and is flagged; later days have none", () => {
    // Mon 1000 s, Tue missing, Wed used but not rolled, Thu 200 s; today is Thursday. 500 mm a walking second.
    const rows = [day("2026-12-21", 1000, 110), day("2026-12-23", 0, 110, { active_seconds: 40, distance_mm: 0, peak_weight_lb: null }), day("2026-12-24", 200, 110)];
    const buckets = byDay(rows, { start: "2026-12-21", end: "2026-12-27" }, ENOUGH);
    expect(runningTotals(buckets, "2026-12-24")).toEqual([
      { totalMm: 500_000, noData: false },
      { totalMm: 500_000, noData: true },   // missing: level, and marked
      { totalMm: 500_000, noData: false },  // used, no rolling: data, a real zero added
      { totalMm: 600_000, noData: false },
      { totalMm: null, noData: false }, { totalMm: null, noData: false }, { totalMm: null, noData: false },
    ]);
    // A period that starts with missing days starts level at nothing, flagged, not at a measured zero.
    expect(runningTotals(byDay(rows, { start: "2026-12-19", end: "2026-12-21" }, ENOUGH), "2026-12-24")).toEqual([
      { totalMm: 0, noData: true }, { totalMm: 0, noData: true }, { totalMm: 500_000, noData: false },
    ]);
  });

  test("hours of today that have not started have no total", () => {
    const rows = [minute("2026-12-21T15:00:00Z", 60, 100)]; // 9 am in Chicago
    const buckets = byHour(rows, "2026-12-21", ZONE, ENOUGH);
    const noon = Date.parse("2026-12-21T18:30:00Z");
    const run = runningTotals(buckets, "2026-12-21", noon);
    expect(run[8]).toEqual({ totalMm: 0, noData: true });
    expect(run[9]).toEqual({ totalMm: 24_000, noData: false });
    expect(run[12]).toEqual({ totalMm: 24_000, noData: true });
    expect(run[13]).toEqual({ totalMm: null, noData: false });
  });

  test("one dot is a round number (1, 2, 2.5 or 5 times a power of ten) and the tallest column is about 8 to 12 dots", () => {
    expect(dotStep(0.92, 0.01, 8, 12)).toBe(0.1);     // 9 dots of 0.1 mi; it used to be 12 dots of 0.08 mi
    expect(dotStep(1.11, 0.01, 8, 12)).toBe(0.1);     // 11 dots
    expect(dotStep(2.4, 0.01, 8, 12)).toBe(0.2);      // 12 dots of 0.2; 0.25 would also fit, the smaller wins
    expect(dotStep(0.45, 0.01, 8, 12)).toBe(0.05);    // 9 dots
    expect(dotStep(0.27, 0.01, 8, 12)).toBe(0.025);   // 11 dots of 0.025 mi
    expect(dotStep(640, 1, 8, 12)).toBe(50);          // feet: 13 dots of 50 (100 would leave 6)
    expect(dotStep(7, 1, 8, 12)).toBe(1);             // never under a foot
    expect(dotStep(0, 0.01, 8, 12)).toBe(0.01);
    const round = (step: number) => {
      const mantissa = Number((step / Math.pow(10, Math.floor(Math.log10(step) + 1e-9))).toPrecision(6));
      return [1, 2, 2.5, 5].includes(mantissa);
    };
    expect(round(0.08)).toBe(false);                  // the check itself: 0.08 mi is not a round dot
    expect(round(0.025)).toBe(true);
    for (let largest = 0.19; largest < 6000; largest *= 1.07) {
      const step = dotStep(largest, 0.001, 8, 12);
      expect(round(step), `${largest}: one dot is ${step}`).toBe(true);
      const dots = Math.round(largest / step);
      expect(dots, String(largest)).toBeGreaterThanOrEqual(7);
      expect(dots, String(largest)).toBeLessThanOrEqual(13);
    }
    expect(dotCount(null, 0.1)).toBe(0);
    expect(dotCount(0, 0.1)).toBe(0);
    expect(dotCount(0.02, 0.1)).toBe(1);  // any distance shows at least one dot
    expect(dotCount(0.56, 0.1)).toBe(6);
  });

  test("one unit down a list: feet whole, miles with two decimals, and the difference in the same unit", () => {
    const ft = 304.8;
    expect(distanceListText(364 * ft, "ft")).toBe("364 ft");
    expect(distanceListText(364.6 * ft, "ft")).toBe("365 ft");
    expect(distanceListText(364 * ft, "mi")).toBe("0.07 mi");       // a short day in a list of miles stays in miles
    expect(distanceListText(1953.6 * ft, "mi")).toBe("0.37 mi");
    expect(distanceListText(12.4 * 5280 * ft, "mi")).toBe("12.40 mi"); // two decimals, also from 10 miles up
    expect(distanceListText(1234 * ft, "ft")).toBe("1,234 ft");
    // 0.37 mi against 364 ft: the list is in miles, so the difference is too (it used to say "0.30 mi more" beside "364 ft").
    expect(distanceDifferenceIn(1953.6 * ft, 364 * ft, "mi")).toEqual({ text: "0.30 mi more", same: false });
    expect(distanceDifferenceIn(364 * ft, 1953.6 * ft, "mi")).toEqual({ text: "0.30 mi less", same: false });
    expect(distanceDifferenceIn(500 * ft, 620 * ft, "ft")).toEqual({ text: "120 ft less", same: false });
    expect(distanceDifferenceIn(5280 * ft, 5300 * ft, "mi")).toEqual({ text: "The same", same: true }); // under 0.005 mi
    expect(distanceDifferenceIn(500 * ft, 500.3 * ft, "ft")).toEqual({ text: "The same", same: true });
  });

  test("how many past goals: a count, not a result", () => {
    expect(goalCountText(5)).toBe("5 goals");
    expect(goalCountText(1)).toBe("1 goal");
    expect(goalCountText(5)).not.toMatch(/kept|met/);
  });

  test("a line's label goes at the line's end, clear of the data, of other labels and of the axis; nowhere free means no label", () => {
    const plot = { left: 46, right: 306, top: 0, bottom: 170 };
    const none = { segments: [], circles: [], boxes: [] };
    const text = "Goal 108 lb or under";
    // Nothing in the way: at the end of the line, just above it, inside the plot.
    const free = placeLineLabel(text, { x1: 46, x2: 306, y: 80 }, plot, none)!;
    expect(free.x + free.w).toBe(306);
    expect(free.y + free.h).toBeLessThan(80);
    expect(80 - (free.y + free.h)).toBeLessThanOrEqual(4);
    // Data runs just above the line at its end: the label goes below it.
    const below = placeLineLabel(text, { x1: 46, x2: 306, y: 80 }, plot, { ...none, segments: [[200, 70, 306, 72]] })!;
    expect(below.y).toBeGreaterThan(80);
    expect(below.x + below.w).toBe(306);
    // A point sits on the line at its end, in the way above and below: the label moves back along the line.
    const moved = placeLineLabel(text, { x1: 46, x2: 306, y: 80 }, plot, { ...none, circles: [[290, 80, 20]] })!;
    expect(moved.x + moved.w).toBeLessThan(270);
    expect(moved.x).toBeGreaterThanOrEqual(46);
    // A label already placed is not written over.
    const second = placeLineLabel("Baseline 122.5 lb", { x1: 46, x2: 306, y: 84 }, plot, { ...none, boxes: [free], segments: [[46, 80, 306, 80]] })!;
    const overlap = second.x < free.x + free.w && free.x < second.x + second.w && second.y < free.y + free.h && free.y < second.y + second.h;
    expect(overlap).toBe(false);
    expect(second.y).toBeGreaterThan(84);
    // A line just over the axis: the label is not put below it, into the axis.
    const low = placeLineLabel(text, { x1: 46, x2: 306, y: 165 }, plot, none)!;
    expect(low.y + low.h).toBeLessThan(165);
    // Data everywhere along the line: no label, rather than one drawn over the data.
    const crowded = { ...none, segments: Array.from({ length: 27 }, (_, i) => [46 + i * 10, 40, 56 + i * 10, 120] as [number, number, number, number]) };
    expect(placeLineLabel(text, { x1: 46, x2: 306, y: 80 }, plot, crowded)).toBeNull();
    // A goal line shorter than its label, near the left edge: the label stays inside the plot.
    const short = placeLineLabel(text, { x1: 46, x2: 126, y: 80 }, plot, none)!;
    expect(short.x).toBeGreaterThanOrEqual(46);
    // A line under half as long as its label (a week's goal on a year by month) is not labeled.
    expect(placeLineLabel(text, { x1: 200, x2: 206, y: 80 }, plot, none)).toBeNull();
    // No room at all for the text: no label.
    expect(placeLineLabel(text, { x1: 0, x2: 60, y: 80 }, { left: 0, right: 60, top: 0, bottom: 170 }, none)).toBeNull();
  });

  test("differences are plain: more, less or the same, in the unit their own size picks", () => {
    const ft = 304.8;
    expect(distanceDifference(3000 * ft, 2340 * ft)).toEqual({ text: "660 ft more", same: false });
    expect(distanceDifference(1000 * ft, 5280 * ft)).toEqual({ text: "0.81 mi less", same: false });
    expect(distanceDifference(1000 * ft, 1000.2 * ft)).toEqual({ text: "The same", same: true });
    expect(speedDifference(700, 650)).toEqual({ text: "0.1 mph more", same: false });
    expect(speedDifference(700, 701)).toEqual({ text: "The same", same: true });
    const week = { start: "2026-12-21", end: "2026-12-27" };
    expect(previousPhrase("week", week, true, "2026-12-23")).toBe("the same days last week");
    expect(previousPhrase("week", week, false, "2026-12-27")).toBe("last week");
    expect(previousPhrase("week", { start: "2026-12-07", end: "2026-12-13" }, false, "2026-12-23")).toBe("the week before");
    expect(previousPhrase("year", { start: "2026-01-01", end: "2026-12-31" }, true, "2026-12-23")).toBe("the same dates last year");
  });
});
