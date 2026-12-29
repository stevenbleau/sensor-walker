// Shared by the browser tests and the screenshot run. Local stack only.
//
// Expected numbers come from the simulator's MANIFEST (simulator/.local/manifest.json), which the
// generator computed from its own samples and never read back from the database. The arithmetic
// here is written out by hand on purpose: it does not import the app's aggregation module.

import { expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
// The simulator's own helpers (plain JavaScript, independent of web/src).
// @ts-expect-error no type declarations for the simulator modules
import { authAdmin, connect, createSimulatedWalker } from "../../simulator/lib/stack.mjs";
// @ts-expect-error no type declarations for the simulator modules
import { addDays as simAddDays, localDate as simLocalDate, localMidnightUtc } from "../../simulator/lib/time.mjs";

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const reportDir = join(repoRoot, "qa", "report");

export interface ManifestWalk { started_at: string; ended_at: string; walking_seconds: number; weight_sum_lb: number; peak_weight_lb: number; distance_mm: number }
export interface ManifestDay {
  date: string; kind: "normal" | "quiet" | "missing"; target_lb: number;
  samples: number; active_seconds: number; walking_seconds: number;
  weight_sum_left_lb: number; weight_sum_right_lb: number; peak_weight_lb: number | null; distance_mm: number;
  enough_data: boolean; walks: ManifestWalk[];
}
export interface Manifest {
  walker: { id: string; label: string; time_zone: string };
  start_date: string; end_date: string;
  trend: { start_lb: number; end_lb: number };
  definitions: { enoughDataMinutes: number };
  quiet_days: string[]; missing_days: string[];
  days: ManifestDay[];
}
export interface Login { api_url: string; email: string; password: string; walker_id: string }

const read = (name: string) => JSON.parse(readFileSync(join(repoRoot, "simulator", ".local", name), "utf8"));
let cachedManifest: Manifest | undefined;
export function manifest(): Manifest {
  cachedManifest ??= read("manifest.json") as Manifest;
  return cachedManifest;
}
export const simLogin = (): Login => read("login.json") as Login;

export const addDays: (d: string, n: number) => string = simAddDays;
export const ZONE = () => manifest().walker.time_zone;
/** The walker's local date right now. */
export const today = (): string => simLocalDate(Date.now(), ZONE());
export const dayLengthHours = (date: string): number => (localMidnightUtc(addDays(date, 1), ZONE()) - localMidnightUtc(date, ZONE())) / 3_600_000;
export const weekdayOf = (date: string) => new Date(date + "T00:00:00Z").getUTCDay();
/** Monday of the week containing the date. */
export const mondayOf = (date: string) => addDays(date, -((weekdayOf(date) + 6) % 7));

// ---------------------------------------------------------------- hand calculation from the manifest

export interface Expected {
  walkingSeconds: number; activeSeconds: number; weightSum: number; distanceMm: number; peak: number | null;
  /** weight sum / walking seconds: sums first, divide last. */
  avg: number | null;
  speedMph: number | null;
  days: ManifestDay[];
}

export function expected(start: string, end: string): Expected {
  const days = manifest().days.filter((d) => d.date >= start && d.date <= end);
  let walkingSeconds = 0, activeSeconds = 0, weightSum = 0, distanceMm = 0;
  let peak: number | null = null;
  for (const d of days) {
    walkingSeconds += d.walking_seconds;
    activeSeconds += d.active_seconds;
    weightSum += d.weight_sum_left_lb + d.weight_sum_right_lb;
    distanceMm += d.distance_mm;
    if (d.peak_weight_lb !== null) peak = peak === null ? d.peak_weight_lb : Math.max(peak, d.peak_weight_lb);
  }
  return {
    walkingSeconds, activeSeconds, weightSum, distanceMm, peak, days,
    avg: walkingSeconds ? weightSum / walkingSeconds : null,
    // mm a second to miles an hour: x 3600 s / 1,609,344 mm
    speedMph: walkingSeconds ? (distanceMm / walkingSeconds) * 3600 / 1_609_344 : null,
  };
}

export const lb = (x: number) => x.toFixed(1);
export function distance(mm: number): string {
  const feet = mm / 304.8;
  if (feet < 1000) return `${Math.round(feet).toLocaleString("en-US")} ft`;
  const miles = feet / 5280;
  return `${miles.toFixed(miles < 10 ? 2 : 1)} mi`;
}
/** The one unit of a list, a table column or a chart: feet when its largest value is under 1,000 ft, miles otherwise. */
export const listUnit = (mms: number[]): "ft" | "mi" => (Math.max(0, ...mms) / 304.8 < 1000 ? "ft" : "mi");
/** A distance inside such a list: feet as whole numbers, miles with two decimals. Written out by hand, not with the app's code. */
export function inList(mm: number, unit: "ft" | "mi"): string {
  return unit === "ft" ? `${Math.round(mm / 304.8).toLocaleString("en-US")} ft` : `${(mm / 1_609_344).toFixed(2)} mi`;
}
export function duration(seconds: number): string {
  if (seconds < 60) return `${Math.round(seconds)} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 120) return `${minutes} min`;
  const h = Math.floor(minutes / 60), m = minutes % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** The shown text, and the unrounded number behind it (data-value), against the manifest. */
export async function expectNumber(page: Page, testId: string, value: number, text: string, tolerance = 1e-6) {
  const el = page.getByTestId(testId).first();
  await expect(el).toHaveText(text);
  const raw = Number(await el.getAttribute("data-value"));
  expect(Math.abs(raw - value), `${testId}: app ${raw}, manifest ${value}`).toBeLessThanOrEqual(tolerance * Math.max(1, Math.abs(value)));
}

/** Average, peak, speed, distance and active time of a period, as the app shows them. */
export async function expectPeriodNumbers(page: Page, e: Expected) {
  await expectNumber(page, "avg-weight", e.avg as number, lb(e.avg as number));
  await expectNumber(page, "stat-peak", e.peak as number, lb(e.peak as number));
  await expectNumber(page, "stat-speed", e.speedMph as number, (e.speedMph as number).toFixed(1));
  await expect(page.getByTestId("stat-distance").locator("xpath=..")).toHaveText(distance(e.distanceMm).replace(" ", ""));
  await expectNumber(page, "stat-distance", e.distanceMm, distance(e.distanceMm).split(" ")[0]);
  await expect(page.getByTestId("stat-active").locator("xpath=..")).toHaveText(duration(e.activeSeconds).replace(/ (min|h|s)$/, "$1"));
  expect(Number(await page.getByTestId("stat-active").getAttribute("data-value"))).toBe(e.activeSeconds);
}

// ---------------------------------------------------------------- the app

export async function signIn(page: Page, who: { email: string; password: string } = simLogin(), route = "") {
  await page.goto(`./${route ? "#/" + route : ""}`);
  await page.getByTestId("login-email").fill(who.email);
  await page.getByTestId("login-password").fill(who.password);
  await page.getByTestId("login-submit").click();
  await expect(page.locator(".shell, [data-testid=no-walker]").first()).toBeVisible();
}

/** Distance leads by default and is left out of the URL; Speed and Weight are named in it. */
export const withM = (route: string, metric: string) => (metric === "distance" ? route : `${route}${route.includes("?") ? "&" : "?"}m=${metric}`);

/** Opens a Trends route with Weight chosen: the milestone 3 weight checks run against the Weight view. */
export async function openWeight(page: Page, route: string) {
  await open(page, /^(latest|day|week|month|year|custom)/.test(route) ? withM(route, "weight") : route);
}

/** Words the app must never use (plan section 8: no better or worse; Steven: no winning or losing). */
export const JUDGING = /\b(better|worse|ahead|behind|passed|beat|beats|beaten|lead|leads|leading|won|win|lost|lose)\b/i;

export async function open(page: Page, route: string) {
  await page.goto(`./#/${route}`);
  await settled(page);
}

/** Waits until nothing is loading. */
export async function settled(page: Page) {
  await expect(page.getByTestId("loading")).toHaveCount(0);
  await expect(page.locator("text=Loading…")).toHaveCount(0);
  await expect(page.locator("text=Working out the average…")).toHaveCount(0);
}

export async function showAs(page: Page, what: "Chart" | "Table") {
  await page.getByTestId("display-switch").getByRole("button", { name: what }).click();
}

// ---------------------------------------------------------------- database set-up (as the owner)

export type Db = { query: (sql: string, args?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>; end: () => Promise<void> };
export const db = (): Promise<Db> => connect();

export async function withDb<T>(fn: (d: Db) => Promise<T>): Promise<T> {
  const d = await db();
  try { return await fn(d); } finally { await d.end(); }
}

export const walkerId = () => manifest().walker.id;

/** Removes what tests add to the simulated walker, so the next test starts from a walker with no goal and no baseline. */
export async function clearUserData(d: Db, id = walkerId()) {
  await d.query("delete from public.goals where walker_id = $1", [id]);
  await d.query("delete from public.baselines where walker_id = $1", [id]);
  await d.query("delete from public.commands where walker_id = $1", [id]);
}

export async function insertGoal(d: Db, g: { start: string; end: string; target: number; direction: "at_or_under" | "at_least" }, id = walkerId()): Promise<string> {
  const { rows } = await d.query(
    "insert into public.goals (walker_id, start_date, end_date, target_lb, direction, created_by) values ($1, $2, $3, $4, $5, null) returning id",
    [id, g.start, g.end, g.target, g.direction]);
  return rows[0].id as string;
}

export async function setLastSeen(d: Db, minutesAgo: number | null, id = walkerId()) {
  await d.query("update public.walkers set last_seen_at = case when $2::int is null then null else now() - make_interval(mins => $2::int) end where id = $1", [id, minutesAgo]);
}

const SECOND_EMAIL = "simulated-second-user@example.test";
const EMPTY_LABEL = "Simulated walker 2 (no data yet)";

/**
 * A second simulated login that can see two walkers: the simulated year and a walker with no data
 * at all. Used for the walker picker and for the "fresh walker" states. Flagged as simulated, so
 * `npm run sim:delete` removes it; removeSecondUser() removes it straight away.
 */
export async function ensureSecondUser(d: Db): Promise<{ email: string; password: string; emptyWalkerId: string }> {
  await removeSecondUser(d);
  const password = "pw-" + Math.random().toString(36).slice(2) + Date.now().toString(36);
  const user = await authAdmin("users", { method: "POST", body: { email: SECOND_EMAIL, password, email_confirm: true, app_metadata: { simulated: true } } });
  const empty = await createSimulatedWalker(d, { label: EMPTY_LABEL, timeZone: ZONE() });
  for (const w of [walkerId(), empty.id]) {
    await d.query("insert into public.walker_access (user_id, walker_id) values ($1, $2)", [user.id, w]);
  }
  return { email: SECOND_EMAIL, password, emptyWalkerId: empty.id };
}

export async function removeSecondUser(d: Db) {
  const { rows } = await d.query("select id from auth.users where email = $1", [SECOND_EMAIL]);
  for (const r of rows) await authAdmin(`users/${r.id}`, { method: "DELETE" });
  await d.query("delete from public.walkers where is_simulated and label = $1", [EMPTY_LABEL]);
}

/** A login that no walker is linked to. */
export async function ensureUnlinkedUser(d: Db): Promise<{ email: string; password: string }> {
  const email = "simulated-unlinked-user@example.test";
  const { rows } = await d.query("select id from auth.users where email = $1", [email]);
  for (const r of rows) await authAdmin(`users/${r.id}`, { method: "DELETE" });
  const password = "pw-" + Math.random().toString(36).slice(2) + Date.now().toString(36);
  await authAdmin("users", { method: "POST", body: { email, password, email_confirm: true, app_metadata: { simulated: true } } });
  return { email, password };
}

export async function removeUnlinkedUser(d: Db) {
  const { rows } = await d.query("select id from auth.users where email = $1", ["simulated-unlinked-user@example.test"]);
  for (const r of rows) await authAdmin(`users/${r.id}`, { method: "DELETE" });
}

// ---------------------------------------------------------------- dates worth testing, found in the manifest

/** The two daylight saving days inside the simulated year: 23 hours (spring) and 25 hours (autumn). */
export function dstDays(): { spring: string; autumn: string } {
  const m = manifest();
  let spring = "", autumn = "";
  for (const d of m.days) {
    const h = dayLengthHours(d.date);
    if (h === 23) spring = d.date;
    if (h === 25) autumn = d.date;
  }
  return { spring, autumn };
}

/** A Monday-to-Sunday week with no data at all (the simulator's two-week gap always contains one). */
export function emptyWeek(): string {
  const m = manifest();
  const missing = new Set(m.missing_days);
  for (const d of m.days) {
    if (weekdayOf(d.date) !== 1) continue;
    if ([0, 1, 2, 3, 4, 5, 6].every((i) => missing.has(addDays(d.date, i)))) return d.date;
  }
  throw new Error("the manifest has no empty week");
}

/** The most recent complete Monday-to-Sunday week before the current one in which every day has enough data. */
/**
 * The Day view's route for a day that has walking: today, or the latest such day when today has none
 * yet (the simulated year ends at the moment it was loaded, so just after midnight today is empty).
 */
export function dayWithData(): string {
  const days = manifest().days;
  if ((days.find((d) => d.date === today())?.walking_seconds ?? 0) > 0) return "day";
  const last = [...days].reverse().find((d) => d.walking_seconds > 0);
  if (!last) throw new Error("no day with walking in the manifest");
  return `day/${last.date}`;
}

export function fullWeeks(count: number, before = mondayOf(today())): string[] {
  const byDate = new Map(manifest().days.map((d) => [d.date, d]));
  const out: string[] = [];
  for (let monday = addDays(before, -7); out.length < count && monday >= manifest().start_date; monday = addDays(monday, -7)) {
    if ([0, 1, 2, 3, 4, 5, 6].every((i) => byDate.get(addDays(monday, i))?.enough_data)) out.push(monday);
  }
  if (out.length < count) throw new Error("not enough full weeks in the manifest");
  return out;
}
