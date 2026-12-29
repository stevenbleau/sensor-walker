// Milestone 3 addition (Steven): the metric switch on every chart. Weight, Speed, Distance.
// Acceptance checks covered here:
//   1. Speed and distance charts show the simulator's known numbers: for each view, the plotted
//      values and the sentence under the chart equal the manifest's sums for that period.
//   2. A missing day is a gap on all three metrics; a quiet day shows its real small values.
//   3. The goal and baseline lines appear only on Weight.
// Also: the switch is keyboard reachable, has a text alternative, and the choice stays in the URL.
// Expected numbers are worked out here from the manifest, never with the app's own code.

import { expect, test, type Page } from "@playwright/test";
import {
  addDays, clearUserData, expected, fullWeeks, insertGoal, manifest, mondayOf, open, showAs, signIn, today, walkerId, withDb,
  type Expected, type ManifestDay,
} from "../support";

test.beforeAll(() => withDb((d) => clearUserData(d)));
test.afterAll(() => withDb((d) => clearUserData(d)));
test.beforeEach(async ({ page }) => { await signIn(page); });

const MM_PER_MILE = 1_609_344;
const MM_PER_FOOT = 304.8;
const monthStart = (d: string) => d.slice(0, 8) + "01";
const monthEnd = (d: string) => addDays(monthStart(addDays(monthStart(d), 32)), -1);
const withM = (route: string, metric: string) => (metric === "weight" ? route : `${route}${route.includes("?") ? "&" : "?"}m=${metric}`);

/** distance / walking seconds, in mph. Sums first. */
const mph = (mm: number, seconds: number) => (mm / seconds) * 3600 / MM_PER_MILE;
const hasData = (e: Expected) => e.days.some((d) => d.samples > 0);
const near = (a: number, b: number, what: string) => expect(Math.abs(a - b), `${what}: app ${a}, manifest ${b}`).toBeLessThanOrEqual(1e-6 * Math.max(1, Math.abs(b)));

/** The one unit of a distance chart or sentence: feet when its largest value is under 1,000 ft, miles otherwise. */
const unitFor = (largestMm: number) => (largestMm / MM_PER_FOOT < 1000 ? "ft" : "mi");
const inUnit = (mm: number, unit: string) => (unit === "ft" ? mm / MM_PER_FOOT : mm / MM_PER_MILE);
function distanceIn(mm: number, unit: string): string {
  const v = inUnit(mm, unit);
  return unit === "ft" ? `${Math.round(v).toLocaleString("en-US")} ft` : `${v.toFixed(v < 10 ? 2 : 1)} mi`;
}

interface Plotted { value: number | null; compare: number | null; seconds: number }
async function plotted(page: Page): Promise<{ unit: string; variant: string; points: Plotted[] }> {
  const svg = page.getByTestId("chart");
  const points = await page.locator("rect.chart-hit").evaluateAll((els) => els.map((el) => {
    const n = (name: string) => { const v = el.getAttribute(name); return v === null || v === "" ? null : Number(v); };
    return { value: n("data-value"), compare: n("data-compare"), seconds: n("data-seconds") ?? 0 };
  }));
  return { unit: (await svg.getAttribute("data-unit")) as string, variant: (await svg.getAttribute("data-variant")) as string, points };
}

/** The sentence under the chart: this period's figure and, when given, the previous period's. */
async function expectSentence(page: Page, metric: "speed" | "distance", now: Expected, before: Expected | null) {
  const line = page.getByTestId("metric-line");
  const current = line.getByTestId("metric-current");
  const previous = line.getByTestId("metric-previous");
  const beforeShown = before !== null && (metric === "speed" ? before.walkingSeconds > 0 : hasData(before));
  if (metric === "speed") {
    const v = mph(now.distanceMm, now.walkingSeconds);
    await expect(current).toHaveText(`${v.toFixed(1)}\u00a0mph`);
    near(Number(await current.getAttribute("data-value")), v, "speed now");
    await expect(line).toContainText("average speed");
    if (beforeShown) {
      const p = mph(before!.distanceMm, before!.walkingSeconds);
      await expect(previous).toHaveText(`${p.toFixed(1)}\u00a0mph`);
      near(Number(await previous.getAttribute("data-value")), p, "speed before");
    }
  } else {
    const unit = unitFor(Math.max(now.distanceMm, before ? before.distanceMm : 0));
    await expect(current).toHaveText(distanceIn(now.distanceMm, unit).replace(" ", "\u00a0"));
    near(Number(await current.getAttribute("data-value")), now.distanceMm, "distance now");
    await expect(line).toContainText("in total");
    if (beforeShown) {
      await expect(previous).toHaveText(distanceIn(before!.distanceMm, unit).replace(" ", "\u00a0"));
      near(Number(await previous.getAttribute("data-value")), before!.distanceMm, "distance before");
    }
  }
  if (!beforeShown) await expect(previous).toHaveCount(0);
  await expect(line).not.toContainText(/better|worse|more|less|ahead|behind/i);
}

