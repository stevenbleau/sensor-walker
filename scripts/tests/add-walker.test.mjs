// npm run walker:add (scripts/add-walker.mjs), against the local stack.
// It adds a real, non-simulated walker, stores only the token's hash, links it to a user by email,
// prints the secrets.h lines once, and never prints or writes a secret key or the token to a file.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import {
  batch, connect, createUser, ingest, repoRoot, rest, seconds, sha256Hex, stack, totals, utcMidnightDaysAgo,
} from "../../supabase/tests/helpers.mjs";

let db, user, tmp;
const unique = () => Math.random().toString(16).slice(2, 10);

before(async () => {
  db = await connect();
  user = await createUser();
  tmp = mkdtempSync(join(tmpdir(), "walker-add-"));
});
after(async () => {
  await db.end();
  rmSync(tmp, { recursive: true });
});

function run(args) {
  const r = spawnSync("node", ["scripts/add-walker.mjs", ...args], { cwd: repoRoot, encoding: "utf8" });
  return { status: r.status, out: r.stdout, err: r.stderr, all: `${r.stdout}\n${r.stderr}` };
}
const git = (args) => spawnSync("git", args, { cwd: repoRoot, encoding: "utf8" }).stdout;
const walkerCount = async () => (await db.query("select count(*)::int as n from public.walkers")).rows[0].n;

function assertNoSecretKey(text) {
  const s = stack();
  for (const key of [s.SERVICE_ROLE_KEY, s.SECRET_KEY].filter(Boolean)) {
    assert.ok(!text.includes(key), "the secret (service role) key was printed");
  }
}

