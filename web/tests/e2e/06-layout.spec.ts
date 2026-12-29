// Acceptance check: "Works on a phone-size screen" (390 wide: no sideways scroll, every control
// reachable). The same checks run at 1440, plus that the wide layout is not a stretched phone column.
// Also here: keyboard use and text contrast (plan section 8, "Other behavior").

import { expect, test, type Page } from "@playwright/test";
import { addDays, clearUserData, fullWeeks, insertGoal, manifest, open, signIn, today, walkerId, withDb } from "../support";

const isWide = () => test.info().project.name.endsWith("wide");

test.beforeAll(async () => {
  // The fullest pages: goals in several states and a baseline.
  const [w1, w2] = fullWeeks(2);
  await withDb(async (d) => {
    await clearUserData(d);
    await insertGoal(d, { start: addDays(today(), -3), end: addDays(today(), 3), target: 108, direction: "at_or_under" });
    await insertGoal(d, { start: w1, end: addDays(w1, 6), target: 110, direction: "at_or_under" });
    await insertGoal(d, { start: w2, end: addDays(w2, 6), target: 104, direction: "at_least" });
    await d.query("insert into public.baselines (walker_id, name, start_date, end_date, is_active) values ($1, 'First month', $2, $3, true)",
      [walkerId(), manifest().start_date, addDays(manifest().start_date, 29)]);
  });
});
test.afterAll(() => withDb((d) => clearUserData(d)));

function routes() {
  const t = today();
  return ["latest", `day/${addDays(t, -1)}`, "week", `week/${fullWeeks(1)[0]}`, "month", "year", "custom",
    `custom/${addDays(t, -27)}/${t}?b=${addDays(t, -55)}_${addDays(t, -28)}`, "goals", "walker"];
}

/** Controls a person can use: links, buttons, inputs, selects. Chart columns are checked apart. */
const CONTROLS = "a[href], button, input, select, textarea, [role=button]:not(.chart-hit)";

