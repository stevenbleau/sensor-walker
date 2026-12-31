// The window's server and the real command (`node simulator/run-gui.mjs`), against a stand-in for
// `ingest` on this machine. No database and no browser here: plain HTTP, as any other program on
// the laptop could send it.
//   1. The server: 127.0.0.1 only; its own Host and Origin only; the run's key on every path.
//   2. The command: uploads as the device does, obeys the page's control, never shows the token,
//      stops when the page goes away or on Ctrl+C with one last upload, and stops on a refused token.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, test } from "node:test";
import { gui as guiCfg } from "../../config.mjs";
import { createGuiServer } from "../../lib/gui-server.mjs";
import { repoRoot } from "../../lib/stack.mjs";

/** One request, with any headers at all (a browser would not let a page set Host or Origin). */
function ask(port, path, { method = "GET", headers = {}, body, host = "127.0.0.1" } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host, port, path, method, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (d) => {
        text += d;
        // An event stream never ends: one event is enough.
        if (/event-stream/.test(res.headers["content-type"] ?? "") && text.includes("\n\n")) { res.destroy(); resolve({ status: res.statusCode, headers: res.headers, text }); }
      });
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on("error", reject);
    req.end(body);
  });
}
const json = { "content-type": "application/json" };

// ---------------------------------------------------------------- 1. the server

test("the server: 127.0.0.1 only, its own Host and Origin only, the run's key on every path", async () => {
  const pressed = [];
  const server = createGuiServer({ getState: () => ({ state: "walking", pressed: pressed.length }), onControl: (a) => pressed.push(a) });
  const { port, address, origin, url } = await server.listen();
  try {
    assert.equal(address, "127.0.0.1");
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/[\w-]{32}\/$/);
    const base = new URL(url).pathname;
    // Not reachable on the machine's other addresses.
    for (const list of Object.values(networkInterfaces())) for (const net of list ?? []) {
      if (net.internal || net.family !== "IPv4") continue;
      await assert.rejects(ask(port, base, { host: net.address }), /ECONNREFUSED|EHOSTUNREACH|ETIMEDOUT|EADDRNOTAVAIL/, `answered on ${net.address}`);
    }

    // The page and its files, with the key.
    const page = await ask(port, base);
    assert.equal(page.status, 200);
    assert.match(page.text, /SIMULATED DATA/);
    assert.match(page.text, /A tracking prototype\. Not a medical device\./);
    assert.match(page.headers["content-security-policy"], /default-src 'none'/);
    assert.equal(page.headers["referrer-policy"], "no-referrer");
    assert.equal(page.headers["cache-control"], "no-store");
    for (const name of ["gui.css", "gui.js", "scene.js", "rig.js", "man.svg", "walker.svg", "font-400.woff2", "font-500.woff2"]) {
      assert.equal((await ask(port, base + name)).status, 200, name);
    }
    const events = await ask(port, base + "events");
    assert.equal(events.status, 200);
    assert.match(events.text, /^event: state\ndata: \{"state":"walking","pressed":0\}\n\n/);
    const ok = await ask(port, base + "control", { method: "POST", headers: { ...json, origin }, body: '{"action":"stop"}' });
    assert.deepEqual([ok.status, JSON.parse(ok.text)], [200, { state: "walking", pressed: 1 }]);

    // A wrong Host: another name that points at this machine (DNS rebinding), or no port.
    for (const host of ["evil.example", `evil.example:${port}`, `localhost:${port}`, "127.0.0.1", `127.0.0.1:${port + 1}`]) {
      assert.equal((await ask(port, base, { headers: { host } })).status, 403, `Host ${host}`);
      assert.equal((await ask(port, base + "events", { headers: { host } })).status, 403, `Host ${host}`);
      assert.equal((await ask(port, base + "control", { method: "POST", headers: { ...json, host }, body: '{"action":"start"}' })).status, 403, `Host ${host}`);
    }
    // A wrong Origin: another page in the browser, with the right key even.
    for (const other of ["https://evil.example", "http://localhost:5173", `http://localhost:${port}`, "null"]) {
      assert.equal((await ask(port, base + "control", { method: "POST", headers: { ...json, origin: other }, body: '{"action":"start"}' })).status, 403, `Origin ${other}`);
      assert.equal((await ask(port, base + "events", { headers: { origin: other } })).status, 403, `Origin ${other}`);
      assert.equal((await ask(port, base, { headers: { origin: other } })).status, 403, `Origin ${other}`);
    }
    assert.equal((await ask(port, base + "control", { method: "POST", headers: { ...json, "sec-fetch-site": "cross-site" }, body: '{"action":"start"}' })).status, 403);
    assert.equal((await ask(port, base + "events", { headers: { "sec-fetch-site": "same-site" } })).status, 403);

    // No key, a wrong key, a key of the wrong length, the key in the wrong place.
    const key = base.slice(1, -1);
    const wrong = key.slice(0, -1) + (key.endsWith("A") ? "B" : "A");
    for (const path of ["/", "/events", "/control", "/gui.js", `/${wrong}/`, `/${wrong}/events`, `/${key.slice(0, 10)}/`, `/x/${key}/`, `/?k=${key}`, `/${key}`, `/${key}/../${key}/x/`]) {
      assert.equal((await ask(port, path)).status, 404, path);
      assert.equal((await ask(port, path, { method: "POST", headers: json, body: '{"action":"start"}' })).status, 404, path);
    }
    // Nothing but the fixed files; nothing outside the folder.
    for (const name of ["tests/01_control.test.mjs", "..%2f..%2fconfig.mjs", "../config.mjs", "index.html", "package.json", "font-900.woff2", "constructor", "__proto__"]) {
      assert.notEqual((await ask(port, base + name)).status, 200, name);
    }
    // The control: POST, JSON, one of four actions.
    assert.equal((await ask(port, base + "control")).status, 405);
    assert.equal((await ask(port, base, { method: "POST" })).status, 405);
    assert.equal((await ask(port, base + "control", { method: "POST", headers: { "content-type": "text/plain" }, body: '{"action":"start"}' })).status, 403, "a form or a no-cors post from another page cannot be JSON");
    assert.equal((await ask(port, base + "control", { method: "POST", headers: json, body: '{"action":"token"}' })).status, 400);
    assert.equal((await ask(port, base + "control", { method: "POST", headers: json, body: "not json" })).status, 400);
    assert.deepEqual(pressed, ["stop"], "none of the refused requests reached the device");
  } finally {
    await server.close();
  }
});

