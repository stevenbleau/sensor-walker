// Acceptance check 2 (plan section 10, milestone 2):
// "A generator creates one year of history with a known weight trend, plus quiet days and missing days."
// The database's daily summaries equal the generator's manifest for every day (sums and walking
// seconds, so averages follow), the trend is the one written down, quiet days report not enough
// data, and missing days have no rows (a gap, not zeros).
//
// The year is made by the real command (`npm run sim:year` runs the same script).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { definitions, device as deviceCfg, history } from "../config.mjs";
import { manifestFile } from "../lib/load-history.mjs";
import { connect } from "../lib/stack.mjs";
import { addDays, localMidnightUtc } from "../lib/time.mjs";
import { close, runCommand } from "./helpers.mjs";

let db, manifest, walkerId, dbDays;
before(async () => {
  db = await connect();
  const r = runCommand("simulator/generate-year.mjs");
  assert.equal(r.status, 0, r.output);
  manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
  walkerId = manifest.walker.id;
  const { rows } = await db.query(
    `select day::text, active_seconds, walking_seconds, weight_sum_left_lb, weight_sum_right_lb, peak_weight_lb,
            distance_mm, avg_weight_lb, avg_speed_mm_per_s, enough_data
     from public.daily_summaries where walker_id = $1 order by day`, [walkerId]);
  dbDays = new Map(rows.map((r) => [r.day, r]));
});
after(async () => { await db.end(); });

test("the simulator's definitions are the database's (plan section 5 values in app_config)", async () => {
  const { rows: [c] } = await db.query("select * from public.app_config");
  assert.deepEqual(definitions, {
    movingWindowSeconds: c.moving_window_seconds,
    inUseMinLb: c.in_use_min_lb,
    inUseWindowSeconds: c.in_use_window_seconds,
    walkGapSeconds: c.walk_gap_seconds,
    minWalkSeconds: c.min_walk_seconds,
    enoughDataMinutes: c.enough_data_minutes,
  });
  assert.equal(manifest.retention.sample_retention_days, c.sample_retention_days);
});

test("it is one year for one walker, from the seed, with the trend written in the manifest", () => {
  assert.equal(manifest.simulated, true);
  assert.equal(manifest.seed, history.seed);
  assert.equal(manifest.days.length, 365);
  assert.equal(manifest.days_total, 365);
  assert.equal(manifest.days[0].date, manifest.start_date);
  assert.equal(manifest.days[364].date, manifest.end_date);
  assert.equal(manifest.trend.start_lb, history.trend.startLb);
  assert.equal(manifest.trend.end_lb, history.trend.endLb);
  close(manifest.trend.slope_lb_per_day, (history.trend.endLb - history.trend.startLb) / 364, "slope");
  assert.ok(manifest.trend.start_lb !== manifest.trend.end_lb, "a flat line would not be a trend");
});

test("every day: the database's daily summary equals the manifest (sums and walking seconds)", () => {
  let compared = 0;
  for (const want of manifest.days) {
    const row = dbDays.get(want.date);
    if (want.samples === 0) {
      assert.equal(row, undefined, `${want.date}: the generator made nothing, the database has a row`);
      continue;
    }
    assert.ok(row, `${want.date}: no daily summary in the database`);
    assert.equal(row.walking_seconds, want.walking_seconds, `${want.date} walking seconds`);
    assert.equal(row.active_seconds, want.active_seconds, `${want.date} active seconds`);
    assert.equal(row.distance_mm, want.distance_mm, `${want.date} distance`);
    close(row.weight_sum_left_lb, want.weight_sum_left_lb, `${want.date} left sum`);
    close(row.weight_sum_right_lb, want.weight_sum_right_lb, `${want.date} right sum`);
    close(row.peak_weight_lb, want.peak_weight_lb, `${want.date} peak`, 1e-4);
    // Averages follow from sums and seconds: sum first, then divide.
    close(row.avg_weight_lb, (want.weight_sum_left_lb + want.weight_sum_right_lb) / want.walking_seconds, `${want.date} average weight`);
    close(row.avg_speed_mm_per_s, want.distance_mm / want.walking_seconds, `${want.date} average speed`);
    assert.equal(row.enough_data, want.enough_data, `${want.date} enough data`);
    compared += 1;
  }
  assert.ok(compared >= 300, `only ${compared} days had data`);
  assert.equal(dbDays.size, compared, "the database has days the manifest does not");
  // Both ways of getting a day in were used and both are covered above.
  assert.ok(manifest.days.filter((d) => d.loaded_via === "direct").length >= 200);
  assert.ok(manifest.days.filter((d) => d.loaded_via === "ingest").length >= 60);
});

