// Milestone 3 schema change: public.record_goal_result (migration 20261228000007_goal_results.sql).
// The rule must be as narrow as it sounds: a user can have a finished goal's result worked out and
// stored for a walker they can see, and can do nothing else with it.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
  batch, connect, createUser, createWalker, dateString, grantAccess, ingest, rest, seconds, utcMidnightDaysAgo,
} from "../../../supabase/tests/helpers.mjs";

let db;
let owner, stranger, walker;
// Two past UTC days of walking, hand-made so the averages are known:
//   3 days ago: 900 walking seconds at 60 + 50 = 110 lb
//   2 days ago: 300 walking seconds at 70 + 60 = 130 lb
const dayA = utcMidnightDaysAgo(3);
const dayB = utcMidnightDaysAgo(2);
const HAND_AVG = (900 * 110 + 300 * 130) / 1200; // 115 lb: sums first, then divide (not (110 + 130) / 2 = 120)

const record = (goalId, jwt) => rest("rpc/record_goal_result", { jwt, method: "POST", body: { p_goal: goalId } });
async function addGoal(fields) {
  const { rows } = await db.query(
    `insert into public.goals (walker_id, start_date, end_date, target_lb, direction, created_by)
     values ($1, $2, $3, $4, $5, $6) returning id`,
    [walker.id, fields.start, fields.end, fields.target, fields.direction, owner.id]);
  return rows[0].id;
}
const stored = async (id) => (await db.query("select * from public.goals where id = $1", [id])).rows[0];

before(async () => {
  db = await connect();
  owner = await createUser();
  stranger = await createUser();
  walker = await createWalker(db, { timeZone: "UTC" });
  await grantAccess(db, owner.id, walker.id);
  const up = async (start, n, l, r) => {
    for (let i = 0; i < n; i += 300) {
      const res = await ingest(walker.token, batch({ samples: seconds(start + i * 1000, Math.min(300, n - i), { l, r, lc: 5, rc: 5 }) }));
      assert.equal(res.status, 200, res.text);
    }
  };
  await up(dayA + 10 * 3_600_000, 900, 60, 50);
  await up(dayB + 10 * 3_600_000, 300, 70, 60);
});

after(async () => {
  await db.query("delete from public.walkers where id = $1", [walker.id]);
  for (const u of [owner, stranger]) await db.query("delete from auth.users where id = $1", [u.id]);
  await db.end();
});

test("a user cannot record a result for a goal on someone else's walker", async () => {
  const id = await addGoal({ start: dateString(dayA), end: dateString(dayB), target: 116, direction: "at_or_under" });
  const res = await record(id, stranger.jwt);
  assert.equal(res.ok, false, "the call must be refused");
  assert.equal(res.json.code, "42501");
  const anon = await record(id, undefined);
  assert.equal(anon.ok, false, "anonymous callers are refused");
  const row = await stored(id);
  assert.equal(row.result, null, "nothing was recorded");
  assert.equal(row.final_avg_lb, null);
  // A goal that does not exist gives the same answer, so goal IDs cannot be probed.
  const missing = await record("00000000-0000-0000-0000-000000000000", stranger.jwt);
  assert.equal(missing.json.code, "42501");
  await db.query("delete from public.goals where id = $1", [id]);
});

test("the result is worked out by the database from sums, and a goal is met in both directions", async () => {
  const range = { start: dateString(dayA), end: dateString(dayB) };
  for (const [direction, target, expected] of [
    ["at_or_under", 116, "met"], ["at_or_under", 114, "not_met"], ["at_least", 114, "met"], ["at_least", 116, "not_met"],
  ]) {
    const id = await addGoal({ ...range, target, direction });
    const res = await record(id, owner.jwt);
    assert.equal(res.status, 200, res.text);
    const row = await stored(id);
    assert.equal(row.result, expected, `${direction} ${target}`);
    assert.ok(Math.abs(row.final_avg_lb - HAND_AVG) < 1e-9, `final average ${row.final_avg_lb}, by hand ${HAND_AVG}`);
    assert.equal(row.final_walking_seconds, 1200);
    assert.ok(row.recorded_at);
    await db.query("delete from public.goals where id = $1", [id]);
  }
});

test("too little walking is recorded as not enough walking, never as met or not met", async () => {
  const few = await addGoal({ start: dateString(dayB), end: dateString(dayB), target: 200, direction: "at_or_under" });
  await record(few, owner.jwt);
  const row = await stored(few);
  assert.equal(row.result, "not_enough_walking"); // 300 s is under the 10 minutes in app_config
  assert.equal(row.final_walking_seconds, 300);
  assert.ok(Math.abs(row.final_avg_lb - 130) < 1e-9);

  const none = await addGoal({ start: dateString(utcMidnightDaysAgo(20)), end: dateString(utcMidnightDaysAgo(19)), target: 100, direction: "at_least" });
  await record(none, owner.jwt);
  const empty = await stored(none);
  assert.equal(empty.result, "not_enough_walking");
  assert.equal(empty.final_avg_lb, null, "no walking gives no average, not zero");
  assert.equal(empty.final_walking_seconds, 0);
  await db.query("delete from public.goals where id = any($1)", [[few, none]]);
});

test("a result cannot be recorded early, changed later, or written directly", async () => {
  const running = await addGoal({ start: dateString(dayA), end: dateString(utcMidnightDaysAgo(-2)), target: 116, direction: "at_or_under" });
  const early = await record(running, owner.jwt);
  assert.equal(early.ok, false, "a goal still in progress has no final result");
  assert.equal((await stored(running)).result, null);
  await db.query("delete from public.goals where id = $1", [running]);

  const id = await addGoal({ start: dateString(dayA), end: dateString(dayA), target: 111, direction: "at_or_under" });
  await record(id, owner.jwt);
  const first = await stored(id);
  assert.equal(first.result, "met"); // 110 lb against 111 or under

  // More data arrives for that day afterwards: the recorded result stays as recorded.
  await ingest(walker.token, batch({ samples: seconds(dayA + 15 * 3_600_000, 300, { l: 90, r: 90, lc: 5, rc: 5 }) }));
  await record(id, owner.jwt);
  const second = await stored(id);
  assert.equal(second.final_avg_lb, first.final_avg_lb);
  assert.equal(second.recorded_at.getTime(), first.recorded_at.getTime());

  // The columns cannot be written through the API at all: goals have no update grant.
  const patch = await rest(`goals?id=eq.${id}`, { jwt: owner.jwt, method: "PATCH", body: { result: "not_met", final_avg_lb: 1 } });
  assert.equal(patch.ok, false);
  const insert = await rest("goals", {
    jwt: owner.jwt, method: "POST",
    body: { walker_id: walker.id, start_date: "2020-01-01", end_date: "2020-01-02", target_lb: 100, direction: "at_least", result: "met" },
  });
  assert.equal(insert.ok, false, "a goal cannot be created with a result already filled in");
  assert.equal((await stored(id)).result, "met");
});
