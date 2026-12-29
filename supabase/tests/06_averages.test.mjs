// Acceptance check 6: averages match hand-calculated answers, including walks of very different lengths.
// Every expected number below is worked out by hand from the plan's section 5 definitions.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { batch, connect, createWalker, dateString, day, ingest, iso, seconds, totals, utcMidnightDaysAgo } from "./helpers.mjs";

let db;
before(async () => { db = await connect(); });
after(async () => { await db.end(); });

const HOUR = 3_600_000;
const close = (actual, expected, label) =>
  assert.ok(Math.abs(actual - expected) < 1e-6, `${label}: got ${actual}, expected ${expected}`);

test("a long walk and a short walk: the day's average is weighted by walking seconds", async () => {
  const walker = await createWalker(db, { distancePerCountMm: 50 });
  const d0 = utcMidnightDaysAgo(1);

  // Long walk: 40 minutes at 60 + 40 = 100 lb, 20 counts a second on each wheel.
  const long = seconds(d0 + 10 * HOUR, 2400, { l: 60, r: 40, lc: 20, rc: 20 });
  // Short walk: 2 minutes at 10 + 10 = 20 lb, wheels counting 12 and 8 (average 10).
  const short = seconds(d0 + 12 * HOUR, 120, { l: 10, r: 10, lc: 12, rc: 8 });
  const res = await ingest(walker.token, batch({ samples: [...long, ...short] }));
  assert.equal(res.status, 200, res.text);

  const t = await totals(db, walker.id);

  // Walks.
  assert.equal(t.walks.length, 2);
  const [a, b] = t.walks;
  assert.equal(a.started_at.getTime(), d0 + 10 * HOUR);
  assert.equal(a.ended_at.getTime(), d0 + 10 * HOUR + 2399_000);
  assert.equal(a.walking_seconds, 2400);
  assert.equal(a.weight_sum_lb, 240_000);            // 2400 s x 100 lb
  assert.equal(a.weight_sum_lb / a.walking_seconds, 100);
  assert.equal(a.peak_weight_lb, 100);
  assert.equal(a.distance_mm, 2_400_000);            // 2400 s x 20 counts x 50 mm
  assert.equal(b.walking_seconds, 120);
  assert.equal(b.weight_sum_lb, 2400);               // 120 s x 20 lb
  assert.equal(b.weight_sum_lb / b.walking_seconds, 20);
  assert.equal(b.distance_mm, 60_000);               // 120 s x (12 + 8) / 2 counts x 50 mm

  // Day. Walking seconds 2400 + 120 = 2520. Weight sum 240,000 + 2,400 = 242,400 lb-seconds.
  // Correct average = 242,400 / 2520 = 96.190476... lb.
  // Averaging the two walk averages would give (100 + 20) / 2 = 60 lb, which is wrong.
  const d = await day(db, walker.id, dateString(d0));
  assert.equal(d.walking_seconds, 2520);
  assert.equal(d.active_seconds, 2520);
  assert.equal(d.weight_sum_left_lb, 2400 * 60 + 120 * 10);   // 145,200
  assert.equal(d.weight_sum_right_lb, 2400 * 40 + 120 * 10);  // 97,200
  close(d.avg_weight_lb, 242_400 / 2520, "day average weight");
  close(d.avg_weight_lb, 96.19047619047619, "day average weight");
  assert.notEqual(Math.round(d.avg_weight_lb), 60);
  assert.equal(d.peak_weight_lb, 100);
  assert.equal(d.distance_mm, 2_460_000);
  close(d.avg_speed_mm_per_s, 2_460_000 / 2520, "day average speed"); // 976.19 mm/s
  assert.equal(d.enough_data, true);                 // 42 minutes of walking

  // Minutes hold sums: 40 full minutes of the long walk, 2 of the short one.
  assert.equal(t.minutes.length, 42);
  const m = t.minutes[0];
  assert.deepEqual(
    [m.active_seconds, m.walking_seconds, m.weight_sum_left_lb, m.weight_sum_right_lb, m.peak_weight_lb, m.distance_mm],
    [60, 60, 3600, 2400, 100, 60_000],
  );
});

