// Acceptance check 1: migrations create every table with Row Level Security on.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { connect } from "./helpers.mjs";

const PLAN_TABLES = [
  "walkers", "goals", "baselines", "walker_access", "samples",
  "minute_summaries", "walks", "events", "commands",
];

let db;
before(async () => { db = await connect(); });
after(async () => { await db.end(); });

test("every table from plan section 7 exists", async () => {
  const { rows } = await db.query(
    "select tablename from pg_tables where schemaname = 'public' order by 1",
  );
  const names = rows.map((r) => r.tablename);
  for (const t of PLAN_TABLES) assert.ok(names.includes(t), `missing table ${t}`);
  // The only extra tables: the config row for [assumed] values, and the newest current reading of
  // each walker (the live feed, 2026-12-29).
  assert.deepEqual(names, [...PLAN_TABLES, "app_config", "walker_live"].sort());
});

test("Row Level Security is on for every table in the public schema", async () => {
  const { rows } = await db.query(
    `select c.relname, c.relrowsecurity
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p') order by 1`,
  );
  assert.equal(rows.length, PLAN_TABLES.length + 2);
  for (const r of rows) assert.equal(r.relrowsecurity, true, `RLS is off on ${r.relname}`);
});

test("views run with the caller's rights, so Row Level Security still applies", async () => {
  const { rows } = await db.query(
    `select c.relname, coalesce(c.reloptions::text, '') as opts
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'v'`,
  );
  assert.deepEqual(rows.map((r) => r.relname), ["daily_summaries"]);
  for (const r of rows) assert.match(r.opts, /security_invoker=true/);
});

test("samples are unique on walker + time", async () => {
  const { rows } = await db.query(
    `select pg_get_constraintdef(oid) as def from pg_constraint
     where conrelid = 'public.samples'::regclass and contype = 'p'`,
  );
  assert.equal(rows[0].def, "PRIMARY KEY (walker_id, t)");
});

test("the [assumed] values sit in one config row with the plan's defaults", async () => {
  const { rows } = await db.query("select * from public.app_config");
  assert.equal(rows.length, 1);
  const { id: _id, ...config } = rows[0];
  assert.deepEqual(config, {
    moving_window_seconds: 2,
    in_use_min_lb: 4,
    in_use_window_seconds: 10,
    walk_gap_seconds: 60,
    min_walk_seconds: 10,
    enough_data_minutes: 10,
    sample_retention_days: 90,
    one_goal_per_day: true,
  });
});

test("no table has a column for a person's name or health details", async () => {
  const { rows } = await db.query(
    `select table_name, column_name from information_schema.columns
     where table_schema = 'public'
       and column_name ~* '(first|last|full|user|patient|person)_?name|email|phone|birth|dob|diagnos|condition|medical|health|address'`,
  );
  assert.deepEqual(rows, []);
});
