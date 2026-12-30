// The GitHub Pages workflow (.github/workflows/pages.yml) and the guard it runs before building.
//
// The guards are proven by RUNNING them, not by reading the YAML: the command of the workflow's
// guard step is taken from the file and executed here with good and bad values, and the command
// of its bundle check step is executed on a folder with and without a planted secret key.
// No network, no local stack.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const workflow = parse(readFileSync(join(repoRoot, ".github", "workflows", "pages.yml"), "utf8"));
const build = workflow.jobs.build;
const step = (job, id) => job.steps.find((s) => s.id === id);
const index = (job, id) => job.steps.findIndex((s) => s.id === id);

const tmp = mkdtempSync(join(tmpdir(), "pages-workflow-"));
after(() => rmSync(tmp, { recursive: true }));

// Keys made here for the test. They sign nothing and open nothing.
const jwt = (payload) =>
  [{ alg: "HS256", typ: "JWT" }, payload].map((p) => Buffer.from(JSON.stringify(p)).toString("base64url")).join(".") + ".c2lnbmF0dXJlLW5vdC1yZWFs";
const URL_OK = "https://abcdefghijklmnopqrst.supabase.co";
const PUBLISHABLE = "sb_publishable_AbCdEfGhIjKlMnOpQrStUv";
const SECRET = ["sb", "secret", "AbCdEfGhIjKlMnOpQrStUvWx"].join("_");
const ANON = jwt({ iss: "test", role: "anon", exp: 1983812996 });
const SERVICE = jwt({ iss: "test", role: "service_role", exp: 1983812996 });

/** Runs a workflow step's own command the way the runner would: bash, repository root, the job's env names. */
function runStep(id, values, extraEnv = {}) {
  const s = step(build, id);
  assert.ok(s?.run, `the build job has no "${id}" step with a command`);
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, ...extraEnv };
  for (const name of Object.keys(build.env)) if (values[name] !== undefined) env[name] = values[name];
  const r = spawnSync("bash", ["-e", "-c", s.run], { cwd: values.cwd ?? repoRoot, env, encoding: "utf8" });
  return { status: r.status, all: `${r.stdout}\n${r.stderr}` };
}
const guard = (url, key, extraEnv) => runStep("guard", { VITE_SUPABASE_URL: url, VITE_SUPABASE_PUBLISHABLE_KEY: key }, extraEnv);

test("the workflow parses: push to main on the web app or the workflow, and by hand", () => {
  const on = workflow.on;
  assert.deepEqual(Object.keys(on).sort(), ["push", "workflow_dispatch"]);
  assert.deepEqual(on.push.branches, ["main"]);
  assert.ok(on.push.paths.includes("web/**"));
  assert.ok(on.push.paths.includes(".github/workflows/pages.yml"));
  // Nothing outside the web app's build triggers a deployment.
  for (const p of on.push.paths) assert.match(p, /^(web\/\*\*|package(-lock)?\.json|scripts\/(pages-guard|check-web-secrets)\.mjs|\.github\/workflows\/pages\.yml)$/);
});

test("least permissions, one deployment at a time, a build job and a deploy job and nothing else", () => {
  assert.deepEqual(workflow.permissions, { contents: "read" });
  assert.deepEqual(build.permissions, { contents: "read" });
  assert.deepEqual(workflow.jobs.deploy.permissions, { pages: "write", "id-token": "write" });
  assert.deepEqual(workflow.concurrency, { group: "pages", "cancel-in-progress": false });
  assert.deepEqual(Object.keys(workflow.jobs), ["build", "deploy"]);
  assert.equal(workflow.jobs.deploy.needs, "build");
  assert.equal(workflow.jobs.deploy.environment.name, "github-pages");
  // Across both jobs the token gets exactly the three permissions asked for.
  const all = { ...build.permissions, ...workflow.jobs.deploy.permissions };
  assert.deepEqual(all, { contents: "read", pages: "write", "id-token": "write" });
});

