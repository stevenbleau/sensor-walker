// The window in every state, in a real browser at the window's size. The page is served by the
// real server (simulator/lib/gui-server.mjs) and shown the real device's states: a LiveDevice with
// the window's control, run through simulated seconds to the moment wanted. Nothing is uploaded.
// Screenshots go to qa/report/sim-gui-*.png.

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
// @ts-expect-error no type declarations for the simulator modules
import { definitions, device as deviceCfg, gui as guiCfg, live as liveCfg } from "../../../config.mjs";
// @ts-expect-error no type declarations for the simulator modules
import { GuiControl, guiView, SessionMeter } from "../../../lib/gui-control.mjs";
// @ts-expect-error no type declarations for the simulator modules
import { createGuiServer } from "../../../lib/gui-server.mjs";
// @ts-expect-error no type declarations for the simulator modules
import { LiveDevice } from "../../../lib/live-device.mjs";
// @ts-expect-error no type declarations for the simulator modules
import { LiveRunner } from "../../../lib/live-runner.mjs";
import { reportDir } from "../../../../web/tests/support";

const START = Date.UTC(2026, 11, 29, 15, 0, 0);
const UNFINISHED = /undefined|NaN|\bnull\b|Invalid Date|\[object|TODO|lorem|coming soon/i;
const ADVICE = /\bbetter\b|\bworse\b|\bimprov|\bdeclin|\bgood\b|\bbad\b|\bnormal\b|\babnormal\b|\bshould\b|\btry to\b/i;

type View = Record<string, any>;
interface Stage { view: View; pressed: string[]; url: string; show(seconds: number): Promise<View>; press?: (action: string) => void; server: any; fail(status: number): void; control: any; close(): Promise<void> }

/** The real device and control behind the real server, in simulated time. `show(s)` runs it on to second s. */
async function stage({ hosted = false, limitMinutes = null as number | null, noLimit = false } = {}): Promise<Stage> {
  const cfg = { ...deviceCfg, firmware: liveCfg.firmware, maxSamplesPerUpload: liveCfg.maxSamplesPerUpload };
  const control = new GuiControl({ liveCfg, startMs: START, wheelSensors: 2, limitMinutes });
  const device = new LiveDevice({ cfg, defs: definitions, physical: (t: number) => control.physical(t) });
  const meter = new SessionMeter({ distancePerCountMm: 50, wheelSensors: 2, speedWindowSeconds: guiCfg.speedWindowSeconds, walkGapSeconds: definitions.walkGapSeconds, minWalkSeconds: definitions.minWalkSeconds });
  let now = START, at = -1, status = 200;
  const runner = new LiveRunner({
    device, startMs: START,
    post: async (body: any) => (status === 200 ? { status, json: { accepted: body.samples.length } } : { status, json: { error: "refused" } }),
    skipUpload: (d: any) => control.silent(d, now),
    onTick: (d: any) => meter.after(d),
  });
  const where = hosted
    ? { kind: "hosted", address: "https://abcdefghijklmnopqrst.supabase.co", liveUrl: "https://someone.github.io/sensor-walker/#/live", assumedCount: true, noLimit }
    : { kind: "local", address: "the local stack", liveUrl: guiCfg.localLiveUrl, assumedCount: false };
  const s: Partial<Stage> = { pressed: [], control };
  const look = () => guiView({ nowMs: now, control, device, runner, meter, where, guiCfg, defs: definitions, deviceCfg });
  const server = createGuiServer({
    getState: () => s.view,
    onControl: (action: string) => { s.pressed!.push(action); control.apply(action, now, guiCfg.extendMinutes); s.view = look(); },
  });
  s.server = server;
  s.show = async (seconds: number) => {
    for (at += 1; at <= seconds; at++) { now = START + at * 1000; await runner.second(now); if (runner.refused) control.halt(); }
    at = seconds;
    s.view = look();
    server.push();
    return s.view!;
  };
  s.fail = (code: number) => { status = code; };
  await s.show(0);
  s.url = (await server.listen()).url;
  s.close = () => server.close();
  return s as Stage;
}

async function shot(page: Page, name: string) {
  mkdirSync(reportDir, { recursive: true });
  await page.screenshot({ path: join(reportDir, `sim-gui-${name}.png`) });
}

/** What must hold in every state. */
async function always(page: Page, what: string) {
  await expect(page.getByTestId("simulated"), what).toHaveText("SIMULATED DATA");
  await expect(page.getByTestId("simulated"), what).toBeVisible();
  await expect(page.getByText("A tracking prototype. Not a medical device."), what).toBeVisible();
  const text = await page.locator("body").innerText();
  expect(text, what).not.toMatch(UNFINISHED);
  expect(text, what).not.toMatch(ADVICE);
  // Everything fits the window: no scrolling either way.
  const over = await page.evaluate(() => [document.documentElement.scrollWidth - innerWidth, document.documentElement.scrollHeight - innerHeight]);
  expect(over, `${what}: the page is larger than the window`).toEqual([0, 0]);
  // The man and both sides of the walker are in the picture, inside their card.
  const card = (await page.locator(".figure").boundingBox())!;
  for (const id of ["#head", "#torso", "#R_foot", "#L_foot", "#R_hand", "#L_hand", "#walker_near", "#walker_far", "#Floor line"]) {
    const box = (await page.locator(`#scene ${id}`).first().boundingBox())!;
    expect(box, `${what}: ${id}`).not.toBeNull();
    expect(box.x >= card.x && box.x + box.width <= card.x + card.width && box.y >= card.y && box.y + box.height <= card.y + card.height, `${what}: ${id} is outside the card`).toBe(true);
  }
}

const centre = async (page: Page, selector: string) => {
  const b = (await page.locator(selector).first().boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2, w: b.width, h: b.height };
};
/** How far the near fist is from the near grip, in the drawing's units (the fist is about 150 wide). */
async function handFromGrip(page: Page) {
  const scale = (await page.locator("#scene svg").boundingBox())!.width / 896;
  const hand = await centre(page, "#scene #R_hand"), grip = await centre(page, "#scene #walker_near > line:last-child");
  return Math.hypot(hand.x - grip.x, hand.y - grip.y) / scale;
}
const transforms = (page: Page) => page.evaluate(() => ["R_thigh", "R_calf", "R_foot", "L_thigh", "L_calf", "L_foot", "torso", "head", "R_lower_arm"].map((id) => document.querySelector(`#scene #${id}`)!.getAttribute("transform")).join("|") + "|" + document.querySelector("#scene #walker_near .wheel")!.getAttribute("transform"));

test("every state of the window: the man follows the device, the words and numbers are its own", async ({ page }) => {
  const s = await stage();
  try {
    await page.goto(s.url);
    await expect(page).toHaveTitle("Simulated walker");
    await expect(page.locator("#scene svg")).toBeVisible();
    expect(await page.evaluate(() => document.fonts.ready.then(() => document.fonts.check("500 15px 'Plus Jakarta Sans'")))).toBe(true);

    // ---- walking (the loop's first phase)
    let v = await s.show(30);
    expect(v.state).toBe("walking");
    await expect(page.getByTestId("state")).toHaveText("Walking");
    await expect(page.getByRole("status")).toHaveText("Walking");
    await expect(page.getByRole("button", { name: "Stop walking" })).toBeEnabled();
    await expect(page.getByRole("switch", { name: "Automatic loop" })).toBeChecked();
    await expect(page.getByTestId("speed")).toHaveText(v.speedMph.toFixed(1));
    await expect(page.getByTestId("left")).toHaveText(v.leftLb.toFixed(1));
    await expect(page.getByTestId("right")).toHaveText(v.rightLb.toFixed(1));
    await expect(page.getByTestId("session")).toHaveText(String(v.sessionFeet));
    expect(v.speedMph).toBeGreaterThan(1.1);
    expect(v.leftLb + v.rightLb).toBeGreaterThan(85);
    await expect(page.getByTestId("where")).toHaveText("the local stack");
    await expect(page.getByTestId("sent")).toHaveText("31");
    await expect(page.getByTestId("failed")).toHaveText("0");
    await expect(page.getByTestId("error")).toBeHidden();
    await expect(page.getByTestId("limit")).toBeHidden();
    await expect(page.getByRole("link", { name: "Open the Live page" })).toHaveAttribute("href", "http://localhost:5173/#/live");
    await expect(page.getByRole("link", { name: "Open the Live page" })).toHaveAttribute("rel", /noreferrer/);
    await page.waitForTimeout(1500);   // into his stride
    // He is animated: the limbs and the wheel are somewhere else a moment later, and again after that.
    const a = await transforms(page);
    await page.waitForTimeout(250);
    const b = await transforms(page);
    await page.waitForTimeout(250);
    const c = await transforms(page);
    expect(new Set([a, b, c]).size, "the man is not moving").toBe(3);
    for (let i = 0; i < 6; i++) {   // at several points of the cycle the hand is on the grip
      expect(await handFromGrip(page), "the near hand is off its grip while walking").toBeLessThan(45);
      await page.waitForTimeout(170);
    }
    await always(page, "walking");
    await shot(page, "walking");
    // Several points of the cycle, for the eye: one picture each.
    for (let i = 1; i <= 4; i++) { await page.waitForTimeout(270); await page.locator(".figure").screenshot({ path: join(reportDir, `sim-gui-walk-cycle-${i}.png`) }); }

    // ---- in use, not moving (leaning on the walker)
    v = await s.show(100);
    expect([v.state, v.handsOn, v.moving]).toEqual(["in use, not moving", true, false]);
    await expect(page.getByTestId("state")).toHaveText("In use, not moving");
    await expect(page.getByTestId("state-note")).toHaveText("Weight on the back legs, wheels still.");
    await expect(page.getByRole("button", { name: "Start walking" })).toBeEnabled();
    await expect(page.getByTestId("speed")).toHaveText("0.0");
    expect(v.leftLb + v.rightLb).toBeGreaterThan(110);
    await page.waitForTimeout(3000);   // he comes to a stand
    const still1 = await transforms(page);
    await page.waitForTimeout(300);
    expect(await transforms(page), "standing, he keeps still").toBe(still1);
    expect(await handFromGrip(page), "standing in use, the hands are on the grips").toBeLessThan(45);
    await always(page, "in use, not moving");
    await shot(page, "in-use-not-moving");

    // ---- hands off: awake, not in use
    v = await s.show(200);
    expect([v.state, v.handsOn, v.moving]).toEqual(["awake, not in use", false, false]);
    await expect(page.getByTestId("state")).toHaveText("Awake, not in use");
    await expect(page.getByTestId("state-note")).toHaveText("Hands off. The walker goes to sleep after 2 idle minutes.");
    await expect(page.getByTestId("speed")).toHaveText("–");
    await expect(page.getByTestId("caption")).toHaveText("");
    await page.waitForTimeout(3000);
    expect(await handFromGrip(page), "hands off: the hand is at his side, away from the grip").toBeGreaterThan(150);
    expect(await page.locator("#scene #walker_near").getAttribute("opacity")).toBe("1");
    await always(page, "hands off");
    await shot(page, "hands-off");

    // ---- asleep
    v = await s.show(320);
    expect([v.state, v.asleep]).toEqual(["asleep", true]);
    await expect(page.getByTestId("state")).toHaveText("Walker asleep");
    await expect(page.getByTestId("caption")).toHaveText("Walker asleep");
    await expect(page.getByTestId("left")).toHaveText("–");
    await expect(page.locator("#session-label")).toHaveText("Last session");
    expect(Number(await page.locator("#scene #walker_near").getAttribute("opacity")), "the walker is dimmed").toBeLessThan(0.5);
    expect(Number(await page.locator("#scene #walker_far").getAttribute("opacity"))).toBeLessThan(0.5);
    const sentAsleep = await page.getByTestId("sent").textContent();
    await s.show(336);
    await expect(page.getByTestId("sent")).toHaveText(sentAsleep!);   // nothing is uploaded while it sleeps
    await page.waitForTimeout(600);
    const still2 = await transforms(page);
    await page.waitForTimeout(300);
    expect(await transforms(page)).toBe(still2);
    await always(page, "asleep");
    await shot(page, "asleep");

    // ---- he stands up while the walker sleeps (the loop's stand-up: seconds 340 to 344). The
    // walker looks for weight in seconds 338 and 343, so in 341 it is still asleep: the device's
    // word stays, there are no readings, nothing is uploaded, and the simulator's note says what
    // he is doing. His hands are on the grips.
    v = await s.show(341);
    expect([v.state, v.asleep, v.doing, v.handsOn, v.leftLb]).toEqual(["asleep", true, "stand", true, null]);
    await expect(page.getByTestId("state")).toHaveText("Walker asleep");
    await expect(page.getByTestId("state-note")).toHaveText("Standing up: he pushes down on the walker, wheels still. The walker is asleep until its next check for weight, every 5 seconds.");
    await expect(page.getByRole("button", { name: "Stop walking" })).toBeEnabled();
    await expect(page.getByTestId("left")).toHaveText("–");
    await expect(page.getByTestId("sent")).toHaveText(sentAsleep!);
    await page.waitForTimeout(3000);
    expect(await handFromGrip(page), "standing up, the hands are on the grips").toBeLessThan(45);
    await always(page, "standing up, walker asleep");
    await shot(page, "standing-up-asleep");
    // Second 343: it looked, found the weight and woke. The readings are the device's own.
    v = await s.show(343);
    expect([v.state, v.asleep, v.doing, v.handsOn, v.moving]).toEqual(["in use, not moving", false, "stand", true, false]);
    await expect(page.getByTestId("state")).toHaveText("In use, not moving");
    await expect(page.getByTestId("state-note")).toHaveText("Standing up: he pushes down on the walker, wheels still. Then he walks.");
    await expect(page.getByTestId("left")).toHaveText(v.leftLb.toFixed(1));
    await expect(page.getByTestId("right")).toHaveText(v.rightLb.toFixed(1));
    await expect(page.getByTestId("speed")).toHaveText("0.0");
    expect(v.leftLb + v.rightLb).toBeGreaterThan(100);
    await always(page, "standing up");
    await shot(page, "standing-up");

    // ---- the button, the space bar and the switch send what they say
    // Pressed while he is standing up in the loop: he goes on standing up (to second 344), then walks.
    await page.getByRole("button", { name: "Stop walking" }).click();
    await expect(page.getByRole("button", { name: "Start walking" })).toBeVisible();
    await page.getByRole("button", { name: "Start walking" }).click();
    await expect(page.getByRole("button", { name: "Stop walking" })).toBeVisible();
    await expect(page.getByRole("switch", { name: "Automatic loop" })).not.toBeChecked();
    expect(s.pressed.splice(0)).toEqual(["stop", "start"]);
    v = await s.show(346);
    expect([v.state, v.mode, v.doing]).toEqual(["walking", "manual", null]);
    await expect(page.getByTestId("state")).toHaveText("Walking");
    await expect(page.locator("#session-label")).toHaveText("This session");
    await page.getByRole("button", { name: "Stop walking" }).click();
    await expect(page.getByRole("button", { name: "Start walking" })).toBeVisible();
    await page.getByRole("button", { name: "Start walking" }).click();
    await expect(page.getByRole("button", { name: "Stop walking" })).toBeVisible();
    await page.locator("body").click({ position: { x: 5, y: 5 } });
    await page.keyboard.press("Space");
    await expect(page.getByRole("button", { name: "Start walking" })).toBeVisible();
    await page.keyboard.press("Space");
    await expect(page.getByRole("button", { name: "Stop walking" })).toBeVisible();
    // With the focus on the button itself, Space presses it once, not twice.
    await page.getByTestId("toggle").focus();
    await page.keyboard.press("Space");
    await expect(page.getByRole("button", { name: "Start walking" })).toBeVisible();
    expect(s.pressed).toEqual(["stop", "start", "stop", "start", "stop"]);
    await page.getByRole("switch", { name: "Automatic loop" }).focus();
    await page.keyboard.press("Space");
    await expect(page.getByRole("switch", { name: "Automatic loop" })).toBeChecked();
    expect(s.pressed.at(-1)).toBe("auto");
    await expect(page.getByRole("button", { name: "Stop walking" })).toBeVisible();   // he was on his feet: the loop begins with its walk

    // ---- the keyboard: every control can be reached and shows where the focus is
    await page.locator("body").click({ position: { x: 5, y: 5 } });
    const focused: string[] = [];
    for (let i = 0; i < 3; i++) {
      await page.keyboard.press("Tab");
      const info = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement;
        const ring = el.matches("input") ? el.parentElement!.querySelector(".track")! : el;
        const style = getComputedStyle(ring);
        return { id: el.id, outline: style.outlineStyle, width: parseFloat(style.outlineWidth) };
      });
      expect(info.outline, `${info.id} shows no focus`).toBe("solid");
      expect(info.width).toBeGreaterThanOrEqual(3);
      focused.push(info.id);
    }
    expect(focused).toEqual(["toggle", "auto", "live-link"]);
    await shot(page, "focus");

    // ---- Stop: the button answers at once, he sits down (a spike of weight, wheels still), then hands off.
    // The sit-down that begins in second 351 is 4 seconds long: 351 to 354.
    v = await s.show(350);
    expect([v.state, v.mode]).toEqual(["walking", "auto"]);
    await page.getByRole("button", { name: "Stop walking" }).click();
    await expect(page.getByRole("button", { name: "Start walking" })).toBeVisible();
    await expect(page.getByTestId("state-note")).toHaveText("Sitting down: he lowers himself with his weight on the walker, wheels still. Then hands off.");
    await expect(page.getByTestId("state")).toHaveText("Walking");   // the device's own word: its newest reading is still second 350
    const sitting: number[] = [];
    for (let at = 351; at <= 354; at++) {
      v = await s.show(at);
      expect([v.doing, v.handsOn, v.moving, v.state], `second ${at}`).toEqual(["sit", true, false, at === 351 ? "walking" : "in use, not moving"]);
      sitting.push(v.leftLb + v.rightLb);
      if (at === 353) {
        await expect(page.getByTestId("state")).toHaveText("In use, not moving");
        await expect(page.getByTestId("left")).toHaveText(v.leftLb.toFixed(1));
        await expect(page.getByTestId("speed")).toHaveText("0.0");
        await page.waitForTimeout(2500);
        expect(await handFromGrip(page), "sitting down, the hands are on the grips").toBeLessThan(45);
        await always(page, "sitting down");
        await shot(page, "sitting-down");
      }
    }
    // Over anything walking reads (117.5 lb at most), then a drop.
    expect(Math.max(...sitting)).toBeGreaterThan(117.5);
    expect(sitting.at(-1)!).toBeLessThan(Math.max(...sitting) - 30);
    v = await s.show(355);
    expect([v.doing, v.handsOn, v.state]).toEqual([null, false, "in use, not moving"]);
    await expect(page.getByTestId("state-note")).toHaveText("Hands off. It still counts as in use for 10 seconds after the last wheel count.");
    expect(v.leftLb + v.rightLb).toBeLessThan(1);
  } finally {
    await s.close();
  }
});