/** Buckets of manifest days: one per day, or one per calendar month cut to the range. */
function buckets(start: string, end: string, by: "day" | "month"): Expected[] {
  const out: Expected[] = [];
  if (by === "day") { for (let d = start; d <= end; d = addDays(d, 1)) out.push(expected(d, d)); return out; }
  for (let first = monthStart(start); first <= end; first = addDays(monthEnd(first), 1)) {
    out.push(expected(first < start ? start : first, monthEnd(first) > end ? end : monthEnd(first)));
  }
  return out;
}

/** Every plotted value of the speed and the distance chart of a view, and both sentences, against the manifest. */
async function expectView(page: Page, route: string, o: {
  range: [string, string]; by: "day" | "month"; summary?: [string, string];
  /** The grey series, bucket by bucket, and the like-with-like range its figure covers. */
  previousSeries?: [string, string]; previous?: [string, string];
}) {
  const now = buckets(o.range[0], o.range[1], o.by);
  const then = o.previousSeries ? buckets(o.previousSeries[0], o.previousSeries[1], o.by) : null;
  const summary = expected(...(o.summary ?? o.range));
  const previous = o.previous ? expected(...o.previous) : null;

  // Speed: a line, in mph, distance / walking seconds of each bucket; no walking, no point.
  await open(page, withM(route, "speed"));
  await expect(page.getByTestId("metric-switch").locator("[aria-current=page]")).toHaveText("Speed");
  let chart = await plotted(page);
  expect(chart.variant).toBe("line");
  expect(chart.unit).toBe("mph");
  expect(chart.points).toHaveLength(now.length);
  now.forEach((e, i) => {
    if (e.walkingSeconds === 0) expect(chart.points[i].value, `speed, bucket ${i}`).toBeNull();
    else near(chart.points[i].value as number, mph(e.distanceMm, e.walkingSeconds), `speed, bucket ${i}`);
  });
  const anyThen = then?.some((e) => e.walkingSeconds > 0);
  then?.forEach((e, i) => {
    if (i >= chart.points.length) return;
    if (!anyThen || e.walkingSeconds === 0) expect(chart.points[i].compare, `speed before, bucket ${i}`).toBeNull();
    else near(chart.points[i].compare as number, mph(e.distanceMm, e.walkingSeconds), `speed before, bucket ${i}`);
  });
  await expectSentence(page, "speed", summary, previous);

  // Distance: bars, one unit for the whole chart, the total of each bucket; no data, no bar.
  await open(page, withM(route, "distance"));
  chart = await plotted(page);
  expect(chart.variant).toBe("bars");
  const unit = unitFor(Math.max(...now.map((e) => e.distanceMm), ...(then ?? []).map((e) => e.distanceMm)));
  expect(chart.unit).toBe(unit);
  now.forEach((e, i) => {
    if (!hasData(e)) expect(chart.points[i].value, `distance, bucket ${i}`).toBeNull();
    else near(chart.points[i].value as number, inUnit(e.distanceMm, unit), `distance, bucket ${i}`);
  });
  const anyThenData = then?.some(hasData);
  then?.forEach((e, i) => {
    if (i >= chart.points.length) return;
    if (!anyThenData || !hasData(e)) expect(chart.points[i].compare, `distance before, bucket ${i}`).toBeNull();
    else near(chart.points[i].compare as number, inUnit(e.distanceMm, unit), `distance before, bucket ${i}`);
  });
  await expect(page.getByTestId("chart-bar")).toHaveCount(now.filter(hasData).length);
  await expectSentence(page, "distance", summary, previous);
  // The headline card stays the weight.
  await expect(page.getByTestId("hero").getByTestId("avg-weight")).toHaveText((summary.avg as number).toFixed(1));
}