test("the two settings come from repository variables, never from secrets", () => {
  assert.deepEqual(build.env, {
    VITE_SUPABASE_URL: "${{ vars.VITE_SUPABASE_URL }}",
    VITE_SUPABASE_PUBLISHABLE_KEY: "${{ vars.VITE_SUPABASE_PUBLISHABLE_KEY }}",
  });
  const text = readFileSync(join(repoRoot, ".github", "workflows", "pages.yml"), "utf8");
  assert.ok(!/\$\{\{\s*secrets\./.test(text), "the workflow reads a secret");
});

test("order: guard, then install and build, then the bundle check, then upload; official actions only", () => {
  const order = ["guard", "build", "secrets", "upload"].map((id) => index(build, id));
  assert.ok(order.every((i) => i >= 0), "a step is missing");
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  const install = build.steps.findIndex((s) => s.run === "npm ci");
  assert.ok(install > index(build, "guard") && install < index(build, "build"), "npm ci must sit between the guard and the build");
  assert.equal(step(build, "build").run, "npm run web:build");
  assert.match(step(build, "upload").uses, /^actions\/upload-pages-artifact@v\d+$/);
  assert.equal(step(build, "upload").with.path, "web/dist");
  assert.match(step(workflow.jobs.deploy, "deployment").uses, /^actions\/deploy-pages@v\d+$/);
  const uses = Object.values(workflow.jobs).flatMap((j) => j.steps).map((s) => s.uses).filter(Boolean);
  for (const u of uses) assert.match(u, /^actions\/(checkout|setup-node|upload-pages-artifact|deploy-pages)@v\d+$/);
  // Nothing in it talks to Supabase, runs a test, or uses the simulator.
  const commands = Object.values(workflow.jobs).flatMap((j) => j.steps).map((s) => s.run).filter(Boolean);
  assert.deepEqual(commands, ["node scripts/pages-guard.mjs", "npm ci", "npm run web:build", "node scripts/check-web-secrets.mjs web/dist --patterns-only"]);
});

test("guard step, run for real: good values pass", () => {
  for (const key of [PUBLISHABLE, ANON]) {
    const r = guard(URL_OK, key);
    assert.equal(r.status, 0, r.all);
    assert.ok(!r.all.includes(key) && !r.all.includes(URL_OK), "the guard printed a value");
  }
});

test("guard step, run for real: a missing variable stops it and says which", () => {
  let r = guard(undefined, PUBLISHABLE);
  assert.equal(r.status, 1);
  assert.match(r.all, /VITE_SUPABASE_URL is missing/);
  r = guard(URL_OK, "");
  assert.equal(r.status, 1);
  assert.match(r.all, /VITE_SUPABASE_PUBLISHABLE_KEY is missing/);
  r = guard("", "");
  assert.equal(r.status, 1);
  assert.match(r.all, /VITE_SUPABASE_URL is missing/);
  assert.match(r.all, /VITE_SUPABASE_PUBLISHABLE_KEY is missing/);
  assert.match(r.all, /NOT built/);
});

test("guard step, run for real: an address that is not https stops it", () => {
  for (const url of ["http://abcdefghijklmnopqrst.supabase.co", "http://127.0.0.1:54321", "abcdefghijklmnopqrst.supabase.co", "ftp://x.example", "https://"]) {
    const r = guard(url, PUBLISHABLE);
    assert.equal(r.status, 1, url);
    assert.match(r.all, /VITE_SUPABASE_URL must be the project's address and start with https:\/\//);
  }
});

test("guard step, run for real: a secret key stops it, and the key is never printed", () => {
  let r = guard(URL_OK, SECRET);
  assert.equal(r.status, 1);
  assert.match(r.all, /SECRET key/);
  assert.ok(!r.all.includes(SECRET), "the guard printed the secret key");

  r = guard(URL_OK, SERVICE);
  assert.equal(r.status, 1);
  assert.match(r.all, /role is "service_role"/);
  assert.ok(!r.all.includes(SERVICE), "the guard printed the service role key");

  // A legacy key with no role at all is not the anon key either.
  r = guard(URL_OK, jwt({ iss: "test" }));
  assert.equal(r.status, 1);
});

test("guard step on a runner: each problem is an error annotation", () => {
  const r = guard("", SECRET, { GITHUB_ACTIONS: "true" });
  assert.equal(r.status, 1);
  assert.equal([...r.all.matchAll(/^::error title=Pages settings::/gm)].length, 2, r.all);
});

test("bundle check step, run for real: passes on a clean folder, fails on a planted secret key", () => {
  // The step names web/dist, so it is run in a stand-in repository root that holds the real script.
  const root = join(tmp, "root");
  mkdirSync(join(root, "scripts"), { recursive: true });
  mkdirSync(join(root, "web", "dist", "assets"), { recursive: true });
  for (const name of ["check-web-secrets.mjs", "supabase-local.mjs"]) {
    writeFileSync(join(root, "scripts", name), readFileSync(join(repoRoot, "scripts", name)));
  }
  const bundle = (text) => writeFileSync(join(root, "web", "dist", "assets", "app.js"), text);

  bundle(`const url="${URL_OK}",key="${PUBLISHABLE}",legacy="${ANON}";`);
  let r = runStep("secrets", { cwd: root });
  assert.equal(r.status, 0, r.all);
  assert.match(r.all, /patterns only/);

  bundle(`const key="${SECRET}";`);
  r = runStep("secrets", { cwd: root });
  assert.equal(r.status, 1);
  assert.match(r.all, /SECRET FOUND/);
  assert.ok(!r.all.includes(SECRET));

  bundle(`const key="${SERVICE}";`);
  assert.equal(runStep("secrets", { cwd: root }).status, 1);
});
