// Acceptance check 4: an anonymous user can read nothing, and a user cannot see another user's walker.
// Uses the REST API with the public key, exactly as the web app will.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import {
  batch, connect, createUser, createWalker, grantAccess, ingest, iso, repoRoot, rest, seconds, stack,
  utcMidnightDaysAgo,
} from "./helpers.mjs";

const READABLE = [
  "walkers?select=id", "walker_access", "goals", "baselines", "samples", "minute_summaries",
  "walks", "events", "commands", "app_config", "daily_summaries",
];
const WALKER_TABLES = ["goals", "baselines", "samples", "minute_summaries", "walks", "events", "commands", "daily_summaries"];

let db, walkerA, walkerB, userA, userB, stranger;
const start = utcMidnightDaysAgo(1) + 7 * 3_600_000;
const tomorrow = iso(utcMidnightDaysAgo(-1)).slice(0, 10);
const nextWeek = iso(utcMidnightDaysAgo(-7)).slice(0, 10);

before(async () => {
  db = await connect();
  walkerA = await createWalker(db, { label: "walker A" });
  walkerB = await createWalker(db, { label: "walker B" });
  [userA, userB, stranger] = await Promise.all([createUser(), createUser(), createUser()]);
  await grantAccess(db, userA.id, walkerA.id);
  await grantAccess(db, userB.id, walkerB.id);

  // Give both walkers a row in every table, so "sees nothing" is a real statement.
  for (const w of [walkerA, walkerB]) {
    const res = await ingest(w.token, batch({
      samples: seconds(start, 60, { l: 20, r: 20, lc: 5, rc: 5 }),
      events: [{ t: iso(start - 1000), type: "wake", data: { source: "wheel" } }],
    }));
    assert.equal(res.status, 200, res.text);
    await db.query(
      `insert into public.goals (walker_id, start_date, end_date, target_lb, direction)
       values ($1, current_date - 30, current_date - 24, 100, 'at_or_under')`, [w.id]);
    await db.query(
      `insert into public.baselines (walker_id, name, start_date, end_date)
       values ($1, 'first week', current_date - 60, current_date - 54)`, [w.id]);
    await db.query("insert into public.commands (walker_id, type) values ($1, 'zero')", [w.id]);
  }
});
after(async () => { await db.end(); });

async function counts() {
  const { rows } = await db.query(
    `select (select count(*) from public.samples)::int as samples,
            (select count(*) from public.goals)::int as goals,
            (select count(*) from public.baselines)::int as baselines,
            (select count(*) from public.commands)::int as commands,
            (select count(*) from public.events)::int as events,
            (select count(*) from public.walker_access)::int as access,
            (select count(*) from public.walkers)::int as walkers`,
  );
  return rows[0];
}

test("an anonymous user can read nothing", async () => {
  for (const path of READABLE) {
    const res = await rest(path);
    const rows = Array.isArray(res.json) ? res.json.length : 0;
    assert.equal(rows, 0, `anonymous read of ${path} returned rows`);
    assert.ok([401, 403].includes(res.status), `anonymous read of ${path} gave ${res.status}, expected a refusal`);
  }
});

test("an anonymous user can write nothing", async () => {
  const before = await counts();
  const attempts = [
    ["goals", "POST", { walker_id: walkerA.id, start_date: tomorrow, end_date: nextWeek, target_lb: 100, direction: "at_least" }],
    ["baselines", "POST", { walker_id: walkerA.id, name: "x", start_date: tomorrow, end_date: nextWeek }],
    ["commands", "POST", { walker_id: walkerA.id, type: "zero" }],
    ["samples", "POST", { walker_id: walkerA.id, t: iso(start + 3_600_000), l: 1, r: 1, lc: 1, rc: 1 }],
    ["walker_access", "POST", { walker_id: walkerA.id, user_id: userB.id }],
    [`walkers?id=eq.${walkerA.id}`, "PATCH", { label: "taken" }],
    [`samples?walker_id=eq.${walkerA.id}`, "DELETE", undefined],
    ["rpc/ingest_batch", "POST", { p_token_hash: "0".repeat(64), p_body: {} }],
    ["rpc/purge_old_samples", "POST", {}],
    ["rpc/rebuild_summaries", "POST", { p_walker: walkerA.id, p_from: iso(start), p_to: iso(start) }],
  ];
  for (const [path, method, body] of attempts) {
    const res = await rest(path, { method, body });
    assert.ok(!res.ok, `anonymous ${method} ${path} was allowed (${res.status})`);
  }
  assert.deepEqual(await counts(), before);
});

test("public sign-up is off", async () => {
  const res = await fetch(`${stack().API_URL}/auth/v1/signup`, {
    method: "POST",
    headers: { "content-type": "application/json", apikey: stack().ANON_KEY },
    body: JSON.stringify({ email: "someone@example.test", password: "a-long-password-123" }),
  });
  assert.ok(res.status >= 400 && res.status < 500, `sign-up answered ${res.status}`);
  const { rows } = await db.query("select count(*)::int as n from auth.users where email = 'someone@example.test'");
  assert.equal(rows[0].n, 0);
});

test("a user sees their own walker and its data", async () => {
  const walkers = await rest("walkers?select=id,label,time_zone,last_seen_at", { jwt: userA.jwt });
  assert.equal(walkers.status, 200, walkers.text);
  assert.deepEqual(walkers.json.map((w) => w.id), [walkerA.id]);
  for (const table of WALKER_TABLES) {
    const res = await rest(`${table}?select=walker_id`, { jwt: userA.jwt });
    assert.equal(res.status, 200, `${table}: ${res.text}`);
    assert.ok(res.json.length > 0, `user A should see walker A rows in ${table}`);
  }
});

