// Acceptance check: "Every view shows the simulator's known trend correctly."
// For each view, the numbers on screen equal the simulator manifest's numbers for that period.
// The manifest was computed by the generator from its own samples, never read from the database.

import { expect, test, type Page } from "@playwright/test";
import {
  addDays, clearUserData, distance, duration, expected, expectNumber, expectPeriodNumbers, fullWeeks, inList, lb, listUnit, manifest, mondayOf,
  openWeight, showAs, signIn, today, walkerId, withDb,
} from "../support";

test.beforeAll(() => withDb((d) => clearUserData(d)));
test.beforeEach(async ({ page }) => { await signIn(page); });

const monthStart = (d: string) => d.slice(0, 8) + "01";
const monthEnd = (d: string) => addDays(monthStart(addDays(monthStart(d), 32)), -1);

/** Rows of the Table alternative: label and average text. */
async function tableRows(page: Page) {
  await showAs(page, "Table");
  const rows = await page.getByTestId("data-table").locator("tbody tr").evaluateAll((trs) =>
    trs.map((tr) => ({ label: tr.querySelector("th")?.textContent ?? "", avg: tr.querySelector("td[data-col=avg]")?.textContent ?? "" })));
  await showAs(page, "Chart");
  return rows;
}

async function expectPrevious(page: Page, start: string, end: string, label: RegExp) {
  const prev = expected(start, end);
  if (prev.avg === null) {
    await expect(page.getByTestId("previous-line")).toHaveCount(0);
    return;
  }
  await expect(page.getByTestId("previous-line")).toContainText(label);
  await expectNumber(page, "previous-avg", prev.avg, `${lb(prev.avg)}\u00a0lb`);
}

test("Latest: weight, speed and distance of the most recent walk, and the last upload time", async ({ page }) => {
  const lastDay = [...manifest().days].reverse().find((d) => d.walks.length > 0)!;
  const walk = lastDay.walks[lastDay.walks.length - 1];
  await openWeight(page, "latest");
  const avg = walk.weight_sum_lb / walk.walking_seconds;
  await expectNumber(page, "avg-weight", avg, lb(avg));
  const mph = (walk.distance_mm / walk.walking_seconds) * 3600 / 1_609_344;
  await expectNumber(page, "stat-speed", mph, mph.toFixed(1));
  await expectNumber(page, "stat-distance", walk.distance_mm, distance(walk.distance_mm).split(" ")[0]);
  await expectNumber(page, "stat-peak", walk.peak_weight_lb, lb(walk.peak_weight_lb), 1e-5);
  expect(Number(await page.getByTestId("stat-walking").getAttribute("data-value"))).toBe(walk.walking_seconds);

  const seen = await withDb(async (d) => (await d.query("select last_seen_at from public.walkers where id = $1", [walkerId()])).rows[0].last_seen_at as Date);
  expect(Date.parse((await page.getByTestId("last-upload").getAttribute("data-value")) as string)).toBe(seen.getTime());
  await expect(page.getByTestId("last-upload")).toHaveText(/^(Today|Yesterday|[A-Z][a-z]{2} \d+,) ?\d{1,2}:\d{2} (am|pm)$/);

  // One point for every second: the line is there, and the minute table covers the whole walk.
  await expect(page.getByTestId("chart-series").first()).toBeVisible();
  await showAs(page, "Table");
  const minutes = Math.floor((Date.parse(walk.ended_at) - Date.parse(walk.started_at)) / 60_000) + 1;
  await expect(page.getByTestId("data-table").locator("tbody tr")).toHaveCount(minutes);
  await showAs(page, "Chart");
});

test("Day: average and peak weight, average speed, distance and active time, by hour", async ({ page }) => {
  const days = manifest().days.filter((d) => d.kind === "normal" && d.date < today()).slice(-3);
  for (const day of [days[0], days[2]]) {
    await openWeight(page, `day/${day.date}`);
    await expectPeriodNumbers(page, expected(day.date, day.date));
    // Tapping a day lists its walks: start time, length, distance, average weight.
    const rows = page.getByTestId("walks-table").locator("tbody tr");
    await expect(rows).toHaveCount(day.walks.length);
    const first = day.walks[0];
    await expect(rows.first()).toContainText(`${lb(first.weight_sum_lb / first.walking_seconds)} lb`);
    await expect(rows.first()).toContainText(duration(first.walking_seconds));
    // One unit for the whole walks table, picked from its longest walk.
    await expect(rows.first()).toContainText(inList(first.distance_mm, listUnit(day.walks.map((w) => w.distance_mm))));
    await expect(rows.first().locator("th")).toHaveText(/^\d{1,2}:\d{2} (am|pm)$/);
    const hours = await tableRows(page);
    expect(hours).toHaveLength(24);
    expect(hours.filter((h) => h.avg !== "No walking").length).toBeGreaterThan(0);
  }
});

test("Week: the same numbers, each day, and the previous week's average in pounds alongside", async ({ page }) => {
  const [monday] = fullWeeks(1);
  await openWeight(page, `week/${addDays(monday, 3)}`);
  await expect(page.getByTestId("period")).toHaveAttribute("data-start", monday);
  const e = expected(monday, addDays(monday, 6));
  await expectPeriodNumbers(page, e);
  await expectPrevious(page, addDays(monday, -7), addDays(monday, -1), /Week before|Last week/);
  const rows = await tableRows(page);
  expect(rows.map((r) => r.avg)).toEqual(e.days.map((d) => `${lb((d.weight_sum_left_lb + d.weight_sum_right_lb) / d.walking_seconds)} lb`));
});

