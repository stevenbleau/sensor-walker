// Activity, the fourth choice of the metric switch on Trends (Steven, 2026-12-29): the time of
// activity, the number of sessions, and each session. Runs at 390 wide and at 1440 wide.
// Checks covered here:
//   1. Activity can be chosen on Trends, and the choice (m=activity) survives a reload and moving between periods.
//   2. On a day, the headline time equals the sum of the listed sessions' lengths, the number of
//      sessions equals the number of rows, and each row shows the manifest's figures for that walk.
//   3. Week, month and year show the chart of walking time and the count; choosing a day lists its
//      sessions, choosing a month opens it.
//   4. A period with nothing recorded says "No sessions recorded" and shows no number.
//   5. The simulated-data tag is there; no goal, baseline, "enough data" note or judging word appears.
//   6. Nothing is clipped or runs off the window; the screenshots are saved for looking at.
// Expected numbers are worked out here from the simulator's manifest, never with the app's own code.
// A session is one stored walk, so a day's sessions are the manifest's walks of that day.

import { expect, test, type Locator, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  addDays, clearUserData, distance, duration, emptyWeek, fullWeeks, inList, insertGoal, JUDGING, listUnit, manifest, open, reportDir, settled, showAs, signIn, today,
  walkerId, withDb, ZONE, type ManifestDay, type ManifestWalk,
} from "../support";

test.beforeAll(() => withDb((d) => clearUserData(d)));
test.afterAll(() => withDb((d) => clearUserData(d)));
test.beforeEach(async ({ page }) => { await signIn(page); });

const size = () => (test.info().project.name.endsWith("wide") ? "wide" : "phone");
const A = (route: string) => `${route}${route.includes("?") ? "&" : "?"}m=activity`;
const monthStart = (d: string) => d.slice(0, 8) + "01";
const monthEnd = (d: string) => addDays(monthStart(addDays(monthStart(d), 32)), -1);
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The text ends with this (a row's figure follows a few words that only a screen reader hears). */
const ends = (s: string) => new RegExp(`${esc(s)}$`);

/** Hours and minutes, by hand: "1 h 12 min", "8 min", "under 1 min". */
function activityTime(seconds: number): string {
  if (seconds <= 0) return "0 min";
  if (seconds < 60) return "under 1 min";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60), m = minutes % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}
const sessionsText = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "session" : "sessions"}`;
/** "8:12 am" in the walker's time zone. */
/** One session's length to the second, by hand: "40 s", "3 min 40 s", "3 min", "1 h 2 min 5 s". */
function rowLength(seconds: number): string {
  const h = Math.floor(seconds / 3600), m = Math.floor((seconds % 3600) / 60), sec = seconds % 60;
  const parts: string[] = [];
  if (h) parts.push(`${h} h`);
  if (m) parts.push(`${m} min`);
  if (sec || seconds === 0) parts.push(`${sec} s`);
  return parts.join(" ");
}
/** Such a text read back into seconds: what a person adding up the rows would get. */
function secondsShown(text: string): number {
  const part = (unit: string) => Number(new RegExp(`(\\d+) ${unit}\\b`).exec(text)?.[1] ?? 0);
  return part("h") * 3600 + part("min") * 60 + part("s");
}

function startTime(iso: string): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: ZONE(), hour: "numeric", minute: "2-digit", hour12: true }).formatToParts(new Date(iso));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("hour")}:${get("minute")} ${get("dayPeriod").toLowerCase()}`;
}

interface Sums { walks: ManifestWalk[]; seconds: number; inUse: number; longest: number; distanceMm: number; daysWith: number; hasData: boolean }
function sums(start: string, end: string): Sums {
  const days = manifest().days.filter((d) => d.date >= start && d.date <= end);
  const walks = days.flatMap((d) => d.walks);
  return {
    walks, seconds: walks.reduce((s, w) => s + w.walking_seconds, 0), inUse: days.reduce((s, d) => s + d.active_seconds, 0),
    longest: Math.max(0, ...walks.map((w) => w.walking_seconds)), distanceMm: walks.reduce((s, w) => s + w.distance_mm, 0),
    daysWith: days.filter((d) => d.walks.length > 0).length, hasData: days.some((d) => d.samples > 0),
  };
}
const dayOf = (date: string) => manifest().days.find((d) => d.date === date) as ManifestDay;
/** A finished day with several walks. */
const busyDay = () => manifest().days.filter((d) => d.kind === "normal" && d.date < today() && d.walks.length > 2).at(-1) as ManifestDay;

