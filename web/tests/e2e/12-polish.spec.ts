// Milestone 3 polish round (Steven, 2026-12-28: "Fix the polish list"). One test for each fix that
// shows in the browser; each fails on the build before the fix.
//   1. Weight chart: the goal line and the baseline line look different, each is labeled on the
//      chart at its end, the labels overlap nothing, and the legend swatches match the lines.
//   2. One dot of the dot matrix is a round number (also in 08-metrics and the unit tests).
//   3. One distance unit down each list, table column and chart.
//   4. The Distance / Speed / Weight switch sits above the headline card, under the date row.
//   5. "5 goals", not "5 kept" (03-goals and the unit tests).
//   6. Wide screens: the headline and the stats are one card, with no large empty area.
//   7. The chart headings are on one line from 768 up.
//   8. A day that has not happened shows empty dots only.
// This file sets its own window sizes, so it runs once (in the "phone" project).

import { expect, test, type Page } from "@playwright/test";
import {
  addDays, clearUserData, distance, expected, fullWeeks, inList, insertGoal, lb, listUnit, manifest, mondayOf, open, showAs, signIn, today, walkerId, withDb, withM,
} from "../support";

test.beforeAll(() => withDb((d) => clearUserData(d)));
test.afterAll(() => withDb((d) => clearUserData(d)));

