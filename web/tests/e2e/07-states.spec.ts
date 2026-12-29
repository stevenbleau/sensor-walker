// Plan section 8, "Other behavior", and the task's login, walker picker and local-only rules:
// sign in and out, the walker picker, the simulated label, the check-in notice, the Zero button,
// the display factor, the baseline, loading / error / offline, and no requests to anyone but Supabase.

import { expect, test } from "@playwright/test";
import {
  addDays, clearUserData, ensureSecondUser, ensureUnlinkedUser, expected, fullWeeks, lb, manifest, open, removeSecondUser,
  removeUnlinkedUser, setLastSeen, settled, showAs, signIn, simLogin, today, withM, walkerId, withDb,
} from "../support";

let originalLastSeen: unknown;
test.beforeAll(async () => {
  await withDb(async (d) => {
    originalLastSeen = (await d.query("select last_seen_at from public.walkers where id = $1", [walkerId()])).rows[0].last_seen_at;
    await clearUserData(d);
    await setLastSeen(d, 12);
  });
});
test.afterEach(async () => {
  await withDb(async (d) => {
    await clearUserData(d);
    await d.query("update public.walkers set weight_display_factor = 1.0 where id = $1", [walkerId()]);
    await setLastSeen(d, 12);
  });
});
test.afterAll(async () => {
  await withDb(async (d) => {
    await removeSecondUser(d);
    await removeUnlinkedUser(d);
    await d.query("update public.walkers set last_seen_at = $2 where id = $1", [walkerId(), originalLastSeen]);
  });
});

test("sign in, a wrong password, sign out, and a login with no walker", async ({ page }) => {
  await page.goto("./#/month");
  await expect(page.getByTestId("login-card")).toBeVisible();
  await page.getByTestId("login-email").fill(simLogin().email);
  await page.getByTestId("login-password").fill("not the password");
  await page.getByTestId("login-submit").click();
  await expect(page.getByTestId("login-error")).toBeVisible();
  await expect(page.locator(".shell")).toHaveCount(0);

  await page.getByTestId("login-password").fill(simLogin().password);
  await page.getByTestId("login-submit").click();
  // Signed in, on the page that was asked for; a reload keeps both the session and the page.
  await expect(page.getByTestId("view-switch").locator("[aria-current=page], [aria-pressed=true]")).toHaveText("Month");
  await page.reload();
  await expect(page.getByTestId("avg-weight")).toBeVisible();
  expect(page.url()).toMatch(/\/sensor-walker\/#\/month$/);

  await open(page, "walker"); // on a phone, Sign out is on the Walker page; on a wide screen it is also in the sidebar
  await page.getByTestId("sign-out").filter({ visible: true }).first().click();
  await expect(page.getByTestId("login-card")).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("login-card")).toBeVisible();

  const unlinked = await withDb((d) => ensureUnlinkedUser(d));
  await signIn(page, unlinked);
  await expect(page.getByTestId("no-walker")).toBeVisible();
  await expect(page.getByTestId("avg-weight")).toHaveCount(0);
});

test("the walker picker shows only with more than one walker; simulated data is labeled", async ({ page }) => {
  await signIn(page);
  await open(page, "week");
  await expect(page.getByTestId("walker-picker")).toHaveCount(0);
  await expect(page.getByTestId("simulated-label")).toHaveText("Simulated data");
  for (const route of ["latest", "day", "month", "year", "custom", "goals", "walker"]) {
    await open(page, route);
    await expect(page.getByTestId("simulated-label"), route).toBeVisible();
  }
  await page.getByTestId("sign-out").filter({ visible: true }).first().click();
  await expect(page.getByTestId("login-card")).toBeVisible();

  const second = await withDb((d) => ensureSecondUser(d));
  await signIn(page, second);
  await open(page, "week");
  const picker = page.getByTestId("walker-picker");
  await expect(picker).toBeVisible();
  await expect(picker.locator("option")).toHaveCount(2);
  await picker.selectOption(walkerId());
  await expect(page.getByTestId("avg-weight")).toBeVisible();
  await picker.selectOption(second.emptyWalkerId);
  await expect(page.getByTestId("empty-period")).toBeVisible();
  // The choice is kept across a reload.
  await page.reload();
  await expect(page.getByTestId("walker-picker")).toHaveValue(second.emptyWalkerId);
  await page.evaluate(() => window.localStorage.clear());
});