const num = async (el: Locator) => Number(await el.getAttribute("data-value"));

/** The headline card and the tiles against the manifest's sums. */
async function expectHeadline(page: Page, e: Sums, o: { days?: number } = {}) {
  const hero = page.getByTestId("hero");
  await expect(hero.locator(".kicker")).toContainText(/^activity/i);
  const time = hero.getByTestId("activity-time");
  await expect(time.locator("xpath=..")).toHaveText(activityTime(e.seconds).replace(/ (min|h)$/, "$1"));
  expect(await num(time)).toBe(e.seconds);
  await expect(hero.getByTestId("activity-count")).toHaveText(sessionsText(e.walks.length).replace(" ", "\u00a0"));
  expect(await num(hero.getByTestId("activity-count"))).toBe(e.walks.length);
  // The second figure is named for what it is, and is the summaries' time in use.
  await expect(hero.getByTestId("activity-in-use")).toHaveText(`Time in use, standing included: ${activityTime(e.inUse)}.`);
  expect(await num(hero.getByTestId("activity-in-use"))).toBe(e.inUse);

  await expect(page.getByTestId("stat-sessions")).toHaveText(e.walks.length.toLocaleString("en-US"));
  expect(await num(page.getByTestId("stat-sessions"))).toBe(e.walks.length);
  await expect(page.getByTestId("stat-average-session").locator("xpath=..")).toHaveText(duration(e.seconds / e.walks.length).replace(/ (min|h|s)$/, "$1"));
  expect(Math.abs(await num(page.getByTestId("stat-average-session")) - e.seconds / e.walks.length)).toBeLessThan(1e-9);
  await expect(page.getByTestId("stat-longest-session").locator("xpath=..")).toHaveText(duration(e.longest).replace(/ (min|h|s)$/, "$1"));
  expect(await num(page.getByTestId("stat-longest-session"))).toBe(e.longest);
  if (o.days !== undefined) {
    await expect(page.getByTestId("stat-days").locator("xpath=..")).toHaveText(`${e.daysWith}of ${o.days}`);
  }
}

/** The listed sessions against the manifest's walks of that day, figure by figure. */
async function expectSessions(page: Page, walks: ManifestWalk[]) {
  const card = page.getByTestId("sessions-card");
  const rows = card.getByTestId("session-row");
  await expect(rows).toHaveCount(walks.length);
  await expect(card.getByTestId("sessions-count")).toHaveText(sessionsText(walks.length));
  const unit = listUnit(walks.map((w) => w.distance_mm));
  for (const [i, w] of walks.entries()) {
    const row = rows.nth(i);
    await expect(row.locator(".session-start")).toHaveText(ends(startTime(w.started_at)));
    await expect(row.locator("[data-col=length]")).toHaveText(ends(rowLength(w.walking_seconds)));
    expect(await num(row.locator("[data-col=length]"))).toBe(w.walking_seconds);
    await expect(row.locator("[data-col=distance]")).toHaveText(ends(inList(w.distance_mm, unit)));
    const mph = (w.distance_mm / w.walking_seconds) * 3600 / 1_609_344;
    await expect(row.locator("[data-col=speed]")).toHaveText(ends(`${mph.toFixed(1)} mph`));
    await expect(row.locator("[data-col=weight]")).toHaveText(ends(`${(w.weight_sum_lb / w.walking_seconds).toFixed(1)} lb`));
  }
}

interface Bar { key: string; value: number | null; seconds: number | null; label: string }
async function bars(page: Page): Promise<{ unit: string; bars: Bar[] }> {
  const svg = page.getByTestId("activity-chart");
  await expect(svg).toHaveAttribute("data-variant", "bars");
  const list = await svg.locator("rect.chart-hit").evaluateAll((els) => els.map((el) => {
    const n = (name: string) => { const v = el.getAttribute(name); return v === null || v === "" ? null : Number(v); };
    return { key: el.getAttribute("data-key") as string, value: n("data-value"), seconds: n("data-seconds"), label: el.getAttribute("aria-label") as string };
  }));
  return { unit: (await svg.getAttribute("data-unit")) as string, bars: list };
}

