// Milestone 3 addition (Steven): the app grows from the phone layout to the desktop layout as the
// window widens. Acceptance check: at 390, 600, 768, 1024, 1280 and 1440 there is no horizontal
// scroll on any view with each metric selected, and the metric switch is reachable.
// Also checked at every size: no clipped or overlapping text, the chart fills its card (and follows
// it when the window is resized without a reload), and no lone narrow column on a wide screen.
// This file sets its own window sizes, so it runs once (in the "phone" project).

import { expect, test, type Page } from "@playwright/test";
import { addDays, clearUserData, fullWeeks, insertGoal, manifest, open, showAs, signIn, today, walkerId, withDb, withM } from "../support";

const WIDTHS = [390, 600, 768, 1024, 1280, 1440];
const METRICS = ["distance", "speed", "weight"];

test.beforeAll(async () => {
  // The fullest pages: a goal in the week shown and a baseline.
  const [w1] = fullWeeks(1);
  await withDb(async (d) => {
    await clearUserData(d);
    await insertGoal(d, { start: w1, end: addDays(w1, 6), target: 110, direction: "at_or_under" });
    await insertGoal(d, { start: addDays(today(), -3), end: addDays(today(), 3), target: 108, direction: "at_or_under" });
    await d.query("insert into public.baselines (walker_id, name, start_date, end_date, is_active) values ($1, 'First month', $2, $3, true)",
      [walkerId(), manifest().start_date, addDays(manifest().start_date, 29)]);
  });
});
test.afterAll(() => withDb((d) => clearUserData(d)));

/** Latest, Day, Week, Month, Year, Custom range, and the two-range comparison. */
function views(): string[] {
  const t = today();
  return ["latest", `day/${addDays(t, -1)}`, `week/${fullWeeks(1)[0]}`, "week", "month", "year", "custom",
    `custom/${addDays(t, -27)}/${t}?b=${addDays(t, -55)}_${addDays(t, -28)}`];
}

async function resize(page: Page, width: number) {
  await page.setViewportSize({ width, height: 900 });
  // The chart redraws from a ResizeObserver: wait until it has taken its card's width.
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

/** Everything that can go wrong with the layout at one size. Returns a list of problems. */
function problems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const vw = document.documentElement.clientWidth;
    const name = (el: Element) => `${el.tagName.toLowerCase()}.${String(el.getAttribute("class") ?? "").split(" ")[0]}[${(el.textContent ?? "").trim().slice(0, 24)}]`;
    const shown = (el: Element) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none"; };

    // 1. No horizontal scroll, and nothing sticking out of the window.
    if (document.documentElement.scrollWidth > vw) out.push(`the page scrolls sideways: ${document.documentElement.scrollWidth} > ${vw}`);
    for (const el of document.querySelectorAll("body *")) {
      if (!shown(el) || el.closest(".sr-only")) continue;
      const r = el.getBoundingClientRect();
      if (r.right > vw + 1 || r.left < -1) out.push(`wider than the window: ${name(el)}`);
    }

    // 2. No clipped text: nothing holds more than it shows, and no table needs to scroll.
    for (const el of document.querySelectorAll("main *, .sidebar *, .tabbar *")) {
      if (!shown(el) || el.closest(".sr-only, svg") || el.tagName === "SELECT" || el.tagName === "INPUT") continue;
      const s = getComputedStyle(el);
      if (s.display === "inline") continue;
      if (el.scrollWidth > el.clientWidth + 1 && s.overflowX !== "visible") out.push(`clipped: ${name(el)}`);
      if (el.scrollWidth > el.clientWidth + 1 && el.matches("p, h1, h2, h3, li, td, th, dt, dd, a, button, span")) out.push(`text spills out of ${name(el)}`);
    }

    // 3. No overlapping text: chart labels, pills, and the cells of each table row.
    const overlap = (a: DOMRect, b: DOMRect) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
    const groups: Element[][] = [
      [...document.querySelectorAll("svg[data-testid=chart] text.chart-axis-x")],
      [...document.querySelectorAll("svg[data-testid=chart] text.chart-axis-y")],
      ...[...document.querySelectorAll(".pills, .kicker-row, .datenav, .page-head, .tabbar, .legend, .stats")].map((g) => [...g.children]),
      ...[...document.querySelectorAll("table tr")].map((tr) => [...tr.children].map((c) => {
        // The text itself, not the cell box.
        const range = document.createRange(); range.selectNodeContents(c); return Object.assign(c, { __r: range.getBoundingClientRect() });
      })),
    ];
    for (const group of groups) {
      const boxes = group.filter(shown).map((el) => ({ el, r: ((el as unknown as { __r?: DOMRect }).__r ?? el.getBoundingClientRect()) }));
      for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
        if (boxes[i].r.width > 0 && boxes[j].r.width > 0 && overlap(boxes[i].r, boxes[j].r)) out.push(`overlapping: ${name(boxes[i].el)} and ${name(boxes[j].el)}`);
      }
    }
    // Axis labels stay inside the chart.
    for (const svg of document.querySelectorAll("svg[data-testid=chart]")) {
      const box = svg.getBoundingClientRect();
      for (const t of svg.querySelectorAll("text")) {
        const r = t.getBoundingClientRect();
        if (r.left < box.left - 1 || r.right > box.right + 1) out.push(`chart label outside the chart: ${t.textContent}`);
      }
      // 4. The chart fills its card: as wide as the card's content box, to the pixel.
      const card = svg.closest(".card") as HTMLElement;
      const cs = getComputedStyle(card);
      const inner = card.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      if (Math.abs(box.width - inner) > 1.5) out.push(`the chart is ${Math.round(box.width)} wide in a card with room for ${Math.round(inner)}`);
    }

    // 5. No lone narrow column on a wide screen: the content uses the room it is given.
    const main = document.querySelector("main") as HTMLElement;
    const sidebar = document.querySelector(".sidebar");
    const room = vw - (sidebar && shown(sidebar) ? sidebar.getBoundingClientRect().width : 0);
    const cards = [...document.querySelectorAll("main .card, main .stats")].filter(shown).map((c) => c.getBoundingClientRect());
    if (cards.length) {
      const used = Math.max(...cards.map((c) => c.right)) - Math.min(...cards.map((c) => c.left));
      if (vw >= 600 && used < room * 0.8) out.push(`the content is ${Math.round(used)} wide with ${Math.round(room)} of room`);
      if (vw >= 600 && used < 520) out.push(`a phone-width column (${Math.round(used)}) on a ${vw} window`);
    }
    if (main.getBoundingClientRect().width > vw) out.push("main is wider than the window");
    return [...new Set(out)];
  });
}

