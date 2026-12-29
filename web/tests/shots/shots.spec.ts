// npm run shots:m3
// Saves a screenshot of every view and state at 390 and 1440 wide into qa/report/ (git-ignored),
// named m3-<nn>-<what>-<phone|wide>.png. Not a test of anything: it is for looking at.
// Everything it adds to the database it removes again.
// Distance is the headline by default, so the plain names show it; the Weight and Speed headlines
// are m3-<nn>-weight-… and m3-<nn>-speed-….

import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  addDays, clearUserData, dstDays, emptyWeek, ensureSecondUser, ensureUnlinkedUser, fullWeeks, insertGoal, manifest, mondayOf,
  open, removeSecondUser, removeUnlinkedUser, reportDir, setLastSeen, settled, showAs, signIn, simLogin, today, walkerId, withDb,
} from "../support";

let n = 0;
async function shot(page: Page, name: string) {
  mkdirSync(reportDir, { recursive: true });
  const size = test.info().project.name.endsWith("wide") ? "wide" : "phone";
  n += 1;
  await settled(page);
  // A full-page capture would paint the floating tab bar across the middle of the page.
  // For the picture only, it is pinned to the end of the page instead.
  await page.addStyleTag({ content: ".shell{position:relative}.tabbar{position:absolute!important}" }).catch(() => {});
  await page.waitForTimeout(150);
  await page.screenshot({ path: join(reportDir, `m3-${String(n).padStart(2, "0")}-${name}-${size}.png`), fullPage: true });
}

test.describe.configure({ mode: "serial" });

let originalLastSeen: unknown;
test.beforeAll(async () => {
  await withDb(async (d) => {
    originalLastSeen = (await d.query("select last_seen_at from public.walkers where id = $1", [walkerId()])).rows[0].last_seen_at;
    await clearUserData(d);
    await setLastSeen(d, 12);
  });
});
test.afterAll(async () => {
  await withDb(async (d) => {
    await clearUserData(d);
    await removeSecondUser(d);
    await removeUnlinkedUser(d);
    await d.query("update public.walkers set last_seen_at = $2, weight_display_factor = 1.0 where id = $1", [walkerId(), originalLastSeen]);
  });
});

test("signed out", async ({ page }) => {
  await page.goto("./");
  await expect(page.getByTestId("login-card")).toBeVisible();
  await shot(page, "login");
  await page.getByTestId("login-email").fill("someone@example.test");
  await page.getByTestId("login-password").fill("wrong password");
  await page.getByTestId("login-submit").click();
  await expect(page.getByTestId("login-error")).toBeVisible();
  await shot(page, "login-wrong-password");
});

test("the six views, with no goal and no baseline", async ({ page }) => {
  const t = today();
  const [lastFull] = fullWeeks(1);
  const dst = dstDays();
  await signIn(page);
  await open(page, "latest"); await shot(page, "latest");
  await showAs(page, "Table"); await shot(page, "latest-table"); await showAs(page, "Chart");
  await open(page, `day/${addDays(t, -1)}`); await shot(page, "day");
  await showAs(page, "Table"); await shot(page, "day-table"); await showAs(page, "Chart");
  await open(page, `day/${dst.spring}`); await showAs(page, "Table"); await shot(page, "day-clocks-forward-23-hours-table"); await showAs(page, "Chart");
  await open(page, `day/${dst.autumn}`); await shot(page, "day-clocks-back-25-hours");
  await showAs(page, "Table"); await shot(page, "day-clocks-back-25-hours-table"); await showAs(page, "Chart");
  await open(page, "week"); await shot(page, "week-in-progress");
  await open(page, `week/${lastFull}`); await shot(page, "week");
  await showAs(page, "Table"); await shot(page, "week-table"); await showAs(page, "Chart");
  await open(page, `week/${emptyWeek()}`); await shot(page, "week-no-data");
  await open(page, `month/${emptyWeek()}`); await shot(page, "month-with-gap");
  await open(page, "month"); await shot(page, "month-in-progress");
  await showAs(page, "Table"); await shot(page, "month-table"); await showAs(page, "Chart");
  await open(page, "year"); await shot(page, "year");
  await showAs(page, "Table"); await shot(page, "year-table"); await showAs(page, "Chart");
  await open(page, `year/${manifest().start_date}`); await shot(page, "year-with-three-days");
  await open(page, "custom"); await shot(page, "custom-30-days");
  await open(page, `custom/${addDays(t, -199)}/${t}`); await shot(page, "custom-by-month");
  await open(page, `custom/${addDays(t, -27)}/${t}?b=${addDays(t, -55)}_${addDays(t, -28)}`); await shot(page, "custom-two-ranges");
  await showAs(page, "Table"); await shot(page, "custom-two-ranges-table"); await showAs(page, "Chart");
  await open(page, `custom/${addDays(t, -6)}/${t}?b=${emptyWeek()}_${addDays(emptyWeek(), 6)}`); await shot(page, "custom-other-range-empty");
  const quiet = manifest().quiet_days.at(-1) as string;
  await open(page, `day/${quiet}`); await shot(page, "day-not-enough-data");
});

