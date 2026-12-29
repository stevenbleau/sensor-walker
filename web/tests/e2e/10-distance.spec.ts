// Milestone 3, second addition (Steven, 2026-12-28): distance is the headline by default, in the
// style of the Telo distance screens. Acceptance checks covered here:
//   1. With no metric in the URL, every view's headline is distance and equals the manifest's
//      total for that period; the previous-period figure equals the manifest's total for the same days.
//   2. The running total at each bucket equals the manifest's cumulative sum; a missing day adds
//      nothing and is marked as no data.
//   3. (Choosing Weight gives what it gave before: 01 to 07 run against the Weight view. Here:
//      the Weight view still leads with pounds, its note and its goal line.)
//   4. No "better", "worse", "ahead", "behind", "passed", "beat" or "lead" anywhere in the app's text.
//   5. At 390, 768, 1024 and 1440 with Distance as the headline: no horizontal scroll, the dot
//      matrix and the list fit their cards.
// Expected numbers are worked out here from the manifest, never with the app's own code.

import { expect, test, type Page } from "@playwright/test";
import {
  addDays, clearUserData, distance, emptyWeek, expected, expectNumber, fullWeeks, inList, insertGoal, JUDGING, lb, listUnit, manifest, mondayOf, open, showAs,
  signIn, today, walkerId, withDb, withM, type Expected,
} from "../support";

test.beforeAll(() => withDb((d) => clearUserData(d)));
test.afterAll(() => withDb((d) => clearUserData(d)));

const MM_PER_MILE = 1_609_344;
const MM_PER_FOOT = 304.8;
const monthStart = (d: string) => d.slice(0, 8) + "01";
const monthEnd = (d: string) => addDays(monthStart(addDays(monthStart(d), 32)), -1);
const hasData = (e: Expected) => e.days.some((d) => d.samples > 0);
const near = (a: number, b: number, what: string) => expect(Math.abs(a - b), `${what}: app ${a}, manifest ${b}`).toBeLessThanOrEqual(1e-6 * Math.max(1, Math.abs(b)));
/** A distance in a given unit, as the app writes it. */
function inUnit(mm: number, unit: string): string {
  const v = unit === "ft" ? mm / MM_PER_FOOT : mm / MM_PER_MILE;
  return unit === "ft" ? `${Math.round(v).toLocaleString("en-US")} ft` : `${v.toFixed(v < 10 ? 2 : 1)} mi`;
}

/** The headline card: distance now, the previous period over the same days in the same unit, the difference in neutral words. */
async function expectHeadline(page: Page, kicker: RegExp, now: Expected, before: Expected | null, beforeLabel?: RegExp) {
  expect(page.url(), "no metric in the URL").not.toContain("m=");
  await expect(page.getByTestId("period")).toHaveAttribute("data-metric", "distance");
  await expect(page.getByTestId("metric-switch").locator("[aria-current=page]")).toHaveText("Distance");
  const hero = page.getByTestId("hero");
  await expect(hero.locator(".kicker")).toHaveText(kicker);
  // One big number: the only extra-large figure on the page, and it is the distance.
  await expect(page.locator(".metric-xl .metric-value")).toHaveCount(1);
  const big = hero.locator(".metric-xl");
  const shown = distance(now.distanceMm);
  await expect(big).toHaveText(shown.replace(" ", ""));
  near(Number(await big.getByTestId("stat-distance").getAttribute("data-value")), now.distanceMm, "headline distance");

  if (before && hasData(before)) {
    const unit = shown.split(" ")[1];
    if (beforeLabel) await expect(hero.getByTestId("previous-line")).toHaveText(beforeLabel);
    await expect(hero.getByTestId("previous-distance")).toHaveText(inUnit(before.distanceMm, unit).replace(" ", "\u00a0"));
    near(Number(await hero.getByTestId("previous-distance").getAttribute("data-value")), before.distanceMm, "previous distance");
    const diff = now.distanceMm - before.distanceMm;
    const size = distance(Math.abs(diff));
    await expect(hero.getByTestId("difference")).toHaveText(size === "0 ft" ? /^The same as / : new RegExp(`^${size.replace(".", "\\.")} ${diff > 0 ? "more" : "less"} than `));
  } else {
    await expect(hero.getByTestId("previous-line")).toHaveCount(0);
    await expect(hero.getByTestId("difference")).toHaveCount(0);
  }
  await expect(hero).not.toContainText(JUDGING);
  // Nothing in the card is colored by direction: every text color is a grey.
  const colors = await hero.locator("*").evaluateAll((els) => [...new Set(els.map((el) => getComputedStyle(el).color))]);
  for (const c of colors) {
    const [r, g, b] = (c.match(/\d+/g) ?? []).map(Number);
    expect(Math.max(r, g, b) - Math.min(r, g, b), `text color ${c} is not neutral`).toBeLessThanOrEqual(2);
  }
  // Average weight, peak weight, speed and active time stay in view as tiles, with the note by the weight.
  const tiles = page.getByTestId("stats");
  await expect(tiles.locator(".stat-label")).toHaveText(["Average weight", "Peak weight", "Average speed", "Active time"]);
  await expectNumber(tiles as unknown as Page, "avg-weight", now.avg as number, lb(now.avg as number));
  await expectNumber(tiles as unknown as Page, "stat-peak", now.peak as number, lb(now.peak as number));
  await expectNumber(tiles as unknown as Page, "stat-speed", now.speedMph as number, (now.speedMph as number).toFixed(1));
  expect(Number(await tiles.getByTestId("stat-active").getAttribute("data-value"))).toBe(now.activeSeconds);
  await expect(page.getByTestId("weight-note")).toContainText("Measured at the back legs. Compare it with your own past numbers.");
}