test("only walking seconds count toward the average; negative leg readings count as zero", async () => {
  const walker = await createWalker(db, { distancePerCountMm: 40 });
  const d0 = utcMidnightDaysAgo(2);
  const samples = [
    // 09:00:00, 30 s walking: left 50, right 30.5 = 80.5 lb, 5 counts a second.
    ...seconds(d0 + 9 * HOUR, 30, { l: 50, r: 30.5, lc: 5, rc: 5 }),
    // 09:00:30, one walking second with a peak: 90 + 45 = 135 lb.
    ...seconds(d0 + 9 * HOUR + 30_000, 1, { l: 90, r: 45, lc: 5, rc: 5 }),
    // 09:00:31, 3 s with the wheels stopped at 8 + 8 = 16 lb. The first of them is still "moving"
    // (a wheel counted within the last 2 seconds); the other two are standing, not walking.
    ...seconds(d0 + 9 * HOUR + 31_000, 3, { l: 8, r: 8, lc: 0, rc: 0 }),
    // 11:00:00, 60 s standing still and leaning hard: 150 + 150 = 300 lb. In use, not walking.
    ...seconds(d0 + 11 * HOUR, 60, { l: 150, r: 150, lc: 0, rc: 0 }),
    // 11:01:00, 20 s with almost no load and no wheel movement for over 10 s: not in use.
    ...seconds(d0 + 11 * HOUR + 60_000, 20, { l: 1, r: 1.5, lc: 0, rc: 0 }),
    // 13:00:00, 20 s walking with the left leg lifted: left -2.5 (counts as 0), right 40.
    ...seconds(d0 + 13 * HOUR, 20, { l: -2.5, r: 40, lc: 3, rc: 5 }),
    // 15:00:00, a 5 s shuffle at 10 + 10: walking seconds, but too short to be a walk.
    ...seconds(d0 + 15 * HOUR, 5, { l: 10, r: 10, lc: 1, rc: 1 }),
  ];
  const res = await ingest(walker.token, batch({ samples }));
  assert.equal(res.status, 200, res.text);

  // The raw signed reading is stored as sent.
  const raw = await db.query("select min(l) as l from public.samples where walker_id = $1", [walker.id]);
  assert.equal(raw.rows[0].l, -2.5);

  // Walking seconds: 30 + 1 + 1 (tail) + 20 + 5 = 57.
  // Left sum:  30 x 50 + 90 + 8 + 20 x 0 + 5 x 10 = 1648.
  // Right sum: 30 x 30.5 + 45 + 8 + 20 x 40 + 5 x 10 = 1818.
  // Average weight = (1648 + 1818) / 57 = 3466 / 57 = 60.807017... lb.
  // Counts: 31 x (5 + 5) / 2 + 20 x (3 + 5) / 2 + 5 x (1 + 1) / 2 = 155 + 80 + 5 = 240 -> 240 x 40 mm = 9600 mm.
  // Active seconds: 57 walking + 2 standing after the walk + 60 leaning
  //                 + the 20 light seconds are NOT in use (under 4 lb, no wheel for over 10 s) = 119.
  const d = await day(db, walker.id, dateString(d0));
  assert.equal(d.walking_seconds, 57);
  assert.equal(d.weight_sum_left_lb, 1648);
  assert.equal(d.weight_sum_right_lb, 1818);
  close(d.avg_weight_lb, 3466 / 57, "average weight");
  close(d.avg_weight_lb, 60.80701754385965, "average weight");
  assert.equal(d.peak_weight_lb, 135, "peak is the heaviest walking second, not the 300 lb lean");
  assert.equal(d.distance_mm, 9600);
  close(d.avg_speed_mm_per_s, 9600 / 57, "average speed");
  assert.equal(d.active_seconds, 119);
  assert.equal(d.enough_data, false);                // under a minute of walking

  // Walks: 09:00:00-09:00:31 (32 walking seconds) and 13:00:00-13:00:19 (20). The 5 s shuffle is not a walk.
  const t = await totals(db, walker.id);
  assert.equal(t.walks.length, 2);
  const [a, b] = t.walks;
  assert.equal(a.walking_seconds, 32);
  assert.equal(a.ended_at.getTime(), d0 + 9 * HOUR + 31_000);
  assert.equal(a.weight_sum_lb, 30 * 80.5 + 135 + 16);       // 2566
  assert.equal(a.peak_weight_lb, 135);
  assert.equal(a.distance_mm, 31 * 5 * 40);                  // 6200
  assert.equal(b.walking_seconds, 20);
  assert.equal(b.weight_sum_lb, 800);                        // 20 x (0 + 40)
  assert.equal(b.peak_weight_lb, 40);
  assert.equal(b.distance_mm, 20 * 4 * 40);                  // 3200
});