test("the server tells who is watching: a page connects, leaves, and is told when the simulator stops", async () => {
  const counts = [];
  const server = createGuiServer({ getState: () => ({ n: counts.length }), onControl: () => {}, onPages: (n) => counts.push(n) });
  const { port, url } = await server.listen();
  const base = new URL(url).pathname;
  const chunks = [];
  const res = await new Promise((resolve) => request({ host: "127.0.0.1", port, path: base + "events" }, resolve).end());
  res.setEncoding("utf8");
  res.on("data", (d) => chunks.push(d));
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual([counts, server.pages()], [[1], 1]);
  server.push();
  server.bye("Interrupted.");
  await new Promise((r) => res.on("end", r));
  assert.match(chunks.join(""), /event: state\n[^]*event: state\n[^]*event: bye\ndata: \{"reason":"Interrupted\."\}\n\n$/);
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(counts, [1, 0]);
  await server.close();
});

// ---------------------------------------------------------------- 2. the real command

const TOKEN = ["walker", "token", "for", "the", "gui", "test", "0123456789abcdef"].join("-");
let tmp, tokenFile, ingest, ingestUrl, received, answer;

before(async () => {
  tmp = mkdtempSync(join(tmpdir(), "sim-gui-"));
  tokenFile = join(tmp, "token");
  writeFileSync(tokenFile, TOKEN + "\n");
  // A stand-in for the ingest function: checks the token as ingest does and keeps what it got.
  ingest = createServer((req, res) => {
    let text = "";
    req.on("data", (d) => { text += d; });
    req.on("end", () => {
      const body = JSON.parse(text);
      received.push({ path: req.url, token: req.headers["x-walker-token"], body, at: Date.now() });
      const reply = answer(req, body);
      res.writeHead(reply.status, { "content-type": "application/json" }).end(JSON.stringify(reply.json));
    });
  });
  await new Promise((r) => ingest.listen(0, "127.0.0.1", r));
  ingestUrl = `http://127.0.0.1:${ingest.address().port}`;
});
after(async () => { ingest.closeAllConnections(); await new Promise((r) => ingest.close(r)); rmSync(tmp, { recursive: true }); });
// A failed test must not leave its command running.
const children = new Set(), watchers = new Set();
afterEach(() => {
  for (const child of children) if (child.exitCode === null) child.kill("SIGKILL");
  for (const w of watchers) w.close();
  children.clear(); watchers.clear();
});