async function resize(page: Page, width: number) {
  await page.setViewportSize({ width, height: 900 });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

const ROUND = [1, 2, 2.5, 5];
const mantissa = (step: number) => Number((step / Math.pow(10, Math.floor(Math.log10(step) + 1e-9))).toPrecision(6));

// ---------------------------------------------------------------- 1

test("weight chart: the goal and baseline lines look different, each is labeled at its end, labels overlap nothing, and the legend matches", async ({ page }) => {
  test.setTimeout(120_000);
  const t = today();
  const monday = mondayOf(t);
  const [w1, w2] = fullWeeks(2);
  const base: [string, string] = [manifest().start_date, addDays(manifest().start_date, 29)];
  await withDb(async (d) => {
    await clearUserData(d);
    await insertGoal(d, { start: monday, end: addDays(monday, 6), target: 108, direction: "at_or_under" });
    await insertGoal(d, { start: w1, end: addDays(w1, 6), target: 110, direction: "at_or_under" });
    await insertGoal(d, { start: w2, end: addDays(w2, 6), target: 104, direction: "at_least" });
    await d.query("insert into public.baselines (walker_id, name, start_date, end_date, is_active) values ($1, 'First month', $2, $3, true)", [walkerId(), ...base]);
  });
  const baselineText = `Baseline ${lb(expected(...base).avg as number)} lb`;
  await signIn(page);

  const strokes = (selector: string) => page.locator(selector).first().evaluate((el) => {
    const s = getComputedStyle(el);
    return { stroke: s.stroke, width: s.strokeWidth, dash: s.strokeDasharray, cap: s.strokeLinecap };
  });

  /** Every label against everything it must not touch. Returns a list of problems. */
  const labelProblems = () => page.evaluate(() => {
    const out: string[] = [];
    const svg = document.querySelector("svg[data-testid=chart]") as SVGSVGElement;
    const frame = svg.getBoundingClientRect();
    const axis = (svg.querySelector("line.chart-grid") as SVGLineElement).getBoundingClientRect();
    const hit = (a: DOMRect, b: DOMRect) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    const labels = [...svg.querySelectorAll("text.chart-line-label")];
    const boxes = labels.map((l) => l.getBoundingClientRect());
    labels.forEach((label, i) => {
      const name = label.textContent;
      const box = boxes[i];
      if (box.left < axis.left - 0.5 || box.right > frame.right + 0.5 || box.top < frame.top - 0.5) out.push(`${name}: outside the plot`);
      if (box.bottom > axis.top) out.push(`${name}: on the axis`);
      boxes.forEach((other, j) => { if (j > i && hit(box, other)) out.push(`${name}: overlaps ${labels[j].textContent}`); });
      for (const text of svg.querySelectorAll("text.chart-axis-x, text.chart-axis-y, text.chart-axis-sub")) if (hit(box, text.getBoundingClientRect())) out.push(`${name}: overlaps the axis label ${text.textContent}`);
      // The data: every point, and the lines between them, sampled every 2 px.
      for (const dot of svg.querySelectorAll("circle")) if (hit(box, dot.getBoundingClientRect())) out.push(`${name}: overlaps a point`);
      const matrix = svg.getScreenCTM()!;
      for (const path of svg.querySelectorAll<SVGPathElement>("path.chart-series, path.chart-compare")) {
        const length = path.getTotalLength();
        for (let at = 0; at <= length; at += 2) {
          const p = path.getPointAtLength(at).matrixTransform(matrix);
          if (p.x > box.left && p.x < box.right && p.y > box.top && p.y < box.bottom) { out.push(`${name}: overlaps the ${path.getAttribute("class")} line`); break; }
        }
      }
      // The goal and baseline lines: a label is beside its own line and touches no line.
      for (const line of svg.querySelectorAll<SVGLineElement>("line[data-line]")) {
        const r = line.getBoundingClientRect();
        const y = (r.top + r.bottom) / 2;
        if (r.left < box.right && box.left < r.right && y > box.top && y < box.bottom) out.push(`${name}: overlaps a ${line.getAttribute("class")}`);
        if (line.getAttribute("data-line") !== label.getAttribute("data-line")) continue;
        const gap = Math.min(Math.abs(box.top - y), Math.abs(box.bottom - y));
        if (gap > 8) out.push(`${name}: ${Math.round(gap)} px from its line`);
        if (box.right < r.left || box.left > r.right) out.push(`${name}: not along its line`);
      }
    });
    return out;
  });

  for (const width of [390, 768, 1024, 1280, 1440]) {
    await resize(page, width);
    // The goal's label is the full phrase, or just "Goal 108 lb" where only that fits beside the data.
    for (const [route, goal] of [["week", /^Goal 108 lb( or under)?$/], [`week/${w1}`, /^Goal 110 lb( or under)?$/], [`week/${w2}`, /^Goal (at least )?104 lb$/], ["month", null], ["year", null]] as [string, RegExp | null][]) {
      const what = `${route} at ${width}`;
      await open(page, withM(route, "weight"));
      await resize(page, width);
      const chart = page.getByTestId("chart");
      await expect(chart.getByTestId("chart-baseline-line"), what).toHaveCount(1);
      expect(await chart.getByTestId("chart-goal-line").count(), what).toBeGreaterThan(0);

      // Each line has its own look. Goal: the spec's 1 px dashed line in text. Baseline: round neutral-400 dots, heavier.
      const goalLine = await strokes("svg[data-testid=chart] [data-testid=chart-goal-line]");
      const baseLine = await strokes("svg[data-testid=chart] [data-testid=chart-baseline-line]");
      expect(goalLine, what).toEqual({ stroke: "rgb(43, 43, 43)", width: "1px", dash: "4px, 3px", cap: "butt" });
      expect(baseLine, what).toEqual({ stroke: "rgb(150, 150, 150)", width: "2.5px", dash: "0.1px, 6px", cap: "round" });
      // The legend's swatches are drawn exactly as the lines are.
      expect(await strokes("[data-testid=chart-card] .legend li[data-swatch=goal] line"), what).toEqual(goalLine);
      expect(await strokes("[data-testid=chart-card] .legend li[data-swatch=baseline] line"), what).toEqual(baseLine);

      // Labeled on the chart itself, in Body/Small.
      if (goal) {
        // A goal line that runs through the data of a whole week has no free place on a phone: there the
        // label is left out rather than drawn over the data (w2: "at least 104 lb", under every point).
        if (route === `week/${w2}` && width < 768) expect(await chart.getByTestId("chart-goal-label").count(), what).toBeLessThanOrEqual(1);
        else await expect(chart.getByTestId("chart-goal-label"), what).toHaveText(goal);
        await expect(chart.getByTestId("chart-baseline-label"), what).toHaveText(baselineText);
        // At the line's end: the baseline's label finishes where the line does (the goal's may step back from the data).
        for (const kind of ["baseline"]) {
          const ends = await chart.evaluate((svg, k) => [
            svg.querySelector(`[data-testid=chart-${k}-line]`)!.getBoundingClientRect().right,
            svg.querySelector(`[data-testid=chart-${k}-label]`)!.getBoundingClientRect().right,
          ], kind);
          expect(Math.abs(ends[0] - ends[1]), `${what}: the ${kind} label ends with its line`).toBeLessThanOrEqual(3);
        }
      } else {
        await expect(chart.getByTestId("chart-baseline-label"), what).toHaveText(baselineText);
      }
      const type = await chart.locator("text.chart-line-label").first().evaluate((el) => { const s = getComputedStyle(el); return `${s.fontWeight} ${s.fontSize}/${s.lineHeight}`; });
      expect(type, what).toBe("400 13px/16px");
      await expect.poll(labelProblems, what).toEqual([]);
    }
  }

  // The check itself sees a label drawn over the data or over another label.
  await resize(page, 390);
  await open(page, "week?m=weight");
  await page.evaluate(() => {
    const svg = document.querySelector("svg[data-testid=chart]")!;
    const now = svg.querySelector("circle.chart-now")!;
    const label = svg.querySelector("[data-testid=chart-goal-label]")!;
    label.setAttribute("x", String(Number(now.getAttribute("cx")) + 40));
    label.setAttribute("y", String(Number(now.getAttribute("cy")) + 4));
  });
  expect((await labelProblems()).join("\n")).toMatch(/overlaps a point/);
  await withDb((d) => clearUserData(d));
});

// ---------------------------------------------------------------- 2 and 8

test("dot matrix: one dot is a round number, columns are about 8 to 12 dots, and a day that has not happened shows empty dots only", async ({ page }) => {
  await signIn(page);
  const t = today();
  const [w1] = fullWeeks(1);
  const matrix = page.getByTestId("dot-matrix");
  const columns = () => matrix.locator("g[data-col]").evaluateAll((gs) => gs.map((g) => ({
    track: g.querySelectorAll("circle.matrix-track").length, now: g.querySelectorAll("circle.matrix-dot").length,
    before: g.querySelectorAll("circle.matrix-dot-compare").length, all: g.querySelectorAll("circle").length,
  })));
  const hits = () => matrix.locator("rect.matrix-hit").evaluateAll((els) => els.map((el) => ({
    key: el.getAttribute("data-key") as string, dots: Number(el.getAttribute("data-dots")), beforeDots: el.getAttribute("data-compare-dots"), before: el.getAttribute("data-compare"),
  })));

  // Round dots on every view that has them.
  for (const route of ["week", `week/${w1}`, `week/${addDays(w1, -7)}`, "year", `year/${addDays(t, -365)}`, `custom/${addDays(t, -9)}/${t}`, `custom/${addDays(t, -199)}/${t}`]) {
    await open(page, route);
    const step = Number(await matrix.getAttribute("data-step"));
    const unit = await matrix.getAttribute("data-unit");
    expect(ROUND, `${route}: one dot is ${step} ${unit}`).toContain(mantissa(step));
    await expect(page.getByTestId("dot-note"), route).toHaveText(`1 dot = ${step.toLocaleString("en-US")} ${unit}`);
    const tallest = Math.max(...(await hits()).map((h) => Math.max(h.dots, Number(h.beforeDots ?? 0))));
    expect(tallest, `${route}: tallest column`).toBeLessThanOrEqual(13);
    if (step > (unit === "ft" ? 1 : 0.01)) expect(tallest, `${route}: tallest column`).toBeGreaterThanOrEqual(7);
  }
  expect(ROUND).not.toContain(mantissa(0.08)); // "1 dot = 0.08 mi" would not pass

  // A finished week: the week before is drawn in grey where it was higher.
  await open(page, `week/${w1}`);
  const full = await columns();
  const fullHits = await hits();
  expect(full.reduce((a, c) => a + c.before, 0), "grey dots on a finished week").toBeGreaterThan(0);
  fullHits.forEach((h, i) => expect(full[i].before, h.key).toBe(Math.max(0, Number(h.beforeDots) - h.dots)));

  // Periods with days that have not happened: this week (unless today is its last day), and a range that runs past today.
  const routes = [`custom/${addDays(t, -3)}/${addDays(t, 3)}?b=${addDays(t, -10)}_${addDays(t, -4)}`];
  if (t < addDays(mondayOf(t), 6)) routes.unshift("week");
  for (const route of routes) {
    await open(page, route);
    const rows = Number(await matrix.getAttribute("data-rows"));
    const cols = await columns();
    const list = await hits();
    const future = list.map((h, i) => ({ ...h, i })).filter((h) => h.key > t);
    expect(future.length, `${route}: days that have not happened`).toBeGreaterThan(0);
    for (const f of future) {
      expect(cols[f.i], `${route}, ${f.key}: empty dots only`).toEqual({ track: rows, now: 0, before: 0, all: rows });
      expect(Number(f.beforeDots), `${route}, ${f.key}`).toBe(0);
    }
    // The legend and the "1 dot" note stay.
    await expect(page.getByTestId("matrix-block").locator(".legend"), route).toContainText("where higher");
    await expect(page.getByTestId("dot-note"), route).toHaveText(/^1 dot = [\d.,]+ (ft|mi)$/);
    // The line chart keeps drawing the previous period in full.
    const total = await page.getByTestId("total-chart").locator("rect.chart-hit").evaluateAll((els) => els.map((el) => ({ key: el.getAttribute("data-key") as string, value: el.getAttribute("data-value"), before: el.getAttribute("data-compare") })));
    for (const p of total.filter((p) => p.key > t)) {
      expect(p.value, `${route}, ${p.key}: no total yet`).toBe("");
      expect(p.before, `${route}, ${p.key}: the previous period's total is still drawn`).not.toBe("");
    }
  }
});

// ---------------------------------------------------------------- 3

test("one distance unit down each list, table column and chart: feet whole, miles with two decimals", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const t = today();
  const [w1] = fullWeeks(1);
  // A quiet day: a few hundred feet, in a week whose other days are fractions of a mile.
  const quiet = manifest().quiet_days.filter((q) => q < mondayOf(t) && expected(q, q).distanceMm > 0 && distance(expected(q, q).distanceMm).endsWith(" ft")).at(-1) as string;
  expect(quiet, "a quiet day measured in feet").toBeTruthy();
  const quietMonday = mondayOf(quiet);
  const FT = /^\d{1,3}(,\d{3})* ft$/, MI = /^\d+\.\d{2} mi$/;
  const distances = (texts: string[]) => texts.flatMap((x) => x.match(/[\d.,]+\s(?:ft|mi)\b/g) ?? []);
  const oneUnit = (texts: string[], unit: string, what: string) => {
    const found = distances(texts);
    for (const d of found) expect(d, `${what}: ${d} in a list of ${unit}`).toMatch(unit === "ft" ? FT : MI);
    return found.length;
  };

  for (const route of [`week/${quietMonday}`, "week", `week/${w1}`, `day/${addDays(t, -1)}`, `day/${quiet}`, "month", "year", `custom/${addDays(t, -9)}/${t}`, `custom/${addDays(t, -199)}/${t}`]) {
    await open(page, route);
    const list = page.getByTestId("bucket-list");
    const unit = (await list.getAttribute("data-unit")) as "ft" | "mi";
    // The unit comes from the list's largest value, this period and the previous one together.
    const values = await list.locator(".bucket-value[data-value], .bucket-before[data-value]").evaluateAll((els) => els.map((el) => Number(el.getAttribute("data-value") || 0)));
    expect(unit, route).toBe(listUnit(values));
    // Values, previous values and differences: all in it.
    const texts = await list.locator(".bucket-value, .bucket-before, .bucket-diff").allTextContents();
    expect(oneUnit(texts, unit, `${route} list`), `${route}: the list has distances`).toBeGreaterThan(0);
    // Each value is its own number in that unit, worked out by hand.
    const shown = await list.locator(".bucket-value[data-value]").evaluateAll((els) => els.map((el) => [Number(el.getAttribute("data-value")), el.textContent] as [number, string]));
    for (const [mm, text] of shown) expect(text, route).toBe(inList(mm, unit));

    // The dots, what one dot stands for, and the sentence under the chart.
    const matrix = page.getByTestId("dot-matrix");
    if (await matrix.count()) {
      expect(await matrix.getAttribute("data-unit"), route).toBe(unit);
      await expect(page.getByTestId("dot-note"), route).toHaveText(new RegExp(` ${unit}$`));
      oneUnit(await matrix.locator("rect.matrix-hit").evaluateAll((els) => els.map((el) => el.getAttribute("aria-label") ?? "")), unit, `${route} dots`);
    }
    // (Tapping a month opens it, so only days have a readout to check.)
    const button = list.locator("li[data-state=data] button[aria-label*='walks']").first();
    if (await button.count()) {
      await button.click();
      expect(oneUnit([await page.getByTestId("readout").innerText()], unit, `${route} readout`), `${route}: the readout names a distance`).toBe(1);
    }
    // The running total is one chart with one unit of its own.
    const total = page.getByTestId("total-chart");
    const totalUnit = await total.getAttribute("data-unit");
    for (const tick of distances(await total.locator("text.chart-axis-y").allTextContents())) expect(tick, `${route}: scale`).toMatch(new RegExp(` ${totalUnit}$`));

    // The table: one unit down the Distance and Before columns (the list's), one down "So far".
    await showAs(page, "Table");
    const table = page.getByTestId("data-table");
    const column = (key: string) => table.locator(`tbody td[data-col=${key}]`).allTextContents();
    expect(oneUnit(await column("distance"), unit, `${route} table, Distance`), route).toBeGreaterThan(0);
    oneUnit(await column("compare"), unit, `${route} table, Before`);
    const soFar = distances(await column("running"));
    expect(new Set(soFar.map((d) => d.split(/\s/)[1])).size, `${route} table, So far: ${soFar.join(" · ")}`).toBe(1);
    await showAs(page, "Chart");
  }

  // The week with the quiet day really mixes sizes: its list is in miles, and the quiet day stays in miles.
  await open(page, `week/${quietMonday}`);
  const row = page.getByTestId("bucket-list").locator(`li[data-key="${quiet}"]`);
  await expect(page.getByTestId("bucket-list")).toHaveAttribute("data-unit", "mi");
  await expect(row.locator(".bucket-value")).toHaveText(inList(expected(quiet, quiet).distanceMm, "mi"));
  await expect(row.locator(".bucket-value")).toHaveText(MI);
  await expect(row).not.toContainText(/\d ft\b/);

  // With Speed or Weight leading, the table's Distance column still has one unit.
  await resize(page, 1440);
  for (const metric of ["speed", "weight"]) {
    await open(page, withM(`week/${quietMonday}`, metric));
    await showAs(page, "Table");
    const cells = await page.getByTestId("data-table").locator("tbody td[data-col=distance]").allTextContents();
    expect(oneUnit(cells, "mi", `${metric} table`), metric).toBeGreaterThan(1);
    await showAs(page, "Chart");
  }
  await resize(page, 390);

  // The walks table follows the same rule within itself.
  const day = manifest().days.filter((d) => d.kind === "normal" && d.date < t && d.walks.length > 1).at(-1)!;
  for (const date of [day.date, quiet]) {
    await open(page, `day/${date}`);
    const walks = manifest().days.find((d) => d.date === date)!.walks;
    const unit = listUnit(walks.map((w) => w.distance_mm));
    const cells = await page.getByTestId("walks-table").locator("tbody td[data-col=distance]").allTextContents();
    expect(cells, date).toEqual(walks.map((w) => inList(w.distance_mm, unit)));
  }
});

