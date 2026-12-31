// The Live page (Steven, 2026-12-29), driven through the local `ingest` function exactly as a
// device uploads: every state on the status card, three charts (distance, speed, weight), the
// session's distance in feet, numbers equal to what was sent, the charts advancing, gaps left open,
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
// @ts-expect-error no type declarations for the simulator modules
import { live as liveCfg } from "../../../simulator/config.mjs";
// @ts-expect-error no type declarations for the simulator modules
import { loopLeadSeconds } from "../../../simulator/lib/live-device.mjs";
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

/**
 * A time zone in which the local hour is `hour` right now. So "just after midnight" (hour 0) and
 * "the middle of the day" (hour 12) can both be tested at any real time of day, with the real
 * clock, the real database and real uploads: the walker simply lives where it is that time.
 * Etc/GMT names have the sign the other way round: Etc/GMT+5 is five hours behind UTC.
 */
function zoneWhereTheHourIs(hour: number): string {
  const east = ((hour - new Date().getUTCHours() + 36) % 24) - 12;   // -12 to +11 hours from UTC
  return east === 0 ? "Etc/UTC" : `Etc/GMT${east < 0 ? "+" : "-"}${Math.abs(east)}`;
}

/** A simulated login that sees exactly one new simulated walker, which has never uploaded. */
async function makeRig(zone: string = ZONE): Promise<Rig> {
  return withDb(async (d) => {
    await removeRig(d);
    const password = "pw-" + Math.random().toString(36).slice(2) + Date.now().toString(36);
    const user = await authAdmin("users", { method: "POST", body: { email: EMAIL, password, email_confirm: true, app_metadata: { simulated: true } } });
    const walker = await createSimulatedWalker(d, { label: LABEL, timeZone: zone });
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

async function upload(token: string, samples: unknown[], now?: unknown, events: unknown[] = []) {
  const res = await postIngest(token, { firmware: "0.5.0-test", sent_at: iso(Date.now()), samples, events, command_results: [], ...(now ? { now } : {}) });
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
/** Every number on the page that changes while the walker is live. */
const LIVE_NUMBERS = [
  "live-weight", "live-left", "live-right", "live-speed", "live-session-distance", "live-walk-distance", "live-walk-time",
  "live-distance-now", "live-today-distance", "live-today-walking", "live-today-weight",
];
const note = (page: Page) => page.getByTestId("live-status-note");

/** The status is a card, the first on the page, and it is nowhere else: not in the page header. */
async function statusCardOnce(page: Page, what: string) {
  await expect(page.getByTestId("live-status-card"), what).toHaveCount(1);
  await expect(page.locator("[data-testid=live-page] > *").first(), what).toHaveAttribute("data-testid", "live-status-card");
  await expect(page.getByTestId("live-status-card").locator(".live-dot"), what).toBeVisible();
  await expect(note(page), what).toBeVisible();
  await expect(page.getByTestId("live-status"), what).toHaveCount(1);
  await expect(page.locator("header.page-head [role=status], header.page-head .live-dot, header.page-head .live-state"), what).toHaveCount(0);
  await expect(page.getByRole("status"), what).toHaveCount(1);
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
  await expect(status(page)).toHaveText("Never heard from this walker");
  await expect(status(page)).toHaveAttribute("data-state", "never");
  await expect(note(page)).toHaveText("Nothing has been uploaded yet. A reading appears here when the walker is first switched on and reaches Wi-Fi.");
  await statusCardOnce(page, "never");
  for (const id of ["live-weight", "live-left", "live-right", "live-speed", "live-session-distance", "live-walk-distance", "live-walk-time"]) {
    await expect(page.getByTestId(id), id).toHaveText("–");
  }
  await expect(page.getByTestId("live-chart-empty")).toBeVisible();
  await expect(page.getByTestId("live-last-known")).toHaveCount(0);
  // No session yet: the one rule is said once, in the words of Activity's session (60 s and 10 s are app_config's).
  await expect(page.getByTestId("live-stats-note")).toHaveText("A session is 10 s or more of walking, with pauses under 60 s.");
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
  await expect(status(page)).toHaveText("Never heard from this walker");

  // 20 seconds already walked, sent in one upload (a device catching up), then one upload a second.
  const start = Math.floor(Date.now() / 1000) * 1000;
  const backlog = Array.from({ length: 20 }, (_, i) => walking(start - (20 - i) * 1000));
  await upload(rig.token, backlog);
  lastSecond.set(rig.token, start - 1000);
  let sent = backlog.length + await feed(rig.token, 4, "walking");

  await expect(status(page)).toHaveText("Live");
  await expect(status(page)).toHaveAttribute("data-state", "live");
  // A fresh reading's age is not counted in seconds: the sentence stays the same from one second to the next.
  await expect(note(page)).toHaveText("Updated just now. The walker sends a reading every second while it is awake.");
  await statusCardOnce(page, "live");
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
  // One walk, with a pause of a few seconds in it: the session is that walk, every second sent.
  expect(await num(page, "live-session-distance")).toBe(sent * MM_PER_SECOND);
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
  await expect(note(page)).toContainText("The walker may be out of Wi-Fi range or out of power.");
  await statusCardOnce(page, "stale");
  // The count keeps going up without a reload.
  await expect.poll(async () => Number((await status(page).innerText()).match(/\d+/)![0])).toBeGreaterThan(first + 1);
  await plainWording(page, "stale");
  await noSidewaysScroll(page, "stale");
  await shot(page, "stale");
});

/** QA note, 2026-12-29: the note under the four stats wrapped to two lines at 390. It, and each stat's own few words, sit on one line. */
async function oneLine(page: Page, testId: string) {
  const el = page.getByTestId(testId);
  await expect(el).toBeVisible();
  const { height, line } = await el.evaluate((e) => {
    const cs = getComputedStyle(e);
    return { height: e.getBoundingClientRect().height - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom), line: parseFloat(cs.lineHeight) };
  });
  expect(height, `${testId} takes more than one line at ${page.viewportSize()!.width}`).toBeLessThanOrEqual(line + 0.5);
}

/**
 * The session's note is one line and lies inside its tile, at this width and at a second one of
 * the same kind (a narrower phone, a narrower desktop: at 1280 the four tiles are at their narrowest).
 */
async function noteFitsItsTile(page: Page) {
  const original = page.viewportSize()!;
  for (const width of [original.width, original.width < 700 ? 360 : 1280]) {
    await page.setViewportSize({ width, height: original.height });
    await oneLine(page, "live-session-note");
    const over = await page.getByTestId("live-session-note").evaluate((e) => {
      const note = e.getBoundingClientRect(), tile = e.closest(".stat")!.getBoundingClientRect();
      return Math.max(tile.left - note.left, note.right - tile.right);
    });
    expect(over, `the note is ${over} px wider than its tile at ${width}`).toBeLessThanOrEqual(0);
  }
  await page.setViewportSize(original);
}

const sessionStat = (page: Page) => page.getByTestId("live-session-distance").locator("xpath=ancestor::div[contains(@class,'stat')][1]");

test("this session: feet of the current session, which is the walk; an earlier walk is not in it; last session when silent or asleep; it goes on after a short pause", async ({ page }) => {
  test.setTimeout(120_000);
  const rig = await makeRig();
  await signIn(page, rig);
  await expect(page.getByTestId("live-session-distance")).toHaveText("–");
  await expect(sessionStat(page)).toContainText("This session");

  // The walker woke 22 minutes ago and walked 1,000 seconds; a 5 minute pause (longer than the walk
  // gap, so a new session follows); then 20 seconds of a second walk up to now. All 325 mm a second.
  const start = Math.floor(Date.now() / 1000) * 1000;
  const woke = start - 1_320_000;
  const walk1 = Array.from({ length: 1000 }, (_, i) => walking(woke + i * 1000));
  const walk2 = Array.from({ length: 20 }, (_, i) => walking(start - (20 - i) * 1000));
  await upload(rig.token, [...walk1, ...walk2], undefined, [{ t: iso(woke), type: "wake", data: { source: "wheel" } }]);
  lastSecond.set(rig.token, start - 1000);
  let sent = 20 + await feed(rig.token, 3, "walking");

  // The session is the second walk alone: 23 x 325 mm = 7,475 mm = 24.5 ft, whole feet. The first
  // walk's 1,000 seconds (1,066 ft), walked since the same wake, are an earlier session.
  await expect(status(page)).toHaveText("Live");
  await expect.poll(() => num(page, "live-session-distance")).toBe(sent * MM_PER_SECOND);
  await expect(page.getByTestId("live-session-distance")).toHaveText("25");
  await expect(sessionStat(page)).toHaveText(/^This session25ftsince /);
  // It is the walk in progress: the same distance.
  expect(await num(page, "live-walk-distance")).toBe(sent * MM_PER_SECOND);
  await expect(page.getByTestId("live-walk-distance").locator("xpath=..")).toHaveText("25ft");
  // The chart's number says what it covers.
  await expect(page.getByTestId("live-distance-now")).toHaveText("25 ft");
  await expect(page.getByTestId("live-distance-now").locator("xpath=..")).toHaveText("+25 ft in the last two minutes");
  // A few words under each say what it counts.
  await expect(page.getByTestId("live-session-note")).toHaveText(/^since \d{1,2}:\d{2} (am|pm)$/);
  await expect(page.getByTestId("live-walk-note")).toHaveText(/^started \d{1,2}:\d{2} (am|pm)$/);
  // While the numbers are current there is no line under the four stats at all.
  await expect(page.getByTestId("live-stats-note")).toHaveCount(0);
  await oneLine(page, "live-session-note");
  await oneLine(page, "live-walk-note");
  // It sits with the other numbers: Speed, This session, This walk, Walking time.
  expect(await page.locator("[data-testid=live-stats] .stat-label").allInnerTexts()).toEqual(["Speed", "This session", "This walk", "Walking time"]);
  await plainWording(page, "session");
  await noSidewaysScroll(page, "session");

  // It counts up every second: 3 more seconds = 975 mm = 3 more feet. 26 x 325 = 8,450 mm = 27.7 ft.
  sent += await feed(rig.token, 3, "walking");
  await expect.poll(() => num(page, "live-session-distance")).toBe(sent * MM_PER_SECOND);
  await expect(page.getByTestId("live-session-distance")).toHaveText("28");
  await shot(page, "session");

  // The feed stops (the walker is silent): the number stays, marked as last known, not as current,
  // with the session's start and its length to the second.
  await expect(status(page)).toHaveAttribute("data-state", "stale", { timeout: 15_000 });
  await expect(sessionStat(page)).toHaveText(/^Last session28ft/);
  await expect(page.getByTestId("live-stats-note")).toContainText(/Last known reading, \d{1,2}:\d{2}:\d{2} (am|pm)\./);
  await expect(page.getByTestId("live-session-note")).toHaveText(/^\d{1,2}:\d{2} (am|pm), 26 s$/);
  await oneLine(page, "live-stats-note");
  await oneLine(page, "live-session-note");
  await expect(page.locator("[data-testid=live-stats]")).not.toContainText("This session");

  // The walker goes to sleep, as a device does: a sleep event and a last reading that says so.
  // Going to sleep does not end or change the session.
  const slept = Date.now();
  await upload(rig.token, [], reading(slept, "sleeping"), [{ t: iso(slept), type: "sleep", data: {} }]);
  await expect(status(page)).toHaveAttribute("data-state", "asleep");
  await expect(sessionStat(page)).toHaveText(/^Last session28ft/);
  await expect(page.getByTestId("live-session-note")).toHaveText(/^\d{1,2}:\d{2} (am|pm), 26 s$/);
  await oneLine(page, "live-stats-note");
  await expect(page.getByTestId("live-stats-note")).toContainText("Last known reading");
  await plainWording(page, "session asleep");
  await shot(page, "session-asleep");

  // It wakes and walks 3 seconds, well under the walk gap (60 s) after its last walking second:
  // waking starts nothing new, the same session goes on. 29 x 325 = 9,425 mm = 30.9 ft.
  await new Promise((r) => setTimeout(r, 1100));
  const wokeAgain = Math.floor(Date.now() / 1000) * 1000;
  lastSecond.set(rig.token, wokeAgain - 1000);
  await upload(rig.token, [], undefined, [{ t: iso(wokeAgain), type: "wake", data: { source: "wheel" } }]);
  sent += await feed(rig.token, 3, "walking");
  await expect(status(page)).toHaveText("Live");
  await expect.poll(() => num(page, "live-session-distance")).toBe(sent * MM_PER_SECOND);
  await expect(sessionStat(page)).toHaveText(/^This session31ftsince /);
});

/** The walker's local date of a moment, as the app's addresses write it. */
const localDate = (ms: number, zone: string = ZONE) => new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));