const accept = (req, body) => (req.headers["x-walker-token"] === TOKEN ? { status: 200, json: { accepted: body.samples.length, commands: [] } } : { status: 401, json: { error: "unknown walker token" } });

function startGui(args, env = {}) {
  received = [];
  const child = spawn("node", ["simulator/run-gui.mjs", "--no-open", "--url", ingestUrl, ...args], { cwd: repoRoot, env: { ...process.env, ...env } });
  children.add(child);
  const run = { child, out: "", status: undefined };
  child.stdout.on("data", (d) => { run.out += d; });
  child.stderr.on("data", (d) => { run.out += d; });
  run.exited = new Promise((resolve) => child.on("close", (status) => { run.status = status; resolve(status); }));
  run.url = async () => {
    for (let i = 0; i < 100 && run.status === undefined; i++) {
      const m = /The window's address \(this run only\): (\S+)/.exec(run.out);
      if (m) return new URL(m[1]);
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error("no address printed:\n" + run.out);
  };
  return run;
}
/** Opens the event stream as the page does and collects the states. */
function watch(url) {
  const states = [];
  let buffer = "", bye = null;
  const req = request({ host: url.hostname, port: url.port, path: url.pathname + "events" }, (res) => {
    res.setEncoding("utf8");
    res.on("data", (d) => {
      buffer += d;
      for (let i = buffer.indexOf("\n\n"); i !== -1; i = buffer.indexOf("\n\n")) {
        const [first, second] = buffer.slice(0, i).split("\n");
        buffer = buffer.slice(i + 2);
        const data = JSON.parse(second.slice("data: ".length));
        if (first === "event: bye") bye = data; else states.push(data);
      }
    });
    res.on("error", () => {});
  });
  req.on("error", () => {});
  req.end();
  const watcher = { states, text: () => JSON.stringify(states), bye: () => bye, close: () => req.destroy() };
  watchers.add(watcher);
  return watcher;
}
const control = (url, action) => ask(url.port, url.pathname + "control", { method: "POST", headers: { ...json, origin: url.origin }, body: JSON.stringify({ action }) });
const until = async (what, fn, seconds = 15) => {
  for (let i = 0; i < seconds * 20; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 50)); }
  assert.fail(`timed out waiting for ${what}`);
};