/** Every bar of the chart against the manifest: walking time of the bucket's sessions; no data is a gap. */
async function expectChart(page: Page, ranges: [string, string][]) {
  const expected = ranges.map(([a, b]) => sums(a, b));
  const chart = await bars(page);
  const largest = Math.max(0, ...expected.map((e) => e.seconds));
  const unit = largest / 60 >= 120 ? "h" : "min";
  expect(chart.unit).toBe(unit);
  expect(chart.bars).toHaveLength(ranges.length);
  expected.forEach((e, i) => {
    const what = `bucket ${ranges[i][0]}`;
    if (ranges[i][0] > today() || !e.hasData) {
      expect(chart.bars[i].value, what).toBeNull();
      expect(chart.bars[i].label, what).toMatch(ranges[i][0] > today() ? /: not yet\./ : /: no data\./);
    } else {
      expect(chart.bars[i].seconds, what).toBe(e.seconds);
      expect(Math.abs((chart.bars[i].value as number) - e.seconds / (unit === "h" ? 3600 : 60)), what).toBeLessThan(1e-9);
      if (e.walks.length) expect(chart.bars[i].label, what).toContain(`: ${activityTime(e.seconds)} in ${sessionsText(e.walks.length)}.`);
    }
  });
  // The drawn bars are the buckets that have a value.
  await expect(page.getByTestId("activity-chart").getByTestId("chart-bar")).toHaveCount(chart.bars.filter((b) => b.value !== null).length);
}

/** Nothing sticks out of the window, no text is cut off, and the cards of the period do not overlap. */
function layoutProblems(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const vw = document.documentElement.clientWidth;
    const name = (el: Element) => `${el.tagName.toLowerCase()}.${String(el.getAttribute("class") ?? "").split(" ")[0]}[${(el.textContent ?? "").trim().slice(0, 24)}]`;
    const shown = (el: Element) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none"; };
    if (document.documentElement.scrollWidth > vw) out.push(`the page scrolls sideways: ${document.documentElement.scrollWidth} > ${vw}`);
    for (const el of document.querySelectorAll("main *")) {
      if (!shown(el) || el.closest(".sr-only, svg")) continue;
      const r = el.getBoundingClientRect();
      if (r.right > vw + 1 || r.left < -1) out.push(`wider than the window: ${name(el)}`);
      if (getComputedStyle(el).display !== "inline" && el.tagName !== "INPUT" && (el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0)) out.push(`cut off: ${name(el)}`);
    }
    const cards = [...document.querySelectorAll("[data-testid=period] > *, [data-testid=period] .side > *")].filter((el) => shown(el) && !el.classList.contains("side"));
    cards.forEach((a, i) => cards.slice(i + 1).forEach((b) => {
      const x = a.getBoundingClientRect(), y = b.getBoundingClientRect();
      // From 1024 the headline and the tiles are the two halves of one card and touch by design (12 px).
      const allowed = (a.classList.contains("hero") && b.classList.contains("stats")) ? 13 : 0.5;
      if (Math.min(x.right, y.right) - Math.max(x.left, y.left) > allowed && Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top) > 0.5) out.push(`overlap: ${name(a)} and ${name(b)}`);
    }));
    // The figures of a session row keep clear of each other.
    for (const row of document.querySelectorAll("[data-testid=session-row]")) {
      const cells = [...row.querySelectorAll(".session-start, [data-col]")].map((c) => c.getBoundingClientRect());
      cells.forEach((a, i) => cells.slice(i + 1).forEach((b) => {
        if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5) out.push(`session figures overlap in ${name(row)}`);
      }));
    }
    // A big number and its unit stay on one line.
    for (const m of document.querySelectorAll("[data-testid=period] .metric")) {
      const parts = [...m.children].filter(shown).map((c) => c.getBoundingClientRect());
      if (parts.length > 1 && parts[parts.length - 1].top >= parts[0].bottom) out.push(`a unit wrapped under its number: ${name(m)}`);
    }
    // The tiles are one row or two rows of equal tiles: same width, tops aligned along a row.
    const tiles = [...document.querySelectorAll("[data-testid=stats] > .stat")].map((t) => t.getBoundingClientRect());
    if (new Set(tiles.map((t) => Math.round(t.width))).size > 1) out.push(`tiles of unequal width: ${tiles.map((t) => Math.round(t.width)).join(", ")}`);
    const tops = [...new Set(tiles.map((t) => Math.round(t.top)))];
    if (tiles.length && ![1, 2].includes(tops.length)) out.push(`tiles in ${tops.length} rows`);
    return [...new Set(out)];
  });
}