/**
 * Two sessions, both over, the walker awake and not in use now. The Live page's last session is
 * the later one, and Activity lists it with the same start, distance and length. `lastStart` is
 * when the later one (220 seconds) began; the earlier one (40 seconds) began 14 minutes before it.
 */
async function lastSessionOnBothPages(page: Page, zone: string, lastStart: number, startedYesterday: boolean) {
  const rig = await makeRig(zone);
  await signIn(page, rig);
  const first = Array.from({ length: 40 }, (_, i) => walking(lastStart - 840_000 + i * 1000));
  const last = Array.from({ length: 220 }, (_, i) => walking(lastStart + i * 1000));
  await upload(rig.token, [...first, ...last]);
  await feed(rig.token, 2, "idle");

  // Live: the last session, with its final distance and its length. 220 x 325 mm = 71,500 mm = 234.6 ft.
  await expect(status(page)).toHaveText("Awake, not in use");
  await expect(sessionStat(page)).toHaveText(/^Last session235ft/);
  expect(await num(page, "live-session-distance")).toBe(220 * MM_PER_SECOND);
  const started = new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(lastStart)).toLowerCase().replace(/\s/g, " ");
  const liveNote = (await page.getByTestId("live-session-note").innerText()).replace(/\s/g, " ");
  // Today: when it started and how long it was. Started yesterday: the day and when it started;
  // the length is left to Activity, so that the note stays on one line of the tile.
  expect(liveNote).toBe(startedYesterday ? `yesterday ${started}` : `${started}, 3 min 40 s`);
  // The length to the second is on the note either way, for a pointer and for a screen reader.
  await expect(page.getByTestId("live-session-note")).toHaveAttribute("title", `${startedYesterday ? "Yesterday" : "Today"} ${started}, 3 min 40 s`);
  await oneLine(page, "live-session-note");
  await noteFitsItsTile(page);
  // Nothing is in progress, so the walk tiles are empty and the session is not called "this".
  await expect(page.getByTestId("live-walk-distance")).toHaveText("–");
  await expect(page.locator("[data-testid=live-stats]")).not.toContainText("This session");
  await plainWording(page, "last session");
  await noSidewaysScroll(page, "last session");
  await shot(page, startedYesterday ? "last-session-yesterday" : "last-session");

  // Activity, the day it started on: the same session is the last row, with the same start, the
  // same distance to the millimetre and the same length to the second, in the same words.
  await page.goto(`./#/day/${localDate(lastStart, zone)}?m=activity`);
  const rows = page.getByTestId("session-row");
  await expect(rows.last().locator(".session-start")).toHaveText(new RegExp(`${started.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`));
  const row = rows.last();
  expect(Number(await row.locator("[data-col=distance]").getAttribute("data-value"))).toBe(220 * MM_PER_SECOND);
  expect(Number(await row.locator("[data-col=length]").getAttribute("data-value"))).toBe(220);
  await expect(row.locator("[data-col=length]")).toHaveText(/3 min 40 s$/);
  await expect(row.locator("[data-col=distance]")).toHaveText(/235 ft$/);
  // And what the database stores for it is what both pages showed.
  const stored = await withDb(async (d) => (await d.query(
    "select started_at, walking_seconds, distance_mm from public.walks where walker_id = $1 order by started_at desc limit 1", [rig.walkerId])).rows[0]);
  expect([new Date(stored.started_at as string).getTime(), stored.walking_seconds, stored.distance_mm]).toEqual([lastStart, 220, 220 * MM_PER_SECOND]);
}