test("only named walker columns are asked for, and nothing is requested from anyone but the local Supabase", async ({ page }) => {
  const urls: string[] = [];
  page.on("request", (r) => urls.push(r.url()));
  await signIn(page);
  for (const route of ["latest", "day", "week", "month", "year", "custom", "goals", "walker"]) await open(page, route);
  const hosts = new Set(urls.filter((u) => /^https?:/.test(u)).map((u) => new URL(u).host));
  expect([...hosts].sort()).toEqual(["127.0.0.1:4317", "127.0.0.1:54321"]);
  // The font is self-hosted.
  expect(urls.some((u) => u.startsWith("http://127.0.0.1:4317/sensor-walker/") && /plus-jakarta-sans.*\.woff2/.test(u))).toBe(true);
  expect(await page.evaluate(() => document.fonts.check('500 16px "Plus Jakarta Sans"'))).toBe(true);
  // The walkers table is never read with "*", and the token hash is never asked for.
  const walkerReads = urls.filter((u) => u.includes("/rest/v1/walkers"));
  expect(walkerReads.length).toBeGreaterThan(0);
  for (const u of walkerReads) {
    const select = new URL(u).searchParams.get("select") ?? "*";
    expect(select).not.toContain("*");
    expect(select).not.toContain("token_hash");
  }
  // Per-second samples are read on Latest only: by now every view has been opened once.
  const sampleReads = urls.filter((u) => u.includes("/rest/v1/samples"));
  expect(sampleReads.length).toBeGreaterThan(0);
  urls.length = 0;
  for (const route of ["day", "week", "month", "year", "custom", "goals", "walker"]) await open(page, route);
  expect(urls.filter((u) => u.includes("/rest/v1/samples"))).toEqual([]);
});

test("pounds lead, the note about the back legs, a table for every chart, no left or right, no judging words or colors", async ({ page }) => {
  await signIn(page);
  const t = today();
  for (const route of ["latest", `day/${addDays(t, -1)}`, `week/${fullWeeks(1)[0]}`, "month", "year", "custom"]) {
    await open(page, withM(route, "weight"));
    // With Weight chosen, the average in pounds is the first number in the page.
    const first = page.locator("main .metric-value").first();
    await expect(first, route).toHaveAttribute("data-testid", "avg-weight");
    await expect(page.locator("main .metric-unit").first(), route).toHaveText("lb");
    await expect(page.getByTestId("hero"), route).toContainText("Measured at the back legs. Compare it with your own past numbers.");
    const chartText = await page.locator("main").innerText();
    // Every chart has a table with the same numbers.
    await expect(page.locator("[data-testid=chart-card] svg").first(), route).toBeVisible();
    await showAs(page, "Table");
    await expect(page.getByTestId("data-table"), route).toBeVisible();
    await expect(page.locator("[data-testid=chart-card] svg"), route).toHaveCount(0);
    expect(await page.getByTestId("data-table").locator("tbody tr").count(), route).toBeGreaterThan(0);
    const text = chartText + (await page.locator("main").innerText());
    await showAs(page, "Chart");
    expect(text, route).not.toMatch(/\bleft\b|\bright\b/i);
    expect(text, route).not.toMatch(/\bbetter\b|\bworse\b|\bimprov|\bgood\b|\bbad\b|\btoo (much|little|high|low)\b|\bshould\b|\btry to\b/i);
    expect(text, route).not.toMatch(/%\s*of (your )?body ?weight|body ?weight/i);
    // A chart has a text alternative.
    expect(await page.locator("[data-testid=chart-card] svg").first().getAttribute("aria-label"), route).toMatch(/chart of .{20,}/i);
  }
  // No red or green anywhere: every text and fill color is grey, white, charcoal or the one teal.
  await open(page, `week/${fullWeeks(1)[0]}`);
  const colors = await page.evaluate(() => {
    const out = new Set<string>();
    for (const el of document.querySelectorAll("body *")) {
      const s = getComputedStyle(el);
      for (const c of [s.color, s.backgroundColor, s.borderTopColor, s.fill, s.stroke]) if (c.startsWith("rgb")) out.add(c);
    }
    return [...out];
  });
  for (const c of colors) {
    const [r, g, b] = c.match(/[\d.]+/g)!.map(Number);
    const grey = Math.max(r, g, b) - Math.min(r, g, b) <= 12;
    // The one teal and its tints, down to the Figma file's lightest (accent-mist #C5DDE1, accent-tint #D9F9FB):
    // green and blue both above red, and close to each other. A red, a green or an amber is not.
    const teal = b >= r + 20 && g >= r + 20 && Math.abs(g - b) <= 16;
    expect(grey || teal, `color ${c}`).toBe(true);
  }
});

