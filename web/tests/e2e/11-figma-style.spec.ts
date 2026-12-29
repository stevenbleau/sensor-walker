// Styling pass (Steven, 2026-12-28): the app's look is the Figma file's, as written down in
// docs/design-spec.md. This reads computed styles on the Week view at 390 wide and checks them
// against the spec's own numbers. It sets its own size, so it runs once (in the "phone" project).

import { expect, test, type Locator } from "@playwright/test";
import { dayWithData, fullWeeks, open, signIn, withM } from "../support";

const TEXT = "rgb(43, 43, 43)", MUTED = "rgb(95, 95, 95)", WHITE = "rgb(255, 255, 255)";

const style = (el: Locator, props: string[]) => el.first().evaluate((node, names) => {
  const s = getComputedStyle(node);
  return Object.fromEntries(names.map((n) => [n, s.getPropertyValue(n)]));
}, props);
const TYPE = ["font-size", "line-height", "font-weight", "letter-spacing"];
const type = (size: number, line: number, weight: number, tracking: string) => ({ "font-size": `${size}px`, "line-height": `${line}px`, "font-weight": String(weight), "letter-spacing": tracking });
const box = async (el: Locator) => (await el.first().boundingBox())!;

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  await open(page, `week/${fullWeeks(1)[0]}`);
});

test("page: background, padding, the 48 px header and the page title in Title/Page", async ({ page }) => {
  expect(await style(page.locator("body"), ["background-color"])).toEqual({ "background-color": "rgb(245, 245, 245)" });
  expect(await style(page.locator("main"), ["padding-top", "padding-left", "padding-right"])).toEqual({ "padding-top": "56px", "padding-left": "16px", "padding-right": "16px" });
  const head = await box(page.locator(".page-head"));
  expect(head.height).toBe(48);
  expect(await style(page.locator(".page-title"), TYPE)).toEqual(type(34, 40, 500, "-0.68px"));
  // The title sits 8 px in from the content edge.
  expect((await box(page.locator(".page-title"))).x).toBe(16 + 8);
  // 16 px from the header to the period switch; the date row 8 px under it and the metric switch 8 px
  // under that; 16 px from the controls to the cards; 8 px between cards.
  const sw = await box(page.getByTestId("view-switch"));
  expect(sw.y - (head.y + head.height)).toBe(16);
  const cards = await page.locator(".period > .card, .period > .stats").evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; }));
  const nav = await box(page.getByTestId("date-nav"));
  const metric = await box(page.getByTestId("metric-switch"));
  expect(nav.y - (sw.y + sw.height)).toBe(8);
  expect(metric.y - (nav.y + nav.height)).toBe(8);
  expect(cards[0].top - (metric.y + metric.height)).toBe(16);
  for (let i = 1; i < cards.length; i++) expect(cards[i].top - cards[i - 1].bottom, `gap above card ${i + 1}`).toBe(8);
});

test("period switch: height 44, padding 2, radius full, the active segment a dark pill; the other switches follow the same rules", async ({ page }) => {
  for (const id of ["view-switch", "metric-switch", "display-switch"]) {
    const sw = page.getByTestId(id);
    expect((await box(sw)).height, id).toBe(44);
    expect(await style(sw, ["background-color", "padding-left", "padding-right", "border-top-left-radius"]), id)
      .toEqual({ "background-color": "rgb(233, 233, 233)", "padding-left": "2px", "padding-right": "2px", "border-top-left-radius": "999px" });
    const active = sw.locator("[aria-current=page], [aria-pressed=true]");
    expect(await style(active, ["background-color", "color", ...TYPE]), id).toEqual({ "background-color": TEXT, color: WHITE, ...type(15, 24, 500, "normal") });
    const idle = sw.locator(".pill:not([aria-current=page]):not([aria-pressed=true])");
    expect(await style(idle, ["background-color", "color"]), id).toEqual({ "background-color": "rgba(0, 0, 0, 0)", color: MUTED });
    // The pill drawn is 2 px inside the control, top and bottom; the segment itself is 44 high to tap.
    expect(await style(active, ["border-top-width", "border-bottom-width", "background-clip"]), id).toEqual({ "border-top-width": "2px", "border-bottom-width": "2px", "background-clip": "padding-box" });
    expect((await box(active)).height, id).toBe(44);
  }
  // Equal-width segments.
  for (const id of ["metric-switch", "display-switch"]) {
    const widths = await page.getByTestId(id).locator(".pill").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().width)));
    expect(new Set(widths).size, `${id}: ${widths}`).toBe(1);
  }
  // The metric switch sits above the cards and spans the page's content, like the view switch: 390 - 2 x 16.
  expect((await box(page.getByTestId("metric-switch"))).width).toBe(358);
  expect((await box(page.getByTestId("view-switch"))).width).toBe(358);
});