test("last session on Live is the session Activity lists: same start, same distance, same length", async ({ page }) => {
  test.setTimeout(90_000);
  // The walker is where it is about noon now, so the session, which ended three minutes ago, is
  // today's whatever the real time of day.
  const zone = zoneWhereTheHourIs(12);
  const now = Math.floor(Date.now() / 1000) * 1000;
  await lastSessionOnBothPages(page, zone, now - 400_000, false);
});

test("just after the walker's midnight, a last session that started yesterday says so on one line, and is the session Activity lists", async ({ page }) => {
  test.setTimeout(90_000);
  // QA, 2026-12-30: just after the walker's local midnight the note gained "yesterday" and took
  // two lines of the tile. Here the walker is where midnight was less than an hour ago (at most
  // an hour and a few seconds if the hour turns while this runs), and its last session began
  // 4 minutes 40 seconds before that midnight and ended a minute before it.
  const zone = zoneWhereTheHourIs(0);
  const now = Math.floor(Date.now() / 1000) * 1000;
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: zone, hour: "numeric", minute: "numeric", second: "numeric", hourCycle: "h23" }).formatToParts(new Date(now)).map((x) => [x.type, Number(x.value)]));
  expect(parts.hour, `it is hour ${parts.hour} in ${zone}`).toBeLessThanOrEqual(1);
  const midnight = now - (parts.hour * 3600 + parts.minute * 60 + parts.second) * 1000;
  const lastStart = midnight - 280_000;
  expect(localDate(lastStart, zone)).not.toBe(localDate(now, zone));
  await lastSessionOnBothPages(page, zone, lastStart, true);
});

