// Acceptance check 5: a late batch updates the correct past day.
// Days are the walker's local days, including across daylight saving changes.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { batch, connect, createWalker, dateString, day, ingest, seconds, totals, utcMidnightDaysAgo } from "./helpers.mjs";

let db;
before(async () => { db = await connect(); });
after(async () => {
  await db.query("update public.app_config set sample_retention_days = 90");
  await db.end();
});

const HOUR = 3_600_000;
const walk = { l: 30, r: 20, lc: 10, rc: 10 }; // 50 lb, 500 mm a second at 50 mm per count

async function send(walker, startMs, n) {
  const res = await ingest(walker.token, batch({ samples: seconds(startMs, n, walk) }));
  assert.equal(res.status, 200, res.text);
}

test("a late batch lands on the walker's local day, not the UTC day", async () => {
  // Phoenix is UTC-7 all year, so the hand conversion is exact: local 23:50 = 06:50 UTC the next day.
  const walker = await createWalker(db, { timeZone: "America/Phoenix" });
  const localDay = (daysAgo) => dateString(utcMidnightDaysAgo(daysAgo));
  const localTime = (daysAgo, h, m, s = 0) => utcMidnightDaysAgo(daysAgo) + (h + 7) * HOUR + m * 60_000 + s * 1000;

  // The newest data arrives first: 2 minutes at 10:00 local, two days ago.
  await send(walker, localTime(2, 10, 0), 120);
  assert.equal((await day(db, walker.id, localDay(2))).walking_seconds, 120);
  assert.equal(await day(db, walker.id, localDay(4)), null);

  // Then a batch held back while offline: 60 s at 23:50 local, four days ago (06:50 UTC three days ago).
  await send(walker, localTime(4, 23, 50), 60);
  const late = await day(db, walker.id, localDay(4));
  assert.equal(late.walking_seconds, 60);
  assert.equal(late.avg_weight_lb, 50);
  assert.equal(late.distance_mm, 60 * 10 * 50);
  assert.equal(await day(db, walker.id, localDay(3)), null, "the late batch must not land on its UTC date");
  assert.equal((await day(db, walker.id, localDay(2))).walking_seconds, 120, "the newer day is unchanged");

  // More of the same late walk arrives afterwards: the minute, the day and the walk all grow.
  await send(walker, localTime(4, 23, 51), 30);
  assert.equal((await day(db, walker.id, localDay(4))).walking_seconds, 90);
  let t = await totals(db, walker.id);
  assert.equal(t.walks.length, 2);
  assert.equal(t.walks[0].walking_seconds, 90);
  assert.equal(t.walks[0].started_at.getTime(), localTime(4, 23, 50));
  assert.equal(t.walks[0].ended_at.getTime(), localTime(4, 23, 51, 29));

  // A late batch across local midnight splits between the two days: 30 s before, 45 s after.
  await send(walker, localTime(5, 23, 59, 30), 75);
  assert.equal((await day(db, walker.id, localDay(5))).walking_seconds, 30);
  assert.equal((await day(db, walker.id, localDay(4))).walking_seconds, 45 + 90);
  t = await totals(db, walker.id);
  assert.deepEqual(t.days.map((d) => [d.day, d.walking_seconds]), [
    [localDay(5), 30], [localDay(4), 135], [localDay(2), 120],
  ]);
  assert.equal(t.walks.length, 3);
  assert.equal(t.walks[0].walking_seconds, 75); // one walk, though it spans two days
});

test("a late batch that fills a gap joins two walks into one", async () => {
  const walker = await createWalker(db);
  const start = utcMidnightDaysAgo(3) + 15 * HOUR;
  await send(walker, start, 60);            // 15:00:00 - 15:00:59
  await send(walker, start + 180_000, 60);  // 15:03:00 - 15:03:59, a 2 minute gap
  let t = await totals(db, walker.id);
  assert.deepEqual(t.walks.map((w) => w.walking_seconds), [60, 60]);

  await send(walker, start + 60_000, 120);  // the missing 2 minutes arrive late
  t = await totals(db, walker.id);
  assert.deepEqual(t.walks.map((w) => w.walking_seconds), [240]);
  assert.equal(t.walks[0].distance_mm, 240 * 10 * 50);
  assert.equal(t.days[0].walking_seconds, 240);
  assert.equal(t.minutes.length, 4);
});

test("days follow daylight saving changes", async () => {
  // These fixed dates are older than the 90-day retention, so lift it for this test.
  await db.query("update public.app_config set sample_retention_days = 100000");
  const walker = await createWalker(db, { timeZone: "America/New_York" });
  const at = (isoTime) => Date.parse(isoTime);

  // Autumn: clocks went back at 06:00 UTC on 2026-11-01, so that local day lasted 25 hours,
  // from 04:00 UTC on 1 Nov (00:00 EDT) to 05:00 UTC on 2 Nov (00:00 EST).
  await send(walker, at("2026-11-01T03:30:00Z"), 20); // 23:30 EDT on 31 Oct
  await send(walker, at("2026-11-01T05:30:00Z"), 30); // 01:30 EDT on 1 Nov
  await send(walker, at("2026-11-01T06:30:00Z"), 40); // 01:30 EST on 1 Nov (the repeated hour)
  await send(walker, at("2026-11-02T04:30:00Z"), 50); // 23:30 EST on 1 Nov (a fixed UTC-4 would say 2 Nov)
  await send(walker, at("2026-11-02T05:30:00Z"), 60); // 00:30 EST on 2 Nov

  // Spring: clocks went forward at 07:00 UTC on 2026-03-08, so that local day lasted 23 hours,
  // from 05:00 UTC on 8 Mar (00:00 EST) to 04:00 UTC on 9 Mar (00:00 EDT).
  await send(walker, at("2026-03-08T04:30:00Z"), 15); // 23:30 EST on 7 Mar
  await send(walker, at("2026-03-08T05:30:00Z"), 25); // 00:30 EST on 8 Mar
  await send(walker, at("2026-03-09T03:30:00Z"), 35); // 23:30 EDT on 8 Mar
  await send(walker, at("2026-03-09T04:30:00Z"), 45); // 00:30 EDT on 9 Mar (a fixed UTC-5 would say 8 Mar)

  const t = await totals(db, walker.id);
  assert.deepEqual(t.days.map((d) => [d.day, d.walking_seconds]), [
    ["2026-03-07", 15],
    ["2026-03-08", 25 + 35],
    ["2026-03-09", 45],
    ["2026-10-31", 20],
    ["2026-11-01", 30 + 40 + 50],
    ["2026-11-02", 60],
  ]);
});