test("cards: radius 28, padding 20, flat; the headline card's number, unit, kicker and spacing", async ({ page }) => {
  for (const id of ["hero", "chart-card", "bucket-list", "walks-card", "stats"]) {
    const s = await style(page.getByTestId(id), ["border-top-left-radius", "border-bottom-right-radius", "background-color", "box-shadow", "border-top-width", "padding-left", "padding-right"]);
    expect(s, id).toEqual({ "border-top-left-radius": "28px", "border-bottom-right-radius": "28px", "background-color": WHITE, "box-shadow": "none", "border-top-width": "0px", "padding-left": "20px", "padding-right": "20px" });
  }
  const hero = page.getByTestId("hero");
  expect(await style(hero, ["padding-top", "padding-bottom", "row-gap"])).toEqual({ "padding-top": "20px", "padding-bottom": "20px", "row-gap": "0px" });

  for (const metric of ["distance", "speed", "weight"]) {
    await open(page, withM(`week/${fullWeeks(1)[0]}`, metric));
    const number = hero.locator(".metric-xl .metric-value");
    const unit = hero.locator(".metric-xl .metric-unit");
    expect(await style(number, [...TYPE, "color"]), metric).toEqual({ ...type(48, 48, 700, "-1.44px"), color: TEXT });
    expect(await style(unit, ["font-size", "line-height", "font-weight"]), metric).toEqual({ "font-size": "17px", "line-height": "24px", "font-weight": "400" });
    // The unit is 8 px after the number, on its baseline.
    const n = await box(number), u = await box(unit);
    expect(Math.round(u.x - (n.x + n.width)), metric).toBe(8);
    const baselines = await hero.locator(".metric-xl").evaluate((p) => [...p.children].slice(0, 2).map((el) => {
      const mark = document.createElement("span"); mark.style.cssText = "display:inline-block;width:0;height:0"; el.appendChild(mark);
      const y = mark.getBoundingClientRect().bottom; mark.remove(); return Math.round(y);
    }));
    expect(baselines[0], `${metric}: baselines`).toBe(baselines[1]);
    // Kicker: Overline, uppercase, muted.
    expect(await style(hero.locator(".kicker"), [...TYPE, "text-transform", "color"]), metric).toEqual({ ...type(13, 16, 400, "0.78px"), "text-transform": "uppercase", color: MUTED });
    // The value block starts 8 px under the head, and its lines are 4 px apart.
    const parts = await hero.evaluate((card) => [...card.children].map((el) => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, cls: el.className }; }));
    expect(parts[1].top - parts[0].bottom, `${metric}: head to number`).toBe(8);
    for (let i = 2; i < parts.length; i++) expect(parts[i].top - parts[i - 1].bottom, `${metric}: above ${parts[i].cls}`).toBe(4);
    // The sentence in Body/Base in text, the small line in Body/Small muted.
    expect(await style(hero.getByTestId("previous-line"), ["font-size", "line-height", "font-weight", "color"]), metric).toEqual({ "font-size": "15px", "line-height": "24px", "font-weight": "400", color: TEXT });
    expect(await style(hero.getByTestId("difference"), ["font-size", "line-height", "font-weight", "color"]), metric).toEqual({ "font-size": "13px", "line-height": "16px", "font-weight": "400", color: MUTED });
  }
});