test("with no metric in the URL, every view's headline is distance: the manifest's total, and the previous period's total for the same days", async ({ page }) => {
  await signIn(page);
  const t = today();

  // Day.
  const day = manifest().days.filter((d) => d.kind === "normal" && d.date < t).at(-1)!;
  await open(page, `day/${day.date}`);
  await expectHeadline(page, /^Distance /, expected(day.date, day.date), null);

  // A finished week against the whole week before.
  const [monday] = fullWeeks(1);
  await open(page, `week/${monday}`);
  await expectHeadline(page, /^Distance/, expected(monday, addDays(monday, 6)), expected(addDays(monday, -7), addDays(monday, -1)), /^(Week before|Last week)/);

  // This week so far against the same days last week.
  const thisMonday = mondayOf(t);
  const soFar = expected(thisMonday, t);
  await open(page, "week");
  if (soFar.walkingSeconds > 0) {
    const partial = t < addDays(thisMonday, 6);
    await expectHeadline(page, /^Distance this week$/, soFar, expected(addDays(thisMonday, -7), partial ? addDays(t, -7) : addDays(thisMonday, -1)), partial ? /^Same days last week/ : /^Last week/);
    if (partial) await expect(page.getByTestId("difference")).toHaveText(/(than|as) the same days last week\.$/);
  }

  // Last month against the month before; this month so far against the same days of last month.
  const lastEnd = addDays(monthStart(t), -1);
  const lastStart = monthStart(lastEnd);
  const beforeEnd = addDays(lastStart, -1);
  await open(page, `month/${lastStart}`);
  await expectHeadline(page, /^Distance last month$/, expected(lastStart, lastEnd), expected(monthStart(beforeEnd), beforeEnd), /^Month before/);
  await open(page, "month");
  const sameDay = lastStart.slice(0, 8) + String(Math.min(Number(t.slice(8)), Number(lastEnd.slice(8)))).padStart(2, "0");
  const monthPartial = t < monthEnd(t);
  await expectHeadline(page, /^Distance this month$/, expected(monthStart(t), t), expected(lastStart, monthPartial ? sameDay : lastEnd), monthPartial ? /^Same days last month/ : /^Last month/);

  // This year so far against the same dates last year.
  const year = t.slice(0, 4);
  const last = String(Number(year) - 1);
  await open(page, "year");
  await expectHeadline(page, /^Distance this year$/, expected(`${year}-01-01`, t), expected(`${last}-01-01`, t < `${year}-12-31` ? `${last}${t.slice(4)}` : `${last}-12-31`), /^(Same dates last year|Last year)/);

  // Custom range: the default last 30 days; and two ranges side by side.
  await open(page, "custom");
  await expectHeadline(page, /^Distance, /, expected(addDays(t, -29), t), null);
  const a: [string, string] = [addDays(t, -27), t];
  const b: [string, string] = [addDays(t, -55), addDays(t, -28)];
  await open(page, `custom/${a[0]}/${a[1]}?b=${b[0]}_${b[1]}`);
  const side = page.getByTestId("side-by-side");
  await expect(side.getByTestId("stat-distance").locator("xpath=..")).toHaveText(distance(expected(...a).distanceMm).replace(" ", ""));
  await expect(side.getByTestId("previous-distance").locator("xpath=..")).toHaveText(distance(expected(...b).distanceMm).replace(" ", ""));
  near(Number(await side.getByTestId("previous-distance").getAttribute("data-value")), expected(...b).distanceMm, "the other range");
  await expect(page.getByTestId("difference")).toHaveText(/ (more|less) in the first range\.$|^The same in both ranges\.$/);
});