async function shot(page: Page, name: string) {
  mkdirSync(reportDir, { recursive: true });
  await settled(page);
  // A full-page capture would paint the floating tab bar across the middle of the page: for the picture only it is pinned to the end.
  const style = await page.addStyleTag({ content: ".shell{position:relative}.tabbar{position:absolute!important}" });
  await page.waitForTimeout(150);
  await page.screenshot({ path: join(reportDir, `activity-${name}-${size()}.png`), fullPage: true });
  await style.evaluate((el) => (el as Element).remove());
}

// ---------------------------------------------------------------- 1

test("Activity is the fourth choice of the switch, and the choice stays in the URL across reload, periods and dates", async ({ page }) => {
  const [monday] = fullWeeks(1);
  await open(page, `week/${monday}`);
  const sw = page.getByTestId("metric-switch");
  const current = sw.locator("[aria-current=page]");
  await expect(sw.getByRole("link")).toHaveText(["Distance", "Speed", "Weight", "Activity"]);
  // Distance stays the default.
  await expect(current).toHaveText("Distance");
  expect(page.url()).not.toContain("m=");

  await sw.getByRole("link", { name: "Activity" }).click();
  await expect(current).toHaveText("Activity");
  expect(page.url()).toContain(`#/week/${monday}?m=activity`);
  await expect(page.getByTestId("period")).toHaveAttribute("data-metric", "activity");
  await expect(page.getByTestId("period")).toHaveAttribute("data-start", monday);
  await expect(page.getByTestId("hero").locator(".kicker")).toContainText(/^activity/i);

  // A reload keeps it.
  await page.reload();
  await settled(page);
  await expect(current).toHaveText("Activity");
  await expect(page.getByTestId("period")).toHaveAttribute("data-metric", "activity");

  // So do the date arrows, the date field and every period of the view switch.
  await page.getByRole("button", { name: "Previous week" }).click();
  await expect(page.getByTestId("period")).toHaveAttribute("data-start", addDays(monday, -7));
  await expect(current).toHaveText("Activity");
  expect(page.url()).toContain("m=activity");
  for (const [label, kind] of [["Month", "month"], ["Year", "year"], ["Day", "day"], ["Custom", "custom"], ["Latest", "latest"], ["Week", "week"]]) {
    await page.getByTestId("view-switch").getByRole("link", { name: label }).click();
    await settled(page);
    await expect(page.getByTestId("period"), label).toHaveAttribute("data-kind", kind);
    await expect(page.getByTestId("period"), label).toHaveAttribute("data-metric", "activity");
    await expect(current, label).toHaveText("Activity");
    expect(page.url(), label).toMatch(/[?&]m=activity$/);
  }
  // Back undoes a choice; the other three are still there and unchanged in the URL scheme.
  await sw.getByRole("link", { name: "Speed" }).click();
  await expect(current).toHaveText("Speed");
  await page.goBack();
  await expect(current).toHaveText("Activity");
  // Anything else in m still means Distance.
  await open(page, `week/${monday}?m=activities`);
  await expect(current).toHaveText("Distance");
});

// ---------------------------------------------------------------- 2

test("a day: the headline time is the sum of the listed sessions' lengths, the count is the number of rows, each row is that walk", async ({ page }) => {
  const day = busyDay();
  const e = sums(day.date, day.date);
  await open(page, A(`day/${day.date}`));
  await expect(page.getByTestId("period")).toHaveAttribute("data-kind", "day");

  // What the page itself shows adds up: the rows' lengths to the headline, the rows to the count.
  const rows = page.getByTestId("session-row");
  const lengths = await rows.evaluateAll((els) => els.map((el) => Number(el.getAttribute("data-seconds"))));
  expect(lengths.length).toBeGreaterThan(2);
  expect(lengths.reduce((a, b) => a + b, 0)).toBe(await num(page.getByTestId("activity-time")));
  expect(lengths.length).toBe(await num(page.getByTestId("stat-sessions")));
  expect(lengths.length).toBe(await num(page.getByTestId("activity-count")));
  // The same from the words on the screen (Steven, 2026-12-29: rows rounded to minutes showed 18 min
  // under a 20 min headline). Each row's length is written to the second, so the rows as READ add
  // up to the headline's seconds, and the headline's hours and minutes are that sum's.
  const written = await rows.locator("[data-col=length]").evaluateAll((els) => els.map((el) => (el.textContent ?? "").replace(/^.*length /, "")));
  for (const text of written) expect(text).toMatch(/^(\d+ h)?( ?\d+ min)?( ?\d+ s)?$/);
  const read = written.map(secondsShown);
  expect(read).toEqual(lengths);
  expect(read.some((x) => x % 60 !== 0), "a day whose rows are not all whole minutes, so rounding would show").toBe(true);
  const total = read.reduce((a, b) => a + b, 0);
  expect(total).toBe(await num(page.getByTestId("activity-time")));
  await expect(page.getByTestId("activity-time").locator("xpath=..")).toHaveText(activityTime(total).replace(/ (min|h)$/, "$1"));

  // And it is the manifest's day.
  await expectHeadline(page, e);
  await expectSessions(page, day.walks);
  await expect(page.getByTestId("stat-distance").locator("xpath=..")).toHaveText(distance(e.distanceMm).replace(" ", ""));
  // A day is its list: no chart, and no Chart / Table switch.
  await expect(page.getByTestId("activity-chart")).toHaveCount(0);
  await expect(page.getByTestId("sessions-card").locator(".kicker")).toContainText(/^sessions/i);
  // Start times are the walker's, not this browser's (which is set to Tokyo).
  const tokyo = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Tokyo", hour: "numeric", minute: "2-digit" }).format(new Date(day.walks[0].started_at)).toLowerCase().replace(/\s/g, " ");
  expect(startTime(day.walks[0].started_at)).not.toBe(tokyo);
});

