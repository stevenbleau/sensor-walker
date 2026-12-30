// The real command (`npm run sim:gui -- --no-open`) against the local stack, in a browser, beside
// the web app's Live page: the window loads, he stands up and walks, the man is animated, Stop
// (a sit-down spike, then hands off) and Start (a stand-up spike, then walking) change the state
// shown and the numbers, and the Live page shows the same state within a few seconds. The Live
// page's weight graph shows the spikes: qa/report/spikes-*.png.
// Needs the simulated year loaded (the saved login's walker) and the web app built.

import { spawn } from "node:child_process";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { repoRoot, reportDir, signIn, simLogin, withDb } from "../../../../web/tests/support";

const num = async (page: Page, id: string) => Number(await page.getByTestId(id).getAttribute("data-value"));
const shown = async (page: Page, id: string) => Number((await page.getByTestId(id).textContent())!.replace(/,/g, ""));
const legs = (page: Page) => page.evaluate(() => ["R_thigh", "L_thigh", "R_calf"].map((id) => document.querySelector(`#scene #${id}`)!.getAttribute("transform")).join("|"));

test("sim:gui on the local stack: the window and the web app's Live page show the same walker", async ({ page, context }) => {
  test.setTimeout(180_000);
  const child = spawn("node", ["simulator/run-gui.mjs", "--no-open"], { cwd: repoRoot });
  let out = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { out += d; });
  const exited = new Promise<number | null>((resolve) => child.on("close", resolve));
  try {
    await expect.poll(() => /The window's address \(this run only\): (\S+)/.exec(out)?.[1] ?? null, { message: out }).not.toBeNull();
    const url = /The window's address \(this run only\): (\S+)/.exec(out)![1];
    expect(out).toMatch(/^SIMULATED DATA\./m);
    expect(out).toMatch(/on the local stack/);

    // The window.
    await page.goto(url);
    await expect(page.getByTestId("simulated")).toHaveText("SIMULATED DATA");
    // The run begins with the stand-up (7 seconds), then he walks.
    await expect(page.getByTestId("state-note")).toHaveText("Standing up: he pushes down on the walker, wheels still. Then he walks.");
    await expect(page.getByTestId("state")).toHaveText("In use, not moving");
    await expect(page.getByTestId("state")).toHaveText("Walking", { timeout: 15_000 });
    await expect(page.getByTestId("where")).toHaveText("the local stack");
    await expect(page.getByRole("button", { name: "Stop walking" })).toBeEnabled();
    await expect(page.getByRole("switch", { name: "Automatic loop" })).toBeChecked();
    await page.waitForTimeout(1500);
    const a = await legs(page);
    await page.waitForTimeout(300);
    expect(await legs(page), "the man is not animated").not.toBe(a);

    // The web app's Live page, signed in as the saved simulated login, in a second tab.
    const live = await context.newPage();
    await signIn(live, simLogin());
    await expect(live).toHaveURL(/#\/live$/);
    await expect(live.getByTestId("simulated-label")).toHaveText("Simulated data");
    await expect(live.getByTestId("live-status")).toHaveText("Live", { timeout: 20_000 });

    // The same numbers: the window shows what the device reads, the Live page what the database got.
    await expect.poll(async () => {
      const [l, r, ll, lr] = [await shown(page, "left"), await shown(page, "right"), await num(live, "live-left"), await num(live, "live-right")];
      return Math.abs(l - ll) < 0.06 && Math.abs(r - lr) < 0.06 && l + r > 85;
    }, { message: "left and right weight never agreed", timeout: 15_000, intervals: [100] }).toBe(true);
    await expect.poll(async () => Math.abs((await shown(page, "speed")) - (await num(live, "live-speed"))), { timeout: 15_000, intervals: [100] }).toBeLessThan(0.11);
    expect(await shown(page, "speed")).toBeGreaterThan(1.0);
    // The session's feet: the Live page's number is the database's sum for the session; the window's is the device's.
    await expect.poll(async () => Math.abs((await shown(page, "session")) - (await shown(live, "live-session-distance"))), { timeout: 15_000, intervals: [100] }).toBeLessThanOrEqual(3);
    expect(await shown(page, "session")).toBeGreaterThan(5);
    await page.screenshot({ path: join(reportDir, "sim-gui-real-walking.png") });
    await live.screenshot({ path: join(reportDir, "sim-gui-real-live-page.png") });

    // Stop: the button changes at once and he sits down: for 3 to 8 seconds the weight goes over
    // anything walking reads (117.5 lb at most) with the wheels still. Then the numbers go to
    // nothing, and the Live page follows. (What the Live page got of the spike is checked below,
    // from the database and the graph: its newest reading is read once a second and may skip one.)
    const sentBefore = await shown(page, "sent");
    await page.getByRole("button", { name: "Stop walking" }).click();
    await expect(page.getByRole("button", { name: "Start walking" })).toBeVisible();
    await expect(page.getByRole("switch", { name: "Automatic loop" })).not.toBeChecked();
    await expect(page.getByTestId("state-note")).toHaveText("Sitting down: he lowers himself with his weight on the walker, wheels still. Then hands off.");
    await expect.poll(async () => (await shown(page, "left")) + (await shown(page, "right")), { message: "no sit-down spike was shown", timeout: 10_000, intervals: [100] }).toBeGreaterThan(117.5);
    await expect(page.getByTestId("state")).toHaveText("In use, not moving", { timeout: 5_000 });
    await expect(page.getByTestId("speed")).toHaveText("0.0");
    await expect.poll(async () => (await shown(page, "left")) + (await shown(page, "right")), { timeout: 12_000 }).toBeLessThan(1);
    await expect.poll(async () => (await num(live, "live-weight")), { timeout: 8_000 }).toBeLessThan(1);
    await expect.poll(() => num(live, "live-speed"), { timeout: 8_000 }).toBe(0);
    // Not in use once the wheel has been still for the in-use window (10 s): both say so within a few seconds of each other.
    await expect(page.getByTestId("state")).toHaveText("Awake, not in use", { timeout: 15_000 });
    await expect(live.getByTestId("live-status")).toHaveText("Awake, not in use", { timeout: 5_000 });
    await expect(page.getByTestId("speed")).toHaveText("–");
    const stillLegs = await legs(page);
    await page.waitForTimeout(400);
    expect(await legs(page), "he keeps still when stopped").toBe(stillLegs);
    const feetStopped = await shown(page, "session");
    expect(await shown(page, "sent")).toBeGreaterThan(sentBefore);   // awake: it still uploads its reading
    await page.screenshot({ path: join(reportDir, "sim-gui-real-stopped.png") });

    // Start, with the space bar: the button changes at once, he stands up (a spike, wheels still:
    // the walker is awake, so all of it is recorded), then he is walking again on both.
    await page.locator("body").click({ position: { x: 5, y: 5 } });
    await page.keyboard.press("Space");
    await expect(page.getByRole("button", { name: "Stop walking" })).toBeVisible();
    await expect(page.getByTestId("state-note")).toHaveText("Standing up: he pushes down on the walker, wheels still. Then he walks.");
    await expect.poll(async () => (await shown(page, "left")) + (await shown(page, "right")), { message: "no stand-up spike was shown", timeout: 10_000, intervals: [100] }).toBeGreaterThan(117.5);
    await expect(page.getByTestId("state")).toHaveText("Walking", { timeout: 12_000 });
    await expect(live.getByTestId("live-status")).toHaveText("Live", { timeout: 5_000 });
    await expect.poll(async () => shown(page, "session"), { timeout: 8_000 }).toBeGreaterThan(feetStopped + 5);
    await expect.poll(() => num(live, "live-speed"), { timeout: 8_000 }).toBeGreaterThan(1.0);
    await expect.poll(async () => Math.abs((await shown(page, "session")) - (await shown(live, "live-session-distance"))), { timeout: 15_000, intervals: [100] }).toBeLessThanOrEqual(3);
    const b = await legs(page);
    await page.waitForTimeout(300);
    expect(await legs(page)).not.toBe(b);
    await expect(page.getByTestId("failed")).toHaveText("0");

    // The Live page's weight graph of the last two minutes now holds the walk, the sit-down spike,
    // hands off, the stand-up spike and the walk after it. What the database stored for those
    // seconds, read here directly: seconds with no wheel count and over 117.5 lb, on both sides of
    // the hands-off stretch.
    const stored = await withDb(async (d) => (await d.query(
      "select t, l + r as total, lc + rc as counts from public.samples where walker_id = $1 and t > now() - interval '2 minutes' order by t", [simLogin().walker_id])).rows);
    const spikeSeconds = stored.filter((x) => Number(x.counts) === 0 && Number(x.total) > 117.5);
    expect(spikeSeconds.length, "spike seconds stored").toBeGreaterThanOrEqual(3);
    const handsOff = stored.findIndex((x) => Number(x.counts) === 0 && Math.abs(Number(x.total)) < 1);
    expect(handsOff).toBeGreaterThan(0);
    expect(stored.slice(0, handsOff).some((x) => spikeSeconds.includes(x)), "the sit-down spike is before hands off").toBe(true);
    expect(stored.slice(handsOff).some((x) => spikeSeconds.includes(x)), "the stand-up spike is after hands off").toBe(true);
    const chart = live.getByTestId("live-weight-chart");
    await chart.scrollIntoViewIfNeeded();
    // The graph's scale reaches the spike: its top is over the highest spike second stored.
    await expect.poll(async () => Number(await chart.getAttribute("data-max")), { timeout: 5_000 }).toBeGreaterThanOrEqual(Math.max(...spikeSeconds.map((x) => Number(x.total))));
    await live.getByTestId("live-visual-weight").screenshot({ path: join(reportDir, "spikes-live-weight-graph.png") });
    await live.screenshot({ path: join(reportDir, "spikes-live-page.png"), fullPage: true });
    await page.screenshot({ path: join(reportDir, "spikes-window-walking-again.png") });

    // Ctrl+C in the terminal: the window says so, and the command has ended.
    child.kill("SIGINT");
    expect(await exited, out).toBe(0);
    await expect(page.getByTestId("stopped")).toContainText("The simulator has stopped");
    expect(out).toMatch(/Interrupted\. Stopped\. \d+ uploads sent, \d+ samples confirmed, 0 uploads failed, 0 samples not yet confirmed\./);
  } finally {
    if (child.exitCode === null) child.kill("SIGKILL");
  }
});
