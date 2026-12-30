// npm run pages:vars (scripts/pages-vars.mjs) and npm run supabase:hosted (scripts/supabase-hosted.mjs).
// A stand-in `gh` is put first on the PATH and a stand-in Supabase CLI is named by environment
// variable: each only writes down how it was called. No network, no GitHub, no Supabase.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { repoFromRemote } from "../pages-vars.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const tmp = mkdtempSync(join(tmpdir(), "pages-vars-"));
after(() => rmSync(tmp, { recursive: true }));

const bin = join(tmp, "bin");
const log = join(tmp, "calls.jsonl");
mkdirSync(bin);
// The stand-in: one JSON line for each call, with its arguments and what it was given on standard input.
const RECORDER = `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require("node:fs");
let stdin = "";
try { stdin = readFileSync(0, "utf8"); } catch {}
appendFileSync(process.env.CALL_LOG, JSON.stringify({ tool: process.env.CALL_TOOL || "gh", args: process.argv.slice(2), stdin, cwd: process.cwd() }) + "\\n");
if (process.env.CALL_FAIL) { console.error("HTTP 403: Resource not accessible (" + stdin + ")"); process.exit(1); }
`;
writeFileSync(join(bin, "gh"), RECORDER);
chmodSync(join(bin, "gh"), 0o755);
const calls = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
beforeEach(() => { if (existsSync(log)) rmSync(log); });

const jwt = (payload) =>
  [{ alg: "HS256", typ: "JWT" }, payload].map((p) => Buffer.from(JSON.stringify(p)).toString("base64url")).join(".") + ".c2lnbmF0dXJlLW5vdC1yZWFs";
const URL_OK = "https://abcdefghijklmnopqrst.supabase.co";
const PUBLISHABLE = "sb_publishable_AbCdEfGhIjKlMnOpQrStUv";
const SECRET = ["sb", "secret", "AbCdEfGhIjKlMnOpQrStUvWx"].join("_");
const SERVICE = jwt({ iss: "test", role: "service_role", exp: 1983812996 });

let n = 0;
function settings(url, key) {
  const file = join(tmp, `hosted-${++n}.txt`);
  writeFileSync(file, [
    "# the web app's hosted settings",
    url === null ? "" : `VITE_SUPABASE_URL=${url}`,
    key === null ? "" : `VITE_SUPABASE_PUBLISHABLE_KEY="${key}"`,
    "",
  ].join("\n"));
  return file;
}
function run(args, { cwd = repoRoot, env = {} } = {}) {
  const r = spawnSync("node", [join(repoRoot, "scripts", "pages-vars.mjs"), ...args], {
    cwd, encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, CALL_LOG: log, ...env },
  });
  return { status: r.status, out: r.stdout, all: `${r.stdout}\n${r.stderr}` };
}

test("sets the two variables on the repository, each value on standard input, and prints only names", () => {
  const r = run(["--file", settings(URL_OK + "/", PUBLISHABLE), "--repo", "someone/some-repo"]);
  assert.equal(r.status, 0, r.all);
  assert.deepEqual(calls().map((c) => [c.args, c.stdin]), [
    [["variable", "set", "VITE_SUPABASE_URL", "--repo", "someone/some-repo"], URL_OK],
    [["variable", "set", "VITE_SUPABASE_PUBLISHABLE_KEY", "--repo", "someone/some-repo"], PUBLISHABLE],
  ]);
  // Never as an argument, never printed.
  for (const c of calls()) assert.ok(!c.args.join(" ").includes(PUBLISHABLE) && !c.args.join(" ").includes("supabase.co"));
  assert.ok(!r.all.includes(PUBLISHABLE) && !r.all.includes("abcdefghijklmnopqrst"), "a value was printed");
  assert.match(r.out, /Set repository variable VITE_SUPABASE_URL on someone\/some-repo\./);
  assert.match(r.out, /Set repository variable VITE_SUPABASE_PUBLISHABLE_KEY on someone\/some-repo\./);
});

test("with no --repo it uses the origin remote", () => {
  const work = join(tmp, "clone");
  mkdirSync(work);
  const git = (...a) => assert.equal(spawnSync("git", a, { cwd: work }).status, 0);
  git("init", "-q");
  git("remote", "add", "origin", "git@github.com:an-owner/a-repo.git");
  const r = run(["--file", settings(URL_OK, PUBLISHABLE)], { cwd: work });
  assert.equal(r.status, 0, r.all);
  assert.deepEqual(calls().map((c) => c.args.slice(-2)), [["--repo", "an-owner/a-repo"], ["--repo", "an-owner/a-repo"]]);

  assert.equal(repoFromRemote("https://github.com/an-owner/a-repo.git\n"), "an-owner/a-repo");
  assert.equal(repoFromRemote("https://github.com/an-owner/a-repo"), "an-owner/a-repo");
  assert.equal(repoFromRemote("ssh://git@github.com/an-owner/a.repo.git"), "an-owner/a.repo");
  assert.equal(repoFromRemote("https://gitlab.com/an-owner/a-repo.git"), null);
});