test("tapping a day lists that day's walks", async ({ page }) => {
  const [monday] = fullWeeks(1);
  const day = manifest().days.find((d) => d.date >= monday && d.walks.length >= 2)!;
  const index = (Date.parse(day.date) - Date.parse(monday)) / 86_400_000;
  await signIn(page);
  await open(page, `week/${monday}?m=weight`);
  await page.locator(".chart-hit").nth(index).click();
  const e = expected(day.date, day.date);
  await expect(page.getByTestId("readout")).toContainText(`${lb(e.avg as number)} lb`);
  const rows = page.getByTestId("walks-card").locator("tbody tr");
  await expect(rows).toHaveCount(day.walks.length);
  // Each walk with its own average: its weight sum over its walking seconds.
  for (const [i, w] of day.walks.entries()) await expect(rows.nth(i)).toContainText(lb(w.weight_sum_lb / w.walking_seconds));
  // And from the table: choosing the row does the same.
  await showAs(page, "Table");
  await page.getByTestId("data-table").locator("tbody tr").nth(0).locator("button, a").first().click();
  await expect(page.getByTestId("walks-card").locator("tbody tr")).toHaveCount(manifest().days.find((d) => d.date === monday)!.walks.length);
});

test("no check-in for over 2 hours: a notice, with the last check-in time", async ({ page }) => {
  await signIn(page);
  await open(page, "week");
  await expect(page.getByTestId("check-in-notice")).toHaveCount(0); // 12 minutes ago
  await withDb((d) => setLastSeen(d, 119));
  await page.reload(); await settled(page);
  await expect(page.getByTestId("check-in-notice")).toHaveCount(0);
  await withDb((d) => setLastSeen(d, 125));
  await page.reload(); await settled(page);
  await expect(page.getByTestId("check-in-notice")).toContainText("No check-in for over 2 hours");
  await expect(page.getByTestId("check-in-notice")).toContainText(/Last check-in (today|yesterday)/);
  await open(page, "walker");
  await expect(page.getByTestId("check-in-notice")).toBeVisible();
  await expect(page.getByTestId("last-check-in")).toBeVisible();
});