test("Week: speed and distance of each day, the week before alongside, and both sentences", async ({ page }) => {
  const [monday] = fullWeeks(1);
  const sunday = addDays(monday, 6);
  await expectView(page, `week/${monday}`, {
    range: [monday, sunday], by: "day",
    previousSeries: [addDays(monday, -7), addDays(monday, -1)], previous: [addDays(monday, -7), addDays(monday, -1)],
  });
});

test("Week and month in progress: like with like, the same days of the period before", async ({ page }) => {
  const t = today();
  const monday = mondayOf(t);
  if (expected(monday, t).walkingSeconds > 0) {
    await expectView(page, "week", {
      range: [monday, addDays(monday, 6)], by: "day", summary: [monday, t],
      previousSeries: [addDays(monday, -7), addDays(monday, -1)], previous: [addDays(monday, -7), addDays(t, -7)],
    });
  }
  const first = monthStart(t);
  const lastEnd = addDays(first, -1);
  const lastStart = monthStart(lastEnd);
  const sameDay = lastStart.slice(0, 8) + String(Math.min(Number(t.slice(8)), Number(lastEnd.slice(8)))).padStart(2, "0");
  await expectView(page, "month", {
    range: [first, monthEnd(t)], by: "day", summary: [first, t],
    previousSeries: [lastStart, lastEnd], previous: [lastStart, t < monthEnd(t) ? sameDay : lastEnd],
  });
});

test("Month: speed and distance of each day against the month before", async ({ page }) => {
  const end = addDays(monthStart(today()), -1);
  const start = monthStart(end);
  const beforeEnd = addDays(start, -1);
  await expectView(page, `month/${start}`, {
    range: [start, end], by: "day", previousSeries: [monthStart(beforeEnd), beforeEnd], previous: [monthStart(beforeEnd), beforeEnd],
  });
});

test("Year: speed and distance of each month, and the same dates last year", async ({ page }) => {
  const t = today();
  const year = t.slice(0, 4);
  const last = String(Number(year) - 1);
  await expectView(page, "year", {
    range: [`${year}-01-01`, `${year}-12-31`], by: "month", summary: [`${year}-01-01`, t],
    previousSeries: [`${last}-01-01`, `${last}-12-31`], previous: [`${last}-01-01`, t < `${year}-12-31` ? `${last}${t.slice(4)}` : `${last}-12-31`],
  });
});

test("Custom range by day and by month, and two ranges side by side", async ({ page }) => {
  const t = today();
  await expectView(page, "custom", { range: [addDays(t, -29), t], by: "day" });
  await expectView(page, `custom/${addDays(t, -199)}/${t}`, { range: [addDays(t, -199), t], by: "month" });
  const a: [string, string] = [addDays(t, -27), t];
  const b: [string, string] = [addDays(t, -55), addDays(t, -28)];
  await expectView(page, `custom/${a[0]}/${a[1]}?b=${b[0]}_${b[1]}`, { range: a, by: "day", previousSeries: b, previous: b });
});

test("Day: the hours add up to the manifest's day, for speed and for distance", async ({ page }) => {
  const day = manifest().days.filter((d) => d.kind === "normal" && d.date < today()).at(-1) as ManifestDay;
  const e = expected(day.date, day.date);

  await open(page, `day/${day.date}?m=distance`);
  let chart = await plotted(page);
  expect(chart.variant).toBe("bars");
  const perHour = chart.points.map((p) => p.value ?? 0);
  near(perHour.reduce((a, v) => a + v, 0), inUnit(e.distanceMm, chart.unit), "sum of the hours' distance");
  expect(chart.unit).toBe(unitFor(Math.max(...perHour.map((v) => (chart.unit === "ft" ? v * MM_PER_FOOT : v * MM_PER_MILE)))));
  // Hours with nothing recorded are gaps: no bar, not a zero bar.
  const used = chart.points.filter((p) => p.value !== null).length;
  expect(used).toBeLessThan(chart.points.length);
  await expect(page.getByTestId("chart-bar")).toHaveCount(used);
  await expectSentence(page, "distance", e, null);

  await open(page, `day/${day.date}?m=speed`);
  chart = await plotted(page);
  expect(chart.unit).toBe("mph");
  // Each hour is its own distance / its own walking seconds, so speed x walking seconds over the
  // hours gives back the day's distance, and the walking seconds give back the day's.
  expect(chart.points.reduce((a, p) => a + p.seconds, 0)).toBe(e.walkingSeconds);
  near(chart.points.reduce((a, p) => a + (p.value ?? 0) * p.seconds, 0), mph(e.distanceMm, 1), "sum of speed x walking seconds");
  for (const p of chart.points) expect(p.value === null, "no walking, no point").toBe(p.seconds === 0);
  await expectSentence(page, "speed", e, null);
});

