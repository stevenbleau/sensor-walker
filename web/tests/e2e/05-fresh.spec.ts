// Acceptance check: "With no baseline or goal set, nothing looks unfinished."
// Runs at 390 and at 1440. Two fresh states: the simulated walker with no goal and no baseline,
// and a second walker with no data at all. Screenshots of both go to qa/report/.

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { clearUserData, dayWithData, ensureSecondUser, open, removeSecondUser, reportDir, signIn, withDb } from "../support";

const ROUTES = ["latest", "day", "week", "month", "year", "custom", "goals", "walker"];
const UNFINISHED = /undefined|NaN|\bnull\b|Invalid Date|\[object|TODO|lorem|coming soon|not set up|—\s*lb|-- ?lb/i;
const JUDGING = /\bbetter\b|\bworse\b|\bimprov|\bdeclin|\bgood\b|\bbad\b|\bnormal\b|\babnormal\b|\bshould\b/i;

test.beforeAll(() => withDb((d) => clearUserData(d)));
test.afterAll(() => withDb((d) => removeSecondUser(d)));

const size = () => (test.info().project.name.endsWith("wide") ? "wide" : "phone");
async function shot(page: Page, name: string) {
  mkdirSync(reportDir, { recursive: true });
  // For the picture only, the floating tab bar is pinned to the end of the page (a full-page
  // capture would paint it across the middle).
  const style = await page.addStyleTag({ content: ".shell{position:relative}.tabbar{position:absolute!important}" });
  await page.screenshot({ path: join(reportDir, `m3-fresh-${name}-${size()}.png`), fullPage: true });
  await style.evaluate((el) => (el as Element).remove());
}
const pageText = (page: Page) => page.locator("body").innerText();

test("the simulated walker with no goal and no baseline: every page is complete", async ({ page }) => {
  await signIn(page);
  for (const route of ROUTES) {
    await open(page, route === "day" ? dayWithData() : route);
    const text = await pageText(page);
    expect(text, route).not.toMatch(UNFINISHED);
    expect(text, route).not.toMatch(JUDGING);
    // No empty cards, no empty headings, no blank number.
    const blanks = await page.evaluate(() =>
      [...document.querySelectorAll(".card, h1, h2, h3, .metric-value, .kicker, td, th[scope=row]")]
        .filter((el) => (el as HTMLElement).offsetParent !== null && !(el.textContent ?? "").trim() && !el.querySelector("svg, input, select"))
        .map((el) => el.outerHTML.slice(0, 120)));
    expect(blanks, route).toEqual([]);

    if (!["goals", "walker"].includes(route)) {
      // Nothing on the data pages asks for a goal or a baseline, and no line is drawn for one.
      expect(text, route).not.toMatch(/baseline/i);
      expect(text, route).not.toMatch(/no goal|set a goal|goal:/i);
      await expect(page.getByTestId("goals-card")).toHaveCount(0);
      await expect(page.getByTestId("chart-goal-line")).toHaveCount(0);
      await expect(page.getByTestId("chart-baseline-line")).toHaveCount(0);
      await expect(page.getByTestId("avg-weight")).not.toHaveText("");
    }
    await shot(page, `no-goal-no-baseline-${route}`);
  }
  // Where goals and the baseline live, their absence is one plain sentence.
  await open(page, "goals");
  await expect(page.getByTestId("no-current-goal")).toBeVisible();
  await expect(page.getByTestId("no-past-goals")).toBeVisible();
  await open(page, "walker");
  await expect(page.getByTestId("no-baseline")).toHaveText("No baseline is set. The app tracks without one.");
});

test("a walker with no data at all: plain empty states, no zeros", async ({ page }) => {
  const second = await withDb((d) => ensureSecondUser(d));
  await signIn(page, second);
  await page.getByTestId("walker-picker").selectOption(second.emptyWalkerId);
  for (const route of ROUTES) {
    await open(page, route);
    const text = await pageText(page);
    expect(text, route).not.toMatch(UNFINISHED);
    expect(text, route).not.toMatch(JUDGING);
    // No number is invented for a walker that has not walked.
    expect(text, route).not.toMatch(/\b0(\.0+)?\s*(lb|mph|ft|mi|min)\b/);
    await expect(page.getByTestId("avg-weight")).toHaveCount(0);
    await expect(page.getByTestId("chart-series")).toHaveCount(0);
    if (route === "latest") await expect(page.getByTestId("empty-latest")).toBeVisible();
    else if (route === "goals") await expect(page.getByTestId("recent-none")).toBeVisible();
    else if (route !== "walker") await expect(page.getByTestId("empty-period")).toBeVisible();
    await shot(page, `walker-with-no-data-${route}`);
  }
  await page.evaluate(() => window.localStorage.clear());
});