// ---------------------------------------------------------------- 4

test("the Distance / Speed / Weight switch sits above the headline card, directly under the period switch and the date row, on every view and width", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const t = today();
  const routes: [string, string][] = [["latest", "view-switch"], [`day/${addDays(t, -1)}`, "date-nav"], ["week", "date-nav"], ["month", "date-nav"], ["year", "date-nav"], ["custom", "range-fields"],
    [`custom/${addDays(t, -27)}/${t}?b=${addDays(t, -55)}_${addDays(t, -28)}`, "range-fields"]];
  for (const [route, above] of routes) {
    for (const metric of ["distance", "weight"]) {
      await open(page, withM(route, metric));
      for (const width of [390, 600, 768, 1024, 1280, 1440]) {
        await resize(page, width);
        const what = `${withM(route, metric)} at ${width}`;
        await expect(page.getByTestId("metric-switch"), what).toHaveCount(1);
        const seen = await page.evaluate((aboveId) => {
          const sw = document.querySelector("[data-testid=metric-switch]")!;
          const before = sw.previousElementSibling!;
          const hero = document.querySelector("[data-testid=hero]")!;
          const r = sw.getBoundingClientRect(), b = before.getBoundingClientRect(), h = hero.getBoundingClientRect();
          return {
            inCard: Boolean(sw.closest(".card")), follows: before.getAttribute("data-testid"), expected: aboveId,
            gapAbove: Math.round(r.top - b.bottom), gapBelow: Math.round(h.top - r.bottom),
            beforeHero: Boolean(sw.compareDocumentPosition(hero) & Node.DOCUMENT_POSITION_FOLLOWING),
          };
        }, above);
        expect(seen.inCard, `${what}: not inside a card`).toBe(false);
        expect(seen.follows, `${what}: directly under`).toBe(above);
        expect(seen.beforeHero, `${what}: before the headline card`).toBe(true);
        expect(seen.gapAbove, `${what}: gap above`).toBe(width < 768 ? 8 : 12);
        expect(seen.gapBelow, `${what}: gap to the headline card`).toBe(16);
        await expect(page.getByTestId("chart-card").getByTestId("metric-switch"), what).toHaveCount(0);
      }
    }
  }
  // It still works from there, and it is there when a period has no data.
  await resize(page, 390);
  await open(page, "week");
  await page.getByTestId("metric-switch").getByRole("link", { name: "Speed" }).click();
  await expect(page.getByTestId("hero").locator(".kicker")).toContainText(/average speed/i);
  await expect(page.getByTestId("chart-card").locator(".kicker")).toHaveText("Speed by day");
});