test("Latest: the most recent walk's speed and distance", async ({ page }) => {
  const lastDay = [...manifest().days].reverse().find((d) => d.walks.length > 0)!;
  const walk = lastDay.walks[lastDay.walks.length - 1];
  const e = { distanceMm: walk.distance_mm, walkingSeconds: walk.walking_seconds, days: [{ samples: 1 }] } as unknown as Expected;

  // Distance: one bar for each minute of the walk, adding up to the walk.
  await open(page, "latest?m=distance");
  const svg = page.getByTestId("chart");
  await expect(svg).toHaveAttribute("data-variant", "bars");
  const unit = (await svg.getAttribute("data-unit")) as string;
  const bars = await page.getByTestId("chart-bar").evaluateAll((els) => els.map((el) => Number(el.getAttribute("data-value"))));
  const minutes = Math.floor((Date.parse(walk.ended_at) - Date.parse(walk.started_at)) / 60_000) + 1;
  expect(bars).toHaveLength(minutes);
  near(bars.reduce((a, v) => a + v, 0), inUnit(walk.distance_mm, unit), "sum of the minutes' distance");
  await expectSentence(page, "distance", e, null);
  await showAs(page, "Table");
  const cells = await page.getByTestId("data-table").locator("td[data-col=distance] [data-value]").evaluateAll((els) => els.map((el) => Number(el.getAttribute("data-value"))));
  near(cells.reduce((a, v) => a + v, 0), walk.distance_mm, "sum of the table's distance");
  await showAs(page, "Chart");

  // Speed: a line along the walk (a short rolling average; its arithmetic is in the unit tests).
  await open(page, "latest?m=speed");
  await expect(page.getByTestId("chart")).toHaveAttribute("data-unit", "mph");
  await expect(page.getByTestId("chart-series").first()).toBeVisible();
  await expect(page.getByTestId("chart-bar")).toHaveCount(0);
  await expectSentence(page, "speed", e, null);
  await expect(page.getByTestId("hero").getByTestId("avg-weight")).toHaveText((walk.weight_sum_lb / walk.walking_seconds).toFixed(1));
});