test("a user cannot see another user's walker", async () => {
  for (const table of WALKER_TABLES) {
    const all = await rest(`${table}?select=walker_id`, { jwt: userA.jwt });
    assert.ok(all.json.every((r) => r.walker_id === walkerA.id), `user A saw another walker in ${table}`);
    const direct = await rest(`${table}?select=walker_id&walker_id=eq.${walkerB.id}`, { jwt: userA.jwt });
    assert.deepEqual(direct.json, [], `user A read walker B rows from ${table}`);
  }
  const walker = await rest(`walkers?select=id&id=eq.${walkerB.id}`, { jwt: userA.jwt });
  assert.deepEqual(walker.json, []);
  const access = await rest("walker_access?select=user_id,walker_id", { jwt: userA.jwt });
  assert.deepEqual(access.json, [{ user_id: userA.id, walker_id: walkerA.id }]);
});

test("a logged-in user with no walker sees nothing", async () => {
  for (const path of ["walkers?select=id", "walker_access", ...WALKER_TABLES]) {
    const res = await rest(path, { jwt: stranger.jwt });
    assert.equal(res.status, 200, `${path}: ${res.text}`);
    assert.deepEqual(res.json, [], `a user with no access read rows from ${path}`);
  }
});

test("a user cannot read a walker's token hash", async () => {
  const hash = await rest("walkers?select=token_hash", { jwt: userA.jwt });
  assert.ok(!hash.ok, "token_hash was readable");
  const star = await rest("walkers?select=*", { jwt: userA.jwt });
  assert.ok(!star.ok || star.json.every((w) => !("token_hash" in w)), "select=* exposed token_hash");
});

test("a user can create commands, goals and baselines for their own walker only", async () => {
  const goal = { start_date: tomorrow, end_date: nextWeek, target_lb: 120, direction: "at_or_under" };
  const baseline = { name: "second baseline", start_date: tomorrow, end_date: nextWeek, is_active: false };
  const command = { type: "zero" };

  for (const [table, row] of [["goals", goal], ["baselines", baseline], ["commands", command]]) {
    const own = await rest(table, { jwt: userA.jwt, method: "POST", body: { ...row, walker_id: walkerA.id } });
    assert.equal(own.status, 201, `${table}: ${own.text}`);
    assert.equal(own.json[0].created_by, userA.id);

    const before = await counts();
    const other = await rest(table, { jwt: userA.jwt, method: "POST", body: { ...row, walker_id: walkerB.id } });
    assert.ok(!other.ok, `user A created a row in ${table} for walker B`);
    assert.deepEqual(await counts(), before);
  }
});

test("a user cannot write anything else", async () => {
  const before = await counts();
  const attempts = [
    ["samples", "POST", { walker_id: walkerA.id, t: iso(start + 7_200_000), l: 1, r: 1, lc: 1, rc: 1 }],
    ["events", "POST", { walker_id: walkerA.id, t: iso(start), type: "zero" }],
    ["walker_access", "POST", { walker_id: walkerB.id, user_id: userA.id }],
    ["walkers", "POST", { label: "mine", token_hash: "a".repeat(64) }],
    [`walkers?id=eq.${walkerA.id}`, "PATCH", { label: "renamed" }],
    [`goals?walker_id=eq.${walkerA.id}`, "DELETE", undefined],
    [`commands?walker_id=eq.${walkerA.id}`, "PATCH", { status: "done" }],
    ["commands", "POST", { walker_id: walkerA.id, type: "zero", status: "done" }],
    ["commands", "POST", { walker_id: walkerA.id, type: "zero", created_by: userB.id }],
    ["app_config?id=eq.true", "PATCH", { sample_retention_days: 2 }],
    ["rpc/ingest_batch", "POST", { p_token_hash: "0".repeat(64), p_body: {} }],
    ["rpc/purge_old_samples", "POST", {}],
  ];
  for (const [path, method, body] of attempts) {
    const res = await rest(path, { jwt: userA.jwt, method, body });
    // A refusal, or (for filtered writes that Row Level Security hides) zero rows touched.
    const touched = Array.isArray(res.json) ? res.json.length : 0;
    assert.ok(!res.ok || touched === 0, `user ${method} ${path} was allowed (${res.status})`);
  }
  assert.deepEqual(await counts(), before);
  const { rows } = await db.query("select label from public.walkers where id = $1", [walkerA.id]);
  assert.match(rows[0].label, /^walker A/);
  const config = await db.query("select sample_retention_days from public.app_config");
  assert.equal(config.rows[0].sample_retention_days, 90);
});

test("no secret key of the local stack is in any file tracked or about to be tracked by git", async () => {
  const s = stack();
  const secrets = [s.SERVICE_ROLE_KEY, s.SECRET_KEY, s.JWT_SECRET].filter((v) => typeof v === "string" && v.length >= 20);
  assert.ok(secrets.length >= 1);
  const list = spawnSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], { cwd: repoRoot, encoding: "utf8" });
  assert.equal(list.status, 0, list.stderr);
  const files = list.stdout.split("\0").filter((f) => f && !f.endsWith(".pdf"));
  assert.ok(files.length > 5);
  for (const file of files) {
    let text;
    try {
      text = readFileSync(join(repoRoot, file), "utf8");
    } catch {
      continue; // deleted but still in the index
    }
    for (const secret of secrets) assert.ok(!text.includes(secret), `a secret key appears in ${file}`);
    assert.ok(!/sb_secret_[A-Za-z0-9_-]{20,}/.test(text), `a Supabase secret key appears in ${file}`);
  }
});