test("reduced motion: one still pose for each state, no limb moves", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const s = await stage();
  try {
    await page.goto(s.url);
    await s.show(30);
    await expect(page.getByTestId("state")).toHaveText("Walking");
    const walking = await transforms(page);
    await page.waitForTimeout(600);
    expect(await transforms(page), "he moved although movement is switched off").toBe(walking);
    expect(await handFromGrip(page)).toBeLessThan(45);
    await shot(page, "reduced-motion-walking");
    await s.show(31);
    expect(await transforms(page)).toBe(walking);
    await s.show(100);
    await expect(page.getByTestId("state")).toHaveText("In use, not moving");
    const standing = await transforms(page);
    expect(standing, "a different pose for standing").not.toBe(walking);
    expect(await handFromGrip(page)).toBeLessThan(45);
    await s.show(200);
    await expect(page.getByTestId("state")).toHaveText("Awake, not in use");
    expect(await handFromGrip(page)).toBeGreaterThan(150);
    expect(await transforms(page)).not.toBe(standing);
    await always(page, "reduced motion");
  } finally {
    await s.close();
  }
});

test("a hosted project: the time left, more time, the end, and an upload error in plain words", async ({ page }) => {
  const s = await stage({ hosted: true, limitMinutes: 15 });
  try {
    await page.goto(s.url);
    let v = await s.show(28);
    await expect(page.getByTestId("where")).toHaveText("https://abcdefghijklmnopqrst.supabase.co");
    await expect(page.getByTestId("time-left")).toHaveText("Time left 14:32");
    await expect(page.getByRole("button", { name: "15 more minutes" })).toBeEnabled();
    await expect(page.getByRole("link", { name: "Open the Live page" })).toHaveAttribute("href", "https://someone.github.io/sensor-walker/#/live");
    await expect(page.locator("#assumed")).toHaveText("Speed and distance here assume 50 mm for each wheel count.");
    await page.waitForTimeout(1500);
    await always(page, "hosted, walking");
    await shot(page, "hosted-time-left");

    // An upload that fails: said in plain words, the count goes up, he walks on.
    s.fail(500);
    v = await s.show(31);
    await expect(page.getByTestId("error")).toHaveText("The server answered with an error (status 500). Readings are kept and sent again.");
    await expect(page.getByRole("alert").filter({ hasText: "status 500" })).toBeVisible();
    await expect(page.getByTestId("failed")).toHaveText("3");
    await always(page, "upload error");
    await shot(page, "upload-error");
    s.fail(200);
    v = await s.show(33);
    await expect(page.getByTestId("error")).toBeHidden();

    // The time is up: he stops, then the walker sleeps and the uploads stop.
    v = await s.show(15 * 60 + 5);
    expect([v.limit.expired, v.mode, v.moving]).toEqual([true, "ended", false]);
    await expect(page.getByTestId("time-left")).toHaveText("Time is up");
    await expect(page.getByTestId("state-note")).toHaveText("Time is up. He has stopped. The walker goes to sleep after its idle time, then the uploads stop.");
    await expect(page.getByRole("button", { name: "Start walking" })).toBeDisabled();
    await expect(page.getByRole("switch", { name: "Automatic loop" })).toBeDisabled();
    v = await s.show(15 * 60 + 140);
    await expect(page.getByTestId("state")).toHaveText("Walker asleep");
    await expect(page.getByTestId("state-note")).toHaveText("Time is up. The walker is asleep and the uploads have stopped.");
    const sent = await page.getByTestId("sent").textContent();
    await s.show(15 * 60 + 150);
    await expect(page.getByTestId("sent")).toHaveText(sent!);
    await page.waitForTimeout(1500);
    await always(page, "time is up");
    await shot(page, "time-is-up");
    // Space does nothing now.
    await page.locator("body").click({ position: { x: 5, y: 5 } });
    await page.keyboard.press("Space");
    expect(s.pressed).toEqual([]);

    // More time: the loop starts again with its stand-up, 4 seconds long (1,051 to 1,054). The
    // walker, asleep since second 988, looks for weight in 1,048 and 1,053: it wakes in 1,053.
    await page.getByRole("button", { name: "15 more minutes" }).click();
    expect(s.pressed).toEqual(["extend"]);
    await expect(page.getByTestId("time-left")).toHaveText(/^Time left 1[45]:\d\d$/);
    await expect(page.getByRole("button", { name: "Stop walking" })).toBeEnabled();
    v = await s.show(15 * 60 + 152);
    expect([v.state, v.doing]).toEqual(["asleep", "stand"]);
    v = await s.show(15 * 60 + 153);
    expect([v.state, v.doing]).toEqual(["in use, not moving", "stand"]);
    await expect(page.getByTestId("state-note")).toHaveText("Standing up: he pushes down on the walker, wheels still. Then he walks.");
    v = await s.show(15 * 60 + 155);
    await expect(page.getByTestId("state")).toHaveText("Walking");

    // A refused token: said so, and nothing can be pressed.
    s.fail(401);
    v = await s.show(15 * 60 + 158);
    expect(v.stopped).toBe(true);
    await expect(page.getByTestId("error")).toHaveText("The project refused the walker's token. Uploads have stopped.");
    await expect(page.getByTestId("toggle")).toBeDisabled();
    await page.waitForTimeout(1500);
    await always(page, "refused");
    await shot(page, "refused");

    // The simulator stops: the page says so.
    s.server.bye("The window was closed.");
    await expect(page.getByTestId("stopped")).toBeVisible();
    await expect(page.getByTestId("stopped")).toContainText("The simulator has stopped");
    await expect(page.getByTestId("stopped")).toContainText("You can close this window.");
    await shot(page, "stopped");
  } finally {
    await s.close();
  }
});

