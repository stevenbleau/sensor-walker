// Acceptance check: "A goal works in both directions, mid-period, at the end, and with too little walking."
// Expected averages come from the simulator manifest. Past goals are put in as the owner would,
// because the app only lets a user set a goal that ends today or later.

import { expect, test, type Page } from "@playwright/test";
import {
  addDays, clearUserData, emptyWeek, expected, fullWeeks, insertGoal, lb, manifest, mondayOf, openWeight, settled, signIn, today,
  walkerId, withDb,
} from "../support";

test.beforeEach(async () => { await withDb((d) => clearUserData(d)); });
test.afterAll(async () => { await withDb((d) => clearUserData(d)); });

const goalRow = async (id: string) =>
  withDb(async (d) => (await d.query("select result, final_avg_lb, final_walking_seconds, recorded_at from public.goals where id = $1", [id])).rows[0]);
const item = (page: Page, id: string) => page.locator(`[data-testid=goal-item][data-goal="${id}"]`);

test("setting a goal: next week by default, direction required, recent average beside the input, no suggested target", async ({ page }) => {
  const t = today();
  await signIn(page);
  await openWeight(page, "goals");
  await expect(page.getByTestId("no-current-goal")).toBeVisible();

  // Dates default to next week (Monday to Sunday after this one).
  const nextMonday = addDays(mondayOf(t), 7);
  await expect(page.getByTestId("goal-start")).toHaveValue(nextMonday);
  await expect(page.getByTestId("goal-end")).toHaveValue(addDays(nextMonday, 6));

  // The recent average sits beside the input; the input itself starts empty: the app never suggests a target.
  const recent = expected(addDays(t, -13), t);
  await expect(page.getByTestId("recent-avg")).toHaveText(lb(recent.avg as number));
  await expect(page.getByTestId("goal-target")).toHaveValue("");
  await expect(page.getByTestId("goal-target")).not.toHaveAttribute("placeholder", /.+/);
  await expect(page.getByTestId("goal-direction-at_or_under")).not.toBeChecked();
  await expect(page.getByTestId("goal-direction-at_least")).not.toBeChecked();

  // A direction is required.
  await page.getByTestId("goal-target").fill("104");
  await page.getByTestId("goal-submit").click();
  await expect(page.getByTestId("goal-error")).toContainText("Choose a direction");
  expect(await withDb(async (d) => (await d.query("select count(*)::int as n from public.goals where walker_id = $1", [walkerId()])).rows[0].n)).toBe(0);

  await page.getByTestId("goal-direction-at_or_under").check();
  await page.getByTestId("goal-submit").click();
  await expect(page.getByTestId("goal-saved")).toBeVisible();
  const saved = page.getByTestId("current-goals").getByTestId("goal-item");
  await expect(saved).toHaveCount(1);
  await expect(saved).toHaveAttribute("data-phase", "upcoming");
  await expect(saved.getByTestId("goal-text")).toContainText("Goal: 104 lb or under.");
  await expect(saved.getByTestId("goal-chip")).toHaveText("Not started");

  // Only one goal can cover a given day.
  await page.getByTestId("goal-target").fill("110");
  await page.getByTestId("goal-direction-at_least").check();
  await page.getByTestId("goal-end").fill(addDays(nextMonday, 2));
  await page.getByTestId("goal-submit").click();
  await expect(page.getByTestId("goal-error")).toContainText("Only one goal can cover a day");
  expect(await withDb(async (d) => (await d.query("select count(*)::int as n from public.goals where walker_id = $1", [walkerId()])).rows[0].n)).toBe(1);
});

for (const direction of ["at_or_under", "at_least"] as const) {
  test(`mid-period, ${direction}: the average so far against the goal`, async ({ page }) => {
    const t = today();
    // A goal that started 4 days ago and runs 3 more days, set through the app.
    const range = { start: addDays(t, -4), end: addDays(t, 3) };
    const soFar = expected(range.start, t);
    expect(soFar.avg).not.toBeNull();
    const target = Math.round(soFar.avg as number) + (direction === "at_or_under" ? 3 : -3);

    await signIn(page);
    await openWeight(page, "goals");
    await page.getByTestId("goal-target").fill(String(target));
    await page.getByTestId(`goal-direction-${direction}`).check();
    await page.getByTestId("goal-start").fill(range.start);
    await page.getByTestId("goal-end").fill(range.end);
    await page.getByTestId("goal-submit").click();
    await expect(page.getByTestId("goal-saved")).toBeVisible();
    await settled(page);

    const goal = page.getByTestId("current-goals").getByTestId("goal-item");
    await expect(goal).toHaveAttribute("data-phase", "active");
    const phrase = direction === "at_or_under" ? `${target} lb or under` : `at least ${target} lb`;
    await expect(goal.getByTestId("goal-text")).toHaveText(`${lb(soFar.avg as number)} lb so far, goal: ${phrase}.`);
    expect(Math.abs(Number(await goal.getAttribute("data-avg")) - (soFar.avg as number))).toBeLessThan(1e-6);
    await expect(goal.getByTestId("goal-chip")).toHaveText("In progress");
    // Nothing is recorded while the goal is running.
    const stored = await withDb(async (d) => (await d.query("select result from public.goals where walker_id = $1", [walkerId()])).rows[0]);
    expect(stored.result).toBeNull();

    // The same sentence on the Trends page, and the goal line on the chart for its dates only.
    await openWeight(page, "week");
    await expect(page.getByTestId("goals-card").getByTestId("goal-text")).toHaveText(`${lb(soFar.avg as number)} lb so far, goal: ${phrase}.`);
  });
}