// ---------------------------------------------------------------- 3

test("a week: the chart of walking time by day, the count, and a chosen day's sessions", async ({ page }) => {
  const [monday] = fullWeeks(1);
  const days = [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(monday, i));
  const e = sums(monday, days[6]);
  await open(page, A(`week/${monday}`));
  await expectHeadline(page, e, { days: 7 });
  await expect(page.getByTestId("chart-card").locator(".kicker")).toHaveText("Walking time by day");
  await expect(page.getByTestId("activity-chart")).toHaveAttribute("aria-label", /Bar chart of walking time by day.*Table button/);
  await expectChart(page, days.map((d) => [d, d]));

  // The latest day with a session is listed to begin with; choosing another day lists that one.
  await expectSessions(page, dayOf(days[6]).walks);
  await page.getByTestId("activity-chart").locator(`rect.chart-hit[data-key="${days[2]}"]`).click();
  await expect(page.getByTestId("readout")).toContainText(`${activityTime(sums(days[2], days[2]).seconds)} in ${sessionsText(dayOf(days[2]).walks.length)}`);
  await expectSessions(page, dayOf(days[2]).walks);

  // The same numbers as a table.
  await showAs(page, "Table");
  const table = page.getByTestId("data-table");
  await expect(table.locator("thead th")).toContainText(["Day", "Walking", "Sessions"]);
  await expect(table.locator("tbody tr")).toHaveCount(7);
  for (const d of days) {
    const row = table.locator(`tbody tr[data-key="${d}"]`);
    await expect(row.locator("td[data-col=time]")).toHaveText(activityTime(sums(d, d).seconds));
    await expect(row.locator("td[data-col=count]")).toHaveText(String(dayOf(d).walks.length));
  }
  await showAs(page, "Chart");
});

test("a week in progress and a month with a gap: days to come and days with no data have no bar and no zero", async ({ page }) => {
  const t = today();
  const monday = addDays(t, -((new Date(t + "T00:00:00Z").getUTCDay() + 6) % 7));
  const week = [0, 1, 2, 3, 4, 5, 6].map((i) => addDays(monday, i));
  await open(page, A("week"));
  if (sums(monday, t).walks.length) {
    await expectHeadline(page, sums(monday, t), { days: week.filter((d) => d <= t).length });
    await expectChart(page, week.map((d) => [d, d]));
  } else {
    await expect(page.getByTestId("empty-activity")).toBeVisible();
  }

  const gap = emptyWeek();
  const first = monthStart(gap), last = monthEnd(gap);
  const monthDays: string[] = [];
  for (let d = first; d <= last; d = addDays(d, 1)) monthDays.push(d);
  await open(page, A(`month/${gap}`));
  await expectHeadline(page, sums(first, last), { days: monthDays.length });
  await expectChart(page, monthDays.map((d) => [d, d]));
  const chart = await bars(page);
  expect(chart.bars.find((b) => b.key === gap)?.value).toBeNull();
  await expect(page.getByTestId("gap-note")).toHaveText("Days with no bar had no data from the walker. They are gaps, not zero.");
  // A day of the gap, chosen: it says so, and lists nothing.
  await page.getByTestId("activity-chart").locator(`rect.chart-hit[data-key="${gap}"]`).click();
  await expect(page.getByTestId("readout")).toContainText("no data");
  await expect(page.getByTestId("no-sessions")).toHaveText("No sessions recorded on this day: the walker sent no data.");
  await showAs(page, "Table");
  await expect(page.getByTestId("data-table").locator(`tbody tr[data-key="${gap}"] td[data-col=time]`)).toHaveText("No data");
  await expect(page.getByTestId("data-table").locator(`tbody tr[data-key="${gap}"] td[data-col=count]`)).toHaveText("");
  await showAs(page, "Chart");
});