test("stats: Stat/Value numbers, centred, with Body/Small labels", async ({ page }) => {
  const stats = page.getByTestId("stats");
  expect(await style(stats.locator(".metric-value"), TYPE)).toEqual(type(20, 32, 500, "-0.4px"));
  expect(await style(stats.locator(".stat-label"), ["font-size", "line-height", "font-weight", "color"])).toEqual({ "font-size": "13px", "line-height": "16px", "font-weight": "400", color: MUTED });
  expect(await style(stats.locator(".stat"), ["text-align", "align-items"])).toEqual({ "text-align": "center", "align-items": "center" });
});

test("dot matrix: 10 px dots 2 px apart, at least 8 tall, labels 6 px below in Body/Small", async ({ page }) => {
  const matrix = page.getByTestId("dot-matrix");
  const dots = await matrix.locator("g[data-col='0'] circle").evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { w: r.width, h: r.height, top: r.top, bottom: r.bottom, x: r.left + r.width / 2 }; }).sort((a, b) => a.top - b.top));
  expect(dots.length).toBeGreaterThanOrEqual(8);
  for (const d of dots) expect([d.w, d.h]).toEqual([10, 10]);
  for (let i = 1; i < dots.length; i++) expect(dots[i].top - dots[i - 1].bottom).toBe(2);
  expect(Number(await matrix.getAttribute("data-rows"))).toBe(dots.length);
  const label = matrix.locator("text.matrix-label").first();
  expect(await style(label, ["font-size", "line-height", "font-weight"])).toEqual({ "font-size": "13px", "line-height": "16px", "font-weight": "400" });
  // The label's 16 px line starts 6 px under the last dot (its baseline is 12 px into that line) and ends the drawing.
  const svgTop = (await box(matrix)).y;
  const lastDot = dots.at(-1)!.bottom - svgTop;
  expect(Number(await label.getAttribute("y"))).toBe(lastDot + 6 + 12);
  expect(Number(await matrix.getAttribute("height"))).toBe(lastDot + 6 + 16);
  // Seven columns, evenly spread across the card's content.
  const xs = await matrix.locator("g[data-col]").evaluateAll((gs) => gs.map((g) => { const r = g.querySelector("circle")!.getBoundingClientRect(); return r.left + r.width / 2; }));
  expect(xs).toHaveLength(7);
  for (let i = 2; i < xs.length; i++) expect(Math.abs((xs[i] - xs[i - 1]) - (xs[1] - xs[0]))).toBeLessThan(0.5);
  // Legend: a 10 px dot, 8 px, a Body/Small label in muted.
  const item = page.getByTestId("matrix-block").locator(".legend li").first();
  expect(await style(item, ["column-gap", "font-size", "line-height", "color"])).toEqual({ "column-gap": "8px", "font-size": "13px", "line-height": "16px", color: MUTED });
  expect((await box(item.locator("circle"))).width).toBe(10);
});