// ---------------------------------------------------------------- 6

test("wide screens: the headline and the four stats are one card with no large empty area, at 1024, 1280 and 1440", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const [w1] = fullWeeks(1);
  const top = () => page.evaluate(() => {
    const rect = (el: Element) => el.getBoundingClientRect();
    const hero = document.querySelector("[data-testid=hero]")!, stats = document.querySelector("[data-testid=stats]")!, period = document.querySelector("[data-testid=period]")!;
    /** Where an element's text ends, and how wide its widest line of text is. */
    const ink = (el: Element) => {
      let bottom = -Infinity, widest = 0;
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        if (!(n.textContent ?? "").trim() || n.parentElement!.closest(".sr-only")) continue;
        const range = document.createRange(); range.selectNodeContents(n);
        for (const r of range.getClientRects()) { bottom = Math.max(bottom, r.bottom); widest = Math.max(widest, r.width); }
      }
      return { bottom, widest };
    };
    const h = rect(hero), s = rect(stats), p = rect(period);
    const pad = (el: Element) => parseFloat(getComputedStyle(el).paddingBottom);
    const tops = [...stats.querySelectorAll(".stat")].map((e) => Math.round(rect(e).top));
    return {
      sameTop: Math.abs(h.top - s.top) < 1, sameBottom: Math.abs(h.bottom - s.bottom) < 1, joined: Math.abs(s.left - h.right) < 1,
      fullWidth: Math.abs(h.left - p.left) < 1 && Math.abs(s.right - p.right) < 1,
      heroWidth: h.width, statsWidth: s.width, height: h.height, statRows: new Set(tops).size,
      // How much of the card's height each half leaves unused under its last line of text.
      heroSlack: h.bottom - pad(hero) - ink(hero).bottom, statsSlack: s.bottom - pad(stats) - ink(stats).bottom,
      corners: [getComputedStyle(hero).borderTopRightRadius, getComputedStyle(hero).borderBottomRightRadius, getComputedStyle(stats).borderTopLeftRadius, getComputedStyle(stats).borderBottomLeftRadius,
        getComputedStyle(hero).borderTopLeftRadius, getComputedStyle(stats).borderBottomRightRadius],
    };
  });
  for (const route of [`week/${w1}`, "week", "month", "year", "latest", `day/${addDays(today(), -1)}`]) {
    for (const metric of ["distance", "speed", "weight"]) {
      await open(page, withM(route, metric));
      for (const width of [1024, 1280, 1440]) {
        await resize(page, width);
        const what = `${withM(route, metric)} at ${width}`;
        const seen = await top();
        // One card: the headline on the left, the stats on the right, touching, the same height, across the page.
        expect({ sameTop: seen.sameTop, sameBottom: seen.sameBottom, joined: seen.joined, fullWidth: seen.fullWidth }, what).toEqual({ sameTop: true, sameBottom: true, joined: true, fullWidth: true });
        expect(seen.corners, what).toEqual(["0px", "0px", "0px", "0px", "28px", "28px"]);
        expect(seen.statRows, `${what}: rows of stats`).toBe(width < 1280 ? 2 : 1);
        // No large empty area: the card is only as tall as its taller half needs, the shorter half
        // is within a few lines of it, and the headline's half is no wider than its sentence can use.
        expect(Math.min(seen.heroSlack, seen.statsSlack), `${what}: the card is as tall as its content`).toBeLessThanOrEqual(24);
        expect(Math.max(seen.heroSlack, seen.statsSlack), `${what}: unused height in the shorter half`).toBeLessThanOrEqual(96);
        expect(seen.heroWidth, `${what}: headline half`).toBeLessThanOrEqual(520);
      }
    }
  }
  // Below 1024 they are two cards again: the stats come after the chart.
  await resize(page, 768);
  const order = await page.evaluate(() => ["hero", "chart-card", "stats"].map((id) => Math.round(document.querySelector(`[data-testid=${id}]`)!.getBoundingClientRect().top)));
  expect(order[0]).toBeLessThan(order[1]);
  expect(order[1]).toBeLessThan(order[2]);
});

