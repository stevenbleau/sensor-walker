// Acceptance check 3 (plan section 10, milestone 2):
// "Simulated data is clearly labeled and easy to delete."
// Every simulated walker is flagged, a real (unflagged) walker in the same database is untouched by
// the delete command, and after the delete nothing simulated remains in any table.
//
// Runs last: it deletes the simulated year. Run `npm run sim:year` again to get it back.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import {
  batch, createUser, createWalker, grantAccess, ingest, rest, seconds, totals, utcMidnightDaysAgo,
} from "../../supabase/tests/helpers.mjs";
import { definitions, device as deviceCfg, history } from "../config.mjs";
import { loadHistory, manifestFile } from "../lib/load-history.mjs";
import { loginFile, savedPassword, simulatedUserIds } from "../lib/login.mjs";
import { runOfflineResend } from "../lib/run-scenario.mjs";
import { connect } from "../lib/stack.mjs";
import { runCommand } from "./helpers.mjs";

let db, real, realUser, simulated, simulatedIds, simulatedUsers, before_;

async function walkerTables() {
  const { rows } = await db.query(
    `select table_name from information_schema.columns c
     join information_schema.tables t using (table_schema, table_name)
     where c.table_schema = 'public' and c.column_name = 'walker_id' and t.table_type = 'BASE TABLE' order by 1`);
  return rows.map((r) => r.table_name);
}

async function rowsPerTable(walkerIds) {
  const out = {};
  for (const table of await walkerTables()) {
    const { rows } = await db.query(`select count(*)::int as n from public.${table} where walker_id = any($1::uuid[])`, [walkerIds]);
    out[table] = rows[0].n;
  }
  return out;
}

async function realSnapshot() {
  const q = async (sql) => (await db.query(sql, [real.id])).rows;
  return {
    totals: await totals(db, real.id),
    walker: await q("select * from public.walkers where id = $1"),
    samples: await q("select * from public.samples where walker_id = $1 order by t"),
    goals: await q("select * from public.goals where walker_id = $1 order by id"),
    baselines: await q("select * from public.baselines where walker_id = $1 order by id"),
    commands: await q("select * from public.commands where walker_id = $1 order by id"),
    access: await q("select * from public.walker_access where walker_id = $1 order by user_id"),
    user: (await db.query("select id, email from auth.users where id = $1", [realUser.id])).rows,
  };
}

before(async () => {
  db = await connect();

  // A real walker, made the way the owner makes one (never flagged), with rows in every table.
  real = await createWalker(db, { label: "real walker", timeZone: "America/Chicago" });
  realUser = await createUser();
  await grantAccess(db, realUser.id, real.id);
  const start = utcMidnightDaysAgo(1) + 15 * 3_600_000;
  const sent = await ingest(real.token, batch({
    samples: seconds(start, 900, { l: 30, r: 25, lc: 12, rc: 12 }),
    events: [{ t: new Date(start).toISOString(), type: "wake", data: { source: "wheel" } }],
  }));
  assert.equal(sent.status, 200, sent.text);
  const own = (path, body) => rest(path, { jwt: realUser.jwt, method: "POST", body: { walker_id: real.id, ...body } });
  assert.equal((await own("goals", { start_date: "2027-01-04", end_date: "2027-01-10", target_lb: 55, direction: "at_or_under" })).status, 201);
  assert.equal((await own("baselines", { name: "A week", start_date: "2026-12-01", end_date: "2026-12-07" })).status, 201);
  assert.equal((await own("commands", { type: "zero" })).status, 201);

  // Simulated walkers from both simulator commands: a short history (old days loaded and purged,
  // recent days through ingest, the login) and the fake device scenario. Plus rows in the tables
  // only the app writes, so every table holds something simulated.
  const manifest = await loadHistory(db, {
    cfg: { ...history, days: 100, label: "Simulated walker (delete test)" }, defs: definitions, deviceCfg,
  });
  const device = await runOfflineResend(db);
  simulated = [manifest.walker.id, device.walker.id];
  await db.query(
    "insert into public.goals (walker_id, start_date, end_date, target_lb, direction) values ($1, '2027-01-04', '2027-01-10', 110, 'at_least')",
    [simulated[0]]);
  await db.query("insert into public.baselines (walker_id, name, start_date, end_date) values ($1, 'Simulated week', '2026-12-01', '2026-12-07')", [simulated[0]]);
  await db.query("insert into public.commands (walker_id, type) values ($1, 'zero')", [simulated[0]]);
  // A live reading (2026-12-29), as `sim:live` sends: the one row in walker_live.
  const nowT = new Date(Math.floor(Date.now() / 1000) * 1000).toISOString().replace(".000Z", "Z");
  const liveSent = await ingest(device.walker.token, { ...batch(), now: { t: nowT, l: 0.2, r: 0.1, lc: 0, rc: 0, in_use: false, moving: false, sleeping: false } });
  assert.equal(liveSent.status, 200, liveSent.text);
});
after(async () => { await db.end(); });