test("line chart: a 160 px plot, 7 px points, a 10 px dot for now, two-line day labels", async ({ page }) => {
  await open(page, "week?m=speed");
  const chart = page.getByTestId("chart");
  const grid = await box(chart.locator("line.chart-grid"));
  const svg = await box(chart);
  // The plot is 160 high: from the 12 px top margin to the rule under it.
  expect(Math.round(grid.y + grid.height / 2 - svg.y)).toBe(12 + 160);
  // The scale column is at least 36 wide and the plot starts 8 px after it.
  expect(Math.round(grid.x - svg.x)).toBeGreaterThanOrEqual(36 + 8);
  expect(await style(chart.locator("text.chart-axis-y"), ["font-size", "line-height", "fill"])).toEqual({ "font-size": "13px", "line-height": "16px", fill: MUTED });
  expect((await box(chart.getByTestId("chart-now"))).width).toBe(10);
  if (await chart.getByTestId("chart-dot").count()) expect((await box(chart.getByTestId("chart-dot"))).width).toBe(7);
  expect(await style(chart.locator("text.chart-axis-x"), ["font-size", "font-weight", "fill"])).toEqual({ "font-size": "13px", "font-weight": "500", fill: TEXT });
  expect(await style(chart.locator("text.chart-axis-sub"), ["font-size", "font-weight", "fill"])).toEqual({ "font-size": "13px", "font-weight": "400", fill: MUTED });
  const y = async (cls: string) => Number(await chart.locator(`text.${cls}`).first().getAttribute("y"));
  expect(await y("chart-axis-sub") - await y("chart-axis-x")).toBe(16 + 2);
  await expect(chart.locator("text.chart-axis-x")).toHaveText(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
});

test("day-by-day rows: a 64 px label column, a 96 px right column, 12 px padding and gaps, rules between rows", async ({ page }) => {
  const rows = page.getByTestId("bucket-list").locator("li");
  await expect(rows).toHaveCount(7);
  const cols = await rows.first().evaluate((li) => [...li.children].map((c) => { const r = c.getBoundingClientRect(); return { left: r.left, width: r.width }; }));
  expect(cols.map((c) => c.width)).toEqual([64, 318 - 64 - 96 - 24, 96]);
  expect(cols[1].left - (cols[0].left + cols[0].width)).toBe(12);
  expect(await style(rows.nth(1), ["padding-top", "padding-bottom", "border-top-width", "border-top-color"]))
    .toEqual({ "padding-top": "12px", "padding-bottom": "12px", "border-top-width": "1px", "border-top-color": "rgba(43, 43, 43, 0.1)" });
  expect(await style(rows.first(), ["border-top-width"])).toEqual({ "border-top-width": "0px" });
  expect(await style(rows.first().locator(".bucket-name"), ["font-size", "line-height", "font-weight"])).toEqual({ "font-size": "15px", "line-height": "24px", "font-weight": "500" });
  expect(await style(rows.first().locator(".bucket-value"), ["font-size", "line-height", "font-weight", "color"])).toEqual({ "font-size": "15px", "line-height": "24px", "font-weight": "400", color: TEXT });
  expect(await style(rows.first().locator(".bucket-before"), ["font-size", "line-height", "color"])).toEqual({ "font-size": "13px", "line-height": "16px", color: MUTED });
  // More and less in one style (the spec's one deliberate difference from Figma): Body/Small in text.
  expect(await style(rows.first().locator(".bucket-diff"), ["font-size", "line-height", "font-weight", "color", "text-align"])).toEqual({ "font-size": "13px", "line-height": "16px", "font-weight": "400", color: TEXT, "text-align": "right" });
  // The day keeps its full name for assistive technology and as text.
  await expect(rows.first().locator(".bucket-name")).toHaveText(/^[A-Z][a-z]{2}, [A-Z][a-z]{2} \d+$/);
});

test("bottom nav: height 64, radius 32, 48 px round icon items, the active one dark; each keeps its name", async ({ page }) => {
  const nav = page.locator(".tabbar");
  expect((await box(nav)).height).toBe(64);
  expect(await style(nav, ["border-top-left-radius", "padding-left", "padding-right", "background-color", "box-shadow"])).toEqual({
    "border-top-left-radius": "32px", "padding-left": "8px", "padding-right": "8px", "background-color": WHITE,
    "box-shadow": "rgba(43, 43, 43, 0.05) 0px 0px 0px 1px, rgba(43, 43, 43, 0.05) 0px 2px 6px 0px, rgba(43, 43, 43, 0.16) 0px 10px 24px -6px",
  });
  const items = nav.locator("a");
  await expect(items).toHaveCount(4);
  for (const [i, name] of ["Live", "Trends", "Goals", "Walker"].entries()) {
    const item = items.nth(i);
    const b = await box(item);
    expect([b.width, b.height], name).toEqual([48, 48]);
    await expect(item, name).toHaveAccessibleName(name);
    await expect(item, name).toHaveAttribute("title", name);
    await expect(item, name).toHaveText("");
    const icon = await box(item.locator("svg"));
    expect([icon.width, icon.height], name).toEqual([24, 24]);
  }
  expect(await style(items.nth(1), ["background-color", "color", "border-top-left-radius"])).toEqual({ "background-color": TEXT, color: WHITE, "border-top-left-radius": "999px" });
  expect(await style(items.nth(0), ["background-color", "color"])).toEqual({ "background-color": "rgba(0, 0, 0, 0)", color: TEXT });
  await page.getByRole("link", { name: "Goals" }).click();
  await expect(page.getByTestId("goals-page")).toBeVisible();
  await expect(items.nth(2)).toHaveAttribute("aria-current", "page");
});

test("chips, the list row card, and the sidebar's text labels on a wide screen", async ({ page }) => {
  expect(await style(page.getByTestId("simulated-label"), ["background-color", "padding-top", "padding-left", "font-size", "line-height", "font-weight", "border-top-left-radius"]))
    .toEqual({ "background-color": "rgb(217, 249, 251)", "padding-top": "6px", "padding-left": "12px", "font-size": "13px", "line-height": "16px", "font-weight": "500", "border-top-left-radius": "999px" });
  await open(page, "latest");
  const row = page.getByTestId("latest-day-card");
  expect(await style(row, ["border-top-left-radius", "padding-left", "padding-top", "background-color"])).toEqual({ "border-top-left-radius": "24px", "padding-left": "12px", "padding-top": "0px", "background-color": WHITE });
  expect(await style(row.locator(".row-link"), ["padding-top", "padding-bottom"])).toEqual({ "padding-top": "12px", "padding-bottom": "12px" });
  expect(await style(row.locator(".row-title"), ["font-size", "line-height", "font-weight"])).toEqual({ "font-size": "17px", "line-height": "24px", "font-weight": "500" });
  expect((await box(row.locator("svg"))).width).toBe(16);
  await expect(row.getByRole("link")).toHaveAttribute("href", /^#\/day\/\d{4}-\d\d-\d\d$/);

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.locator(".sidenav a")).toHaveText(["Live", "Trends", "Goals", "Walker"]);
  await expect(page.locator(".tabbar")).toBeHidden();
  // The same card rules on the desktop layout.
  await open(page, `week/${fullWeeks(1)[0]}`);
  expect(await style(page.getByTestId("hero"), ["border-top-left-radius", "padding-left"])).toEqual({ "border-top-left-radius": "28px", "padding-left": "20px" });
  expect(await style(page.getByTestId("hero").locator(".metric-value"), TYPE)).toEqual(type(48, 48, 700, "-1.44px"));
});

test("every text in the app is one of the spec's type styles", async ({ page }) => {
  const STYLES = new Set(["500 34/40 -0.68", "500 22/28 -0.22", "700 48/48 -1.44", "500 32/40 -0.64", "500 20/32 -0.4", "500 17/24 0", "400 17/24 0", "500 15/24 0", "400 15/24 0",
    "500 15/16 0", "400 15/16 0", "500 13/16 0", "400 13/16 0", "400 13/16 0.78"]);
  const found = async () => page.evaluate(() => {
    const out = new Map<string, string>();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const el = n.parentElement!;
      if (!(n.textContent ?? "").trim() || el.closest(".sr-only, option, dialog:not([open]), noscript, script, style")) continue;
      const s = getComputedStyle(el);
      const key = `${s.fontWeight} ${parseFloat(s.fontSize)}/${parseFloat(s.lineHeight)} ${s.letterSpacing === "normal" ? 0 : parseFloat(s.letterSpacing)}`;
      if (!out.has(key)) out.set(key, `${el.tagName.toLowerCase()}.${el.getAttribute("class") ?? ""} "${(n.textContent ?? "").trim().slice(0, 24)}"`);
    }
    return [...out.entries()];
  });
  const week = fullWeeks(1)[0];
  for (const route of [`week/${week}`, `week/${week}?m=weight`, `week/${week}?m=speed`, "latest", dayWithData(), "month", "year", "custom", "goals", "walker"]) {
    await open(page, route);
    for (const view of route.includes("goals") || route.includes("walker") ? ["page"] : ["Chart", "Table"]) {
      if (view !== "page") await page.getByTestId("display-switch").getByRole("button", { name: view }).click();
      for (const [key, where] of await found()) expect(STYLES.has(key), `${route} (${view}): ${key} on ${where}`).toBe(true);
    }
    if (!/goals|walker/.test(route)) await page.getByTestId("display-switch").getByRole("button", { name: "Chart" }).click();
  }
});