test("the first ten seconds of a walk: this session counts up from the first second, is marked as under 10 s, and never steps back when it becomes a session", async ({ page }) => {
  test.setTimeout(90_000);
  const rig = await makeRig();
  await signIn(page, rig);

  // An earlier session, over ten minutes ago: 100 seconds, 32,500 mm = 107 ft.
  const now = Math.floor(Date.now() / 1000) * 1000;
  await upload(rig.token, Array.from({ length: 100 }, (_, i) => walking(now - 700_000 + i * 1000)));
  await feed(rig.token, 1, "idle");
  await expect(sessionStat(page)).toHaveText(/^Last session107ft/);

  // He starts walking. Second by second: the label is "This session" from the first second, the
  // number is that walk's own feet (not the last session's 107), and it only goes up.
  let sent = 0, before = -1;
  const seen: string[] = [];
  for (let i = 0; i < 13; i++) {
    sent += await feed(rig.token, 1, "walking");
    await expect.poll(() => num(page, "live-session-distance")).toBe(sent * MM_PER_SECOND);
    const mm = await num(page, "live-session-distance");
    expect(mm, `second ${sent}`).toBeGreaterThan(before);
    before = mm;
    await expect(sessionStat(page)).toContainText("This session");
    const words = await page.getByTestId("live-session-note").innerText();
    seen.push(words);
    // Under 10 walking seconds it is not a session yet, and the page says so; from 10 on it is.
    if (sent < 10) expect(words, `second ${sent}`).toBe("under 10 s so far");
    else expect(words, `second ${sent}`).toMatch(/^since \d{1,2}:\d{2} (am|pm)$/);
    if (sent === 5) { await oneLine(page, "live-session-note"); await plainWording(page, "first seconds"); await shot(page, "session-starting"); }
  }
  expect(seen.filter((w) => w === "under 10 s so far").length).toBe(9);
  // 13 x 325 = 4,225 mm = 13.9 ft, and it is the stored walk now: This walk shows the same.
  await expect(sessionStat(page)).toHaveText(/^This session14ftsince /);
  await expect.poll(() => num(page, "live-walk-distance")).toBe(13 * MM_PER_SECOND);
});