test("goals and walker pages with nothing set", async ({ page }) => {
  await signIn(page);
  await open(page, "goals"); await shot(page, "goals-none");
  await page.getByTestId("goal-submit").click();
  await expect(page.getByTestId("goal-error")).toBeVisible();
  await shot(page, "goals-form-error");
  await open(page, "walker"); await shot(page, "walker");
  await page.getByTestId("zero-open").click();
  await expect(page.getByTestId("zero-dialog")).toBeVisible();
  await page.waitForTimeout(100);
  await page.screenshot({ path: join(reportDir, `m3-${String(++n).padStart(2, "0")}-walker-zero-dialog-${test.info().project.name.endsWith("wide") ? "wide" : "phone"}.png`) });
  await page.getByTestId("zero-confirm").click();
  await expect(page.getByTestId("zero-status")).toHaveAttribute("data-status", "pending");
  await shot(page, "walker-zero-waiting");
  await withDb((d) => d.query("update public.commands set status = 'done', result = '{\"old\":[0.4,-0.2],\"new\":[0,0]}', completed_at = now() where walker_id = $1", [walkerId()]));
  await page.reload(); await settled(page);
  await expect(page.getByTestId("zero-status")).toHaveAttribute("data-status", "done");
  await shot(page, "walker-zero-done");
  await withDb((d) => d.query("update public.commands set status = 'failed', result = '{\"reason\":\"readings not steady\"}' where walker_id = $1", [walkerId()]));
  await page.reload(); await settled(page);
  await shot(page, "walker-zero-failed");
  await page.getByTestId("baseline-add").click();
  await shot(page, "walker-baseline-form");
});

test("goals in every state, goal lines and a baseline", async ({ page }) => {
  const t = today();
  const monday = mondayOf(t);
  const [w1, w2, w3] = fullWeeks(3);
  const quiet = manifest().quiet_days.filter((q) => q < addDays(w3, -1)).at(-1) as string;
  await withDb(async (d) => {
    await clearUserData(d);
    await insertGoal(d, { start: addDays(monday, 7), end: addDays(monday, 13), target: 104, direction: "at_or_under" });
    await insertGoal(d, { start: monday, end: addDays(monday, 6), target: 108, direction: "at_or_under" });
    await insertGoal(d, { start: w1, end: addDays(w1, 6), target: 110, direction: "at_or_under" });
    await insertGoal(d, { start: w2, end: addDays(w2, 6), target: 105, direction: "at_or_under" });
    await insertGoal(d, { start: w3, end: addDays(w3, 6), target: 104, direction: "at_least" });
    await insertGoal(d, { start: quiet, end: quiet, target: 110, direction: "at_or_under" });
    await insertGoal(d, { start: emptyWeek(), end: addDays(emptyWeek(), 6), target: 115, direction: "at_least" });
    await d.query("insert into public.baselines (walker_id, name, start_date, end_date, is_active) values ($1, 'First month', $2, $3, true)",
      [walkerId(), manifest().start_date, addDays(manifest().start_date, 29)]);
  });
  await signIn(page);
  await open(page, "goals"); await shot(page, "goals-all-states");
  // Goal and baseline lines are about pounds: they are drawn with Weight chosen.
  await open(page, "week?m=weight"); await shot(page, "weight-week-goal-in-progress-and-baseline");
  await open(page, `week/${w1}?m=weight`); await shot(page, "weight-week-goal-ended");
  await open(page, `week/${w1}`); await shot(page, "week-goal-ended-distance-headline");
  await open(page, "month?m=weight"); await shot(page, "weight-month-goal-lines-for-their-dates");
  await showAs(page, "Table"); await shot(page, "weight-month-goal-lines-table"); await showAs(page, "Chart");
  await open(page, "year?m=weight"); await shot(page, "weight-year-goals-and-baseline");
  await open(page, "walker"); await shot(page, "walker-baseline-set");
  await withDb((d) => clearUserData(d));
});