test("every walker the simulator makes is flagged, and a walker made the normal way is not", async () => {
  const { rows } = await db.query("select id, label, is_simulated from public.walkers");
  const flag = Object.fromEntries(rows.map((r) => [r.id, r.is_simulated]));
  for (const id of simulated) assert.equal(flag[id], true, `simulated walker ${id} is not flagged`);
  assert.equal(flag[real.id], false, "the flag is false unless the simulator sets it");
  for (const r of rows) assert.equal(r.is_simulated, /^Simulated /.test(r.label), `"${r.label}": flag and label disagree`);

  simulatedIds = rows.filter((r) => r.is_simulated).map((r) => r.id);
  simulatedUsers = await simulatedUserIds(db);
  assert.ok(simulatedIds.length >= 2);
  assert.equal(simulatedUsers.length, 1, "one simulated login");
  const filled = await rowsPerTable(simulatedIds);
  for (const [table, n] of Object.entries(filled)) assert.ok(n > 0, `the test has no simulated rows in ${table}`);
  assert.deepEqual(Object.keys(filled),
    ["baselines", "commands", "events", "goals", "minute_summaries", "samples", "walker_access", "walker_live", "walks"]);
});

test("the flag cannot be set through ingest, by a user, or by an anonymous caller", async () => {
  const t = new Date(utcMidnightDaysAgo(1) + 20 * 3_600_000).toISOString().replace(".000Z", "Z");
  const res = await ingest(real.token, {
    ...batch({ samples: [{ t, l: 9, r: 9, lc: 1, rc: 1, is_simulated: true }] }),
    is_simulated: true, walker: { is_simulated: true },
  });
  assert.equal(res.status, 200, res.text);
  const flagOf = async (id) => (await db.query("select is_simulated from public.walkers where id = $1", [id])).rows[0].is_simulated;
  assert.equal(await flagOf(real.id), false, "an upload flagged a real walker as simulated");

  for (const jwt of [realUser.jwt, undefined]) {
    const patch = await rest(`walkers?id=eq.${real.id}`, { jwt, method: "PATCH", body: { is_simulated: true } });
    assert.ok(!patch.ok, `PATCH is_simulated was allowed (${patch.status})`);
    // The delete command's database function is for the owner only.
    assert.ok(!(await rest("rpc/delete_simulated_walkers", { jwt, method: "POST", body: {} })).ok);
    assert.ok(!(await rest("rpc/purge_old_samples", { jwt, method: "POST", body: { p_walker: real.id } })).ok);
  }
  assert.equal(await flagOf(real.id), false);
  assert.deepEqual((await db.query("select id from public.walkers where is_simulated order by id")).rows.map((r) => r.id), [...simulatedIds].sort());

  // A logged-in user can read the flag for their own walker (the web app's "Simulated data" label).
  const seen = await rest(`walkers?id=eq.${real.id}&select=id,is_simulated`, { jwt: realUser.jwt });
  assert.deepEqual(seen.json, [{ id: real.id, is_simulated: false }]);
});

test("one command deletes everything simulated and leaves the real walker untouched", async () => {
  before_ = await realSnapshot();
  assert.equal(before_.samples.length, 901);
  assert.ok(existsSync(loginFile) && existsSync(manifestFile));
  const passwordBefore = savedPassword();
  assert.ok(passwordBefore, "no saved password before the delete");

  const r = runCommand("simulator/delete-simulated.mjs");
  assert.equal(r.status, 0, r.output);
  assert.match(r.output, new RegExp(`Deleted ${simulatedIds.length} simulated walker`));

  // Nothing simulated remains in any table.
  assert.equal((await db.query("select count(*)::int as n from public.walkers where is_simulated")).rows[0].n, 0);
  const left = await rowsPerTable(simulatedIds);
  for (const [table, n] of Object.entries(left)) assert.equal(n, 0, `${n} simulated rows remain in ${table}`);
  assert.equal((await db.query("select count(*)::int as n from public.walkers where id = any($1::uuid[])", [simulatedIds])).rows[0].n, 0);
  for (const table of await walkerTables()) {
    const { rows } = await db.query(
      `select count(*)::int as n from public.${table} x where not exists (select 1 from public.walkers w where w.id = x.walker_id and not w.is_simulated)`);
    assert.equal(rows[0].n, 0, `${table} holds rows that belong to no real walker`);
  }
  assert.deepEqual(await simulatedUserIds(db), [], "the simulated login remains");
  assert.equal((await db.query("select count(*)::int as n from auth.users where id = any($1::uuid[])", [simulatedUsers])).rows[0].n, 0);
  // The login is gone from the database. Its password stays in the git-ignored file, alone, so the
  // next load makes the same login again (Steven: the same email and password for every session).
  assert.equal(savedPassword(), passwordBefore, "the delete command changed or lost the saved password");
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(loginFile, "utf8"))).sort(), ["email", "note", "password"]);
  assert.ok(!existsSync(manifestFile), "the manifest remains");

  // The real walker, its data, its user and that user's rows are exactly as they were.
  assert.deepEqual(await realSnapshot(), before_);
  const seen = await rest("walkers?select=id", { jwt: realUser.jwt });
  assert.deepEqual(seen.json, [{ id: real.id }]);
});

test("the delete command is safe to run again with nothing to delete", async () => {
  const r = runCommand("simulator/delete-simulated.mjs");
  assert.equal(r.status, 0, r.output);
  assert.match(r.output, /Deleted 0 simulated walker/);
  assert.deepEqual(await realSnapshot(), before_);
  assert.ok(savedPassword(), "a second delete lost the saved password");
});