test("a database from before the one rule: the page shows the stored walk by the same rule and does not break", async ({ page }) => {
  test.setTimeout(60_000);
  const rig = await makeRig();
  await signIn(page, rig);
  const now = Math.floor(Date.now() / 1000) * 1000;
  await upload(rig.token, Array.from({ length: 40 }, (_, i) => walking(now - 600_000 + i * 1000)), undefined, [{ t: iso(now - 3_600_000), type: "wake", data: { source: "wheel" } }]);

  // The answer of the function as it was before 20261229000011: `session` is the time awake, with
  // no length. Everything else is passed through as the database sent it.
  let mode: "old" | "none" = "old";
  await page.route("**/rest/v1/rpc/live_feed", async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    body.session = mode === "old" ? { started_at: iso(now - 3_600_000), ended_at: null, distance_mm: 999_999 } : undefined;
    await route.fulfill({ response: res, json: body });
  });
  await feed(rig.token, 2, "idle");
  // Not the time awake (3,281 ft): the latest stored walk, 40 x 325 = 13,000 mm = 43 ft, which is over.
  await expect(sessionStat(page)).toHaveText(/^Last session43ft/);
  await expect(page.getByTestId("live-session-note")).toHaveText(/, 40 s$/);
  await plainWording(page, "older database");
  // And an answer with no `session` at all.
  mode = "none";
  await feed(rig.token, 2, "idle");
  await expect(status(page)).toHaveText("Awake, not in use");
  await expect(sessionStat(page)).toHaveText(/^Last session43ft/);
  await expect(page.getByTestId("live-page")).toBeVisible();
});