test("a month and a year: the chart, the count, and a month opens from the year", async ({ page }) => {
  const [monday] = fullWeeks(1);
  // The month before this one: a whole month.
  const first = monthStart(addDays(monthStart(today()), -1)), last = monthEnd(first);
  const monthDays: string[] = [];
  for (let d = first; d <= last; d = addDays(d, 1)) monthDays.push(d);
  await open(page, A(`month/${first}`));
  await expectHeadline(page, sums(first, last), { days: monthDays.length });
  await expect(page.getByTestId("chart-card").locator(".kicker")).toHaveText("Walking time by day");
  await expectChart(page, monthDays.map((d) => [d, d]));

  // The year that holds the last full week: twelve months, each its sessions' walking time.
  const year = monday.slice(0, 4);
  const months: [string, string][] = [];
  for (let m = 1; m <= 12; m++) { const a = `${year}-${String(m).padStart(2, "0")}-01`; months.push([a, monthEnd(a)]); }
  const yearEnd = `${year}-12-31`;
  const soFar = Math.round((Date.parse(yearEnd < today() ? yearEnd : today()) - Date.parse(`${year}-01-01`)) / 86_400_000) + 1;
  await open(page, A(`year/${year}-01-01`));
  await expectHeadline(page, sums(`${year}-01-01`, yearEnd), { days: soFar });
  await expect(page.getByTestId("chart-card").locator(".kicker")).toHaveText("Walking time by month");
  await expectChart(page, months);
  await showAs(page, "Table");
  await expect(page.getByTestId("data-table").locator("tbody tr")).toHaveCount(12);
  const [a, b] = months[Number(first.slice(5, 7)) - 1];
  if (a.startsWith(year)) {
    const row = page.getByTestId("data-table").locator(`tbody tr[data-key="${a.slice(0, 7)}"]`);
    await expect(row.locator("td[data-col=time]")).toHaveText(activityTime(sums(a, b).seconds));
    await expect(row.locator("td[data-col=count]")).toHaveText(sums(a, b).walks.length.toLocaleString("en-US"));
  }
  await showAs(page, "Chart");

  // Choosing a month leads to it, still on Activity; choosing a day there lists its sessions.
  const target = monday.slice(0, 7);
  await page.getByTestId("activity-chart").locator(`rect.chart-hit[data-key="${target}"]`).click();
  await settled(page);
  await expect(page.getByTestId("period")).toHaveAttribute("data-kind", "month");
  await expect(page.getByTestId("period")).toHaveAttribute("data-metric", "activity");
  expect(page.url()).toContain(`#/month/${target}-01?m=activity`);
  await page.getByTestId("activity-chart").locator(`rect.chart-hit[data-key="${monday}"]`).click();
  await expectSessions(page, dayOf(monday).walks);
});