test("Latest: the headline is the most recent walk's distance, with weight and speed beside it", async ({ page }) => {
  await signIn(page);
  const lastDay = [...manifest().days].reverse().find((d) => d.walks.length > 0)!;
  const walk = lastDay.walks[lastDay.walks.length - 1];
  await open(page, "latest");
  expect(page.url()).not.toContain("m=");
  const hero = page.getByTestId("hero");
  await expect(hero.locator(".kicker")).toHaveText("Distance, most recent walk");
  await expect(hero.locator(".metric-xl")).toHaveText(distance(walk.distance_mm).replace(" ", ""));
  near(Number(await hero.getByTestId("stat-distance").getAttribute("data-value")), walk.distance_mm, "the walk's distance");
  const tiles = page.getByTestId("stats");
  await expect(tiles.locator(".stat-label")).toHaveText(["Average weight", "Peak weight", "Average speed", "Walking time"]);
  const avg = walk.weight_sum_lb / walk.walking_seconds;
  await expectNumber(tiles as unknown as Page, "avg-weight", avg, lb(avg));
  const mph = (walk.distance_mm / walk.walking_seconds) * 3600 / MM_PER_MILE;
  await expectNumber(tiles as unknown as Page, "stat-speed", mph, mph.toFixed(1));
  await expect(page.getByTestId("weight-note")).toBeVisible();
});