test("awake and not in use, asleep since a time, awake again: each is told apart, and `now` alone records nothing", async ({ page }) => {
  test.setTimeout(90_000);
  const rig = await makeRig();
  await signIn(page, rig);

  await feed(rig.token, 3, "idle");
  await expect(status(page)).toHaveText("Awake, not in use");
  await expect(status(page)).toHaveAttribute("data-state", "awake");
  await expect(note(page)).toHaveText("Updated just now. Nothing is recorded until the walker is in use.");
  await statusCardOnce(page, "awake");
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
  await expect(status(page)).toHaveText(/^Asleep since \d{1,2}:\d{2}:\d{2} (am|pm)$/);
  await expect(status(page)).toHaveAttribute("data-state", "asleep");
  await expect(note(page)).toHaveText("The walker sleeps when it has not been used for a while and wakes when it is used.");
  await statusCardOnce(page, "asleep");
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
    await statusCardOnce(page, `${width} px`);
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

// Every `sim:live` run begins with the stand-up: a push on the walker with the wheels still, then
// the walk. Its length is repeatable (3 to 8 whole seconds, 7 for a run's first), so it is asked
// of the simulator's own function instead of guessed.
const STAND_UP_SECONDS: number = loopLeadSeconds(liveCfg);
// Walking reads 106 lb, a slow rise and fall of 4 and scatter of at most 7.5: 94.5 to 117.5 lb.
// The tests allow 85 to 127. A stand-up peaks at 1.4 to 1.8 times 106 with the same scatter:
// under 199 lb.
const WALKING_LB = [85, 127], SPIKE_MOST_LB = 199;

/** One render of the Live page: the weight now, the speed now (0 with the wheels still) and the walk's walking seconds (0 before it). */
const liveNow = (page: Page) => page.evaluate(() => {
  const value = (id: string) => Number(document.querySelector(`[data-testid=${id}]`)?.getAttribute("data-value"));
  return { weight: value("live-weight"), speed: value("live-speed"), walkTime: value("live-walk-time") };
});

/** Starts `npm run sim:live` for the saved simulated login; `stop` ends it and takes out what it added. */
function runSimLive(minutes: number) {
  const login = simLogin();
  const started = new Date().toISOString();
  const child = spawn(process.execPath, ["simulator/run-live.mjs", "--minutes", String(minutes)], { cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"] });
  const out = { text: "" };
  child.stdout.on("data", (b) => { out.text += b; });
  child.stderr.on("data", (b) => { out.text += b; });
  const done = new Promise<number | null>((r) => child.on("exit", r));
  const stop = async () => {
    child.kill();
    await done;
    // Put the simulated year back as it was loaded: take out what this run added.
    await withDb(async (d) => {
      await d.query("delete from public.samples where walker_id = $1 and t >= $2::timestamptz - interval '5 seconds'", [login.walker_id, started]);
      await d.query("delete from public.events where walker_id = $1 and t >= $2::timestamptz - interval '5 seconds'", [login.walker_id, started]);
      await d.query("delete from public.walker_live where walker_id = $1", [login.walker_id]);
      await d.query("select public.rebuild_summaries($1, $2::timestamptz - interval '10 minutes', now() + interval '10 minutes')", [login.walker_id, started]);
    });
  };
  return { login, out, done, stop };
}

// Steven, 2026-12-29: "the live card jitters every second because the number before seconds ago i
// think dissapears upon every reload". While the walker is live nothing in the status card may
// change from one second to the next, and no number on the page may blank or change its width.
test("while live, the status card does not change from one second to the next and no number blanks or changes width", async ({ page }) => {
  test.setTimeout(120_000);
  const sim = runSimLive(0.6);
  try {
    await signIn(page, sim.login);
    await expect(status(page)).toHaveText("Live", { timeout: 20_000 });
    // The run begins with the stand-up, wheels still: the 4 walking seconds come after it. The
    // wait is the page's own walking time, allowed the stand-up's length on top of the usual 10 s.
    await expect.poll(() => num(page, "live-walk-time"), { timeout: (STAND_UP_SECONDS + 10) * 1000 }).toBeGreaterThanOrEqual(4);
    await expect(page.getByTestId("live-speed")).not.toHaveText("–");
    const walkingNow = await liveNow(page);
    expect(walkingNow.speed).toBeGreaterThan(0.5);
    expect(walkingNow.weight).toBeLessThan(WALKING_LB[1]);

    // Every 100 ms for 5 seconds: the card's text and box, and every live number's text and box.
    const samples = await page.evaluate(async (ids) => {
      const out: { card: string; box: number[]; reads: number; numbers: Record<string, { text: string; width: number; left: number; holder: number }> }[] = [];
      const box = (el: Element) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map((v) => Math.round(v * 10) / 10); };
      for (let i = 0; i < 50; i++) {
        const card = document.querySelector("[data-testid=live-status-card]") as HTMLElement;
        const numbers: Record<string, { text: string; width: number; left: number; holder: number }> = {};
        for (const id of ids) {
          const el = document.querySelector(`[data-testid=${id}]`) as HTMLElement;
          const r = el.getBoundingClientRect();
          numbers[id] = { text: el.innerText, width: r.width, left: r.left, holder: (el.parentElement as HTMLElement).closest("div, dd")!.getBoundingClientRect().width };
        }
        out.push({ card: card.innerText, box: box(card), reads: Number((document.querySelector("[data-testid=live-page]") as HTMLElement).dataset.reads), numbers });
        await new Promise((r) => setTimeout(r, 100));
      }
      return out;
    }, LIVE_NUMBERS);

    // The page did read while it was watched: about once a second.
    expect(samples[samples.length - 1].reads - samples[0].reads).toBeGreaterThanOrEqual(3);
    // The card: one text and one box for all 5 seconds.
    expect([...new Set(samples.map((x) => x.card))]).toEqual(["Live\n\nUpdated just now. The walker sends a reading every second while it is awake."]);
    expect([...new Set(samples.map((x) => x.box.join(" ")))].length, JSON.stringify([...new Set(samples.map((x) => x.box.join(" ")))])).toBe(1);
    // The numbers: something did change (the walker is walking) and none was ever blank. The place
    // each number sits in (its stat, its row, its side of the card) never changed width, and the
    // number's own box did not change width or move by more than a pixel while it kept its count
    // of characters (99 to 100 is one more figure; tabular figures make every other change the same width).
    expect(new Set(samples.map((x) => x.numbers["live-weight"].text)).size).toBeGreaterThan(1);
    expect(new Set(samples.map((x) => x.numbers["live-session-distance"].text)).size).toBeGreaterThan(1);
    for (const id of LIVE_NUMBERS) {
      const seen = samples.map((x) => x.numbers[id]);
      expect(seen.filter((n) => !/\d/.test(n.text)).map((n) => n.text), `${id} was blank`).toEqual([]);
      const holders = seen.map((n) => n.holder);
      expect(Math.max(...holders) - Math.min(...holders), `${id}: the box it sits in changed width`).toBeLessThanOrEqual(1);
      for (let i = 1; i < seen.length; i++) {
        if (seen[i].text.length !== seen[i - 1].text.length) continue; // 99 to 100: one more figure
        expect(Math.abs(seen[i].width - seen[i - 1].width), `${id}: "${seen[i - 1].text}" to "${seen[i].text}"`).toBeLessThanOrEqual(1);
        expect(Math.abs(seen[i].left - seen[i - 1].left), `${id} moved: "${seen[i - 1].text}" to "${seen[i].text}"`).toBeLessThanOrEqual(1);
      }
      expect(await page.getByTestId(id).evaluate((el) => getComputedStyle(el).fontVariantNumeric), id).toContain("tabular-nums");
    }
    expect(await note(page).evaluate((el) => getComputedStyle(el).fontVariantNumeric)).toContain("tabular-nums");
    expect(await status(page).evaluate((el) => getComputedStyle(el).fontVariantNumeric)).toContain("tabular-nums");
  } finally {
    await sim.stop();
  }
});

test("`npm run sim:live` feeds the Live page of the saved simulated login", async ({ page }) => {
  test.setTimeout(120_000);
  // Signed in before the device starts, so the page is watching from the run's first second.
  await signIn(page, simLogin());
  await expect(page).toHaveURL(/#\/live$/);
  await expect(page.getByTestId("simulated-label")).toHaveText("Simulated data");
  // The stand-up's seconds, then 17 seconds of walking (it ran 18 s, all walking, before the spikes).
  const sim = runSimLive((STAND_UP_SECONDS + 17) / 60);
  try {
    await expect(status(page)).toHaveText("Live", { timeout: 20_000 });
    // The run begins with the stand-up: a push above anything walking reads, the wheels still and
    // no walk begun. Every reading the page shows is kept, a look every 100 ms, until the walk has begun.
    const seen: { weight: number; speed: number; walkTime: number }[] = [];
    await expect.poll(async () => {
      seen.push(await liveNow(page));
      return seen[seen.length - 1].walkTime;
    }, { timeout: (STAND_UP_SECONDS + 10) * 1000, intervals: [100] }).toBeGreaterThanOrEqual(1);
    const standing = seen.filter((x) => x.walkTime === 0 && x.speed === 0);
    const push = Math.max(...standing.map((x) => x.weight));
    expect(push, `the stand-up, of ${JSON.stringify(seen)}`).toBeGreaterThan(WALKING_LB[1]);
    expect(push).toBeLessThan(SPIKE_MOST_LB);
    // Then the walk: about 106 lb on the walker and counts on both wheels. From here on every
    // reading the page shows is a walking one, inside the walking range, for 4 more walking seconds.
    await expect.poll(() => num(page, "live-speed")).toBeGreaterThan(0.5);
    const walked: { weight: number; speed: number; walkTime: number }[] = [];
    await expect.poll(async () => {
      walked.push(await liveNow(page));
      return walked[walked.length - 1].walkTime;
    }, { intervals: [100] }).toBeGreaterThanOrEqual(6);
    for (const x of walked) {
      expect(x.weight, JSON.stringify(walked)).toBeGreaterThan(WALKING_LB[0]);
      expect(x.weight, JSON.stringify(walked)).toBeLessThan(WALKING_LB[1]);
    }
    await expect.poll(() => attr(page, "live-weight-chart", "data-points")).toBeGreaterThanOrEqual(8);
    await expect.poll(() => num(page, "live-walk-time")).toBeGreaterThanOrEqual(8);
    await shot(page, "sim");
    expect(await sim.done, sim.out.text).toBe(0);
  } finally {
    await sim.stop();
  }
});