test("the command: starts in about a second, uploads as the device, obeys Stop and Start, never shows the token, and stops when the page goes away", async () => {
  answer = accept;
  const started = Date.now();
  const run = startGui(["--token-file", tokenFile]);
  const url = await run.url();
  assert.ok(Date.now() - started < 3000, `it took ${Date.now() - started} ms to be ready`);
  assert.equal(url.hostname, "127.0.0.1");
  const page = watch(url);
  const responses = [];
  for (const name of ["", "gui.css", "gui.js", "scene.js", "rig.js", "man.svg", "walker.svg"]) responses.push((await ask(url.port, url.pathname + name)).text);

  // One upload a second with the token in its header and the reading in its body. The run begins
  // with the loop's stand-up, 7 seconds (config: the first occurrence): weight on the back legs,
  // wheels still, every second a sample. The device is awake, so it records all of it.
  const WALK_MAX_LB = 117.5;      // the highest reading walking can give: 106 + 4 + 1.5 x 5 (config.mjs, live)
  const total = (r) => r.body.now.l + r.body.now.r;
  await until("three uploads", () => received.length >= 3 && page.states.some((s) => s.uploads.sent >= 3));
  for (const r of received) {
    assert.deepEqual([r.path, r.token], ["/functions/v1/ingest", TOKEN]);
    assert.deepEqual(Object.keys(r.body), ["firmware", "sent_at", "samples", "events", "command_results", "now"]);
    assert.equal(r.body.firmware, "0.5.0-sim");
  }
  assert.deepEqual([received.at(-1).body.now.moving, received.at(-1).body.now.lc, received.at(-1).body.now.in_use, received.at(-1).body.samples.length], [false, 0, true, 1]);
  const standing = page.states.at(-1);
  assert.deepEqual([standing.state, standing.doing, standing.walkingAsked, standing.handsOn], ["in use, not moving", "stand", true, true]);
  await until("walking after the stand-up", () => received.at(-1).body.now.lc > 0 && page.states.at(-1).state === "walking");
  const firstWalking = received.findIndex((r) => r.body.now.lc > 0);
  assert.equal(firstWalking, 7, "seven seconds of standing up, then the first wheel count");
  assert.ok(Math.max(...received.slice(0, 7).map(total)) > WALK_MAX_LB, "the stand-up's highest second is over any walking reading");
  assert.deepEqual([received.at(-1).body.now.moving, received.at(-1).body.samples.length], [true, 1]);
  const walking = page.states.at(-1);
  assert.deepEqual([walking.state, walking.doing, walking.mode, walking.walkingAsked, walking.simulated, walking.limit], ["walking", null, "auto", true, true, null]);
  assert.deepEqual(walking.where, { kind: "local", address: ingestUrl });
  assert.deepEqual([walking.leftLb, walking.rightLb], [received.at(-1).body.now.l, received.at(-1).body.now.r].map((x) => Math.max(0, x)), "the window shows the reading that was uploaded");

  // Stop: the answer is the new state at once. He sits down (3 to 8 seconds: a spike of weight,
  // no wheel counts), and then the readings have no weight.
  const stopped = await control(url, "stop");
  responses.push(stopped.text);
  assert.deepEqual([stopped.status, JSON.parse(stopped.text).mode, JSON.parse(stopped.text).walkingAsked, JSON.parse(stopped.text).doing], [200, "manual", false, "sit"]);
  const mark = received.length;
  await until("hands off after the sit-down", () => received.length >= mark + 3 && Math.abs(total(received.at(-1))) < 1);
  const still = received.at(-1).body.now;
  assert.deepEqual([still.lc, still.rc, still.in_use], [0, 0, true]);
  // What came after the press (the upload under way when it was pressed may still be a walking one).
  const sitDown = received.slice(mark + 1, -1);
  assert.ok(sitDown.length >= 3 && sitDown.length <= 9, `${sitDown.length} seconds of sitting down`);
  assert.ok(sitDown.every((r) => r.body.now.lc === 0 && r.body.samples.length === 1));
  assert.ok(Math.max(...sitDown.map(total)) > WALK_MAX_LB, "the sit-down's highest second is over any walking reading");
  await until("the window to follow", () => page.states.at(-1).moving === false && page.states.at(-1).handsOn === false && page.states.at(-1).doing === null);
  // Start: the answer is the new state at once. He stands up (a spike, no wheel counts), then walks.
  const again = await control(url, "start");
  responses.push(again.text);
  assert.deepEqual([JSON.parse(again.text).walkingAsked, JSON.parse(again.text).doing], [true, "stand"]);
  const mark2 = received.length;
  await until("walking again", () => received.length >= mark2 + 2 && received.at(-1).body.now.lc > 0 && page.states.at(-1).moving === true);
  const standUp = received.slice(mark2 + 1).filter((r) => r.body.now.lc === 0 && total(r) > 4);
  assert.ok(standUp.length >= 3 && standUp.length <= 8, `${standUp.length} seconds of standing up`);
  assert.ok(Math.max(...standUp.map(total)) > WALK_MAX_LB, "the stand-up's highest second is over any walking reading");
  const auto = await control(url, "auto");
  responses.push(auto.text);
  assert.equal(JSON.parse(auto.text).mode, "auto");

  // The page goes away (the window was closed): about ten seconds later the command has stopped, after one last upload.
  await new Promise((r) => setTimeout(r, 300));
  page.close();
  const closedAt = Date.now();
  const status = await run.exited;
  const took = (Date.now() - closedAt) / 1000;
  assert.equal(status, 0, run.out);
  assert.ok(took >= guiCfg.pageGoneSeconds - 0.5 && took < guiCfg.pageGoneSeconds + 6, `stopped ${took} s after the page went`);
  assert.equal(guiCfg.pageGoneSeconds, 10);
  assert.match(run.out, /The window was closed\. Stopped\. \d+ uploads sent, \d+ samples confirmed, 0 uploads failed, 0 samples not yet confirmed\./);
  assert.ok(received.at(-1).at - closedAt > 9000, "it kept uploading until it stopped, and the last one arrived");
  const before = received.length;
  await new Promise((r) => setTimeout(r, 2500));
  assert.equal(received.length, before, "nothing is left running");
  await assert.rejects(ask(url.port, url.pathname), /ECONNREFUSED/);

  // The token: in every upload's header, and nowhere a person or a page could see it.
  assert.match(run.out, /^SIMULATED DATA\./m);
  responses.push(page.text());
  for (const text of [run.out, ...responses]) {
    assert.ok(!text.includes(TOKEN), "the walker token was shown");
    assert.ok(!text.includes(url.pathname.slice(1, -1)) || text === run.out, "the run's key is only in the printed address");
  }
  assert.equal(run.out.split(url.pathname.slice(1, -1)).length, 2, "the key is printed once, in the address");
});

