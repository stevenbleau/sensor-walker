#!/usr/bin/env node
// npm run sim:gui
// The live fake device of `npm run sim:live`, with a small window: a man walking with a walker,
// and a button to stop and start him (he stands up with a spike of weight and sits down with one). The device and its upload loop are sim:live's own
// (lib/live-device.mjs, lib/live-runner.mjs); this adds the control (lib/gui-control.mjs) and a
// tiny local web server for the window (lib/gui-server.mjs).
//
//   npm run sim:gui                          the local stack, the saved login's simulated walker
//   npm run sim:gui -- --url https://<ref>.supabase.co --token-file <path> [--site <the web app's address>]
//   npm run sim:gui -- --no-open             print the window's address and do not open it
//   npm run sim:gui -- --url … --no-limit    a hosted project with no time limit (default there: 15 minutes)
//
// SIMULATED DATA. It describes no real person. On the local stack `npm run sim:delete` removes it.

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { definitions, device as deviceCfg, gui as guiCfg, live as liveCfg } from "./config.mjs";
import { GuiControl, guiView, SessionMeter } from "./lib/gui-control.mjs";
import { guiOptions, GUI_USAGE } from "./lib/gui-options.mjs";
import { createGuiServer } from "./lib/gui-server.mjs";
import { LiveDevice, loopLeadSeconds } from "./lib/live-device.mjs";
import { ingestPoster, LiveRunner } from "./lib/live-runner.mjs";
import { prepareTarget } from "./lib/live-setup.mjs";

function fail(message) {
  console.error(`sim:gui: ${message}`);
  process.exit(1);
}

let options;
try {
  options = guiOptions(process.argv.slice(2), process.env, (path) => readFileSync(path, "utf8"), guiCfg);
  if (options.help) { console.log(GUI_USAGE); process.exit(0); }
} catch (e) {
  fail(`${e.message}\n\n${GUI_USAGE}`);
}
const { target, limitMinutes } = options;
const where = { ...options.where, noLimit: options.noLimit };

let url, token, wheelSensors, label, distancePerCountMm;
try {
  ({ url, token, wheelSensors, label, distancePerCountMm } = await prepareTarget(target, "sim:gui"));
} catch (e) {
  fail(e.message);
}

const startMs = Math.floor(Date.now() / 1000) * 1000;
// The run begins with the loop's stand-up, as sim:live's does: its first walking second comes after it.
const control = new GuiControl({ liveCfg, startMs, wheelSensors, limitMinutes, loopStartMs: startMs + loopLeadSeconds(liveCfg) * 1000 });
const device = new LiveDevice({
  cfg: { ...deviceCfg, firmware: liveCfg.firmware, maxSamplesPerUpload: liveCfg.maxSamplesPerUpload },
  defs: definitions,
  physical: (t) => control.physical(t),
});
const line = (t, text) => console.log(`${new Date(t).toISOString().slice(11, 19)}Z  ${text}`);
const meter = new SessionMeter({
  distancePerCountMm, wheelSensors, speedWindowSeconds: guiCfg.speedWindowSeconds,
  walkGapSeconds: definitions.walkGapSeconds, minWalkSeconds: definitions.minWalkSeconds,
});
const runner = new LiveRunner({
  device,
  post: ingestPoster(url, token, liveCfg.uploadTimeoutMs),
  startMs,
  log: line,
  onTick: (d) => meter.after(d),
  // Once the time is up and the device has said it is asleep, nothing more is sent.
  skipUpload: (d) => control.silent(d, Date.now()),
});
const view = () => guiView({ nowMs: Date.now(), control, device, runner, meter, where, guiCfg, defs: definitions, deviceCfg });