test("the year's total equals the manifest's, and it is not an average of daily averages", () => {
  const rows = [...dbDays.values()];
  const seconds = rows.reduce((a, r) => a + r.walking_seconds, 0);
  const pounds = rows.reduce((a, r) => a + r.weight_sum_left_lb + r.weight_sum_right_lb, 0);
  assert.equal(seconds, manifest.totals.walking_seconds);
  close(pounds, manifest.totals.weight_sum_left_lb + manifest.totals.weight_sum_right_lb, "year weight sum");
  const meanOfDailyAverages = rows.reduce((a, r) => a + r.avg_weight_lb, 0) / rows.length;
  assert.ok(Math.abs(pounds / seconds - meanOfDailyAverages) > 0.01,
    "days of very different lengths should make the two differ");
});

test("the trend in the database is the one written down", () => {
  const { start_lb, slope_lb_per_day } = manifest.trend;
  const line = (index) => start_lb + slope_lb_per_day * index;
  const points = manifest.days.filter((d) => d.enough_data).map((d) => ({ x: d.index, row: dbDays.get(d.date) }));

  // A straight-line fit through the database's daily averages gives the written slope and start.
  const n = points.length;
  const mx = points.reduce((a, p) => a + p.x, 0) / n;
  const my = points.reduce((a, p) => a + p.row.avg_weight_lb, 0) / n;
  const slope = points.reduce((a, p) => a + (p.x - mx) * (p.row.avg_weight_lb - my), 0) / points.reduce((a, p) => a + (p.x - mx) ** 2, 0);
  const start = my - slope * mx;
  assert.ok(Math.abs(slope - slope_lb_per_day) < 0.15 * Math.abs(slope_lb_per_day), `fitted slope ${slope}, written ${slope_lb_per_day}`);
  assert.ok(Math.abs(start - start_lb) < 1, `fitted start ${start} lb, written ${start_lb} lb`);

  // Each quarter's average (sums over walking seconds) sits on the line, and each is lower than the one before.
  const quarters = [0, 1, 2, 3].map((q) => {
    const part = points.filter((p) => Math.min(Math.floor(p.x / 91.25), 3) === q);
    const seconds = part.reduce((a, p) => a + p.row.walking_seconds, 0);
    const pounds = part.reduce((a, p) => a + p.row.weight_sum_left_lb + p.row.weight_sum_right_lb, 0);
    const centre = part.reduce((a, p) => a + p.x * p.row.walking_seconds, 0) / seconds;
    return { average: pounds / seconds, expected: line(centre) };
  });
  for (const [i, q] of quarters.entries()) {
    assert.ok(Math.abs(q.average - q.expected) < 1, `quarter ${i + 1}: ${q.average.toFixed(2)} lb, line says ${q.expected.toFixed(2)} lb`);
    if (i > 0) assert.ok(q.average < quarters[i - 1].average - 2, `quarter ${i + 1} is not clearly lower than quarter ${i}`);
  }
  // Day-to-day noise is there: days do not sit exactly on the line.
  const off = points.map((p) => p.row.avg_weight_lb - line(p.x));
  const sd = Math.sqrt(off.reduce((a, d) => a + d * d, 0) / n);
  assert.ok(sd > 1 && sd < 4, `day-to-day scatter ${sd.toFixed(2)} lb`);
});

test("quiet days report not enough data, with their pounds still there", () => {
  assert.ok(manifest.quiet_days.length >= 10, `${manifest.quiet_days.length} quiet days`);
  for (const date of manifest.quiet_days) {
    const row = dbDays.get(date);
    assert.ok(row, `${date}: a quiet day still has a row`);
    assert.equal(row.enough_data, false, `${date}`);
    assert.ok(row.walking_seconds > 0 && row.walking_seconds < definitions.enoughDataMinutes * 60, `${date}: ${row.walking_seconds} s`);
    assert.ok(row.avg_weight_lb > 50, `${date}: the average is still reported`);
  }
  const full = manifest.days.filter((d) => d.kind === "normal" && d.date !== manifest.end_date);
  assert.ok(full.every((d) => dbDays.get(d.date).enough_data === true));
});

