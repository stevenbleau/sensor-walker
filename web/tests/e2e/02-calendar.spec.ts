// Acceptance check: "Daylight saving days, partial weeks and empty periods display properly."
// The browser runs in Asia/Tokyo on purpose (playwright.config.ts): days must follow the WALKER's
// zone (America/Chicago), not the browser's.

import { expect, test } from "@playwright/test";
// @ts-expect-error no type declarations for the simulator modules
import { localTimeToUtc } from "../../../simulator/lib/time.mjs";
import {
  addDays, clearUserData, dstDays, emptyWeek, expected, expectNumber, expectPeriodNumbers, fullWeeks, lb, manifest, openWeight,
  showAs, signIn, withDb, ZONE,
} from "../support";

test.beforeAll(() => withDb((d) => clearUserData(d)));

test("clocks forward: the day has 23 hours, no 2 am, and the manifest's totals", async ({ page }) => {
  const { spring } = dstDays();
  expect(spring, "the simulated year contains a 23-hour day").not.toBe("");
  await signIn(page);
  await openWeight(page, `day/${spring}`);
  await expectPeriodNumbers(page, expected(spring, spring));
  await expect(page.locator("rect.chart-hit")).toHaveCount(23);
  await showAs(page, "Table");
  const labels = await page.getByTestId("data-table").locator("tbody th").allTextContents();
  expect(labels).toHaveLength(23);
  expect(labels.slice(0, 4)).toEqual(["12 am", "1 am", "3 am", "4 am"]);
  expect(labels).not.toContain("2 am");
});

test("clocks back: the day has 25 hours, 1 am twice, and the manifest's totals", async ({ page }) => {
  const { autumn } = dstDays();
  expect(autumn, "the simulated year contains a 25-hour day").not.toBe("");
  await signIn(page);
  await openWeight(page, `day/${autumn}`);
  await expectPeriodNumbers(page, expected(autumn, autumn));
  await expect(page.locator("rect.chart-hit")).toHaveCount(25);
  await showAs(page, "Table");
  const labels = await page.getByTestId("data-table").locator("tbody th").allTextContents();
  expect(labels).toHaveLength(25);
  expect(labels.slice(0, 4)).toEqual(["12 am", "1 am CDT", "1 am CST", "2 am"]);
  // The walks of that day are listed under the walker's clock, not the browser's.
  const day = manifest().days.find((d) => d.date === autumn)!;
  await expect(page.getByTestId("walks-table").locator("tbody tr")).toHaveCount(day.walks.length);
});

test("a week in progress is compared with the same days last week (seen on a Wednesday)", async ({ page }) => {
  // The clock is set to a Wednesday noon in the walker's zone, in a week whose data is known.
  const [monday] = fullWeeks(1);
  const wednesday = addDays(monday, 2);
  await page.clock.setFixedTime(new Date(localTimeToUtc(wednesday, ZONE(), 12)));
  await signIn(page);
  await openWeight(page, "week");
  await expect(page.getByTestId("period")).toHaveAttribute("data-start", monday);
  await expect(page.getByTestId("hero")).toContainText("Average this week");

  // Monday to Wednesday only, although the database holds the rest of that week too.
  const soFar = expected(monday, wednesday);
  const whole = expected(monday, addDays(monday, 6));
  expect(Math.abs((soFar.avg as number) - (whole.avg as number))).toBeGreaterThan(1e-6);
  await expectNumber(page, "avg-weight", soFar.avg as number, lb(soFar.avg as number));

  const lastMonToWed = expected(addDays(monday, -7), addDays(wednesday, -7));
  const lastWhole = expected(addDays(monday, -7), addDays(monday, -1));
  if (lastMonToWed.avg === null) {
    await expect(page.getByTestId("previous-line")).toHaveCount(0);
  } else {
    await expect(page.getByTestId("previous-line")).toContainText("Same days last week (Mon to Wed)");
    await expectNumber(page, "previous-avg", lastMonToWed.avg, `${lb(lastMonToWed.avg)}\u00a0lb`);
    if (lastWhole.avg !== null && lb(lastWhole.avg) !== lb(lastMonToWed.avg)) {
      await expect(page.getByTestId("previous-line")).not.toContainText(`${lb(lastWhole.avg)}\u00a0lb`);
    }
    await expect(page.getByTestId("difference")).toContainText("than the same days before");
  }
  // "Next week" cannot be opened from the week in progress.
  await expect(page.getByRole("button", { name: "Next week" })).toBeDisabled();
});