test("Week in progress, Month and Month in progress", async ({ page }) => {
  const t = today();
  // This week so far against the same days last week.
  const monday = mondayOf(t);
  await openWeight(page, "week");
  await expect(page.getByTestId("period")).toHaveAttribute("data-start", monday);
  const thisWeek = expected(monday, t);
  if (thisWeek.avg === null) await expect(page.getByTestId("empty-period")).toBeVisible();
  else {
    await expectPeriodNumbers(page, thisWeek);
    const partial = t < addDays(monday, 6);
    await expectPrevious(page, addDays(monday, -7), partial ? addDays(t, -7) : addDays(monday, -1), partial ? /Same days last week/ : /Last week/);
  }

  // Last month, whole, against the month before it.
  const lastMonthEnd = addDays(monthStart(t), -1);
  const lastMonth = { start: monthStart(lastMonthEnd), end: lastMonthEnd };
  await openWeight(page, `month/${lastMonth.start}`);
  const e = expected(lastMonth.start, lastMonth.end);
  await expectPeriodNumbers(page, e);
  const before = addDays(lastMonth.start, -1);
  await expectPrevious(page, monthStart(before), before, /Month before|Last month/);
  const rows = await tableRows(page);
  expect(rows).toHaveLength(e.days.length);
  e.days.forEach((d, i) => {
    expect(rows[i].avg, d.date).toBe(d.walking_seconds ? `${lb((d.weight_sum_left_lb + d.weight_sum_right_lb) / d.walking_seconds)} lb` : "No walking");
  });

  // This month so far against the same days of last month.
  await openWeight(page, "month");
  await expectPeriodNumbers(page, expected(monthStart(t), t));
  if (t < monthEnd(t)) {
    const sameDay = lastMonth.start.slice(0, 8) + String(Math.min(Number(t.slice(8)), Number(lastMonth.end.slice(8)))).padStart(2, "0");
    await expectPrevious(page, lastMonth.start, sameDay, /Same days last month/);
  }
});

test("Year: by month, falling along the simulator's line from 124 lb to 106 lb", async ({ page }) => {
  const m = manifest();
  const t = today();
  const year = t.slice(0, 4);
  await openWeight(page, "year");
  await expectPeriodNumbers(page, expected(`${year}-01-01`, t));
  // The previous year's average only when there is data for the same dates.
  const lastYear = String(Number(year) - 1);
  await expectPrevious(page, `${lastYear}-01-01`, `${lastYear}${t.slice(4)}`, /Same dates last year|Last year/);

  const rows = await tableRows(page);
  expect(rows).toHaveLength(12);
  const shown: number[] = [];
  for (let month = 1; month <= 12; month++) {
    const first = `${year}-${String(month).padStart(2, "0")}-01`;
    const e = expected(first, monthEnd(first));
    expect(rows[month - 1].avg, first).toBe(e.avg === null ? "No walking" : `${lb(e.avg)} lb`);
    if (e.avg === null) continue;
    shown.push(e.avg);
    // The known trend: each month sits on the generator's line (the mean of its days' targets) within the day noise.
    const withWalking = e.days.filter((d) => d.walking_seconds > 0);
    const line = withWalking.reduce((a, d) => a + d.target_lb, 0) / withWalking.length;
    expect(Math.abs(e.avg - line), `${first}: shown ${e.avg.toFixed(2)}, line ${line.toFixed(2)}`).toBeLessThan(1.5);
  }
  expect(m.trend.start_lb).toBeGreaterThan(m.trend.end_lb);
  expect(shown[0] - shown[shown.length - 1]).toBeGreaterThan(10); // about 124 lb down to about 106 lb
  for (let i = 1; i < shown.length; i++) expect(shown[i], `month ${i + 1} is not above month ${i}`).toBeLessThan(shown[i - 1] + 0.5);

  // The year the data starts in: a few days at the end of December.
  const firstYear = m.start_date.slice(0, 4);
  if (firstYear !== year) {
    await openWeight(page, `year/${m.start_date}`);
    await expectPeriodNumbers(page, expected(`${firstYear}-01-01`, `${firstYear}-12-31`));
  }
});

test("Custom range: the default last 30 days", async ({ page }) => {
  const t = today();
  await openWeight(page, "custom");
  await expect(page.getByTestId("range-start")).toHaveValue(addDays(t, -29));
  await expect(page.getByTestId("range-end")).toHaveValue(t);
  await expectPeriodNumbers(page, expected(addDays(t, -29), t));
});

test("the chart draws the trend: a teal line, a dark latest dot, and the previous period in grey", async ({ page }) => {
  await openWeight(page, "year");
  await expect(page.getByTestId("chart-series").first()).toBeVisible();
  await expect(page.getByTestId("chart-now")).toHaveCount(1);
  // The line falls from left to right: the first point is higher on screen (smaller y) than the last.
  const ys = await page.getByTestId("chart-card").locator("circle.chart-dot, circle.chart-now").evaluateAll((cs) =>
    cs.map((c) => ({ x: Number(c.getAttribute("cx")), y: Number(c.getAttribute("cy")) })).sort((a, b) => a.x - b.x));
  expect(ys.length).toBeGreaterThanOrEqual(11);
  expect(ys[ys.length - 1].y).toBeGreaterThan(ys[0].y + 40);
  const [monday] = fullWeeks(1);
  await openWeight(page, `week/${monday}`);
  await expect(page.locator("path.chart-compare").first()).toBeVisible();
});