test("at the end: the final average and met or not met, in both directions, recorded by the database", async ({ page }) => {
  const weeks = fullWeeks(4);
  const cases = weeks.map((monday, i) => {
    const e = expected(monday, addDays(monday, 6));
    const direction = (i < 2 ? "at_or_under" : "at_least") as "at_or_under" | "at_least";
    const met = i % 2 === 0;
    // 2 lb on the met side or on the other side of the final average.
    const above = (direction === "at_or_under") === met;
    return { monday, e, direction, met, target: Math.round((e.avg as number) + (above ? 2 : -2)) };
  });
  const ids = await withDb(async (d) => {
    const out: string[] = [];
    for (const c of cases) out.push(await insertGoal(d, { start: c.monday, end: addDays(c.monday, 6), target: c.target, direction: c.direction }));
    return out;
  });

  await signIn(page);
  await openWeight(page, "goals");
  for (const [i, c] of cases.entries()) {
    const goal = item(page, ids[i]);
    await expect(goal).toHaveAttribute("data-recorded", "yes"); // the stored result is what is shown
    await expect(goal).toHaveAttribute("data-result", c.met ? "met" : "not_met");
    const phrase = c.direction === "at_or_under" ? `${c.target} lb or under` : `at least ${c.target} lb`;
    await expect(goal.getByTestId("goal-text")).toHaveText(`Final average ${lb(c.e.avg as number)} lb. Goal ${c.met ? "met" : "not met"}: ${phrase}.`);
    await expect(goal.getByTestId("goal-chip")).toHaveText(c.met ? "Met" : "Not met");

    const row = await goalRow(ids[i]);
    expect(row.result).toBe(c.met ? "met" : "not_met");
    expect(Math.abs((row.final_avg_lb as number) - (c.e.avg as number))).toBeLessThan(1e-6);
    expect(row.final_walking_seconds).toBe(c.e.walkingSeconds);
    expect(row.recorded_at).not.toBeNull();
  }
  // Past goals are kept, and all four are listed. The count beside the heading is a count ("4 goals"),
  // not a result: it used to read "4 kept", which looked like "4 met".
  await expect(page.getByTestId("past-goals").getByTestId("goal-item")).toHaveCount(4);
  await expect(page.getByTestId("past-count")).toHaveText("4 goals");
  await expect(page.getByTestId("past-goals").locator(".kicker-row")).not.toContainText(/kept|met/i);
  // Met and not met look the same apart from the words: no color for one or the other.
  const colors = await page.getByTestId("past-goals").getByTestId("goal-chip").evaluateAll((chips) =>
    chips.map((c) => getComputedStyle(c).backgroundColor + "|" + getComputedStyle(c).color));
  expect(new Set(colors).size).toBe(1);
});