test("the running total at each bucket is the manifest's cumulative sum; a missing day adds nothing and is marked as no data", async ({ page }) => {
  await signIn(page);
  // A week that starts with data and runs into the simulator's two-week gap: 7 buckets, so both the
  // dots and the running total; then the whole month around it: the running total alone.
  const gapMonday = emptyWeek();
  const edge = addDays(gapMonday, -7);
  for (const [route, start, end] of [[`week/${edge}`, edge, addDays(edge, 6)], [`month/${gapMonday}`, monthStart(gapMonday), monthEnd(gapMonday)]] as const) {
    const days = [];
    for (let d = start; d <= end; d = addDays(d, 1)) days.push({ date: d, e: expected(d, d) });
    const missing = days.filter((d) => !hasData(d.e));
    expect(missing.length, `${route} holds a missing day`).toBeGreaterThan(0);
    expect(days.length - missing.length, `${route} holds days with data`).toBeGreaterThan(0);

    await open(page, route);
    const chart = page.getByTestId("total-chart");
    const unit = (await chart.getAttribute("data-unit")) as string;
    const points = await chart.locator("rect.chart-hit").evaluateAll((els) => els.map((el) => ({
      key: el.getAttribute("data-key"), value: Number(el.getAttribute("data-value")), noData: el.getAttribute("data-nodata") === "true", label: el.getAttribute("aria-label") ?? "",
    })));
    expect(points.map((p) => p.key)).toEqual(days.map((d) => d.date));
    let sum = 0;
    days.forEach((d, i) => {
      const before = sum;
      if (hasData(d.e)) sum += d.e.distanceMm;
      near(points[i].value, unit === "ft" ? sum / MM_PER_FOOT : sum / MM_PER_MILE, `${d.date}: running total`);
      expect(points[i].noData, `${d.date}: marked as no data`).toBe(!hasData(d.e));
      if (!hasData(d.e)) {
        expect(sum, `${d.date}: a missing day adds nothing`).toBe(before);
        expect(points[i].label).toContain("no data, the total stays at");
        expect(points[i].label).not.toMatch(/: 0 (ft|mi)/);
      }
    });
    near(sum, expected(start, end).distanceMm, "the last running total is the period's distance");
    // Marked on the chart: one shaded band for each missing day, no dot on it, and a legend entry.
    await expect(chart.getByTestId("chart-nodata")).toHaveCount(missing.length);
    await expect(chart.locator("[data-testid=chart-dot], [data-testid=chart-now]")).toHaveCount(days.length - missing.length);
    await expect(page.getByTestId("total-block").locator(".legend")).toContainText("No data");
    await expect(page.getByTestId("gap-note")).toContainText("They are gaps, not zero, and add nothing to the total.");

    // The dots (7 buckets): a missing day has no dots and no track, and is shaded.
    if (days.length <= 12) {
      const cols = await page.getByTestId("dot-matrix").locator("rect.matrix-hit").evaluateAll((els) => els.map((el) => ({ dots: Number(el.getAttribute("data-dots")), noData: el.getAttribute("data-nodata") === "true", value: el.getAttribute("data-value") })));
      days.forEach((d, i) => {
        expect(cols[i].noData, `${d.date}: dots marked as no data`).toBe(!hasData(d.e));
        if (!hasData(d.e)) { expect(cols[i].dots).toBe(0); expect(cols[i].value).toBe(""); }
      });
      await expect(page.getByTestId("matrix-nodata")).toHaveCount(missing.length);
      for (const d of missing) await expect(page.locator(`[data-testid=dot-matrix] g[data-col="${days.findIndex((x) => x.date === d.date)}"] circle.matrix-track`)).toHaveCount(0);
    } else await expect(page.getByTestId("dot-matrix")).toHaveCount(0);

    // The list says it in words: "No data", never a distance of zero. Its distances share one unit.
    const list = page.getByTestId("bucket-list");
    await expect(list.locator("li")).toHaveCount(days.length);
    const rowUnit = (await list.getAttribute("data-unit")) as "ft" | "mi";
    for (const d of days) {
      const row = list.locator(`li[data-key="${d.date}"]`);
      await expect(row.locator(".bucket-value")).toHaveText(hasData(d.e) ? (d.e.walkingSeconds > 0 ? inList(d.e.distanceMm, rowUnit) : "No walking") : "No data");
    }

    // The Table alternative carries the same running total.
    await showAs(page, "Table");
    const soFar = await page.getByTestId("data-table").locator("tbody td[data-col=running] [data-value]").evaluateAll((els) => els.map((el) => Number(el.getAttribute("data-value"))));
    let carry = 0;
    days.forEach((d, i) => { if (hasData(d.e)) carry += d.e.distanceMm; near(soFar[i], carry, `${d.date}: So far`); });
    const cells = await page.getByTestId("data-table").locator("tbody td[data-col=distance]").allTextContents();
    days.forEach((d, i) => { if (!hasData(d.e)) expect(cells[i]).toBe("No data"); });
    await showAs(page, "Chart");
  }
});