/** The metric switch can be seen, is not covered, and each choice is a link the keyboard can focus. */
async function switchReachable(page: Page, what: string) {
  const sw = page.getByTestId("metric-switch");
  await expect(sw, what).toBeVisible();
  const state = await sw.evaluate(async (el) => {
    el.scrollIntoView({ block: "center" });
    await new Promise((r) => requestAnimationFrame(r));
    return [...el.querySelectorAll("a")].map((a) => {
      const r = a.getBoundingClientRect();
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      a.focus();
      return {
        text: a.textContent, href: a.getAttribute("href"), w: r.width, h: r.height,
        inWindow: r.left >= 0 && r.right <= window.innerWidth && r.top >= 0 && r.bottom <= window.innerHeight,
        onTop: top === a || a.contains(top), focused: document.activeElement === a, tab: a.tabIndex,
      };
    });
  });
  expect(state.map((s) => s.text), what).toEqual(["Distance", "Speed", "Weight", "Activity"]);
  for (const s of state) {
    expect(s.inWindow, `${what}: ${s.text} is inside the window`).toBe(true);
    expect(s.onTop, `${what}: ${s.text} is not covered`).toBe(true);
    expect(s.focused && s.tab >= 0, `${what}: ${s.text} takes keyboard focus`).toBe(true);
    expect(s.h, `${what}: ${s.text} is tall enough to tap`).toBeGreaterThanOrEqual(24);
    expect(s.w, `${what}: ${s.text} is wide enough to tap`).toBeGreaterThanOrEqual(44);
    expect(s.href, `${what}: ${s.text} is a link`).toMatch(/^#\//);
  }
}

for (const metric of METRICS) {
  test(`every view with ${metric} selected, at 390, 600, 768, 1024, 1280 and 1440: no horizontal scroll, the switch reachable, nothing clipped or overlapping`, async ({ page }) => {
    test.setTimeout(120_000);
    await signIn(page);
    for (const route of views()) {
      await open(page, withM(route, metric));
      // One load, then the window is dragged through every size: the layout and the chart follow.
      for (const width of [...WIDTHS, 390]) {
        await resize(page, width);
        const what = `${withM(route, metric)} at ${width}`;
        await expect(page.getByTestId("metric-switch").locator("[aria-current=page]"), what).toHaveText(metric[0].toUpperCase() + metric.slice(1));
        await expect.poll(() => problems(page), what).toEqual([]);
        await switchReachable(page, what);
      }
      // And as a table, at every size.
      await showAs(page, "Table");
      for (const width of WIDTHS) {
        await resize(page, width);
        await expect.poll(() => problems(page), `${withM(route, metric)} (table) at ${width}`).toEqual([]);
      }
      await showAs(page, "Chart");
    }
  });
}

test("Goals, Walker and the sign-in page at every size", async ({ page }) => {
  await page.goto("./");
  await expect(page.getByTestId("login-card")).toBeVisible();
  for (const width of WIDTHS) {
    await resize(page, width);
    const scroll = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(scroll, `login at ${width}`).toBeLessThanOrEqual(0);
  }
  await signIn(page);
  for (const route of ["goals", "walker"]) {
    await open(page, route);
    for (const width of WIDTHS) {
      await resize(page, width);
      await expect.poll(() => problems(page), `${route} at ${width}`).toEqual([]);
    }
  }
});

test("the layout steps: one column, then a row of stats and paired cards, then the sidebar with the stats beside the headline, then the chart beside the side cards", async ({ page }) => {
  await signIn(page);
  await open(page, `week/${fullWeeks(1)[0]}?m=weight`);
  const layout = () => page.evaluate(() => {
    const box = (s: string) => { const el = document.querySelector(s); return el ? el.getBoundingClientRect() : null; };
    const shown = (s: string) => { const el = document.querySelector(s); return !!el && getComputedStyle(el).display !== "none"; };
    const stats = [...document.querySelectorAll(".stats .stat")].map((e) => Math.round(e.getBoundingClientRect().top));
    const side = [...document.querySelectorAll(".side > .card")].map((e) => Math.round(e.getBoundingClientRect().left));
    const chart = box("[data-testid=chart-card]")!;
    const sideBox = box(".side")!;
    return {
      tabbar: shown(".tabbar"), sidebar: shown(".sidebar"), statRows: new Set(stats).size, sideColumns: new Set(side).size,
      sideBesideChart: sideBox.left >= chart.right - 1, chartWidth: Math.round(box("svg[data-testid=chart]")!.width), cardWidth: Math.round(chart.width),
    };
  });
  const seen: Record<number, Awaited<ReturnType<typeof layout>>> = {};
  for (const width of WIDTHS) { await resize(page, width); seen[width] = await layout(); }

  for (const w of [390, 600]) expect(seen[w], String(w)).toMatchObject({ tabbar: true, sidebar: false, statRows: 2, sideColumns: 1, sideBesideChart: false });
  expect(seen[768]).toMatchObject({ tabbar: true, sidebar: false, statRows: 1, sideColumns: 2, sideBesideChart: false });
  // From 1024 the stats sit beside the headline (12-polish.spec.ts): two by two, then in one row from 1280.
  expect(seen[1024]).toMatchObject({ tabbar: false, sidebar: true, statRows: 2, sideColumns: 2, sideBesideChart: false });
  for (const w of [1280, 1440]) expect(seen[w], String(w)).toMatchObject({ tabbar: false, sidebar: true, statRows: 1, sideColumns: 1, sideBesideChart: true });

  // The chart resizes with its card at every step, and is never squeezed below a phone's width.
  for (const w of WIDTHS) {
    expect(seen[w].cardWidth - seen[w].chartWidth, `${w}: chart fills the card`).toBe(40);
    expect(seen[w].chartWidth, `${w}: chart width`).toBeGreaterThanOrEqual(318);
  }
  expect(seen[600].chartWidth).toBeGreaterThan(seen[390].chartWidth);
  expect(seen[768].chartWidth).toBeGreaterThan(seen[600].chartWidth);
  expect(seen[1440].chartWidth).toBeGreaterThan(seen[1280].chartWidth);
});

test("the layout check itself catches a card that is too wide, clipped text and overlapping labels", async ({ page }) => {
  await signIn(page);
  await open(page, `week/${fullWeeks(1)[0]}?m=weight`);
  await resize(page, 390);
  expect(await problems(page)).toEqual([]);
  const broken = async (css: string) => {
    const style = await page.addStyleTag({ content: css });
    // The chart redraws from a ResizeObserver: let it, or a narrowed chart is read at its old width.
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const found = await problems(page);
    await style.evaluate((el) => (el as Element).remove());
    return found.join("\n");
  };
  expect(await broken(".chart-card{width:520px}")).toMatch(/scrolls sideways|wider than the window/);
  expect(await broken(".hero-line{white-space:nowrap;overflow:hidden;width:120px}")).toMatch(/clipped/);
  expect(await broken("svg[data-testid=chart] text.chart-axis-x{font-size:40px}")).toMatch(/overlapping/);
  expect(await broken(".chart{width:200px}")).toMatch(/the chart is \d+ wide/);
  await resize(page, 1440);
  expect(await broken(".main{max-width:560px}")).toMatch(/of room|phone-width column/);
});