async function checkPage(page: Page, route: string) {
  // 1. Nothing is wider than the screen.
  const overflow = await page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const scrollers = (el: Element | null): boolean => {
      for (let p = el?.parentElement; p; p = p.parentElement) {
        const o = getComputedStyle(p).overflowX;
        if (o === "auto" || o === "scroll" || o === "hidden") return true;
      }
      return false;
    };
    const wide = [...document.querySelectorAll("body *")].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && (r.right > vw + 1 || r.left < -1) && !scrollers(el) && !el.closest(".sr-only");
    }).map((el) => `${el.tagName}.${el.className}`.slice(0, 80));
    return { scrollWidth: document.documentElement.scrollWidth, vw, wide };
  });
  expect(overflow.scrollWidth, `${route}: page scrolls sideways`).toBeLessThanOrEqual(overflow.vw);
  expect(overflow.wide, `${route}: wider than the screen`).toEqual([]);

  // 2. Tables that scroll inside their card must not need it at these sizes.
  const tables = await page.evaluate(() => [...document.querySelectorAll(".table-wrap, table")].filter((t) => t.scrollWidth > t.clientWidth + 1).length);
  expect(tables, `${route}: a table is cut off`).toBe(0);

  // 3. Every control can be brought on screen and is not covered by anything (such as the tab bar).
  const problems = await page.evaluate(async (selector) => {
    const out: string[] = [];
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
    };
    const name = (el: Element) => `${el.tagName.toLowerCase()}[${el.getAttribute("data-testid") ?? el.getAttribute("aria-label") ?? (el.textContent ?? "").trim().slice(0, 30)}]`;
    for (const el of [...document.querySelectorAll(selector)]) {
      if (!visible(el) || el.closest("dialog:not([open])")) continue;
      const fixed = el.closest(".tabbar, .sidebar");
      if (!fixed) el.scrollIntoView({ block: "center", inline: "nearest" });
      await new Promise((r) => requestAnimationFrame(r));
      const r = el.getBoundingClientRect();
      if (r.left < -0.5 || r.right > window.innerWidth + 0.5 || r.top < -0.5 || r.bottom > window.innerHeight + 0.5) { out.push(`off screen: ${name(el)}`); continue; }
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      const ok = top && (el.contains(top) || top.contains(el) || top.closest("label")?.contains(el));
      if (!ok) out.push(`covered: ${name(el)} by ${top ? name(top) : "nothing"}`);
      // Big enough to hit (WCAG 2.2 target size, 24 px), counting the label of a checkbox or radio.
      const target = (el as HTMLInputElement).type === "checkbox" || (el as HTMLInputElement).type === "radio" ? el.closest("label") ?? el : el;
      const tr = target.getBoundingClientRect();
      if (tr.height < 24 || tr.width < 24) out.push(`small target: ${name(el)} ${Math.round(tr.width)}x${Math.round(tr.height)}`);
    }
    // At the very bottom of the page, the last content is above the tab bar.
    window.scrollTo(0, document.documentElement.scrollHeight);
    await new Promise((r) => requestAnimationFrame(r));
    const bar = document.querySelector(".tabbar");
    if (bar && visible(bar)) {
      const barTop = bar.getBoundingClientRect().top;
      const last = [...document.querySelectorAll("main *")].filter(visible).at(-1);
      if (last && last.getBoundingClientRect().bottom > barTop + 0.5) out.push(`the end of the page stays under the tab bar: ${name(last)}`);
    }
    window.scrollTo(0, 0);
    return out;
  }, CONTROLS);
  expect(problems, route).toEqual([]);

  // 4. Text contrast: 4.5 to 1, or 3 to 1 for large text (WCAG AA).
  const lowContrast = await page.evaluate(() => {
    const parse = (c: string) => { const m = c.match(/[\d.]+/g)!.map(Number); return { r: m[0], g: m[1], b: m[2], a: m[3] ?? 1 }; };
    const lum = ({ r, g, b }: { r: number; g: number; b: number }) => {
      const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const background = (el: Element) => {
      for (let p: Element | null = el; p; p = p.parentElement) {
        const c = parse(getComputedStyle(p).backgroundColor);
        if (c.a > 0.99) return c;
      }
      return { r: 245, g: 245, b: 245, a: 1 };
    };
    const out: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const el = n.parentElement!;
      if (!(n.textContent ?? "").trim() || el.closest(".sr-only, svg, option, dialog:not([open])")) continue;
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      if (r.width === 0 || s.visibility === "hidden" || (el as HTMLButtonElement).disabled) continue;
      const fg = parse(s.color);
      const bg = background(el);
      const mix = { r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a) };
      const [hi, lo] = [lum(mix), lum(bg)].sort((a, b) => b - a);
      const ratio = (hi + 0.05) / (lo + 0.05);
      const px = parseFloat(s.fontSize);
      const large = px >= 24 || (px >= 18.66 && Number(s.fontWeight) >= 700);
      if (ratio < (large ? 3 : 4.5)) out.push(`${ratio.toFixed(2)} "${(n.textContent ?? "").trim().slice(0, 30)}" ${s.color}`);
    }
    return [...new Set(out)];
  });
  expect(lowContrast, `${route}: low contrast text`).toEqual([]);

  // 5. Chart text is readable too: SVG labels at 4.5 to 1 against the white card (text only, not the teal line).
  const svgText = await page.evaluate(() => [...document.querySelectorAll("svg text")].map((t) => getComputedStyle(t).fill).filter((v, i, a) => a.indexOf(v) === i));
  for (const fill of svgText) {
    const [r, g, b] = fill.match(/[\d.]+/g)!.map(Number);
    const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    const l = 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    expect(1.05 / (l + 0.05), `${route}: chart label ${fill}`).toBeGreaterThanOrEqual(4.5);
  }
}

test("every page: no sideways scroll, every control reachable and not covered, readable contrast", async ({ page }) => {
  await signIn(page);
  for (const route of routes()) {
    await open(page, route);
    await checkPage(page, route);
    if (!/goals|walker/.test(route)) {
      await page.getByTestId("display-switch").getByRole("button", { name: "Table" }).click();
      await checkPage(page, `${route} (table)`);
      await page.getByTestId("display-switch").getByRole("button", { name: "Chart" }).click();
    }
  }
  // The forms and the dialog, opened.
  await open(page, "walker");
  await page.getByTestId("baseline-add").click();
  await checkPage(page, "walker (baseline form)");
  await page.getByTestId("zero-open").click();
  await expect(page.getByTestId("zero-dialog")).toBeVisible();
  const dialog = await page.getByTestId("zero-dialog").boundingBox();
  const viewport = page.viewportSize()!;
  expect(dialog!.x).toBeGreaterThanOrEqual(0);
  expect(dialog!.x + dialog!.width).toBeLessThanOrEqual(viewport.width);
  expect(dialog!.y + dialog!.height).toBeLessThanOrEqual(viewport.height);
  await page.getByTestId("zero-cancel").click();
});

test("the sign-in page fits too", async ({ page }) => {
  await page.goto("./");
  await expect(page.getByTestId("login-card")).toBeVisible();
  await checkPage(page, "login");
});