test("an empty period shows a plain empty state, not zeros", async ({ page }) => {
  const monday = emptyWeek();
  expect(expected(monday, addDays(monday, 6)).walkingSeconds).toBe(0);
  await signIn(page);
  await openWeight(page, `week/${monday}`);
  await expect(page.getByTestId("empty-period")).toBeVisible();
  await expect(page.getByTestId("empty-period")).toContainText("No walking recorded");
  await expect(page.getByTestId("avg-weight")).toHaveCount(0);
  await expect(page.getByTestId("stats")).toHaveCount(0);
  const text = await page.locator("main").innerText();
  expect(text).not.toMatch(/\b0(\.0)? ?(lb|mph|ft|mi|min)\b/);
  expect(text).not.toMatch(/NaN|undefined|null|Infinity/);

  // An empty day inside that week, too.
  await openWeight(page, `day/${addDays(monday, 2)}`);
  await expect(page.getByTestId("empty-period")).toBeVisible();
  await expect(page.getByTestId("avg-weight")).toHaveCount(0);
});

test("missing days inside a month are gaps in the chart and say so in the table", async ({ page }) => {
  const monday = emptyWeek();
  const month = { start: monday.slice(0, 8) + "01", end: "" };
  month.end = addDays((addDays(month.start, 32)).slice(0, 8) + "01", -1);
  const e = expected(month.start, month.end);
  const withWalking = e.days.filter((d) => d.walking_seconds > 0).length;
  expect(withWalking).toBeLessThan(e.days.length);

  await signIn(page);
  await openWeight(page, `month/${month.start}`);
  // The month's average is over the days with walking only: the gap does not pull it toward zero.
  await expectNumber(page, "avg-weight", e.avg as number, lb(e.avg as number));
  // One dot for each day with walking, none for the others, and the line is broken at the gap.
  await expect(page.locator("[data-testid=chart-dot], [data-testid=chart-now]")).toHaveCount(withWalking);
  expect(await page.getByTestId("chart-series").count()).toBeGreaterThanOrEqual(2);
  const lowest = await page.getByTestId("chart-card").locator("svg text.chart-axis").first().textContent();
  expect(Number(lowest)).toBeGreaterThan(50); // the scale does not reach down to zero for missing days
  await expect(page.getByTestId("chart-card")).toContainText("Gaps are times with no walking recorded. They are not zero.");

  await showAs(page, "Table");
  const cells = await page.getByTestId("data-table").locator("tbody td[data-col=avg]").allTextContents();
  expect(cells).toHaveLength(e.days.length);
  e.days.forEach((d, i) => expect(cells[i] === "No walking", d.date).toBe(d.walking_seconds === 0));
});

test("not enough data: the pounds are shown with the minutes they rest on", async ({ page }) => {
  const quiet = manifest().days.filter((d) => d.kind === "quiet" && d.walking_seconds >= 60).at(-1)!;
  const e = expected(quiet.date, quiet.date);
  await signIn(page);
  await openWeight(page, `day/${quiet.date}`);
  await expectNumber(page, "avg-weight", e.avg as number, lb(e.avg as number));
  const minutes = Math.floor(quiet.walking_seconds / 60);
  await expect(page.getByTestId("few-note")).toHaveText(`Based on only ${minutes} ${minutes === 1 ? "minute" : "minutes"} of walking`);
  // A day with plenty of walking carries no such note.
  const normal = manifest().days.filter((d) => d.enough_data).at(-2)!;
  await openWeight(page, `day/${normal.date}`);
  await expect(page.getByTestId("few-note")).toHaveCount(0);
});