test("with too little walking: said so instead of met or not met", async ({ page }) => {
  const quiet = manifest().days.filter((d) => d.kind === "quiet" && d.walking_seconds >= 60 && d.date < addDays(today(), -1)).at(-1)!;
  const gap = emptyWeek();
  const [quietId, gapId] = await withDb(async (d) => [
    // Targets that the quiet day's average would easily "meet": it still must not say met.
    await insertGoal(d, { start: quiet.date, end: quiet.date, target: 300, direction: "at_or_under" }),
    await insertGoal(d, { start: gap, end: addDays(gap, 6), target: 1, direction: "at_least" }),
  ]);
  const q = expected(quiet.date, quiet.date);
  const minutes = Math.floor(q.walkingSeconds / 60);

  await signIn(page);
  await openWeight(page, "goals");
  await expect(item(page, quietId)).toHaveAttribute("data-recorded", "yes");
  await expect(item(page, quietId)).toHaveAttribute("data-result", "not_enough_walking");
  await expect(item(page, quietId).getByTestId("goal-text")).toHaveText(
    `Not enough walking to say: ${minutes} ${minutes === 1 ? "minute" : "minutes"} in the period, average ${lb(q.avg as number)} lb. Goal: 300 lb or under.`);
  await expect(item(page, quietId).getByTestId("goal-chip")).toHaveText("Not enough walking");
  await expect(item(page, gapId)).toHaveAttribute("data-result", "not_enough_walking");
  await expect(item(page, gapId).getByTestId("goal-text")).toHaveText("Not enough walking to say: none was recorded in the period. Goal: at least 1 lb.");

  expect((await goalRow(quietId)).result).toBe("not_enough_walking");
  const gapRow = await goalRow(gapId);
  expect(gapRow.result).toBe("not_enough_walking");
  expect(gapRow.final_avg_lb).toBeNull();
});

test("mid-period with too little walking so far: the pounds, with the minutes they rest on", async ({ page }) => {
  // The clock is set to noon on a quiet day, the first day of a goal that runs a week from it.
  const quiet = manifest().days.filter((d) => d.kind === "quiet" && d.walking_seconds >= 60).at(-1)!;
  const noon = Date.parse(quiet.date + "T18:00:00Z"); // noon or 1 pm in Chicago
  await withDb((d) => insertGoal(d, { start: quiet.date, end: addDays(quiet.date, 6), target: 100, direction: "at_least" }));
  await page.clock.setFixedTime(new Date(noon));
  await signIn(page);
  await openWeight(page, "goals");
  const q = expected(quiet.date, quiet.date);
  const minutes = Math.floor(q.walkingSeconds / 60);
  await expect(page.getByTestId("current-goals").getByTestId("goal-text")).toHaveText(
    `${lb(q.avg as number)} lb so far, goal: at least 100 lb. Based on only ${minutes} ${minutes === 1 ? "minute" : "minutes"} of walking.`);
});

test("the goal is a line on the chart for its dates only", async ({ page }) => {
  const [monday] = fullWeeks(1);
  const e = expected(monday, addDays(monday, 6));
  const target = Math.round(e.avg as number) + 2;
  await withDb((d) => insertGoal(d, { start: monday, end: addDays(monday, 6), target, direction: "at_or_under" }));
  await signIn(page);

  // On the month chart the line starts at the goal's first day and ends after its last day.
  await openWeight(page, `month/${monday}`);
  const line = page.getByTestId("chart-goal-line");
  await expect(line).toHaveCount(1);
  const geometry = await page.evaluate(() => {
    const l = document.querySelector("[data-testid=chart-goal-line]")!;
    const hits = [...document.querySelectorAll("rect.chart-hit")].map((r) => ({ x: Number(r.getAttribute("x")), w: Number(r.getAttribute("width")) }));
    return { x1: Number(l.getAttribute("x1")), x2: Number(l.getAttribute("x2")), y1: Number(l.getAttribute("y1")), y2: Number(l.getAttribute("y2")), hits };
  });
  const firstDay = Number(monday.slice(8)) - 1;
  const inMonth = Math.min(7, geometry.hits.length - firstDay); // the week may run into the next month
  expect(geometry.x1).toBeCloseTo(geometry.hits[firstDay].x, 0);
  expect(geometry.x2).toBeCloseTo(geometry.hits[firstDay + inMonth - 1].x + geometry.hits[firstDay].w, 0);
  expect(geometry.y1).toBe(geometry.y2);
  expect(geometry.x2 - geometry.x1).toBeLessThan((geometry.hits.at(-1)!.x + geometry.hits[0].w - geometry.hits[0].x) / 2);
  await expect(page.getByTestId("chart-card").locator(".legend")).toContainText(`Goal: ${target} lb or under`);

  // Its own week: the line spans the chart. The week before: no line at all.
  await openWeight(page, `week/${monday}`);
  await expect(page.getByTestId("chart-goal-line")).toHaveCount(1);
  await openWeight(page, `week/${addDays(monday, -7)}`);
  await expect(page.getByTestId("chart-goal-line")).toHaveCount(0);
  await expect(page.getByTestId("goals-card")).toHaveCount(0);

  // The table says the same in words.
  await openWeight(page, `week/${monday}`);
  await page.getByTestId("display-switch").getByRole("button", { name: "Table" }).click();
  await expect(page.getByTestId("reference")).toContainText(`${target} lb or under`);
  await page.getByTestId("display-switch").getByRole("button", { name: "Chart" }).click();
});