test("the layout for this size: tab bar on a phone, sidebar and columns on a wide screen", async ({ page }) => {
  await signIn(page);
  await open(page, `week/${fullWeeks(1)[0]}?m=weight`);
  const box = async (selector: string) => page.locator(selector).first().boundingBox();
  if (isWide()) {
    await expect(page.locator(".sidebar")).toBeVisible();
    await expect(page.locator(".tabbar")).toBeHidden();
    const sidebar = (await box(".sidebar"))!;
    const main = (await box("main"))!;
    expect(sidebar.x).toBe(0);
    expect(main.x).toBeGreaterThanOrEqual(sidebar.x + sidebar.width);
    // Not a stretched phone column: cards sit side by side, and none runs the full width of the screen.
    const cards = await page.locator("main .card").evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; }));
    const sideBySide = cards.some((a) => cards.some((b) => b.x >= a.x + a.w && b.y < a.y + a.h && b.y + b.h > a.y));
    expect(sideBySide, "cards side by side").toBe(true);
    expect(new Set(cards.map((c) => Math.round(c.x))).size).toBeGreaterThanOrEqual(2);
    // Lines of text stay readable: no paragraph wider than about 90 characters.
    for (const route of ["week", "goals", "walker"]) {
      await open(page, route);
      // Width in em of every paragraph long enough to fill its line (60 em is about 110 characters).
      const longest = await page.locator("main p").evaluateAll((ps) => Math.max(0, ...ps.filter((p) => (p.textContent ?? "").length > 90)
        .map((p) => p.getBoundingClientRect().width / parseFloat(getComputedStyle(p).fontSize))));
      expect(longest, route).toBeLessThanOrEqual(60);
    }
    await open(page, `week/${fullWeeks(1)[0]}?m=weight`);
    // The chart is given the room: wider than on a phone, and wider than it is tall.
    const chart = (await box("[data-testid=chart-card] svg"))!;
    expect(chart.width).toBeGreaterThan(500);
    expect(chart.width).toBeGreaterThan(chart.height * 1.5);
  } else {
    await expect(page.locator(".tabbar")).toBeVisible();
    await expect(page.locator(".sidebar")).toBeHidden();
    const bar = (await box(".tabbar"))!;
    expect(bar.y + bar.height).toBeLessThanOrEqual(844);
    expect(bar.x).toBeGreaterThanOrEqual(0);
    expect(bar.x + bar.width).toBeLessThanOrEqual(390);
    // One column: no card beside another.
    const cards = await page.locator("main .card").evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { x: r.left, w: r.width }; }));
    for (const c of cards) expect(c.x + c.w).toBeLessThanOrEqual(390);
    expect(new Set(cards.map((c) => Math.round(c.x))).size).toBe(1);
    // The pounds lead: the average is the first number on the page and the largest text.
    const sizes = await page.locator(".metric-value").evaluateAll((els) => els.map((e) => parseFloat(getComputedStyle(e).fontSize)));
    expect(sizes[0]).toBe(Math.max(...sizes));
    expect((await box("[data-testid=avg-weight]"))!.y).toBeLessThan(844);
  }
});

test("keyboard: every control takes focus with a visible ring, and a chart day opens with Enter", async ({ page }) => {
  await signIn(page);
  await open(page, `week/${fullWeeks(1)[0]}`);
  // Tab through the whole page; collect what took focus.
  const seen: string[] = [];
  const noRing: string[] = [];
  for (let i = 0; i < 120; i++) {
    await page.keyboard.press("Tab");
    const info = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      const s = getComputedStyle(el);
      return { id: el.getAttribute("data-testid") ?? el.getAttribute("aria-label") ?? el.textContent?.trim().slice(0, 30) ?? el.tagName, ring: s.outlineStyle !== "none" && parseFloat(s.outlineWidth) >= 2 };
    });
    if (!info) continue;
    if (seen.at(-1) === info.id) continue; // a date field has three stops: month, day, year
    if (info.id === seen[0]) break; // back at the start
    seen.push(info.id);
    if (!info.ring) noRing.push(info.id);
  }
  expect(noRing).toEqual([]);
  const expectedCount = await page.evaluate((selector) => [...document.querySelectorAll(selector + ", .chart-hit")].filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && getComputedStyle(el).visibility !== "hidden" && !(el as HTMLButtonElement).disabled && !el.closest("dialog:not([open])") && (el as HTMLElement).tabIndex >= 0;
  }).length, CONTROLS);
  expect(seen.length, `focused: ${seen.join(" | ")}`).toBeGreaterThanOrEqual(expectedCount);

  // A day on the chart, chosen with the keyboard, lists that day's walks.
  const day = addDays(fullWeeks(1)[0], 2);
  const hit = page.locator(".chart-hit").nth(2);
  await hit.focus();
  await page.keyboard.press("Enter");
  await expect(hit).toHaveAttribute("aria-pressed", "true");
  const walks = manifest().days.find((d) => d.date === day)!.walks.length;
  await expect(page.getByTestId("walks-card").locator("tbody tr")).toHaveCount(walks);
});