test("latest and custom range: the most recent session, and two ranges side by side", async ({ page }) => {
  const last = manifest().days.flatMap((d) => d.walks).at(-1) as ManifestWalk;
  await open(page, A("latest"));
  await expect(page.getByTestId("hero").locator(".kicker")).toHaveText(/activity, most recent session/i);
  await expect(page.getByTestId("activity-time").locator("xpath=..")).toHaveText(duration(last.walking_seconds).replace(/ (min|h|s)$/, "$1"));
  expect(await num(page.getByTestId("activity-time"))).toBe(last.walking_seconds);
  await expect(page.getByTestId("chart-card").locator(".kicker")).toHaveText("Walking time by minute");
  await expect(page.getByTestId("latest-day-card")).toContainText("This session started");
  await expect(page.getByTestId("latest-day-card").locator("a")).toHaveAttribute("href", /\?m=activity$/);

  const t = today();
  const range: [string, string] = [addDays(t, -27), t], other: [string, string] = [addDays(t, -55), addDays(t, -28)];
  await open(page, A(`custom/${range[0]}/${range[1]}`));
  await expectHeadline(page, sums(...range), { days: 28 });
  const days: string[] = [];
  for (let d = range[0]; d <= range[1]; d = addDays(d, 1)) days.push(d);
  await expectChart(page, days.map((d) => [d, d]));
  await page.getByTestId("compare-add").click();
  await settled(page);
  expect(page.url()).toMatch(/\?b=[\d-]+_[\d-]+&m=activity$/);
  const side = page.getByTestId("side-by-side");
  await expect(side).toBeVisible();
  expect(await num(side.getByTestId("activity-time"))).toBe(sums(...range).seconds);
  expect(await num(side.getByTestId("activity-time-other"))).toBe(sums(...other).seconds);
  await expect(side.getByTestId("activity-count-other")).toHaveText(`Walking time in ${sessionsText(sums(...other).walks.length)}`);
  // Two ranges are put beside each other and nothing is said about the difference.
  await expect(page.getByTestId("difference")).toHaveCount(0);
});

// ---------------------------------------------------------------- 4

test("a period with nothing recorded says \"No sessions recorded\" and shows no number", async ({ page }) => {
  const gap = emptyWeek();
  for (const [route, words] of [[`day/${gap}`, /^No sessions recorded on /], [`week/${gap}`, /^No sessions recorded /]] as [string, RegExp][]) {
    await open(page, A(route));
    const empty = page.getByTestId("empty-activity");
    await expect(empty, route).toBeVisible();
    await expect(empty.locator(".state-title"), route).toHaveText(words);
    // No data at all is said to be a gap, and is not shown as a zero amount of anything.
    await expect(empty, route).toContainText("The walker sent no data in this period. That is a gap, not a zero.");
    for (const id of ["activity-time", "activity-count", "stats", "sessions-card", "activity-chart", "hero"]) await expect(page.getByTestId(id), `${route}: ${id}`).toHaveCount(0);
    await expect(page.getByTestId("period"), route).not.toContainText(/\b0\s*(min|h|s|sessions?)\b/);
    // The switch is still there to leave by.
    await expect(page.getByTestId("metric-switch").locator("[aria-current=page]"), route).toHaveText("Activity");
    await expect(page.getByTestId("simulated-label"), route).toBeVisible();
  }
  await shot(page, "week-no-sessions");
  // A week that has not started.
  await open(page, A(`week/${addDays(today(), 14)}`));
  await expect(page.getByTestId("empty-activity").locator(".state-title")).toHaveText("This period has not started");
});

test("when the sessions cannot be read the page says so and does not break", async ({ page }) => {
  await page.route("**/rest/v1/walks**", (route) => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "The server could not answer (500)" }) }));
  await open(page, A("week"));
  await expect(page.getByTestId("error-state")).toBeVisible();
  await expect(page.getByTestId("metric-switch").locator("[aria-current=page]")).toHaveText("Activity");
  await page.unroute("**/rest/v1/walks**");
  await page.getByRole("button", { name: "Try again" }).click();
  await settled(page);
  await expect(page.getByTestId("error-state")).toHaveCount(0);
});

// ---------------------------------------------------------------- 5 and 6