// ---------------------------------------------------------------- 7

test("the two chart headings are each on one line from 768 up; the charts are stacked until there is room", async ({ page }) => {
  await signIn(page);
  const t = today();
  const [w1] = fullWeeks(1);
  for (const route of ["week", `week/${mondayOf(addDays(t, -7))}`, `week/${w1}`, `week/${addDays(w1, -14)}`, "year", `year/${addDays(t, -365)}`, `custom/${addDays(t, -9)}/${t}`, "month", `day/${addDays(t, -1)}`]) {
    await open(page, route);
    for (const width of [768, 1024, 1280, 1440]) {
      await resize(page, width);
      const what = `${route} at ${width}`;
      const heads = await page.locator(".visual").evaluateAll((els) => els.filter((el) => getComputedStyle(el).display !== "none").map((el) => {
        const head = el.querySelector(".visual-head")!;
        const spans = [...head.children].map((s) => { const r = s.getBoundingClientRect(); return { text: s.textContent, left: r.left, right: r.right, top: r.top, height: r.height }; });
        const box = el.getBoundingClientRect();
        return { name: el.getAttribute("data-testid"), height: head.getBoundingClientRect().height, spans, top: box.top, left: box.left, right: box.right, bottom: box.bottom };
      }));
      const matrix = (await page.getByTestId("dot-matrix").count()) > 0;
      // From 768 both charts are shown where there are dots at all.
      expect(heads.map((h) => h.name), what).toEqual(matrix ? ["matrix-block", "total-block"] : ["total-block"]);
      for (const h of heads) {
        expect(h.height, `${what}: "${h.spans.map((s) => s.text).join(" / ")}" is on one line`).toBe(16);
        for (const s of h.spans) expect(s.height, `${what}: "${s.text}" is on one line`).toBeLessThanOrEqual(17);
        if (h.spans.length === 2) expect(h.spans[1].left, `${what}: "${h.spans[0].text}" and "${h.spans[1].text}" do not touch`).toBeGreaterThanOrEqual(h.spans[0].right + 8);
      }
      if (heads.length === 2) {
        const sideBySide = heads[1].left >= heads[0].right;
        const stacked = heads[1].top >= heads[0].bottom;
        expect(sideBySide || stacked, `${what}: side by side or stacked`).toBe(true);
        if (sideBySide) expect(Math.abs(heads[0].top - heads[1].top), `${what}: the two charts start level`).toBeLessThan(1);
      }
    }
  }
});