test("no origin remote and no --repo: it stops before calling gh", () => {
  const work = join(tmp, "no-remote");
  mkdirSync(work);
  spawnSync("git", ["init", "-q"], { cwd: work });
  const r = run(["--file", settings(URL_OK, PUBLISHABLE)], { cwd: work, env: { GIT_CEILING_DIRECTORIES: tmp } });
  assert.equal(r.status, 1);
  assert.match(r.all, /Pass --repo/);
  assert.deepEqual(calls(), []);
});

test("a secret key is refused the same way as in the workflow, gh is never called, the key is not printed", () => {
  for (const [key, says] of [[SECRET, /SECRET key/], [SERVICE, /role is "service_role"/]]) {
    const r = run(["--file", settings(URL_OK, key), "--repo", "someone/some-repo"]);
    assert.equal(r.status, 1);
    assert.match(r.all, says);
    assert.match(r.all, /nothing was sent to GitHub/);
    assert.ok(!r.all.includes(key), "the key was printed");
    assert.deepEqual(calls(), []);
  }
});

test("a missing value, an address that is not https, or no file: it stops before calling gh", () => {
  let r = run(["--file", settings(null, PUBLISHABLE), "--repo", "someone/some-repo"]);
  assert.equal(r.status, 1);
  assert.match(r.all, /VITE_SUPABASE_URL is missing/);
  r = run(["--file", settings(URL_OK, null), "--repo", "someone/some-repo"]);
  assert.equal(r.status, 1);
  assert.match(r.all, /VITE_SUPABASE_PUBLISHABLE_KEY is missing/);
  r = run(["--file", settings("http://127.0.0.1:54321", PUBLISHABLE), "--repo", "someone/some-repo"]);
  assert.equal(r.status, 1);
  assert.match(r.all, /start with https:\/\//);
  r = run(["--file", join(tmp, "not-there.txt"), "--repo", "someone/some-repo"]);
  assert.equal(r.status, 1);
  assert.match(r.all, /does not exist/);
  r = run(["--file", settings(URL_OK, PUBLISHABLE), "--repo", "not a repo"]);
  assert.equal(r.status, 1);
  assert.deepEqual(calls(), []);
});

test("when gh fails it says so, stops, and still prints no value", () => {
  const r = run(["--file", settings(URL_OK, PUBLISHABLE), "--repo", "someone/some-repo"], { env: { CALL_FAIL: "1" } });
  assert.equal(r.status, 1);
  assert.match(r.all, /gh could not set VITE_SUPABASE_URL on someone\/some-repo/);
  assert.ok(!r.all.includes("abcdefghijklmnopqrst") && !r.all.includes(PUBLISHABLE), "a value was printed");
  assert.equal(calls().length, 1, "it went on after a failure");
});

// ---------------------------------------------------------------- npm run supabase:hosted

function hosted(args, home) {
  const cli = join(bin, "supabase-stand-in");
  writeFileSync(cli, RECORDER);
  chmodSync(cli, 0o755);
  const env = { ...process.env, HOME: home, CALL_LOG: log, CALL_TOOL: "supabase", SENSOR_WALKER_SUPABASE_CLI: cli };
  delete env.SENSOR_WALKER_STACK_DIR;
  delete env.SENSOR_WALKER_HOSTED_DIR;
  const r = spawnSync("node", [join(repoRoot, "scripts", "supabase-hosted.mjs"), ...args], { cwd: repoRoot, encoding: "utf8", env });
  return { status: r.status, all: `${r.stdout}\n${r.stderr}` };
}

test("supabase:hosted runs the CLI in ~/.cache/sensor-walker/supabase-hosted, never in the local stack's folder", () => {
  const home = join(tmp, "home");
  mkdirSync(home);
  const r = hosted(["db", "push", "--remote", "--dry-run"], home);
  assert.equal(r.status, 0, r.all);
  const dir = join(home, ".cache", "sensor-walker", "supabase-hosted");
  assert.deepEqual(calls().map((c) => c.args), [["--workdir", dir, "db", "push", "--remote", "--dry-run"]]);
  // The folder holds a fresh copy of the repository's supabase/ files, and the local folder was not made.
  assert.ok(existsSync(join(dir, "supabase", "config.jsonc")));
  assert.ok(existsSync(join(dir, "supabase", "migrations")));
  assert.ok(existsSync(join(dir, "supabase", "functions", "ingest")));
  assert.ok(!existsSync(join(home, ".cache", "sensor-walker", "supabase-workdir")));
});

test("supabase:hosted refuses local-stack commands and a database reset, without calling the CLI", () => {
  const home = join(tmp, "home-2");
  mkdirSync(home);
  for (const args of [["start"], ["stop"], ["status"], ["db", "reset"], ["db", "reset", "--remote"]]) {
    const r = hosted(args, home);
    assert.equal(r.status, 1, args.join(" "));
  }
  assert.deepEqual(calls(), []);
});