test("Zero: says hands off, can be cancelled, asks the walker, and shows the result", async ({ page }) => {
  const count = () => withDb(async (d) => (await d.query("select count(*)::int as n from public.commands where walker_id = $1", [walkerId()])).rows[0].n as number);
  await signIn(page);
  await open(page, "walker");
  await page.getByTestId("zero-open").click();
  const dialog = page.getByTestId("zero-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(/hands off/i);
  await page.getByTestId("zero-cancel").click();
  await expect(dialog).toBeHidden();
  expect(await count()).toBe(0);

  await page.getByTestId("zero-open").click();
  await page.getByTestId("zero-confirm").click();
  await expect(page.getByTestId("zero-status")).toHaveAttribute("data-status", "pending");
  await expect(page.getByTestId("zero-open")).toBeDisabled(); // one request at a time
  const row = await withDb(async (d) => (await d.query(
    "select c.type, c.status, u.email from public.commands c join auth.users u on u.id = c.created_by where c.walker_id = $1", [walkerId()])).rows);
  expect(row).toEqual([{ type: "zero", status: "pending", email: simLogin().email }]);

  // The walker answers (here: the test, as the ingest function would).
  await withDb((d) => d.query("update public.commands set status = 'done', result = '{\"old\":[0.4,-0.2],\"new\":[0,0]}', completed_at = now() where walker_id = $1", [walkerId()]));
  await page.reload(); await settled(page);
  await expect(page.getByTestId("zero-status")).toHaveAttribute("data-status", "done");
  await expect(page.getByTestId("zero-status")).toContainText("Zeroed");
  await expect(page.getByTestId("zero-open")).toBeEnabled();

  await withDb((d) => d.query("update public.commands set status = 'failed', result = '{\"reason\":\"readings not steady\"}' where walker_id = $1", [walkerId()]));
  await page.reload(); await settled(page);
  await expect(page.getByTestId("zero-status")).toContainText("Not zeroed");
  await expect(page.getByTestId("zero-status")).toContainText("readings not steady");
  await expect(page.getByTestId("zero-status")).toContainText("Nothing was changed");
});

test("the display factor: not applied and not mentioned at 1.0; applied and labeled estimated otherwise", async ({ page }) => {
  const [monday] = fullWeeks(1);
  const e = expected(monday, addDays(monday, 6));
  await signIn(page);
  await open(page, `week/${monday}`);
  await expect(page.getByTestId("avg-weight")).toHaveText(lb(e.avg as number));
  await expect(page.getByTestId("estimated-note")).toHaveCount(0);
  expect(await page.locator("body").innerText()).not.toMatch(/estimated/i);

  await withDb((d) => d.query("update public.walkers set weight_display_factor = 1.25 where id = $1", [walkerId()]));
  await page.reload(); await settled(page);
  await expect(page.getByTestId("avg-weight")).toHaveText(lb((e.avg as number) * 1.25));
  await expect(page.getByTestId("stat-peak")).toHaveText(lb((e.peak as number) * 1.25));
  await expect(page.getByTestId("estimated-note")).toContainText("Estimated");
  await expect(page.getByTestId("estimated-note")).toContainText("1.25");
});

test("a baseline is optional: set by hand, drawn as its own labeled line, switched off, edited, deleted", async ({ page }) => {
  const m = manifest();
  const range = { start: m.start_date, end: addDays(m.start_date, 6) };
  const e = expected(range.start, range.end);
  await signIn(page);
  await open(page, "walker");
  await expect(page.getByTestId("no-baseline")).toBeVisible();
  await page.getByTestId("baseline-add").click();
  await page.getByTestId("baseline-save").click();
  await expect(page.getByTestId("baseline-form").locator("[role=alert]")).toContainText("Give the baseline a name");
  await page.getByTestId("baseline-name").fill("First week");
  await page.getByTestId("baseline-start").fill(range.start);
  await page.getByTestId("baseline-end").fill(range.end);
  await page.getByTestId("baseline-save").click();
  await expect(page.getByTestId("baseline-row")).toHaveCount(1);
  await expect(page.getByTestId("baseline-avg")).toHaveText(`${lb(e.avg as number)} lb`);
  await expect(page.getByTestId("baseline-toggle")).toBeChecked();

  // On the charts: its own line at its average, named in the legend and in the table.
  await open(page, "month?m=weight");
  await expect(page.getByTestId("chart-baseline-line")).toHaveCount(1);
  await expect(page.getByTestId("chart-card").locator(".legend")).toContainText(`Baseline “First week”: ${lb(e.avg as number)} lb`);
  await showAs(page, "Table");
  await expect(page.getByTestId("reference")).toContainText("First week");
  await showAs(page, "Chart");

  // Switched off: kept, but off the charts.
  await open(page, "walker");
  await page.getByTestId("baseline-toggle").click(); // saved first, then shown unchecked
  await expect(page.getByTestId("baseline-toggle")).not.toBeChecked();
  await open(page, "month?m=weight");
  await expect(page.getByTestId("chart-baseline-line")).toHaveCount(0);
  expect(await page.locator("main").innerText()).not.toMatch(/First week/);

  // Edited, then deleted after a confirmation.
  await open(page, "walker");
  await page.getByTestId("baseline-edit").click();
  await page.getByTestId("baseline-name").fill("Two weeks");
  await page.getByTestId("baseline-end").fill(addDays(m.start_date, 13));
  await page.getByTestId("baseline-save").click();
  const two = expected(m.start_date, addDays(m.start_date, 13));
  await expect(page.getByTestId("baseline-row")).toContainText("Two weeks");
  await expect(page.getByTestId("baseline-avg")).toHaveText(`${lb(two.avg as number)} lb`);
  await page.getByTestId("baseline-delete").click();
  await page.getByTestId("baseline-delete-confirm").click();
  await expect(page.getByTestId("no-baseline")).toBeVisible();
  expect(await withDb(async (d) => (await d.query("select count(*)::int as n from public.baselines where walker_id = $1", [walkerId()])).rows[0].n)).toBe(0);
});

test("loading, a failed request with a way to retry, and offline", async ({ page, context }) => {
  await signIn(page);
  await open(page, "week");

  // Loading: the request is held back.
  let release: () => void = () => {};
  const held = new Promise<void>((r) => { release = r; });
  await page.route("**/rest/v1/daily_summaries**", async (route) => { await held; await route.continue(); });
  await page.goto("./#/month");
  await expect(page.getByTestId("loading")).toBeVisible();
  await expect(page.getByTestId("avg-weight")).toHaveCount(0); // no number, and no zero, while loading
  release();
  await settled(page);
  await expect(page.getByTestId("avg-weight")).toBeVisible();
  await page.unroute("**/rest/v1/daily_summaries**");

  // Error: said plainly, no numbers, and Retry works once the server answers again.
  await page.route("**/rest/v1/daily_summaries**", (route) => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ message: "The server could not answer (500)" }) }));
  await page.goto("./#/year");
  await expect(page.getByTestId("error-state")).toBeVisible();
  await expect(page.getByTestId("avg-weight")).toHaveCount(0);
  await page.unroute("**/rest/v1/daily_summaries**");
  await page.getByTestId("error-state").getByRole("button").click();
  await expect(page.getByTestId("avg-weight")).toBeVisible();
  await expect(page.getByTestId("error-state")).toHaveCount(0);

  // Offline: a banner, and a page that could not load says why. Back online, it loads.
  await context.setOffline(true);
  await page.evaluate(() => { window.location.hash = "#/month"; });
  await expect(page.getByTestId("offline-banner")).toBeVisible();
  await expect(page.getByTestId("offline-state")).toBeVisible({ timeout: 20_000 });
  await context.setOffline(false);
  await expect(page.getByTestId("offline-banner")).toHaveCount(0);
  // Connected again: the page loads by itself, as the offline text says it will.
  await expect(page.getByTestId("avg-weight")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("offline-state")).toHaveCount(0);
});