test("a missing day is a gap on all three metrics, and a quiet day shows its real small values", async ({ page }) => {
  const m = manifest();
  const missing = new Set(m.missing_days);
  // A month that holds both a missing day and a quiet day with some walking.
  const quiet = [...m.days].reverse().find((d) => d.kind === "quiet" && d.walking_seconds > 0 && d.date < monthStart(today())
    && m.days.some((x) => missing.has(x.date) && monthStart(x.date) === monthStart(d.date))) as ManifestDay;
  expect(quiet, "the manifest has a month with a quiet day and a missing day").toBeTruthy();
  const start = monthStart(quiet.date);
  const days = expected(start, monthEnd(start)).days;
  const gaps = days.map((d, i) => (d.samples === 0 ? i : -1)).filter((i) => i >= 0);
  const q = days.findIndex((d) => d.date === quiet.date);
  expect(gaps.length).toBeGreaterThan(0);
  expect(quiet.enough_data).toBe(false);

  for (const metric of ["weight", "speed", "distance"] as const) {
    await open(page, withM(`month/${start}`, metric));
    const chart = await plotted(page);
    expect(chart.points).toHaveLength(days.length);
    // Missing days: no value, no mark of any kind, and the axis is not pulled to zero for them.
    for (const i of gaps) expect(chart.points[i].value, `${metric}: ${days[i].date} is a gap`).toBeNull();
    const withValue = days.filter((d) => (metric === "distance" ? d.samples > 0 : d.walking_seconds > 0)).length;
    const marks = metric === "distance" ? page.getByTestId("chart-bar") : page.locator("[data-testid=chart-dot], [data-testid=chart-now]");
    await expect(marks).toHaveCount(withValue);
    if (metric !== "distance") expect(await page.getByTestId("chart-series").count(), `${metric}: the line is broken at the gap`).toBeGreaterThanOrEqual(2);
    await expect(page.getByTestId("chart-card")).toContainText(/Gaps are times with no (walking recorded|data from the walker)\. They are not zero\./);

    // The quiet day: its own small numbers, not a gap and not rounded away.
    const want = metric === "weight" ? (quiet.weight_sum_left_lb + quiet.weight_sum_right_lb) / quiet.walking_seconds
      : metric === "speed" ? mph(quiet.distance_mm, quiet.walking_seconds) : inUnit(quiet.distance_mm, chart.unit);
    near(chart.points[q].value as number, want, `${metric}: quiet day ${quiet.date}`);
    expect(chart.points[q].seconds).toBe(quiet.walking_seconds);

    // The table says the same in words.
    await showAs(page, "Table");
    const col = metric === "weight" ? "avg" : metric;
    const cells = await page.getByTestId("data-table").locator(`tbody td[data-col=${col}]`).allTextContents();
    for (const i of gaps) expect(cells[i], `${metric} table: ${days[i].date}`).toBe(metric === "distance" ? "No data" : "No walking");
    expect(cells[q]).toBe(metric === "weight" ? `${want.toFixed(1)} lb` : metric === "speed" ? `${want.toFixed(1)} mph` : distanceIn(quiet.distance_mm, chart.unit));
    await showAs(page, "Chart");
  }
  // The quiet day on its own: small real figures in both sentences.
  const e = expected(quiet.date, quiet.date);
  await open(page, `day/${quiet.date}?m=speed`);
  await expectSentence(page, "speed", e, null);
  await open(page, `day/${quiet.date}?m=distance`);
  await expectSentence(page, "distance", e, null);
});

test("the goal line and the baseline line appear only on Weight", async ({ page }) => {
  const [monday] = fullWeeks(1);
  await withDb(async (d) => {
    await clearUserData(d);
    await insertGoal(d, { start: monday, end: addDays(monday, 6), target: 110, direction: "at_or_under" });
    await d.query("insert into public.baselines (walker_id, name, start_date, end_date, is_active) values ($1, 'First month', $2, $3, true)",
      [walkerId(), manifest().start_date, addDays(manifest().start_date, 29)]);
  });
  try {
    await page.reload();
    for (const route of [`week/${monday}`, `month/${monday}`, `day/${monday}`]) {
      await open(page, route);
      await expect(page.getByTestId("chart-goal-line"), `${route}: goal line on weight`).toHaveCount(1);
      await expect(page.getByTestId("chart-baseline-line"), `${route}: baseline line on weight`).toHaveCount(1);
      await expect(page.getByTestId("chart-card").locator(".legend")).toContainText("Goal: 110 lb or under");
      await expect(page.getByTestId("chart-card").locator(".legend")).toContainText("Baseline");
      for (const metric of ["speed", "distance"]) {
        await open(page, withM(route, metric));
        await expect(page.getByTestId("chart")).toBeVisible();
        await expect(page.getByTestId("chart-goal-line"), `${route}: no goal line on ${metric}`).toHaveCount(0);
        await expect(page.getByTestId("chart-baseline-line"), `${route}: no baseline line on ${metric}`).toHaveCount(0);
        await expect(page.getByTestId("chart-card")).not.toContainText(/Goal|Baseline/);
        await showAs(page, "Table");
        await expect(page.getByTestId("chart-card")).not.toContainText(/Goal|Baseline/);
        await showAs(page, "Chart");
      }
    }
    // The goal itself is still listed beside the chart, whatever the chart shows.
    await expect(page.getByTestId("goals-card")).toBeVisible();
  } finally {
    await withDb((d) => clearUserData(d));
  }
});