let stopping = false, everHadPage = false, goneTimer = null, saidTimeUp = false;
const server = createGuiServer({
  getState: view,
  onControl: (action) => {
    if (stopping) return;
    if (control.apply(action, Date.now(), guiCfg.extendMinutes)) {
      line(Date.now(), `window: ${action}`);
      if (action === "extend") saidTimeUp = false;
    }
  },
  onPages: (count) => {
    clearTimeout(goneTimer);
    if (count > 0) {
      if (!everHadPage) line(Date.now(), "the window is connected");
      everHadPage = true;
      return;
    }
    // The window was closed (or is reloading): give it a moment, then stop.
    if (everHadPage) goneTimer = setTimeout(() => void finish(0, "The window was closed."), guiCfg.pageGoneSeconds * 1000);
  },
});
const { url: pageUrl } = await server.listen();

console.log(`SIMULATED DATA. Live fake device with a window, feeding ${label}.`);
console.log(`Uploads to ${url}`);
console.log(limitMinutes === null
  ? "No time limit. He walks the loop until you close the window or press Ctrl+C."
  : `He stops after ${limitMinutes} minute(s), the walker goes to sleep and the uploads stop. The window has a button for more time.`);
if (where.kind === "hosted") {
  console.log("This is not the local stack: every upload counts against that project's limits (docs/hosted.md, \"What it costs to leave it running\").");
  if (limitMinutes === null) console.log("With no time limit that is one upload a second while the walker is awake: about 86,400 function calls a day.");
}

function openWindow(address) {
  const { width, height } = guiCfg.window;
  const run = (command, args) => {
    const child = spawn(command, args, { detached: true, stdio: "ignore" });
    child.on("error", () => console.log(`Could not open a window. Open this address yourself:\n${address}`));
    child.unref();
  };
  if (process.platform === "darwin") {
    const chrome = ["/Applications/Google Chrome.app", join(homedir(), "Applications", "Google Chrome.app")].some((p) => existsSync(p));
    // A small window without tabs or an address bar. Without Chrome: the default browser.
    return chrome
      ? run("open", ["-na", "Google Chrome", "--args", `--app=${address}`, `--window-size=${width},${height}`])
      : run("open", [address]);
  }
  if (process.platform === "win32") return run("cmd", ["/c", "start", "", address]);
  return run("xdg-open", [address]);
}

if (options.open) {
  openWindow(pageUrl);
  console.log("The window is open. Close it, or press Ctrl+C here, to stop.");
  goneTimer = setTimeout(() => void finish(1, `No window connected in ${guiCfg.openGraceSeconds} seconds.`), guiCfg.openGraceSeconds * 1000);
} else {
  console.log(`The window's address (this run only): ${pageUrl}`);
}

async function finish(code, why) {
  if (stopping) return;
  stopping = true;
  clearInterval(timer);
  clearTimeout(goneTimer);
  // The last upload, if it can: what the device still holds goes now, once.
  const waitUntil = Date.now() + liveCfg.uploadTimeoutMs + 500;
  while (runner.inFlight && Date.now() < waitUntil) await new Promise((r) => setTimeout(r, 50));
  if (!runner.refused) await runner.upload(Math.floor(Date.now() / 1000) * 1000);
  server.bye(why);
  await server.close();
  console.log(`${why} Stopped. ${runner.summary()}`);
  if (target.mode === "local") console.log("Remove everything simulated with: npm run sim:delete");
  process.exit(runner.refused ? 1 : code);
}

async function second() {
  if (stopping) return;
  const now = Math.floor(Date.now() / 1000) * 1000;
  runner.tick(now);
  if (control.expired(now) && !saidTimeUp) {
    saidTimeUp = true;
    line(now, "time is up: he has stopped. The walker goes to sleep by its own rule and the uploads stop.");
  }
  server.push();
  await runner.upload(now);
  if (runner.refused && !control.halted) {
    // Not tried again. The window stays, says why, and the command ends when it is closed.
    control.halt();
    line(now, "the uploads have stopped: the server refused the walker's token or the address. Close the window or press Ctrl+C.");
  }
  server.push();
}

const timer = setInterval(() => { void second(); }, 1000);
void second();
process.on("SIGINT", () => void finish(0, "Interrupted."));
process.on("SIGTERM", () => void finish(0, "Interrupted."));
process.on("SIGHUP", () => void finish(0, "The terminal was closed."));
