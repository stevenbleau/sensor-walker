// The Live page (Steven, 2026-12-29), driven through the local `ingest` function exactly as a
// device uploads: every state named in the page header (there is no status card), three charts
// (distance, speed, weight), numbers equal to what was sent, the charts advancing, gaps left open,
// a stale feed marked stale, a walker never heard from, the tab hidden and shown again, the nav and
// the landing route, and the live fake device (`npm run sim:live`) feeding the page.
// Runs at 390 and at 1440. Expected numbers are written out by hand from what the test sent.
// Every walker and login made here is flagged simulated and removed at the end.

import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
// @ts-expect-error no type declarations for the simulator modules
import { authAdmin, createSimulatedWalker, postIngest } from "../../../simulator/lib/stack.mjs";
import { JUDGING, repoRoot, reportDir, signIn, simLogin, withDb, type Db } from "../support";

const EMAIL = "simulated-live-user@example.test";
const LABEL = "Simulated live test walker";
const ZONE = "America/Chicago";
const UNFINISHED = /undefined|NaN|\bnull\b|Invalid Date|\[object|TODO|lorem|coming soon/i;
const ADVICE = /\bbetter\b|\bworse\b|\bimprov|\bdeclin|\bgood\b|\bbad\b|\bnormal\b|\babnormal\b|\bshould\b|\btry to\b/i;

// What the test "device" reads while walking: 55.5 lb left, 50.2 lb right, 6 and 7 wheel counts a second.
const L = 55.5, R = 50.2, LC = 6, RC = 7;
// Two wheel sensors, 50 mm a count: (6 + 7) / 2 x 50 = 325 mm in each walking second.
const MM_PER_SECOND = 325;
// 325 mm/s x 3600 s / 1,609,344 mm a mile = 0.727 mph.
const MPH = (MM_PER_SECOND * 3600) / 1_609_344;

const size = () => (test.info().project.name.endsWith("wide") ? "wide" : "phone");
async function shot(page: Page, name: string, at: string = size()) {
  mkdirSync(reportDir, { recursive: true });
  const style = await page.addStyleTag({ content: ".shell{position:relative}.tabbar{position:absolute!important}" });
  await page.screenshot({ path: join(reportDir, `live-${name}-${at}.png`), fullPage: true });
  await style.evaluate((el) => (el as Element).remove());
}

interface Rig { email: string; password: string; walkerId: string; token: string }

async function removeRig(d: Db) {
  const { rows } = await d.query("select id from auth.users where email = $1", [EMAIL]);
  for (const r of rows) await authAdmin(`users/${r.id}`, { method: "DELETE" });
  await d.query("delete from public.walkers where is_simulated and label = $1", [LABEL]);
}

/** A simulated login that sees exactly one new simulated walker, which has never uploaded. */
async function makeRig(): Promise<Rig> {
  return withDb(async (d) => {
    await removeRig(d);
    const password = "pw-" + Math.random().toString(36).slice(2) + Date.now().toString(36);
    const user = await authAdmin("users", { method: "POST", body: { email: EMAIL, password, email_confirm: true, app_metadata: { simulated: true } } });
    const walker = await createSimulatedWalker(d, { label: LABEL, timeZone: ZONE });
    await d.query("insert into public.walker_access (user_id, walker_id) values ($1, $2)", [user.id, walker.id]);
    return { email: EMAIL, password, walkerId: walker.id, token: walker.token };
  });
}

test.afterAll(() => withDb(removeRig));

const iso = (ms: number) => new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");
const walking = (ms: number) => ({ t: iso(ms), l: L, r: R, lc: LC, rc: RC });
type NowState = "walking" | "idle" | "sleeping";
const reading = (ms: number, state: NowState) => state === "walking"
  ? { t: iso(ms), l: L, r: R, lc: LC, rc: RC, in_use: true, moving: true, sleeping: false }
  : { t: iso(ms), l: 0.2, r: 0.1, lc: 0, rc: 0, in_use: false, moving: false, sleeping: state === "sleeping" };

async function upload(token: string, samples: unknown[], now?: unknown) {
  const res = await postIngest(token, { firmware: "0.5.0-test", sent_at: iso(Date.now()), samples, events: [], command_results: [], ...(now ? { now } : {}) });
  expect(res.status, res.text).toBe(200);
}

/**
 * The second a device stamps next. A device stamps consecutive seconds however long an upload
 * took, so the next second follows the last one sent; after a pause of over two seconds it starts
 * again from the clock (which leaves a real gap).
 */
const lastSecond = new Map<string, number>();
function nextSecond(token: string): number {
  const clock = Math.floor(Date.now() / 1000) * 1000;
  const last = lastSecond.get(token);
  const t = last !== undefined && clock - last <= 2000 ? last + 1000 : clock;
  lastSecond.set(token, t);
  return t;
}

/** One upload a second for `seconds` seconds, as a live device sends: that second's sample (when walking) and `now`. Returns how many samples went. */
async function feed(token: string, seconds: number, state: NowState): Promise<number> {
  let sent = 0;
  for (let i = 0; i < seconds; i++) {
    const started = Date.now();
    const t = nextSecond(token);
    await upload(token, state === "walking" ? [walking(t)] : [], reading(t, state));
    if (state === "walking") sent += 1;
    await new Promise((r) => setTimeout(r, Math.max(0, 1000 - (Date.now() - started))));
  }
  return sent;
}

const status = (page: Page) => page.getByTestId("live-status");
const announced = (page: Page) => page.getByTestId("live-status-announce");

/**
 * The status is one line in the page header under the "Live" title, not a card; a screen reader is
 * told it by a polite live region in the same place; and the header still holds the walker's label
 * (a phone shows it there) and the "Simulated data" tag, nothing overlapping or cut off.
 */
async function statusInHeader(page: Page, what: string) {
  await expect(page.getByTestId("live-status-card"), what).toHaveCount(0);
  await expect(page.getByTestId("live-status-note"), what).toHaveCount(0);
  await expect(page.locator("header.page-head").getByTestId("live-status"), what).toBeVisible();
  await expect(page.locator("header.page-head [role=status]"), what).toHaveCount(1);
  await expect(announced(page), what).toHaveAttribute("role", "status");
  await expect(announced(page), what).toHaveAttribute("aria-live", "polite");
  await expect(page.locator("header.page-head .live-dot"), what).toBeVisible();
  const problems = await page.evaluate(() => {
    const out: string[] = [];
    const box = (sel: string) => document.querySelector(sel)?.getBoundingClientRect() ?? null;
    const head = box("header.page-head")!;
    const title = box("header.page-head h1")!;
    const line = box("header.page-head .live-state")!;
    const cards = box("[data-testid=live-weight-card]")!;
    const shown = (r: DOMRect | null): r is DOMRect => !!r && r.width > 0 && r.height > 0;
    const label = box("[data-testid=walker-label]");
    const tag = box("[data-testid=simulated-label]");
    if (line.top < title.bottom - 1) out.push("the status is not under the title");
    if (line.top - title.bottom > 12) out.push(`the status is ${Math.round(line.top - title.bottom)} px under the title`);
    if (line.bottom > cards.top) out.push("the status runs into the cards");
    if (line.height > 26) out.push(`the status takes ${Math.round(line.height)} px: more than one line`);
    for (const [name, r] of [["status", line], ["walker label", label], ["simulated tag", tag]] as const) {
      if (!shown(r)) continue;
      if (r.left < head.left - 1 || r.right > head.right + 1) out.push(`${name} runs outside the header`);
      if (name !== "status" && r.bottom > line.top + 1) out.push(`${name} overlaps the status line`);
      if (name !== "status" && r.left < title.right) out.push(`${name} overlaps the title`);
    }
    if (shown(label) && label.height > 20) out.push("the walker label wraps");
    if (shown(tag) && tag.height > 32) out.push("the simulated tag wraps");
    if (shown(label) && shown(tag) && label.bottom > tag.top + 1 && label.right > tag.left && tag.right > label.left) out.push("the walker label and the simulated tag overlap");
    return out;
  });
  expect(problems, what).toEqual([]);
  // Under 1024 the walker's label is in the header (from 1024 it is in the sidebar).
  if (page.viewportSize()!.width < 1024) await expect(page.getByTestId("walker-label"), what).toBeVisible();
  await expect(page.getByTestId("simulated-label"), what).toBeVisible();
}
const num = async (page: Page, id: string) => Number(await page.getByTestId(id).getAttribute("data-value"));
const attr = async (page: Page, id: string, name: string) => Number(await page.getByTestId(id).getAttribute(name));
async function noSidewaysScroll(page: Page, what: string) {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(over, `${what}: sideways scroll`).toBeLessThanOrEqual(0);
}
async function plainWording(page: Page, what: string) {
  const text = await page.locator("body").innerText();
  expect(text, what).not.toMatch(UNFINISHED);
  expect(text, what).not.toMatch(JUDGING);
  expect(text, what).not.toMatch(ADVICE);
  expect(text, what).toContain("A tracking prototype. Not a medical device.");
}

test("sign-in lands on Live; the nav is Live, Trends, Goals, Walker; a walker never heard from says so", async ({ page }) => {
  const rig = await makeRig();
  await signIn(page, rig);
  await expect(page).toHaveURL(/#\/live$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Live");

  const nav = page.locator(size() === "wide" ? ".sidenav a" : ".tabbar a");
  await expect(nav).toHaveCount(4);
  for (const [i, name] of ["Live", "Trends", "Goals", "Walker"].entries()) await expect(nav.nth(i)).toHaveAccessibleName(name);
  await expect(nav.nth(0)).toHaveAttribute("aria-current", "page");
  await expect(nav.nth(0)).toHaveAttribute("href", "#/live");

  // Never heard from: no number is invented.
  await expect(status(page)).toHaveText("Not heard from yet");
  await expect(status(page)).toHaveAttribute("data-state", "never");
  await expect(announced(page)).toHaveText("Not heard from yet");
  await statusInHeader(page, "never");
  for (const id of ["live-weight", "live-left", "live-right", "live-speed", "live-walk-distance", "live-walk-time"]) {
    await expect(page.getByTestId(id), id).toHaveText("–");
  }
  await expect(page.getByTestId("live-chart-empty")).toBeVisible();
  await expect(page.getByTestId("live-last-known")).toHaveCount(0);
  await expect(page.getByTestId("live-today-distance")).toHaveText("0 ft");
  await expect(page.getByTestId("simulated-label")).toHaveText("Simulated data");
  await plainWording(page, "never");
  await noSidewaysScroll(page, "never");
  await shot(page, "never");

  // An address the app does not know also lands on Live; the link to Day works.
  await page.goto("./#/nowhere");
  await expect(page).toHaveURL(/#\/live$/);
  await page.getByTestId("live-day-link").click();
  await expect(page).toHaveURL(/#\/day$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Trends");
});

test("live: the numbers are what was sent, the chart advances, a gap stays open, and a feed that stops is marked as the last known reading", async ({ page }) => {
  test.setTimeout(120_000);
  const rig = await makeRig();
  await signIn(page, rig);
  await expect(status(page)).toHaveText("Not heard from yet");

  // 20 seconds already walked, sent in one upload (a device catching up), then one upload a second.
  const start = Math.floor(Date.now() / 1000) * 1000;
  const backlog = Array.from({ length: 20 }, (_, i) => walking(start - (20 - i) * 1000));
  await upload(rig.token, backlog);
  lastSecond.set(rig.token, start - 1000);
  let sent = backlog.length + await feed(rig.token, 4, "walking");

  await expect(status(page)).toHaveText("Live");
  await expect(status(page)).toHaveAttribute("data-state", "live");
  await expect(announced(page)).toHaveText("Live");
  await statusInHeader(page, "live");
  // The age is said only when the reading is over a second old.
  const age = Number(await status(page).getAttribute("data-age"));
  const detail = page.getByTestId("live-status-detail");
  if ((await detail.count()) > 0) await expect(detail).toHaveText(/^updated [2-5] seconds ago$/);
  else expect(age).toBeLessThanOrEqual(2); // read a moment apart: at most one second on
  await expect(page.getByTestId("live-last-known")).toHaveCount(0);
  await expect(page.getByTestId("live-weight-card")).toContainText("Weight on the walker now");

  // Weight: 55.5 + 50.2 = 105.7 lb, with left and right beside it.
  await expect(page.getByTestId("live-weight")).toHaveText("105.7");
  expect(await num(page, "live-weight")).toBeCloseTo(L + R, 6);
  await expect(page.getByTestId("live-left")).toHaveText("55.5");
  await expect(page.getByTestId("live-right")).toHaveText("50.2");
  // The headline number is the design's 48 px bold.
  expect(await page.getByTestId("live-weight").evaluate((el) => [getComputedStyle(el).fontSize, getComputedStyle(el).fontWeight])).toEqual(["48px", "700"]);
  expect(await page.getByTestId("live-weight-card").evaluate((el) => getComputedStyle(el).borderTopLeftRadius)).toBe("28px");

  // Speed: 325 mm in every walking second = 0.727 mph, shown as 0.7.
  await expect(page.getByTestId("live-speed")).toHaveText("0.7");
  expect(await num(page, "live-speed")).toBeCloseTo(MPH, 6);

  // The chart: one unbroken run so far, its newest point at the right edge.
  const points1 = await attr(page, "live-weight-chart", "data-points");
  const lastT1 = await attr(page, "live-weight-chart", "data-last-t");
  expect(await attr(page, "live-weight-chart", "data-runs")).toBe(1);
  expect(points1).toBeGreaterThanOrEqual(20);
  await expect(page.locator("[data-testid=live-weight-chart] path[data-series]")).toHaveCount(3); // total, left, right
  await expect(page.locator("[data-testid=live-speed-chart] path[data-series=speed]")).toHaveCount(1);

  // Three charts, in the order of the metric switch on Trends: distance, speed, weight.
  await expect(page.locator(".live-visuals > .visual")).toHaveCount(3);
  expect(await page.locator(".live-visuals > .visual .visual-head > span:first-child").allInnerTexts().then((t) => t.map((x) => x.toLowerCase())))
    .toEqual(["distance", "speed", "weight"]);
  expect(await page.locator(".live-visuals svg[role=img]").evaluateAll((els) => els.map((el) => el.getAttribute("data-testid"))))
    .toEqual(["live-distance-chart", "live-speed-chart", "live-weight-chart"]);

  // Distance: every second sent is in the two-minute window, each 325 mm. The line ends at their
  // sum, in feet, and the same number is written beside the chart's name.
  await expect.poll(() => num(page, "live-distance-now")).toBe(sent * MM_PER_SECOND);
  await expect(page.getByTestId("live-distance-now")).toHaveText(`${Math.round((sent * MM_PER_SECOND) / 304.8)} ft`);
  expect(await attr(page, "live-distance-chart", "data-last-value")).toBeCloseTo((sent * MM_PER_SECOND) / 304.8, 6);
  expect(await attr(page, "live-distance-chart", "data-points")).toBe(sent);
  expect(await attr(page, "live-distance-chart", "data-runs")).toBe(1);
  await expect(page.locator("[data-testid=live-distance-chart] path[data-series=distance]")).toHaveCount(1);
  // It climbs: the line starts at one second's distance near the bottom and ends at the top of what was walked.
  const climb = await page.locator("[data-testid=live-distance-chart] path[data-series=distance]").getAttribute("d");
  const ys = [...climb!.matchAll(/[ML][\d.]+ ([\d.]+)/g)].map((m) => Number(m[1]));
  expect(ys.length).toBe(sent);
  for (let i = 1; i < ys.length; i++) expect(ys[i], `second ${i}`).toBeLessThan(ys[i - 1]); // up the screen every walking second
  await noSidewaysScroll(page, "live");
  await plainWording(page, "live");

  sent += await feed(rig.token, 3, "walking");
  await expect.poll(() => attr(page, "live-weight-chart", "data-last-t")).toBeGreaterThan(lastT1 + 1500);
  expect(await attr(page, "live-weight-chart", "data-points")).toBeGreaterThan(points1);
  await expect(status(page)).toHaveText("Live");

  // The readout names a second's numbers.
  const plot = page.locator("[data-testid=live-weight-chart] .live-hit");
  await plot.scrollIntoViewIfNeeded(); // on a phone the weight chart is the third down the page
  const box = (await plot.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.97, box.y + box.height / 2);
  await expect(page.getByTestId("live-weight-chart-readout")).toContainText("total 105.7 lb, left 55.5 lb, right 50.2 lb");
  await page.mouse.move(0, 0);
  await shot(page, "live");

  // Four seconds with no upload, then walking again: the line is not joined across them.
  await new Promise((r) => setTimeout(r, 4000));
  sent += await feed(rig.token, 3, "walking");
  await expect.poll(() => attr(page, "live-weight-chart", "data-runs")).toBe(2);
  await expect(page.locator("[data-testid=live-weight-chart] path[data-series=total]")).toHaveCount(2);
  // The distance line has the same gap: two pieces, nothing drawn level across the missing seconds,
  // and the second piece picks up where the first ended, one second's distance higher.
  await expect.poll(() => num(page, "live-distance-now")).toBe(sent * MM_PER_SECOND);
  expect(await attr(page, "live-distance-chart", "data-runs")).toBe(2);
  expect(await attr(page, "live-distance-chart", "data-points")).toBe(sent);
  const pieces = await page.locator("[data-testid=live-distance-chart] path[data-series=distance]").evaluateAll((els) => els.map((el) => {
    const pts = [...el.getAttribute("d")!.matchAll(/[ML]([\d.]+) ([\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
    return { first: pts[0], last: pts[pts.length - 1], n: pts.length };
  }));
  expect(pieces.length).toBe(2);
  pieces.sort((a, b) => a.first[0] - b.first[0]);
  expect(pieces[0].n + pieces[1].n).toBe(sent);
  const secondPx = (pieces[1].last[0] - pieces[1].first[0]) / (pieces[1].n - 1);
  expect(pieces[1].first[0] - pieces[0].last[0], "the open seconds").toBeGreaterThan(secondPx * 3.5);
  expect(pieces[1].first[1], "picks up higher, not from zero").toBeLessThan(pieces[0].last[1]);
  expect(await attr(page, "live-distance-chart", "data-last-value")).toBeCloseTo((sent * MM_PER_SECOND) / 304.8, 6);

  // The walk and today: every second sent was a walking second of 325 mm.
  await expect.poll(() => num(page, "live-walk-distance")).toBe(sent * MM_PER_SECOND);
  expect(await num(page, "live-walk-time")).toBe(sent);
  await expect(page.getByTestId("live-walk-time")).toHaveText(`0:${String(sent).padStart(2, "0")}`);
  await expect(page.getByTestId("live-walk-distance").locator("xpath=..")).toHaveText(`${Math.round((sent * MM_PER_SECOND) / 304.8)}ft`);
  expect(await num(page, "live-today-distance")).toBe(sent * MM_PER_SECOND);
  expect(await num(page, "live-today-walking")).toBe(sent);
  // Today's average: (55.5 + 50.2) x seconds / seconds.
  await expect(page.getByTestId("live-today-weight")).toHaveText("105.7 lb");
  await shot(page, "gap");

  // The feed stops. A few seconds later nothing is shown as current any more.
  await expect(status(page)).toHaveText(/^No update for \d+ seconds$/, { timeout: 15_000 });
  await expect(status(page)).toHaveAttribute("data-state", "stale");
  const first = Number((await status(page).innerText()).match(/\d+/)![0]);
  expect(first).toBeGreaterThanOrEqual(5); // older than the 5 fresh seconds, in whole seconds rounded down
  await expect(page.getByTestId("live-last-known")).toHaveText(/^Last known reading, \d{1,2}:\d{2}:\d{2} (am|pm)$/);
  await expect(page.getByTestId("live-stats-note")).toContainText("Last known reading");
  await expect(page.getByTestId("live-weight-card")).not.toContainText(/\bnow\b/);
  await expect(page.getByTestId("live-weight")).toHaveText("105.7");
  await expect(page.getByTestId("live-status-detail")).toHaveCount(0);
  await statusInHeader(page, "stale");
  // A screen reader is told once, with the time of the last reading: its words do not count seconds.
  const told = await announced(page).innerText();
  expect(told).toMatch(/^No update since \d{1,2}:\d{2}:\d{2} (am|pm)$/);
  expect(told.replace("No update since ", "")).toBe((await page.getByTestId("live-last-known").innerText()).replace("Last known reading, ", ""));
  // The count keeps going up without a reload.
  await expect.poll(async () => Number((await status(page).innerText()).match(/\d+/)![0])).toBeGreaterThan(first + 1);
  expect(await announced(page).innerText()).toBe(told);
  await plainWording(page, "stale");
  await noSidewaysScroll(page, "stale");
  await shot(page, "stale");
});

test("awake and not in use, asleep since a time, awake again: each is told apart, and `now` alone records nothing", async ({ page }) => {
  test.setTimeout(90_000);
  const rig = await makeRig();
  await signIn(page, rig);

  await feed(rig.token, 3, "idle");
  await expect(status(page)).toHaveText("Awake, not in use");
  await expect(status(page)).toHaveAttribute("data-state", "awake");
  await expect(announced(page)).toHaveText("Awake, not in use");
  await statusInHeader(page, "awake");
  await expect(page.getByTestId("live-weight")).toHaveText("0.3"); // 0.2 + 0.1
  await expect(page.getByTestId("live-speed")).toHaveText("–");
  await expect(page.getByTestId("live-walk-distance")).toHaveText("–");
  await expect(page.getByTestId("live-chart-empty")).toBeVisible();
  await expect(page.getByTestId("live-last-known")).toHaveCount(0);
  await plainWording(page, "awake");
  await shot(page, "awake");

  // The last upload before sleep says so: the page shows "asleep", not a feed that went quiet.
  const sleptAt = Date.now();
  await upload(rig.token, [], reading(sleptAt, "sleeping"));
  await expect(status(page)).toHaveText(/^Asleep since \d{1,2}:\d{2} (am|pm)$/);
  await expect(status(page)).toHaveAttribute("data-state", "asleep");
  await expect(announced(page)).toHaveText(/^Asleep since \d{1,2}:\d{2} (am|pm)$/);
  await statusInHeader(page, "asleep");
  await new Promise((r) => setTimeout(r, 7000));
  await expect(status(page)).toHaveAttribute("data-state", "asleep"); // still asleep, not "no update"
  // The hourly check-in while asleep keeps the time it fell asleep.
  const since = await status(page).innerText();
  await upload(rig.token, [], reading(Date.now(), "sleeping"));
  await new Promise((r) => setTimeout(r, 2500));
  await expect(status(page)).toHaveText(since);
  await expect(page.getByTestId("live-last-known")).toHaveText(/^Last known reading, /);
  await plainWording(page, "asleep");
  await noSidewaysScroll(page, "asleep");
  await shot(page, "asleep");

  // Nothing but `now` was sent: no sample, no summary, no walk.
  const counts = await withDb(async (d) => (await d.query(
    `select (select count(*) from public.samples where walker_id = $1)::int as samples,
            (select count(*) from public.minute_summaries where walker_id = $1)::int as minutes,
            (select count(*) from public.walks where walker_id = $1)::int as walks`, [rig.walkerId])).rows[0]);
  expect(counts).toEqual({ samples: 0, minutes: 0, walks: 0 });

  await feed(rig.token, 3, "walking");
  await expect(status(page)).toHaveText("Live");
  await expect(page.getByTestId("live-weight")).toHaveText("105.7");
});

test("a hidden tab stops asking; shown again it catches up at once; the layout holds from 390 to 1440", async ({ page }) => {
  test.setTimeout(90_000);
  const rig = await makeRig();
  let reads = 0;
  page.on("request", (r) => { if (r.url().includes("/rpc/live_feed")) reads += 1; });
  await signIn(page, rig);
  await feed(rig.token, 3, "walking");
  await expect(status(page)).toHaveText("Live");

  // About one read a second while in view.
  const before = reads;
  await page.waitForTimeout(3000);
  expect(reads - before).toBeGreaterThanOrEqual(2);
  expect(reads - before).toBeLessThanOrEqual(4);

  const setHidden = (hidden: boolean) => page.evaluate((h) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (h ? "hidden" : "visible") });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => h });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);

  await setHidden(true);
  await page.waitForTimeout(500); // a read already on its way may still finish
  const hiddenAt = reads;
  const sentHidden = await feed(rig.token, 4, "walking");
  expect(reads, "no read while hidden").toBe(hiddenAt);
  const pointsHidden = await attr(page, "live-weight-chart", "data-points");

  await setHidden(false);
  await expect.poll(() => reads).toBeGreaterThan(hiddenAt);
  await expect.poll(() => attr(page, "live-weight-chart", "data-points")).toBeGreaterThanOrEqual(pointsHidden + sentHidden - 1);
  await feed(rig.token, 2, "walking");
  await expect(status(page)).toHaveText("Live");

  for (const width of [390, 430, 600, 768, 1024, 1280, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await feed(rig.token, 1, "walking");
    await noSidewaysScroll(page, `${width} px`);
    await statusInHeader(page, `${width} px`);
    // The three charts: stacked under 768; distance and speed side by side with weight under them
    // from 768; three across from 1280. Each chart keeps room for its time labels.
    const boxes = await page.locator(".live-visuals svg[role=img]").evaluateAll((els) => els.map((el) => {
      const b = el.getBoundingClientRect();
      const labels = [...el.querySelectorAll("text")].filter((t) => /ago|now/.test(t.textContent ?? "")).map((t) => t.getBoundingClientRect()).sort((p, q) => p.left - q.left);
      let tightest = Infinity;
      for (let i = 1; i < labels.length; i++) tightest = Math.min(tightest, labels[i].left - labels[i - 1].right);
      return { id: el.getAttribute("data-testid"), left: Math.round(b.left), top: Math.round(b.top), width: Math.round(b.width), tightest: Math.round(tightest) };
    }));
    expect(boxes.map((b) => b.id), `${width} px`).toEqual(["live-distance-chart", "live-speed-chart", "live-weight-chart"]);
    const [d, sp, w] = boxes;
    const arrangement = d.top === sp.top && sp.top === w.top ? "three across" : d.top === sp.top && w.top > d.top ? "two and one" : sp.top > d.top && w.top > sp.top ? "stacked" : "other";
    expect(arrangement, `${width} px: ${JSON.stringify(boxes)}`).toBe(width < 768 ? "stacked" : width < 1280 ? "two and one" : "three across");
    if (arrangement !== "stacked") expect(sp.left, `${width} px`).toBeGreaterThan(d.left + d.width);
    if (arrangement === "three across") expect(w.left, `${width} px`).toBeGreaterThan(sp.left + sp.width);
    for (const b of boxes) {
      expect(b.width, `${width} px: ${b.id} is ${b.width} wide`).toBeGreaterThanOrEqual(280);
      expect(b.tightest, `${width} px: ${b.id} time labels are ${b.tightest} px apart`).toBeGreaterThanOrEqual(24);
    }
    if (size() === "wide" && (width === 768 || width === 1024)) await shot(page, "live", String(width));
    // The chart is as wide as its place in the card and its labels stay inside it.
    const problems = await page.evaluate(() => {
      const out: string[] = [];
      for (const svg of document.querySelectorAll("svg[data-testid^=live-]")) {
        const b = svg.getBoundingClientRect();
        const holder = (svg.parentElement as HTMLElement).getBoundingClientRect();
        if (Math.abs(b.width - holder.width) > 1.5) out.push(`chart ${Math.round(b.width)} in ${Math.round(holder.width)}`);
        for (const t of svg.querySelectorAll("text")) {
          const r = t.getBoundingClientRect();
          if (r.left < b.left - 1 || r.right > b.right + 1) out.push(`label outside the chart: ${t.textContent}`);
        }
      }
      for (const el of document.querySelectorAll(".live .metric-value, .live .stat-label, .live dd")) {
        const e = el as HTMLElement;
        if (e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== "inline") out.push(`cut off: ${e.textContent}`);
      }
      return out;
    });
    expect(problems, `${width} px`).toEqual([]);
  }
});

test("`npm run sim:live` feeds the Live page of the saved simulated login", async ({ page }) => {
  test.setTimeout(120_000);
  const login = simLogin();
  const started = new Date().toISOString();
  await signIn(page, login);
  await expect(page).toHaveURL(/#\/live$/);
  await expect(page.getByTestId("simulated-label")).toHaveText("Simulated data");

  const child = spawn(process.execPath, ["simulator/run-live.mjs", "--minutes", "0.3"], { cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (b) => { output += b; });
  child.stderr.on("data", (b) => { output += b; });
  const done = new Promise<number | null>((r) => child.on("exit", r));
  try {
    // The loop starts with a walk: about 106 lb on the walker and counts on both wheels.
    await expect(status(page)).toHaveText("Live", { timeout: 20_000 });
    await expect.poll(() => num(page, "live-weight")).toBeGreaterThan(85);
    expect(await num(page, "live-weight")).toBeLessThan(127);
    await expect.poll(() => num(page, "live-speed")).toBeGreaterThan(0.5);
    await expect.poll(() => attr(page, "live-weight-chart", "data-points")).toBeGreaterThanOrEqual(8);
    await expect.poll(() => num(page, "live-walk-time")).toBeGreaterThanOrEqual(8);
    await shot(page, "sim");
    expect(await done, output).toBe(0);
  } finally {
    child.kill();
    // Put the simulated year back as it was loaded: take out what this run added.
    await withDb(async (d) => {
      await d.query("delete from public.samples where walker_id = $1 and t >= $2::timestamptz - interval '5 seconds'", [login.walker_id, started]);
      await d.query("delete from public.walker_live where walker_id = $1", [login.walker_id]);
      await d.query("select public.rebuild_summaries($1, $2::timestamptz - interval '10 minutes', now() + interval '10 minutes')", [login.walker_id, started]);
    });
  }
});