test("check-in notice, estimated label, loading, error and offline", async ({ page, context }) => {
  await withDb((d) => setLastSeen(d, 200));
  await signIn(page);
  await open(page, "week"); await shot(page, "no-check-in-for-over-2-hours");
  await open(page, "walker"); await shot(page, "walker-no-check-in");
  await withDb(async (d) => {
    await setLastSeen(d, 12);
    await d.query("update public.walkers set weight_display_factor = 1.25 where id = $1", [walkerId()]);
  });
  await page.reload(); await open(page, "week"); await shot(page, "week-estimated-factor-not-1");
  await open(page, "week?m=weight"); await shot(page, "weight-week-estimated-factor-not-1");
  await withDb((d) => d.query("update public.walkers set weight_display_factor = 1.0 where id = $1", [walkerId()]));

  // Loading: hold the data requests back.
  await page.reload(); await settled(page);
  let release: () => void = () => {};
  const held = new Promise<void>((r) => { release = r; });
  await page.route("**/rest/v1/daily_summaries**", async (route) => { await held; await route.continue(); });
  await page.goto("./#/month");
  await expect(page.getByTestId("loading")).toBeVisible();
  await page.waitForTimeout(200);
  mkdirSync(reportDir, { recursive: true });
  const size = test.info().project.name.endsWith("wide") ? "wide" : "phone";
  await page.screenshot({ path: join(reportDir, `m3-${String(++n).padStart(2, "0")}-loading-${size}.png`), fullPage: true });
  release();
  await settled(page);
  await page.unroute("**/rest/v1/daily_summaries**", );

  // Error: the database answers with a failure.
  await page.route("**/rest/v1/daily_summaries**", (route) => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "The server could not answer (500)" }) }));
  await page.goto("./#/year");
  await expect(page.getByTestId("error-state")).toBeVisible();
  await shot(page, "error");
  await page.unroute("**/rest/v1/daily_summaries**");

  // Offline.
  await open(page, "week");
  await context.setOffline(true);
  await page.goto("./#/month").catch(() => {});
  await page.evaluate(() => { window.location.hash = "#/month"; });
  await expect(page.getByTestId("offline-banner")).toBeVisible();
  await expect(page.getByTestId("offline-state")).toBeVisible();
  await shot(page, "offline");
  await context.setOffline(false);
});

test("a second walker with no data, and a login with no walker", async ({ page }) => {
  const second = await withDb((d) => ensureSecondUser(d));
  await signIn(page, second);
  await expect(page.getByTestId("walker-picker")).toBeVisible();
  await open(page, "week"); await shot(page, "walker-picker-two-walkers");
  await page.getByTestId("walker-picker").selectOption(second.emptyWalkerId);
  await settled(page);
  for (const route of ["latest", "day", "week", "month", "year", "custom", "goals", "walker"]) {
    await open(page, route); await shot(page, `new-walker-${route}`);
  }
  await page.evaluate(() => window.localStorage.clear());

  const unlinked = await withDb((d) => ensureUnlinkedUser(d));
  await page.goto("./");
  await signIn(page, unlinked);
  await expect(page.getByTestId("no-walker")).toBeVisible();
  await shot(page, "login-with-no-walker");
  expect(simLogin().email).not.toBe(unlinked.email);
});

// Milestone 3 additions: the metric switch (Speed and Weight as the headline) and the sizes in between.
const METRIC_VIEWS = (): [string, string][] => {
  const t = today();
  return [
    ["latest", "latest"], [`day/${addDays(t, -1)}`, "day"], ["week", "week-in-progress"], [`week/${fullWeeks(1)[0]}`, "week"],
    [`month/${emptyWeek()}`, "month-with-gap"], ["month", "month-in-progress"], ["year", "year"], ["custom", "custom-30-days"],
    [`custom/${addDays(t, -199)}/${t}`, "custom-by-month"],
    [`custom/${addDays(t, -27)}/${t}?b=${addDays(t, -55)}_${addDays(t, -28)}`, "custom-two-ranges"],
  ];
};
const withM = (route: string, metric: string) => `${route}${route.includes("?") ? "&" : "?"}m=${metric}`;

test("Weight and Speed as the headline on every view", async ({ page }) => {
  await signIn(page);
  for (const metric of ["weight", "speed"]) {
    for (const [route, name] of METRIC_VIEWS()) {
      await open(page, withM(route, metric)); await shot(page, `${metric}-${name}`);
    }
    await open(page, withM(`week/${fullWeeks(1)[0]}`, metric));
    await showAs(page, "Table"); await shot(page, `${metric}-week-table`); await showAs(page, "Chart");
    await open(page, withM("latest", metric));
    await showAs(page, "Table"); await shot(page, `${metric}-latest-table`); await showAs(page, "Chart");
  }
});

test("the sizes in between: 600, 768, 1024 and 1280", async ({ page }) => {
  test.skip(test.info().project.name !== "shots-phone", "sets its own sizes; once is enough");
  const [w1] = fullWeeks(1);
  await withDb(async (d) => {
    await clearUserData(d);
    await insertGoal(d, { start: w1, end: addDays(w1, 6), target: 110, direction: "at_or_under" });
  });
  await signIn(page);
  mkdirSync(reportDir, { recursive: true });
  const snap = async (width: number, name: string) => {
    await settled(page);
    const style = await page.addStyleTag({ content: ".shell{position:relative}.tabbar{position:absolute!important}" });
    await page.waitForTimeout(150);
    await page.screenshot({ path: join(reportDir, `m3-size-${width}-${name}.png`), fullPage: true });
    await style.evaluate((el) => (el as Element).remove());
  };
  for (const width of [600, 768, 1024, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await open(page, `week/${w1}`); await snap(width, "week");
    await showAs(page, "Table"); await snap(width, "week-table"); await showAs(page, "Chart");
    await open(page, `week/${w1}?m=speed`); await snap(width, "week-speed");
    await open(page, `week/${w1}?m=weight`); await snap(width, "week-weight");
    if (width === 600 || width === 1280) continue;
    for (const route of ["month", "latest", "goals", "walker"]) { await open(page, route); await snap(width, route); }
  }
  await withDb((d) => clearUserData(d));
});