test("the list: each day with the previous period's same day and the difference in neutral words; tapping a day lists its walks", async ({ page }) => {
  await signIn(page);
  const [monday] = fullWeeks(1);
  await open(page, `week/${monday}`);
  const list = page.getByTestId("bucket-list");
  await expect(list.locator(".kicker")).toHaveText("Day by day");
  // Newest first.
  expect(await list.locator("li").evaluateAll((els) => els.map((el) => el.getAttribute("data-key")))).toEqual([6, 5, 4, 3, 2, 1, 0].map((i) => addDays(monday, i)));
  // One unit for the whole list, from its largest value, this week and the week before together.
  const unit = listUnit(Array.from({ length: 14 }, (_, i) => expected(addDays(monday, i - 7), addDays(monday, i - 7)).distanceMm));
  await expect(list).toHaveAttribute("data-unit", unit);
  for (let i = 0; i < 7; i++) {
    const d = addDays(monday, i);
    const now = expected(d, d);
    const before = expected(addDays(d, -7), addDays(d, -7));
    const row = list.locator(`li[data-key="${d}"]`);
    await expect(row.locator(".bucket-value")).toHaveText(inList(now.distanceMm, unit));
    if (!hasData(before)) {
      // The same day the week before is a missing day: said as no data, never as zero, and no difference.
      await expect(row.locator(".bucket-before")).toHaveAttribute("data-value", "");
      await expect(row.locator(".bucket-before")).toContainText("no data");
      await expect(row.locator(".bucket-diff")).toHaveText("");
      continue;
    }
    near(Number(await row.locator(".bucket-before").getAttribute("data-value")), before.distanceMm, `${d}: the same day the week before`);
    await expect(row.locator(".bucket-before")).toContainText(inList(before.distanceMm, unit));
    const diff = now.distanceMm - before.distanceMm;
    const size = inList(Math.abs(diff), unit);
    await expect(row.locator(".bucket-diff")).toHaveText(Number(size.split(" ")[0].replace(",", "")) === 0 ? "the same" : `${size} ${diff > 0 ? "more" : "less"}`);
  }
  // More and less look the same: one color, one weight.
  const styles = await list.locator(".bucket-diff").evaluateAll((els) => [...new Set(els.map((el) => { const s = getComputedStyle(el); return `${s.color} ${s.fontWeight}`; }))]);
  expect(styles).toHaveLength(1);

  const day = addDays(monday, 2);
  await list.locator(`li[data-key="${day}"]`).getByRole("button").click();
  await expect(list.locator(`li[data-key="${day}"]`)).toHaveClass(/is-selected/);
  const walks = manifest().days.find((d) => d.date === day)!.walks;
  await expect(page.getByTestId("walks-table").locator("tbody tr")).toHaveCount(walks.length);
  await expect(page.getByTestId("walks-card")).toBeInViewport();
  // The dots select the same way.
  await page.getByTestId("dot-matrix").locator(`rect.matrix-hit[data-key="${addDays(monday, 4)}"]`).press("Enter");
  await expect(page.getByTestId("walks-card").locator(".kicker")).toContainText(String(Number(addDays(monday, 4).slice(8))));
});

test("choosing Weight: pounds lead, with the note, the previous average and the goal line, as before", async ({ page }) => {
  const [monday] = fullWeeks(1);
  await withDb(async (d) => { await clearUserData(d); await insertGoal(d, { start: monday, end: addDays(monday, 6), target: 110, direction: "at_or_under" }); });
  try {
    await signIn(page);
    await open(page, `week/${monday}`);
    await page.getByTestId("metric-switch").getByRole("link", { name: "Weight" }).click();
    expect(page.url()).toContain("m=weight");
    const e = expected(monday, addDays(monday, 6));
    const hero = page.getByTestId("hero");
    await expect(hero.locator(".metric-xl")).toHaveText(`${lb(e.avg as number)}lb`);
    await expect(hero.locator(".hero-note")).toHaveText("Measured at the back legs. Compare it with your own past numbers.");
    const before = expected(addDays(monday, -7), addDays(monday, -1));
    await expect(hero.getByTestId("previous-avg")).toHaveText(`${lb(before.avg as number)}\u00a0lb`);
    await expect(hero.getByTestId("difference")).toHaveText(/^(\d+\.\d lb (more|less) \(\d+%\)|The same) than the period before\.$/);
    await expect(page.getByTestId("stats").locator(".stat-label")).toHaveText(["Peak weight", "Average speed", "Distance", "Active time"]);
    await expect(page.getByTestId("chart-goal-line")).toHaveCount(1);
    await expect(page.getByTestId("bucket-list")).toHaveCount(0);
    await expect(page.getByTestId("dot-matrix")).toHaveCount(0);
    // The Goals page is about pounds only, whatever leads the Trends views.
    await open(page, "goals");
    await expect(page.locator("main")).toContainText("110 lb or under");
    await expect(page.locator("main")).not.toContainText(/\d (mi|ft|mph)\b/);
  } finally {
    await withDb((d) => clearUserData(d));
  }
});

