// Milestone 4 (Steven, 2026-12-28): a walker has one or two wheel sensors.
// Distance = (left counts + right counts) / wheel_sensors x distance per count.
// The same counts on a one-sensor walker give the right distance, and a two-sensor walker is unchanged.
// Every expected number is worked out by hand.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
  batch, connect, createUser, createWalker, grantAccess, ingest, rest, seconds, sha256Hex, totals, utcMidnightDaysAgo,
} from "./helpers.mjs";

let db;
before(async () => { db = await connect(); });
after(async () => { await db.end(); });

const HOUR = 3_600_000;
const sum = (rows, key) => rows.reduce((a, r) => a + Number(r[key]), 0);

async function send(walker, samples) {
  const res = await ingest(walker.token, batch({ samples }));
  assert.equal(res.status, 200, res.text);
  return totals(db, walker.id);
}

test("one sensor: 20 counts a second for 10 minutes at 50 mm is 600 m, not 300 m", async () => {
  const walker = await createWalker(db, { wheelSensors: 1 });
  const start = utcMidnightDaysAgo(1) + 10 * HOUR;
  // The firmware sends the wheel that has no sensor as 0.
  const t = await send(walker, seconds(start, 600, { l: 30, r: 30, lc: 20, rc: 0 }));

  // 600 s x 20 counts x 50 mm = 600,000 mm, in every place distance is stored.
  assert.equal(sum(t.minutes, "distance_mm"), 600_000);
  assert.equal(t.minutes.length, 10);
  for (const m of t.minutes) assert.equal(m.distance_mm, 60_000); // 60 s x 20 x 50
  assert.equal(t.walks.length, 1);
  assert.equal(t.walks[0].distance_mm, 600_000);
  assert.equal(t.walks[0].walking_seconds, 600);
  assert.equal(t.days.length, 1);
  assert.equal(t.days[0].distance_mm, 600_000);
  assert.equal(t.days[0].avg_speed_mm_per_s, 1000); // 600,000 mm / 600 walking seconds
  assert.equal(t.days[0].avg_weight_lb, 60); // weight is not affected
});

test("one sensor on the right wheel counts the same way", async () => {
  const walker = await createWalker(db, { wheelSensors: 1 });
  const t = await send(walker, seconds(utcMidnightDaysAgo(1) + 10 * HOUR, 120, { l: 30, r: 30, lc: 0, rc: 7 }));
  assert.equal(t.walks[0].distance_mm, 120 * 7 * 50); // 42,000 mm
  assert.equal(sum(t.minutes, "distance_mm"), 42_000);
});

test("two sensors are unchanged: the average of the two wheels", async () => {
  const start = utcMidnightDaysAgo(1) + 10 * HOUR;

  // Not naming the column gives 2, as for every walker made before this milestone.
  const { rows } = await db.query(
    `insert into public.walkers (label, token_hash) values ('default sensors', $1) returning id, wheel_sensors`,
    [sha256Hex(`default-${Date.now()}-${Math.random()}`)]);
  assert.equal(rows[0].wheel_sensors, 2);
  await db.query("delete from public.walkers where id = $1", [rows[0].id]);

  // Both wheels counting 20: (20 + 20) / 2 = 20 counts a second -> 600 s x 20 x 50 = 600,000 mm.
  const both = await createWalker(db);
  const a = await send(both, seconds(start, 600, { l: 30, r: 30, lc: 20, rc: 20 }));
  assert.equal(sum(a.minutes, "distance_mm"), 600_000);
  assert.equal(a.walks[0].distance_mm, 600_000);
  assert.equal(a.days[0].distance_mm, 600_000);

  // Uneven wheels: (12 + 8) / 2 = 10 counts a second -> 120 s x 10 x 50 = 60,000 mm.
  const uneven = await createWalker(db, { wheelSensors: 2 });
  const b = await send(uneven, seconds(start, 120, { l: 10, r: 10, lc: 12, rc: 8 }));
  assert.equal(b.walks[0].distance_mm, 60_000);
  assert.equal(sum(b.minutes, "distance_mm"), 60_000);

  // The same one-wheel counts on a TWO-sensor walker are still halved, as the plan defines it.
  const half = await createWalker(db, { wheelSensors: 2 });
  const c = await send(half, seconds(start, 600, { l: 30, r: 30, lc: 20, rc: 0 }));
  assert.equal(c.walks[0].distance_mm, 300_000);
  assert.equal(sum(c.minutes, "distance_mm"), 300_000);
});

test("a resend on a one-sensor walker does not double the distance", async () => {
  const walker = await createWalker(db, { wheelSensors: 1 });
  const samples = seconds(utcMidnightDaysAgo(1) + 14 * HOUR, 300, { l: 20, r: 25, lc: 18, rc: 0 });
  const first = await send(walker, samples);
  const again = await send(walker, samples);
  assert.deepEqual(again, first);
  assert.equal(again.walks[0].distance_mm, 300 * 18 * 50); // 270,000 mm
});

test("changing the setting and rebuilding recomputes minutes and walks", async () => {
  const walker = await createWalker(db, { wheelSensors: 2 });
  const start = utcMidnightDaysAgo(1) + 16 * HOUR;
  const before_ = await send(walker, seconds(start, 600, { l: 30, r: 30, lc: 20, rc: 0 }));
  assert.equal(before_.walks[0].distance_mm, 300_000);

  await db.query("update public.walkers set wheel_sensors = 1 where id = $1", [walker.id]);
  await db.query("select public.rebuild_summaries($1, $2, $3)", [walker.id, new Date(start), new Date(start + 600_000)]);
  const after_ = await totals(db, walker.id);
  assert.equal(after_.walks[0].distance_mm, 600_000);
  assert.equal(sum(after_.minutes, "distance_mm"), 600_000);
  assert.equal(after_.days[0].distance_mm, 600_000);
  // Nothing but distance (and so speed) moved.
  assert.equal(after_.days[0].walking_seconds, before_.days[0].walking_seconds);
  assert.equal(after_.days[0].avg_weight_lb, before_.days[0].avg_weight_lb);
});

test("only 1 or 2 is allowed", async () => {
  for (const bad of [0, 3, -1]) {
    await assert.rejects(
      db.query("insert into public.walkers (label, token_hash, wheel_sensors) values ('bad', $1, $2)",
        [sha256Hex(`bad-${bad}-${Date.now()}`), bad]),
      /walkers_wheel_sensors_check/);
  }
});

test("a logged-in user can read the setting for their own walker and cannot change it", async () => {
  const walker = await createWalker(db, { wheelSensors: 1 });
  const user = await createUser();
  await grantAccess(db, user.id, walker.id);
  const seen = await rest(`walkers?id=eq.${walker.id}&select=id,wheel_sensors`, { jwt: user.jwt });
  assert.deepEqual(seen.json, [{ id: walker.id, wheel_sensors: 1 }]);
  const patch = await rest(`walkers?id=eq.${walker.id}`, { jwt: user.jwt, method: "PATCH", body: { wheel_sensors: 2 } });
  assert.ok(!patch.ok, `a user changed wheel_sensors (${patch.status})`);
  const anon = await rest(`walkers?id=eq.${walker.id}&select=wheel_sensors`);
  assert.ok(!anon.ok || anon.json.length === 0, "an anonymous caller read the setting");
});