test("adds a real walker, stores only the hash, links the user, prints the secrets.h lines once", async () => {
  const label = `Bench walker ${unique()}`;
  const filesBefore = git(["status", "--porcelain", "--untracked-files=all"]);
  const r = run(["--label", label, "--time-zone", "America/Chicago", "--wheel-sensors", "1", "--email", user.email]);
  assert.equal(r.status, 0, r.all);

  // The two lines for firmware/include/secrets.h, each printed exactly once.
  const tokens = [...r.out.matchAll(/^#define WALKER_TOKEN "([0-9a-f]{64})"$/gm)];
  assert.equal(tokens.length, 1, r.out);
  const token = tokens[0][1];
  assert.equal(r.out.split(token).length - 1, 1, "the token is printed more than once");
  assert.equal([...r.out.matchAll(/^#define SUPABASE_URL "(.+)"$/gm)].length, 1);
  assert.match(r.out, new RegExp(`#define SUPABASE_URL "${stack().API_URL}"`));
  assertNoSecretKey(r.all);

  // The database: a real walker with the settings asked for, and only the token's hash.
  const { rows } = await db.query("select * from public.walkers where label = $1", [label]);
  assert.equal(rows.length, 1);
  const w = rows[0];
  assert.equal(w.is_simulated, false);
  assert.equal(w.time_zone, "America/Chicago");
  assert.equal(w.wheel_sensors, 1);
  assert.equal(w.distance_per_count_mm, 50);
  assert.equal(w.token_hash, sha256Hex(token));
  assert.ok(!JSON.stringify(w).includes(token), "the token itself is stored in the walker row");

  // Linked to that user, and only that user sees it.
  const access = await db.query("select user_id from public.walker_access where walker_id = $1", [w.id]);
  assert.deepEqual(access.rows.map((x) => x.user_id), [user.id]);
  const seen = await rest(`walkers?id=eq.${w.id}&select=id,label,wheel_sensors`, { jwt: user.jwt });
  assert.deepEqual(seen.json, [{ id: w.id, label, wheel_sensors: 1 }]);
  const other = await createUser();
  assert.deepEqual((await rest(`walkers?id=eq.${w.id}&select=id`, { jwt: other.jwt })).json, []);

  // The printed token works for uploads, and a one-sensor walker's distance is not halved.
  const res = await ingest(token, batch({ samples: seconds(utcMidnightDaysAgo(1) + 36_000_000, 60, { l: 20, r: 20, lc: 10, rc: 0 }) }));
  assert.equal(res.status, 200, res.text);
  assert.equal((await totals(db, w.id)).walks[0].distance_mm, 60 * 10 * 50);

  // Nothing was written into the repository, and the token is in no tracked file.
  assert.equal(git(["status", "--porcelain", "--untracked-files=all"]), filesBefore, "the script wrote a file in the repository");
  assert.equal(git(["grep", "-l", "--fixed-strings", token]).trim(), "", "the token is in a tracked file");
});

test("two sensors, another time zone and a measured distance per count", async () => {
  const label = `Two wheel walker ${unique()}`;
  const r = run(["--label", label, "--time-zone=Europe/Amsterdam", "--wheel-sensors=2", "--email", user.email.toUpperCase(), "--distance-per-count", "49.6"]);
  assert.equal(r.status, 0, r.all);
  const { rows } = await db.query("select time_zone, wheel_sensors, distance_per_count_mm, is_simulated from public.walkers where label = $1", [label]);
  assert.deepEqual(rows, [{ time_zone: "Europe/Amsterdam", wheel_sensors: 2, distance_per_count_mm: 49.6, is_simulated: false }]);
  assert.match(r.out, /set WHEEL_SENSORS to 2/);
});

test("refuses, and creates nothing, for an unknown email, a bad setting or a label already used", async () => {
  const before_ = await walkerCount();
  const ok = ["--label", `Refused ${unique()}`, "--time-zone", "America/Chicago", "--wheel-sensors", "1", "--email", user.email];
  const withArg = (name, value) => ok.map((a, i) => (ok[i - 1] === name ? value : a));

  const noUser = run(withArg("--email", `nobody-${unique()}@example.test`));
  assert.notEqual(noUser.status, 0);
  assert.match(noUser.err, /no user with the email/);

  for (const [name, value, message] of [
    ["--wheel-sensors", "3", /must be 1 or 2/],
    ["--wheel-sensors", "0", /must be 1 or 2/],
    ["--time-zone", "Mars/Olympus", /not a time zone/],
    ["--label", "", /--label is required/],
    ["--email", "not-an-email", /--email is required/],
  ]) {
    const r = run(withArg(name, value));
    assert.notEqual(r.status, 0, `${name} ${value} was accepted`);
    assert.match(r.err, message);
    assertNoSecretKey(r.all);
  }
  assert.notEqual(run(ok.slice(0, 6)).status, 0, "a missing --email was accepted");
  assert.equal(await walkerCount(), before_, "a refused run created a walker");

  const first = run(ok);
  assert.equal(first.status, 0, first.all);
  const twin = run(ok);
  assert.notEqual(twin.status, 0);
  assert.match(twin.err, /already exists/);
  assert.equal(await walkerCount(), before_ + 1);
});

test("uses the project the environment file points at, and never prints its key", async () => {
  const s = stack();
  // A stand-in for the hosted project's file: the same local stack, reached through the file.
  const envFile = join(tmp, "hosted-env");
  writeFileSync(envFile, `# test\nSUPABASE_URL=${s.API_URL}/\nSUPABASE_SECRET_KEY="${s.SERVICE_ROLE_KEY}"\n`, { mode: 0o600 });
  const label = `From env file ${unique()}`;
  const r = run(["--label", label, "--time-zone", "UTC", "--wheel-sensors", "1", "--email", user.email, "--project-file", envFile]);
  assert.equal(r.status, 0, r.all);
  assert.match(r.out, new RegExp(`Project: ${s.API_URL}  \\(from ${envFile.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\)`));
  assertNoSecretKey(r.all);
  assert.equal((await db.query("select count(*)::int as n from public.walkers where label = $1", [label])).rows[0].n, 1);

  // A wrong key in the file: a clear failure, nothing created, and the wrong key is not echoed either.
  const badFile = join(tmp, "bad-env");
  const wrongKey = `${s.SERVICE_ROLE_KEY.slice(0, -6)}abcdef`;
  writeFileSync(badFile, `SUPABASE_URL=${s.API_URL}\nSUPABASE_SECRET_KEY=${wrongKey}\n`, { mode: 0o600 });
  const before_ = await walkerCount();
  const bad = run(["--label", `Bad key ${unique()}`, "--time-zone", "UTC", "--wheel-sensors", "1", "--email", user.email, "--project-file", badFile]);
  assert.notEqual(bad.status, 0);
  assert.ok(!bad.all.includes(wrongKey), "the key from the environment file was printed");
  assert.equal(await walkerCount(), before_);

  // A file that lacks the key, and a file that does not exist.
  const emptyFile = join(tmp, "empty-env");
  writeFileSync(emptyFile, `SUPABASE_URL=${s.API_URL}\n`);
  assert.match(run(["--label", "x", "--time-zone", "UTC", "--wheel-sensors", "1", "--email", user.email, "--project-file", emptyFile]).err, /must define SUPABASE_URL and SUPABASE_SECRET_KEY/);
  assert.match(run(["--label", "x", "--time-zone", "UTC", "--wheel-sensors", "1", "--email", user.email, "--project-file", join(tmp, "missing")]).err, /does not exist/);
});

test("--simulated flags the walker, so the web app shows \"Simulated data\", and says how to feed it", async () => {
  const label = `Simulated live walker ${unique()}`;
  const r = run(["--label", label, "--time-zone", "America/Chicago", "--wheel-sensors", "2", "--email", user.email, "--simulated"]);
  assert.equal(r.status, 0, r.all);
  assertNoSecretKey(r.all);
  const { rows } = await db.query("select id, is_simulated, wheel_sensors, token_hash from public.walkers where label = $1", [label]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].is_simulated, true);
  assert.match(r.out, /simulated      yes/);
  assert.match(r.out, /npm run sim:live -- --url .* --token-file <that file> --wheel-sensors 2/);
  // The token is still printed exactly once and only its hash is stored.
  const tokens = [...r.out.matchAll(/^#define WALKER_TOKEN "([0-9a-f]{64})"$/gm)];
  assert.equal(tokens.length, 1);
  assert.equal(r.out.split(tokens[0][1]).length - 1, 1);
  assert.equal(rows[0].token_hash, sha256Hex(tokens[0][1]));
  // The user reads the flag the web app's label depends on.
  const seen = await rest(`walkers?id=eq.${rows[0].id}&select=is_simulated`, { jwt: user.jwt });
  assert.deepEqual(seen.json, [{ is_simulated: true }]);
  // Without the option a walker is real, as before; the option takes no value.
  assert.match(run(["--label", `x ${unique()}`, "--time-zone", "UTC", "--wheel-sensors", "1", "--email", user.email, "--simulated=maybe"]).err, /--simulated takes no value/);
  await db.query("delete from public.walkers where id = $1", [rows[0].id]);
});
