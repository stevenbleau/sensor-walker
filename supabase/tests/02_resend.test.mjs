// Acceptance check 2: sending the same batch twice leaves totals unchanged.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { batch, connect, createWalker, ingest, iso, seconds, totals, utcMidnightDaysAgo } from "./helpers.mjs";

let db;
before(async () => { db = await connect(); });
after(async () => { await db.end(); });

const start = utcMidnightDaysAgo(1) + 9 * 3_600_000; // yesterday 09:00 UTC

function fiveMinutes(offsetSeconds = 0) {
  // 5 minutes of walking, 9 counts a second on each wheel, as in the plan's example.
  return seconds(start + offsetSeconds * 1000, 300, (i) => ({ l: 9.5 + (i % 4), r: 8.25, lc: 9, rc: 9 }));
}

test("a resent batch changes no total", async () => {
  const walker = await createWalker(db);
  const body = batch({
    samples: fiveMinutes(),
    events: [{ t: iso(start - 2000), type: "wake", data: { source: "wheel" } }],
  });

  const first = await ingest(walker.token, body);
  assert.equal(first.status, 200, first.text);
  assert.equal(first.json.accepted, 300);
  assert.deepEqual(first.json.commands, []);
  const before = await totals(db, walker.id);

  // Sanity: the first send really stored something, so "unchanged" is not trivially true.
  assert.equal(before.samples[0].n, 300);
  assert.equal(before.samples[0].lc, 2700);
  assert.equal(before.minutes.length, 5);
  assert.equal(before.walks.length, 1);
  assert.equal(before.walks[0].distance_mm, 300 * 9 * 50); // not doubled
  assert.equal(before.events.length, 1);

  const second = await ingest(walker.token, body);
  assert.equal(second.status, 200, second.text);
  assert.equal(second.json.accepted, 300); // the walker may delete them: they are stored

  const third = await ingest(walker.token, body);
  assert.equal(third.status, 200, third.text);

  assert.deepEqual(await totals(db, walker.id), before);
});

test("a batch that overlaps an earlier one adds only the new seconds", async () => {
  const split = await createWalker(db);
  const whole = await createWalker(db);

  // `whole` gets 8 minutes in one upload.
  const all = [...fiveMinutes(0), ...fiveMinutes(300).slice(0, 180)];
  assert.equal((await ingest(whole.token, batch({ samples: all }))).status, 200);

  // `split` gets minutes 0-5, then minutes 2-8 (3 minutes repeated), then the first upload again.
  assert.equal((await ingest(split.token, batch({ samples: all.slice(0, 300) }))).status, 200);
  assert.equal((await ingest(split.token, batch({ samples: all.slice(120) }))).status, 200);
  assert.equal((await ingest(split.token, batch({ samples: all.slice(0, 300) }))).status, 200);

  const a = await totals(db, split.id);
  const b = await totals(db, whole.id);
  assert.equal(a.samples[0].n, 480);
  assert.deepEqual(a, b);
});

test("the same second sent twice inside one batch is stored once", async () => {
  const walker = await createWalker(db);
  const s = fiveMinutes().slice(0, 20);
  const res = await ingest(walker.token, batch({ samples: [...s, ...s] }));
  assert.equal(res.status, 200, res.text);
  const t = await totals(db, walker.id);
  assert.equal(t.samples[0].n, 20);
  assert.equal(t.walks[0].distance_mm, 20 * 9 * 50);
});