test("Ctrl+C: the page is told, one last upload goes, and it exits; the token can come from the environment", async () => {
  answer = accept;
  const run = startGui(["--minutes", "30"], { WALKER_TOKEN: TOKEN });
  const url = await run.url();
  const page = watch(url);
  await until("an upload", () => received.length >= 2 && page.states.length >= 2);
  assert.equal(page.states.at(-1).limit.expired, false);
  assert.ok(page.states.at(-1).limit.secondsLeft > 29 * 60, "--minutes sets the time left");
  // Hold the next upload back for a moment: Ctrl+C arrives while it is on its way.
  answer = (req, body) => accept(req, body);
  run.child.kill("SIGINT");
  assert.equal(await run.exited, 0, run.out);
  assert.deepEqual(page.bye(), { reason: "Interrupted." });
  assert.match(run.out, /Interrupted\. Stopped\. \d+ uploads sent, \d+ samples confirmed, 0 uploads failed, 0 samples not yet confirmed\./);
  assert.match(run.out, /He stops after 30 minute\(s\)/);
  const m = /(\d+) uploads sent, (\d+) samples confirmed/.exec(run.out);
  assert.equal(Number(m[1]), received.length, "every upload it counted reached the server, the last one included");
  assert.equal(Number(m[2]), received.reduce((a, r) => a + r.body.samples.length, 0));
  assert.ok(!run.out.includes(TOKEN) && !page.text().includes(TOKEN));
  page.close();
});

test("a refused token: the window says so in plain words, the uploads stop for good, and the token is still not shown", async () => {
  answer = () => ({ status: 401, json: { error: "unknown walker token" } });
  const run = startGui(["--token-file", tokenFile]);
  const url = await run.url();
  const page = watch(url);
  await until("the window to say so", () => page.states.some((s) => s.stopped));
  const v = page.states.at(-1);
  assert.match(v.error, /The project refused the walker's token\. Uploads have stopped\./);
  assert.deepEqual([v.mode, v.walkingAsked], ["ended", false]);
  // The button does nothing now, and no second upload is tried.
  const pressed = JSON.parse((await control(url, "start")).text);
  assert.deepEqual([pressed.mode, pressed.walkingAsked], ["ended", false]);
  await new Promise((r) => setTimeout(r, 3200));
  assert.equal(received.length, 1, "one try, no more");
  assert.equal(page.states.at(-1).uploads.sent, 1);
  assert.match(run.out, /upload refused \(401: the token is not this project's walker token\)/);
  run.child.kill("SIGINT");
  assert.equal(await run.exited, 1, "it ends as a failure");
  assert.equal(received.length, 1, "no last upload either");
  assert.ok(!run.out.includes(TOKEN) && !page.text().includes(TOKEN));
});

test("the command refuses a token on the command line and a secret key, as sim:live does", async () => {
  const secret = ["sb", "secret", "N7UND0UgjKTVK"].join("_");
  for (const [args, env, message] of [
    [["--token", TOKEN], {}, /no --token option/],
    [[], { WALKER_TOKEN: secret }, /looks like a Supabase key/],
    [["--token-file", tokenFile, "--site", "https://x.example"], {}, /--site is for a hosted project/],
  ]) {
    const run = startGui(args, { WALKER_TOKEN: "", ...env });
    assert.equal(await run.exited, 1);
    assert.match(run.out, message);
    assert.ok(!run.out.includes(TOKEN) && !run.out.includes(secret));
    assert.equal(received.length, 0);
  }
});