test("a hosted project with no time limit says so and has no button for more; a long limit reads as hours and minutes", async ({ page }) => {
  // --no-limit: "No time limit" where the countdown is, and no "15 more minutes" button.
  const open = await stage({ hosted: true, noLimit: true });
  try {
    await page.goto(open.url);
    let v = await open.show(28);
    expect(v.limit).toEqual({ none: true, words: "No time limit" });
    await expect(page.getByTestId("limit")).toBeVisible();
    await expect(page.getByTestId("time-left")).toHaveText("No time limit");
    await expect(page.getByTestId("extend")).toBeHidden();
    await expect(page.getByRole("button", { name: /more minutes/ })).toHaveCount(0);
    await expect(page.getByTestId("state")).toHaveText("Walking");
    await expect(page.getByTestId("toggle")).toBeEnabled();
    await page.waitForTimeout(1200);
    await always(page, "hosted, no limit");
    await shot(page, "hosted-no-limit");
    // Two hours on it has not ended: still the loop, still no countdown, and never "Time is up".
    v = await open.show(2 * 3600 + 30);
    expect([v.mode, v.limit.none]).toEqual(["auto", true]);
    await expect(page.getByTestId("time-left")).toHaveText("No time limit");
    await expect(page.getByTestId("state-note")).not.toContainText("Time is up");
    await expect(page.getByTestId("toggle")).toBeEnabled();
  } finally {
    await open.close();
  }

  // --minutes 600: ten hours. Hours and minutes, not "599:32"; the button still adds 15 minutes.
  const long = await stage({ hosted: true, limitMinutes: 600 });
  try {
    await page.goto(long.url);
    await long.show(28);
    await expect(page.getByTestId("time-left")).toHaveText("Time left 9 h 59 min");
    await expect(page.getByTestId("time-left")).not.toContainText(":");
    await expect(page.getByRole("button", { name: "15 more minutes" })).toBeEnabled();
    await page.waitForTimeout(1200);
    await always(page, "hosted, a long limit");
    await shot(page, "hosted-long-limit");
    await page.getByRole("button", { name: "15 more minutes" }).click();
    await expect(page.getByTestId("time-left")).toHaveText("Time left 10 h 14 min");
    expect(long.pressed).toEqual(["extend"]);
    // Under an hour it is the clock again.
    await long.show(600 * 60 + 15 * 60 - 59 * 60 - 59);
    await expect(page.getByTestId("time-left")).toHaveText("Time left 59:59");
  } finally {
    await long.close();
  }

  // The local stack with no limit: no row at all, as before.
  const local = await stage();
  try {
    await page.goto(local.url);
    await local.show(5);
    await expect(page.getByTestId("state")).toHaveText("Walking");
    await expect(page.getByTestId("limit")).toBeHidden();
  } finally {
    await local.close();
  }
});

test("a narrow window: the picture on top, nothing cut off sideways", async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 800 });
  const s = await stage({ hosted: true, limitMinutes: 15 });
  try {
    await page.goto(s.url);
    await s.show(20);
    await expect(page.getByTestId("state")).toHaveText("Walking");
    await page.waitForTimeout(1200);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
    for (const id of ["toggle", "auto", "speed", "session", "time-left", "extend", "live-link"]) {
      const box = (await page.getByTestId(id).boundingBox())!;
      expect(box.x >= 0 && box.x + box.width <= 420, `${id} is cut off`).toBe(true);
    }
    await page.screenshot({ path: join(reportDir, "sim-gui-narrow.png"), fullPage: true });
  } finally {
    await s.close();
  }
});