test("missing days are a gap, not zeros: no row in any table", async () => {
  const missing = manifest.missing_days;
  assert.ok(missing.length >= history.missingBlockDays + 3, `${missing.length} missing days`);
  for (const date of missing) assert.equal(dbDays.get(date), undefined, `${date} has a daily summary`);
  const tz = manifest.walker.time_zone;
  for (const [table, column] of [["samples", "t"], ["minute_summaries", "minute_start"], ["walks", "started_at"], ["events", "t"]]) {
    const { rows: [r] } = await db.query(
      `select count(*)::int as n from public.${table}
       where walker_id = $1 and (${column} at time zone $2)::date = any($3::date[])`, [walkerId, tz, missing]);
    assert.equal(r.n, 0, `${table} has rows on missing days`);
  }
  // One whole calendar week (Monday to Sunday) is empty, for milestone 3's "empty periods".
  const set = new Set(missing);
  const emptyWeek = missing.some((d) => new Date(`${d}T00:00:00Z`).getUTCDay() === 1
    && [0, 1, 2, 3, 4, 5, 6].every((k) => set.has(new Date(Date.parse(`${d}T00:00:00Z`) + k * 86_400_000).toISOString().slice(0, 10))));
  assert.ok(emptyWeek, "no whole Monday-to-Sunday week is missing");
});

test("walks in the database equal the manifest's, for the whole year", async () => {
  const { rows } = await db.query(
    `select to_char(started_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as started_at,
            to_char(ended_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as ended_at,
            walking_seconds, weight_sum_lb, distance_mm
     from public.walks where walker_id = $1 order by walks.started_at`, [walkerId]);
  const want = manifest.days.flatMap((d) => d.walks);
  assert.equal(rows.length, want.length);
  assert.equal(rows.length, manifest.totals.walks);
  rows.forEach((row, i) => {
    assert.equal(row.started_at, want[i].started_at);
    assert.equal(row.ended_at, want[i].ended_at);
    assert.equal(row.walking_seconds, want[i].walking_seconds, `walk at ${row.started_at}`);
    assert.equal(row.distance_mm, want[i].distance_mm);
    close(row.weight_sum_lb, want[i].weight_sum_lb, `walk at ${row.started_at} weight sum`);
  });
  const lengths = rows.map((r) => r.walking_seconds);
  assert.ok(Math.min(...lengths) < 60 && Math.max(...lengths) > 1200, "walks of very different lengths");
});

test("what is left is what a year of use leaves: summaries for the year, per-second samples only for the recent window", async () => {
  const days = manifest.retention.sample_retention_days;
  const { rows: [raw] } = await db.query(
    `select count(*)::int as n, min(t) as oldest,
            count(*) filter (where t < now() - make_interval(days => $2))::int as too_old
     from public.samples where walker_id = $1`, [walkerId, days]);
  assert.equal(raw.too_old, 0, "samples older than the retention period remain");
  assert.equal(raw.n, manifest.retention.samples - manifest.retention.purged_samples);
  assert.ok(manifest.retention.purged_samples > 300_000, "most of the year's samples were purged");
  assert.ok(raw.n > 50_000, "the recent window keeps its per-second samples");

  // Days sent through ingest keep every sample; days well past retention keep none, yet keep their summaries.
  const { rows: perDay } = await db.query(
    `select (t at time zone $2)::date::text as day, count(*)::int as n from public.samples where walker_id = $1 group by 1`,
    [walkerId, manifest.walker.time_zone]);
  const kept = new Map(perDay.map((r) => [r.day, r.n]));
  for (const d of manifest.days.filter((x) => x.loaded_via === "ingest")) {
    assert.equal(kept.get(d.date) ?? 0, d.samples, `${d.date}: per-second samples`);
  }
  const old = manifest.days.filter((d) => d.index < 365 - days - 2 && d.samples > 0);
  assert.ok(old.length > 200);
  for (const d of old) {
    assert.equal(kept.get(d.date), undefined, `${d.date}: old per-second samples remain`);
    assert.ok(dbDays.get(d.date).walking_seconds > 0);
  }

  const { rows: [events] } = await db.query("select count(*)::int as n from public.events where walker_id = $1", [walkerId]);
  assert.equal(events.n, manifest.days.reduce((a, d) => a + d.events, 0));
  const { rows: [w] } = await db.query(
    "select is_simulated, label, firmware_version, last_seen_at, time_zone from public.walkers where id = $1", [walkerId]);
  assert.equal(w.is_simulated, true);
  assert.equal(w.firmware_version, deviceCfg.firmware);
  assert.ok(Date.now() - w.last_seen_at.getTime() < 300_000, "the walker looks recently seen");
});

test("the year covers daylight saving changes in the walker's zone", () => {
  // Milestone 3 must display these days: one local day of 23 hours and one of 25, both with data
  // (their totals were compared with the database in the every-day test above).
  const tz = manifest.walker.time_zone;
  const hours = (d) => (localMidnightUtc(addDays(d.date, 1), tz) - localMidnightUtc(d.date, tz)) / 3_600_000;
  for (const length of [23, 25]) {
    const day = manifest.days.find((d) => hours(d) === length);
    assert.ok(day, `no ${length}-hour day in the year`);
    assert.ok(day.samples > 0 && dbDays.has(day.date), `the ${length}-hour day ${day.date} has no data`);
  }
});
