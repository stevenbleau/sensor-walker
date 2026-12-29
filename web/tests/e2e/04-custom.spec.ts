// Acceptance check: "Any custom range gives the same average as a hand calculation."
// The sums are worked out here, in the test, from the manifest's per-day numbers.

import { expect, test } from "@playwright/test";
import { addDays, clearUserData, emptyWeek, expectNumber, expectPeriodNumbers, expected, lb, manifest, openWeight, signIn, today, withDb } from "../support";

test.beforeAll(() => withDb((d) => clearUserData(d)));

/** The hand calculation, written out: add the weight sums, add the walking seconds, divide once. */
function byHand(start: string, end: string) {
  let pounds = 0;
  let seconds = 0;
  let quiet = 0;
  let missing = 0;
  for (const d of manifest().days) {
    if (d.date < start || d.date > end) continue;
    pounds += d.weight_sum_left_lb + d.weight_sum_right_lb;
    seconds += d.walking_seconds;
    if (d.kind === "quiet") quiet += 1;
    if (d.kind === "missing") missing += 1;
  }
  return { avg: pounds / seconds, seconds, quiet, missing };
}

test("several ranges, including one across quiet and missing days", async ({ page }) => {
  const m = manifest();
  const t = today();
  const gap = emptyWeek();
  const ranges: [string, string, string][] = [
    ["ten recent days", addDays(t, -12), addDays(t, -3)],
    ["across the two-week gap, with quiet days", addDays(gap, -24), addDays(gap, 30)],
    ["one day", m.days.filter((d) => d.enough_data).at(-5)!.date, m.days.filter((d) => d.enough_data).at(-5)!.date],
    ["an odd 45 days across a month end", addDays(t, -139), addDays(t, -95)],
    ["200 days, charted by month", addDays(t, -230), addDays(t, -31)],
    ["the whole simulated year", m.start_date, m.end_date],
  ];
  const across = byHand(ranges[1][1], ranges[1][2]);
  expect(across.quiet, "the second range crosses quiet days").toBeGreaterThan(0);
  expect(across.missing, "the second range crosses missing days").toBeGreaterThanOrEqual(7);

  await signIn(page);
  for (const [name, start, end] of ranges) {
    await openWeight(page, `custom/${start}/${end}`);
    const hand = byHand(start, end);
    await expectNumber(page, "avg-weight", hand.avg, lb(hand.avg));
    // A plain mean of the daily averages would be a different number: check it is not what is shown.
    const days = m.days.filter((d) => d.date >= start && d.date <= end && d.walking_seconds > 0);
    const meanOfMeans = days.reduce((a, d) => a + (d.weight_sum_left_lb + d.weight_sum_right_lb) / d.walking_seconds, 0) / days.length;
    if (days.length > 1 && lb(meanOfMeans) !== lb(hand.avg)) await expect(page.getByTestId("avg-weight"), name).not.toHaveText(lb(meanOfMeans));
    await expectPeriodNumbers(page, expected(start, end));
    const kind = (Date.parse(end) - Date.parse(start)) / 86_400_000 + 1 > 92 ? "by month" : "by day";
    await expect(page.getByTestId("chart-card").locator(".kicker")).toContainText(kind, { ignoreCase: true });
  }
});

test("the dates are typed into the date pickers, and the route survives a reload under the subpath", async ({ page }) => {
  const t = today();
  const start = addDays(t, -40);
  const end = addDays(t, -20);
  await signIn(page);
  await openWeight(page, "custom");
  await page.getByTestId("range-start").fill(start);
  await page.getByTestId("range-end").fill(end);
  const hand = byHand(start, end);
  await expectNumber(page, "avg-weight", hand.avg, lb(hand.avg));
  expect(page.url()).toContain(`/sensor-walker/#/custom/${start}/${end}`);
  await page.reload();
  await expect(page.getByTestId("range-start")).toHaveValue(start);
  await expectNumber(page, "avg-weight", hand.avg, lb(hand.avg));
});

test("two ranges side by side, in pounds", async ({ page }) => {
  const t = today();
  const a = { start: addDays(t, -20), end: addDays(t, -7) };
  const b = { start: addDays(t, -300), end: addDays(t, -287) };
  await signIn(page);
  await openWeight(page, `custom/${a.start}/${a.end}`);
  await page.getByTestId("compare-add").click();
  // It starts on the range just before; then the second range is typed in.
  await expect(page.getByTestId("compare-end")).toHaveValue(addDays(a.start, -1));
  await page.getByTestId("compare-start").fill(b.start);
  await page.getByTestId("compare-end").fill(b.end);

  const handA = byHand(a.start, a.end);
  const handB = byHand(b.start, b.end);
  const side = page.getByTestId("side-by-side");
  await expect(side).toBeVisible();
  await expectNumber(page, "avg-weight", handA.avg, lb(handA.avg));
  await expectNumber(page, "compare-avg", handB.avg, lb(handB.avg));
  await expect(side.locator(".metric-unit")).toHaveText(["lb", "lb"]);
  // More or less, in words, with no judgement and no red or green.
  const diff = Math.abs(handA.avg - handB.avg).toFixed(1);
  await expect(page.getByTestId("difference")).toContainText(`${diff} lb ${handA.avg > handB.avg ? "more" : "less"}`);
  await expect(page.locator("path.chart-compare").first()).toBeVisible();

  // Against a range with no data: said plainly, no zero.
  const gap = emptyWeek();
  await openWeight(page, `custom/${a.start}/${a.end}?b=${gap}_${addDays(gap, 6)}`);
  await expect(page.getByTestId("compare-empty")).toHaveText("No walking recorded");
  await expect(page.getByTestId("difference")).toHaveCount(0);
  await page.getByTestId("compare-remove").click();
  await expect(page.getByTestId("side-by-side")).toHaveCount(0);
});