test("every Activity view: the simulated-data tag, no goal, baseline, enough-data note or judging word, nothing cut off; screenshots", async ({ page }) => {
  test.setTimeout(120_000);
  const t = today();
  const [monday] = fullWeeks(1);
  const day = busyDay();
  const quiet = manifest().quiet_days.filter((q) => q < t).at(-1) as string;
  const lastMonth = monthStart(addDays(monthStart(t), -1));
  // The fullest case for the other measurements: goals over these dates and an active baseline. Activity shows none of it.
  await withDb(async (d) => {
    await clearUserData(d);
    await insertGoal(d, { start: monday, end: addDays(monday, 6), target: 110, direction: "at_or_under" });
    await insertGoal(d, { start: day.date < monday || day.date > addDays(monday, 6) ? day.date : addDays(monday, 7), end: day.date < monday || day.date > addDays(monday, 6) ? day.date : addDays(monday, 7), target: 108, direction: "at_least" });
    await d.query("insert into public.baselines (walker_id, name, start_date, end_date, is_active) values ($1, 'First month', $2, $3, true)",
      [walkerId(), manifest().start_date, addDays(manifest().start_date, 29)]);
  });
  try {
    // Weight shows the goal on this week: the set-up is real.
    await open(page, `week/${monday}?m=weight`);
    await expect(page.getByTestId("goals-card")).toBeVisible();

    const views: [string, string | null][] = [
      [`day/${day.date}`, "day"], [`week/${monday}`, "week"], [`month/${lastMonth}`, "month"], [`year/${monday.slice(0, 4)}-01-01`, "year"],
      ["week", "week-in-progress"], ["latest", "latest"], [`custom/${addDays(t, -27)}/${t}`, "custom"],
      [`custom/${addDays(t, -27)}/${t}?b=${addDays(t, -55)}_${addDays(t, -28)}`, "custom-two-ranges"], [`day/${quiet}`, "day-quiet"], [`custom/${addDays(t, -199)}/${t}`, null],
    ];
    for (const [route, name] of views) {
      await open(page, A(route));
      const period = page.getByTestId("period");
      await expect(period, route).toHaveAttribute("data-metric", "activity");
      await expect(page.getByTestId("simulated-label"), route).toBeVisible();
      await expect(page.getByTestId("simulated-label"), route).toHaveText("Simulated data");
      // No goal, baseline or comparison; no "enough data" note; no advice and no judgement of the amount.
      for (const id of ["goals-card", "few-note", "difference", "previous-line", "chart-goal-line", "chart-baseline-line"]) await expect(page.getByTestId(id), `${route}: ${id}`).toHaveCount(0);
      const text = (await period.innerText()) + " " + (await period.locator("svg [aria-label]").evaluateAll((els) => els.map((el) => el.getAttribute("aria-label")).join(" ")));
      expect(text, route).not.toMatch(JUDGING);
      expect(text, route).not.toMatch(/\b(goals?|baselines?|targets?|better|worse|good|bad|well|poor|great|enough|should|try|aim|improv\w*|declin\w*|too (little|much|few|many)|based on only)\b/i);
      // No color that is not one of the app's neutrals or its one accent.
      const colors = await period.evaluate((el) => [...new Set([el, ...el.querySelectorAll("*")].flatMap((n) => { const s = getComputedStyle(n); return [s.color, s.backgroundColor, s.fill, s.stroke]; }))].filter((c) => /^rgb/.test(c)));
      const allowed = new Set(["rgb(43, 43, 43)", "rgb(95, 95, 95)", "rgb(255, 255, 255)", "rgb(245, 245, 245)", "rgb(233, 233, 233)", "rgb(225, 225, 225)", "rgb(150, 150, 150)", "rgb(0, 154, 166)", "rgb(0, 140, 153)", "rgb(197, 221, 225)", "rgb(217, 249, 251)", "rgb(0, 0, 0)"]);
      expect(colors.filter((c) => !/^rgba/.test(c) && !allowed.has(c)), route).toEqual([]);
      await expect.poll(() => layoutProblems(page), route).toEqual([]);
      if (name) await shot(page, name);
      if (name === "week") { await showAs(page, "Table"); await expect.poll(() => layoutProblems(page), `${route} (table)`).toEqual([]); await shot(page, "week-table"); await showAs(page, "Chart"); }
    }
  } finally {
    await withDb((d) => clearUserData(d));
  }
});

test("the Activity views at the sizes in between: 600, 768, 1024 and 1280", async ({ page }) => {
  test.skip(size() !== "phone", "sets its own sizes; once is enough");
  test.setTimeout(120_000);
  const [monday] = fullWeeks(1);
  const day = busyDay();
  for (const route of [`day/${day.date}`, `week/${monday}`, `year/${monday.slice(0, 4)}-01-01`, "latest", `week/${emptyWeek()}`]) {
    await open(page, A(route));
    for (const width of [600, 768, 1024, 1280, 1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      await expect.poll(() => layoutProblems(page), `${route} at ${width}`).toEqual([]);
      // The switch keeps its four equal segments and stays inside the window.
      const widths = await page.getByTestId("metric-switch").locator(".pill").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().width)));
      expect(widths, `${route} at ${width}`).toHaveLength(4);
      expect(Math.max(...widths) - Math.min(...widths), `${route} at ${width}: ${widths}`).toBeLessThanOrEqual(1);
      if (width === 768 || width === 1024 || width === 1280) {
        mkdirSync(reportDir, { recursive: true });
        await page.screenshot({ path: join(reportDir, `activity-size-${width}-${route.split("/")[0]}${route.includes(emptyWeek()) ? "-empty" : ""}.png`), fullPage: true });
      }
    }
  }
});