test("walk boundaries: gaps under 60 s join, 60 s or more split, under 10 s is not a walk", async () => {
  const walker = await createWalker(db);
  const d0 = utcMidnightDaysAgo(3);
  const step = { l: 20, r: 20, lc: 4, rc: 4 };
  const at = (h, m, s) => d0 + h * HOUR + m * 60_000 + s * 1000;
  const samples = [
    // 59 s without walking between 08:00:14 and 08:01:14: one walk.
    ...seconds(at(8, 0, 0), 15, step), ...seconds(at(8, 1, 14), 15, step),
    // 60 s without walking between 09:00:14 and 09:01:15: two walks.
    ...seconds(at(9, 0, 0), 15, step), ...seconds(at(9, 1, 15), 15, step),
    // 9 walking seconds: not a walk. 10: a walk.
    ...seconds(at(10, 0, 0), 9, step),
    ...seconds(at(11, 0, 0), 10, step),
  ];
  assert.equal((await ingest(walker.token, batch({ samples }))).status, 200);
  const t = await totals(db, walker.id);
  assert.deepEqual(
    t.walks.map((w) => [iso(w.started_at.getTime()), iso(w.ended_at.getTime()), w.walking_seconds]),
    [
      [iso(at(8, 0, 0)), iso(at(8, 1, 28)), 30],
      [iso(at(9, 0, 0)), iso(at(9, 0, 14)), 15],
      [iso(at(9, 1, 15)), iso(at(9, 1, 29)), 15],
      [iso(at(11, 0, 0)), iso(at(11, 0, 9)), 10],
    ],
  );
  // The day still counts all 79 walking seconds, walk or not: 30 + 15 + 15 + 9 + 10.
  assert.equal(t.days[0].walking_seconds, 79);
  assert.equal(t.days[0].avg_weight_lb, 40);
});

test("enough data: 10 minutes of walking in the day, not 9 minutes 59 seconds", async () => {
  const walker = await createWalker(db);
  const step = { l: 20, r: 20, lc: 4, rc: 4 };
  const dA = utcMidnightDaysAgo(5);
  const dB = utcMidnightDaysAgo(6);
  const samples = [...seconds(dA + 10 * HOUR, 599, step), ...seconds(dB + 10 * HOUR, 600, step)];
  assert.equal((await ingest(walker.token, batch({ samples }))).status, 200);
  assert.equal((await day(db, walker.id, dateString(dA))).enough_data, false);
  assert.equal((await day(db, walker.id, dateString(dB))).enough_data, true);
});

test("the [assumed] values are read from app_config, not fixed in code", async () => {
  const walker = await createWalker(db);
  const d0 = utcMidnightDaysAgo(4);
  const step = { l: 20, r: 20, lc: 4, rc: 4 };
  // Two 15 s bursts with 30 s between them, then 3 still seconds.
  const samples = [
    ...seconds(d0 + 8 * HOUR, 15, step),
    ...seconds(d0 + 8 * HOUR + 45_000, 15, step),
    ...seconds(d0 + 8 * HOUR + 60_000, 3, { l: 20, r: 20, lc: 0, rc: 0 }),
  ];
  assert.equal((await ingest(walker.token, batch({ samples }))).status, 200);
  let t = await totals(db, walker.id);
  assert.deepEqual(t.walks.map((w) => w.walking_seconds), [31]); // defaults: one walk, 1 tail second

  try {
    await db.query(
      `update public.app_config
       set walk_gap_seconds = 20, min_walk_seconds = 16, moving_window_seconds = 3, enough_data_minutes = 0`);
    await db.query("select public.rebuild_summaries($1, $2, $3)", [walker.id, iso(d0), iso(d0 + 24 * HOUR)]);
    t = await totals(db, walker.id);
    // A 20 s gap limit splits the bursts; a 3 s window gives the second burst 2 tail seconds (17),
    // and a 16 s minimum drops the first burst (15).
    assert.deepEqual(t.walks.map((w) => w.walking_seconds), [17]);
    assert.equal(t.days[0].walking_seconds, 32);
    assert.equal(t.days[0].enough_data, true);
  } finally {
    await db.query(
      `update public.app_config
       set walk_gap_seconds = 60, min_walk_seconds = 10, moving_window_seconds = 2, enough_data_minutes = 10`);
    await db.query("select public.rebuild_summaries($1, $2, $3)", [walker.id, iso(d0), iso(d0 + 24 * HOUR)]);
  }
  t = await totals(db, walker.id);
  assert.deepEqual(t.walks.map((w) => w.walking_seconds), [31]);
});