test("no better, worse, ahead, behind, passed, beat or lead anywhere in the app's text", async ({ page }) => {
  test.setTimeout(180_000);
  const t = today();
  const [w1, w2, w3] = fullWeeks(3);
  const quiet = manifest().quiet_days.filter((q) => q < w3).at(-1) as string;
  // Goals in every state, so their wording is on screen too.
  await withDb(async (d) => {
    await clearUserData(d);
    await insertGoal(d, { start: mondayOf(t), end: addDays(mondayOf(t), 6), target: 108, direction: "at_or_under" });
    await insertGoal(d, { start: w1, end: addDays(w1, 6), target: 110, direction: "at_or_under" });
    await insertGoal(d, { start: w2, end: addDays(w2, 6), target: 90, direction: "at_or_under" });
    await insertGoal(d, { start: w3, end: addDays(w3, 6), target: 104, direction: "at_least" });
    await insertGoal(d, { start: quiet, end: quiet, target: 110, direction: "at_or_under" });
    await d.query("insert into public.baselines (walker_id, name, start_date, end_date, is_active) values ($1, 'First month', $2, $3, true)",
      [walkerId(), manifest().start_date, addDays(manifest().start_date, 29)]);
  });
  /** Everything a person can read or hear: visible text, labels, titles and table captions. */
  const words = () => page.evaluate(() => [
    document.body.innerText,
    ...[...document.querySelectorAll("[aria-label], [title], caption, title")].map((el) => `${el.getAttribute("aria-label") ?? ""} ${el.getAttribute("title") ?? ""} ${el.textContent ?? ""}`),
  ].join("\n"));
  const check = async (what: string) => {
    const text = await words();
    expect(text.length, `${what}: something is on the page`).toBeGreaterThan(200);
    const found = text.match(new RegExp(JUDGING.source, "gi"));
    expect(found, `${what}: ${found?.join(", ")}`).toBeNull();
  };
  try {
    // The check can see such a word: it is found when put on the page.
    await page.goto("./");
    await check("sign in").catch(() => {}); // short page; the length guard may trip, the words may not
    expect((await words()).match(JUDGING)).toBeNull();
    await page.evaluate(() => { const p = document.createElement("p"); p.textContent = "You passed last week today"; document.body.append(p); });
    expect((await words()).match(JUDGING)?.[0]).toBe("passed");

    await signIn(page);
    const routes = ["latest", `day/${addDays(t, -1)}`, `day/${quiet}`, "week", `week/${w1}`, `week/${w2}`, `week/${emptyWeek()}`, `month/${emptyWeek()}`, "month", "year",
      `year/${manifest().start_date}`, "custom", `custom/${addDays(t, -199)}/${t}`, `custom/${addDays(t, -27)}/${t}?b=${addDays(t, -55)}_${addDays(t, -28)}`];
    for (const metric of ["distance", "speed", "weight"]) {
      for (const route of routes) {
        await open(page, withM(route, metric));
        await check(withM(route, metric));
        if (await page.getByTestId("display-switch").count()) {
          await showAs(page, "Table");
          await check(`${withM(route, metric)} (table)`);
          await showAs(page, "Chart");
        }
      }
    }
    for (const route of ["goals", "walker"]) { await open(page, route); await check(route); }
  } finally {
    await withDb((d) => clearUserData(d));
  }
});