test("the switch: keyboard, text alternative, the table follows it, and the choice stays in the URL", async ({ page }) => {
  const [monday] = fullWeeks(1);
  await open(page, `week/${monday}`);
  const sw = page.getByTestId("metric-switch");
  const current = sw.locator("[aria-current=page]");
  // Named, with three named choices; weight is the default and is not written into the URL.
  await expect(page.getByRole("navigation", { name: "Chart shows" })).toBeVisible();
  await expect(sw.getByRole("link")).toHaveText(["Weight", "Speed", "Distance"]);
  await expect(current).toHaveText("Weight");
  expect(page.url()).not.toContain("m=");

  // Keyboard: Tab reaches it (with a visible ring), Enter chooses.
  await sw.getByRole("link", { name: "Weight" }).focus();
  await page.keyboard.press("Tab");
  const speed = sw.getByRole("link", { name: "Speed" });
  await expect(speed).toBeFocused();
  expect(await speed.evaluate((el) => { const s = getComputedStyle(el); return s.outlineStyle !== "none" && parseFloat(s.outlineWidth) >= 2; })).toBe(true);
  await page.keyboard.press("Enter");
  await expect(current).toHaveText("Speed");
  expect(page.url()).toContain(`#/week/${monday}?m=speed`);
  await expect(page.getByTestId("chart")).toHaveAttribute("aria-label", /Line chart of average speed in miles per hour by day.*Table button/);
  await expect(page.getByTestId("chart-card").locator(".kicker")).toHaveText("Speed by day");

  // A reload keeps it.
  await page.reload();
  await expect(current).toHaveText("Speed");
  await expect(page.getByTestId("chart")).toHaveAttribute("data-unit", "mph");

  // So do the date arrows, the date field's "this week" button and the view switch.
  await page.getByRole("button", { name: "Previous week" }).click();
  await expect(page.getByTestId("period")).toHaveAttribute("data-start", addDays(monday, -7));
  await expect(current).toHaveText("Speed");
  await page.getByTestId("view-switch").getByRole("link", { name: "Month" }).click();
  await expect(page.getByTestId("period")).toHaveAttribute("data-kind", "month");
  await expect(current).toHaveText("Speed");
  await page.getByTestId("view-switch").getByRole("link", { name: "Custom" }).click();
  await expect(page.getByTestId("period")).toHaveAttribute("data-kind", "custom");
  await page.getByTestId("compare-add").click();
  await expect(page.getByTestId("side-by-side")).toBeVisible();
  await expect(current).toHaveText("Speed");
  expect(page.url()).toMatch(/\?b=[\d-]+_[\d-]+&m=speed$/);
  await sw.getByRole("link", { name: "Distance" }).click();
  await expect(current).toHaveText("Distance");
  expect(page.url()).toMatch(/\?b=[\d-]+_[\d-]+&m=distance$/);
  await expect(page.getByTestId("chart")).toHaveAttribute("aria-label", /Bar chart of distance in (feet|miles) by day/);

  // The back button undoes the choice, one step at a time.
  await page.goBack();
  await expect(current).toHaveText("Speed");
  await expect(page.getByTestId("side-by-side")).toBeVisible();

  // The Table alternative follows the choice: its first number column is the chosen metric.
  await open(page, `week/${monday}?m=distance`);
  await showAs(page, "Table");
  const headers = () => page.getByTestId("data-table").locator("thead th").evaluateAll((ths) => ths.filter((th) => getComputedStyle(th).display !== "none").map((th) => th.textContent));
  expect((await headers()).slice(0, 4)).toEqual(["Day", "Distance", "Before", "Walking"]);
  await expect(page.getByTestId("data-table").locator("caption")).toHaveText(/^Distance by day/);
  await sw.getByRole("link", { name: "Speed" }).click();
  await expect.poll(async () => (await headers()).slice(0, 4)).toEqual(["Day", "Speed", "Before", "Walking"]);
  // On a wide screen the other two are still there.
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect.poll(headers).toEqual(["Day", "Speed", "Before", "Walking", "Weight", "Peak", "Distance"]);
  await sw.getByRole("link", { name: "Weight" }).click();
  await expect.poll(headers).toEqual(["Day", "Average", "Before", "Walking", "Peak", "Speed", "Distance"]);
  await showAs(page, "Chart");

  // An unknown value in the URL falls back to weight.
  await open(page, `week/${monday}?m=steps`);
  await expect(current).toHaveText("Weight");
  await expect(page.getByTestId("chart")).toHaveAttribute("data-unit", "lb");
});