test("at 390, 768, 1024 and 1440 with Distance as the headline: no horizontal scroll, the dot matrix and the list fit their cards", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const t = today();
  const routes = [`week/${fullWeeks(1)[0]}`, "week", `week/${addDays(emptyWeek(), -7)}`, "year", `custom/${addDays(t, -9)}/${t}`, "month", `day/${addDays(t, -1)}`,
    `custom/${addDays(t, -6)}/${t}?b=${addDays(t, -13)}_${addDays(t, -7)}`];
  for (const route of routes) {
    await open(page, route);
    await expect(page.getByTestId("period")).toHaveAttribute("data-metric", "distance");
    for (const width of [390, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const what = `${route} at ${width}`;
      const found = () => page.evaluate(() => {
        const out: string[] = [];
        const vw = document.documentElement.clientWidth;
        if (document.documentElement.scrollWidth > vw) out.push(`the page scrolls sideways: ${document.documentElement.scrollWidth} > ${vw}`);
        const shown = (el: Element) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
        const inside = (inner: DOMRect, outer: DOMRect) => inner.left >= outer.left - 1 && inner.right <= outer.right + 1 && inner.top >= outer.top - 1 && inner.bottom <= outer.bottom + 1;
        const content = (card: Element) => {
          const r = card.getBoundingClientRect(); const s = getComputedStyle(card);
          return new DOMRect(r.left + parseFloat(s.paddingLeft), r.top + parseFloat(s.paddingTop), r.width - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight), r.height - parseFloat(s.paddingTop) - parseFloat(s.paddingBottom));
        };
        // The dots and the running total: inside the card, every dot and label inside the drawing.
        for (const svg of document.querySelectorAll("svg[data-testid=dot-matrix], svg[data-testid=total-chart]")) {
          if (!shown(svg)) continue;
          const name = svg.getAttribute("data-testid");
          const box = svg.getBoundingClientRect();
          if (!inside(box, content(svg.closest(".card")!))) out.push(`${name} does not fit its card`);
          for (const el of svg.querySelectorAll("circle, text")) if (!inside(el.getBoundingClientRect(), box)) out.push(`${name}: a ${el.tagName} is outside the drawing`);
          const labels = [...svg.querySelectorAll("text.matrix-label, text.chart-axis-x")].map((el) => el.getBoundingClientRect());
          for (let i = 1; i < labels.length; i++) if (labels[i].left < labels[i - 1].right - 0.5) out.push(`${name}: labels overlap`);
          if (name === "dot-matrix") {
            const dots = [...svg.querySelectorAll("g[data-col='0'] circle")].map((el) => el.getBoundingClientRect()).sort((a, b) => a.top - b.top);
            for (let i = 1; i < dots.length; i++) if (dots[i].top < dots[i - 1].bottom + 1) out.push("dot-matrix: dots touch");
            if (dots.length && (dots[0].width < 5 || dots[0].width > 13)) out.push(`dot-matrix: dots are ${dots[0].width} wide`);
          }
        }
        // The list: each row inside the card, its three parts side by side without overlapping or clipping.
        const list = document.querySelector("[data-testid=bucket-list]");
        if (!list) out.push("no list");
        else {
          const room = content(list);
          for (const row of list.querySelectorAll("li")) {
            const parts = [...row.children].filter(shown);
            for (const part of parts) {
              const r = part.getBoundingClientRect();
              if (r.left < room.left - 1 || r.right > room.right + 1) out.push(`list: ${part.className} sticks out of the card`);
              if (part.scrollWidth > part.clientWidth + 1) out.push(`list: ${part.className} is clipped (${part.textContent})`);
            }
            for (let i = 1; i < parts.length; i++) if (parts[i].getBoundingClientRect().left < parts[i - 1].getBoundingClientRect().right - 0.5) out.push(`list: ${parts[i].className} overlaps ${parts[i - 1].className}`);
          }
        }
        return [...new Set(out)];
      });
      await expect.poll(found, what).toEqual([]);
      // Up to 12 buckets the dots are there; beyond that the running total stands alone.
      const buckets = await page.getByTestId("total-chart").locator("rect.chart-hit").count();
      await expect(page.getByTestId("dot-matrix"), what).toHaveCount(buckets <= 12 ? 1 : 0);
      if (buckets <= 12) await expect(page.getByTestId("dot-matrix"), what).toBeVisible();
      else await expect(page.getByTestId("total-chart"), what).toBeVisible();
    }
    await page.setViewportSize({ width: 390, height: 844 });
  }
});
