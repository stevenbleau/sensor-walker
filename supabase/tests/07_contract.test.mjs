// Not an acceptance check on its own: the rest of the ingest contract and table rules from plan
// sections 6 to 8 that milestone 1 builds (validation, commands, events, retention, goals, baselines).

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
  batch, connect, createUser, createWalker, grantAccess, ingest, iso, rest, seconds, stack, totals, utcMidnightDaysAgo,
} from "./helpers.mjs";

let db;
before(async () => { db = await connect(); });
after(async () => { await db.end(); });

const HOUR = 3_600_000;
const start = utcMidnightDaysAgo(1) + 6 * HOUR;
const ok = { t: iso(start), l: 9.4, r: 8.7, lc: 9, rc: 9 };

test("the plan's example request is accepted and answered in the plan's shape", async () => {
  const walker = await createWalker(db);
  const res = await ingest(walker.token, {
    firmware: "0.1.0",
    sent_at: iso(start + 300_000),
    samples: [{ t: iso(start + 1000), l: 9.4, r: 8.7, lc: 9, rc: 9 }],
    events: [{ t: iso(start - 2000), type: "wake", data: { source: "wheel" } }],
    command_results: [],
  });
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(res.json, { accepted: 1, commands: [] });
  const t = await totals(db, walker.id);
  assert.deepEqual(t.events.map((e) => [e.type, e.data]), [["wake", { source: "wheel" }]]);
});

test("a malformed body is refused with 400 and nothing is stored", async () => {
  const walker = await createWalker(db);
  const good = batch({ samples: [ok] });
  const bad = [
    ["not JSON", "{not json"],
    ["an array", []],
    ["no firmware", { ...good, firmware: undefined }],
    ["bad sent_at", { ...good, sent_at: "yesterday" }],
    ["samples not an array", { ...good, samples: {} }],
    ["time without Z", { ...good, samples: [{ ...ok, t: "2026-12-28T23:10:01" }] }],
    ["time with an offset", { ...good, samples: [{ ...ok, t: "2026-12-28T23:10:01+01:00" }] }],
    ["pounds as text", { ...good, samples: [{ ...ok, l: "9.4" }] }],
    ["missing right leg", { ...good, samples: [{ t: ok.t, l: 1, lc: 0, rc: 0 }] }],
    ["negative count", { ...good, samples: [{ ...ok, lc: -1 }] }],
    ["fractional count", { ...good, samples: [{ ...ok, rc: 1.5 }] }],
    ["absurd weight", { ...good, samples: [{ ...ok, l: 1e9 }] }],
    ["sample far in the future", { ...good, samples: [{ ...ok, t: iso(Date.now() + 2 * HOUR) }] }],
    ["bad event type", { ...good, events: [{ t: ok.t, type: "Wake Up!" }] }],
    ["event data not an object", { ...good, events: [{ t: ok.t, type: "wake", data: 5 }] }],
    ["bad command id", { ...good, command_results: [{ id: "1", status: "done" }] }],
    ["bad command status", { ...good, command_results: [{ id: "00000000-0000-4000-8000-000000000000", status: "maybe" }] }],
    ["one bad sample among good ones", { ...good, samples: [ok, { ...ok, t: iso(start + 1000), r: null }] }],
  ];
  for (const [label, body] of bad) {
    const res = await ingest(walker.token, body);
    assert.equal(res.status, 400, `${label}: ${res.status} ${res.text}`);
    assert.equal(typeof res.json.error, "string");
  }
  assert.equal((await totals(db, walker.id)).samples[0].n, 0);

  const get = await fetch(`${stack().FUNCTIONS_URL}/ingest`);
  assert.equal(get.status, 405);
});

test("negative leg readings are accepted and stored raw", async () => {
  const walker = await createWalker(db);
  const res = await ingest(walker.token, batch({ samples: [{ ...ok, l: -0.75, r: -3 }] }));
  assert.equal(res.status, 200, res.text);
  const { rows } = await db.query("select l, r from public.samples where walker_id = $1", [walker.id]);
  assert.deepEqual(rows, [{ l: -0.75, r: -3 }]);
});

test("a zero command goes from the app to the walker and its result comes back", async () => {
  const walker = await createWalker(db);
  const user = await createUser();
  await grantAccess(db, user.id, walker.id);

  const created = await rest("commands", { jwt: user.jwt, method: "POST", body: { walker_id: walker.id, type: "zero" } });
  assert.equal(created.status, 201, created.text);
  const id = created.json[0].id;
  assert.equal(created.json[0].status, "pending");

  // Delivered at the next upload, and again if the walker missed the reply.
  const first = await ingest(walker.token, batch());
  assert.deepEqual(first.json, { accepted: 0, commands: [{ id, type: "zero" }] });
  const again = await ingest(walker.token, batch());
  assert.deepEqual(again.json.commands, [{ id, type: "zero" }]);
  let row = (await rest(`commands?id=eq.${id}&select=status,sent_at,result`, { jwt: user.jwt })).json[0];
  assert.equal(row.status, "sent");
  assert.ok(row.sent_at);

  // The walker reports the result. The command is not handed out again.
  const result = { id, status: "failed", result: { reason: "readings not steady" } };
  const done = await ingest(walker.token, batch({ commandResults: [result] }));
  assert.deepEqual(done.json.commands, []);
  row = (await rest(`commands?id=eq.${id}&select=status,result,completed_at`, { jwt: user.jwt })).json[0];
  assert.equal(row.status, "failed");
  assert.deepEqual(row.result, { reason: "readings not steady" });
  const completedAt = row.completed_at;

  // A repeated or contradicting result changes nothing, and another walker cannot answer for this one.
  const other = await createWalker(db);
  await ingest(walker.token, batch({ commandResults: [{ id, status: "done", result: { late: true } }] }));
  await ingest(other.token, batch({ commandResults: [{ id, status: "done" }] }));
  row = (await rest(`commands?id=eq.${id}&select=status,result,completed_at`, { jwt: user.jwt })).json[0];
  assert.deepEqual(row, { status: "failed", result: { reason: "readings not steady" }, completed_at: completedAt });
});

test("resent events are stored once", async () => {
  const walker = await createWalker(db);
  const events = [
    { t: iso(start), type: "zero", data: { old: [1, 2], new: [1.1, 2.1] } },
    { t: iso(start), type: "fault", data: { flag: "samples_dropped", count: 12 } },
  ];
  await ingest(walker.token, batch({ events }));
  await ingest(walker.token, batch({ events }));
  assert.equal((await totals(db, walker.id)).events.length, 2);
});

test("a change to the height setting is logged as an event", async () => {
  const walker = await createWalker(db);
  await db.query("update public.walkers set height_setting = '5' where id = $1", [walker.id]);
  await db.query("update public.walkers set height_setting = '6' where id = $1", [walker.id]);
  await db.query("update public.walkers set label = label || ' x' where id = $1", [walker.id]); // not a height change
  const { events } = await totals(db, walker.id);
  assert.deepEqual(events.map((e) => [e.type, e.data]), [
    ["height_change", { old: null, new: "5" }],
    ["height_change", { old: "5", new: "6" }],
  ]);
});

test("retention: the purge removes only old per-second samples and keeps summaries", async () => {
  const walker = await createWalker(db);
  const recent = utcMidnightDaysAgo(2) + 9 * HOUR;
  const old = utcMidnightDaysAgo(95) + 9 * HOUR;
  const step = { l: 20, r: 20, lc: 4, rc: 4 };

  // An old walk that was uploaded while it was still inside retention: put in place directly.
  await db.query(
    `insert into public.samples (walker_id, t, l, r, lc, rc)
     select $1, $2::timestamptz + make_interval(secs => i), 20, 20, 4, 4 from generate_series(0, 59) i`,
    [walker.id, iso(old)]);
  await db.query("select public.rebuild_summaries($1, $2, $3)", [walker.id, iso(old), iso(old + 59_000)]);
  assert.equal((await ingest(walker.token, batch({ samples: seconds(recent, 60, step) }))).status, 200);
  const before = await totals(db, walker.id);
  assert.equal(before.samples[0].n, 120);
  assert.equal(before.days.length, 2);

  const { rows } = await db.query("select public.purge_old_samples() as n");
  // The purge covers every walker, so other tests' old samples may be counted too.
  assert.ok(Number(rows[0].n) >= 60, `purged ${rows[0].n}`);

  const afterPurge = await totals(db, walker.id);
  assert.equal(afterPurge.samples[0].n, 60, "recent samples are kept");
  assert.deepEqual(afterPurge.minutes, before.minutes, "minute summaries are kept forever");
  assert.deepEqual(afterPurge.walks, before.walks);
  assert.deepEqual(afterPurge.days, before.days);

  // A sample older than retention arriving now is acknowledged but not stored, and it must not
  // rebuild (and so wipe) the summaries whose raw samples are gone.
  const stale = await ingest(walker.token, batch({ samples: seconds(old + 30_000, 60, step) }));
  assert.equal(stale.status, 200, stale.text);
  assert.equal(stale.json.accepted, 60);
  const afterStale = await totals(db, walker.id);
  assert.equal(afterStale.samples[0].n, 60);
  assert.deepEqual(afterStale.minutes, before.minutes);
  assert.deepEqual(afterStale.walks, before.walks);

  assert.equal(Number((await db.query("select public.purge_old_samples() as n")).rows[0].n), 0);
});

test("only one goal can cover a given day, and past goals are kept", async () => {
  const walker = await createWalker(db);
  const user = await createUser();
  await grantAccess(db, user.id, walker.id);
  const goal = (start_date, end_date, direction = "at_or_under") =>
    rest("goals", { jwt: user.jwt, method: "POST", body: { walker_id: walker.id, start_date, end_date, target_lb: 120, direction } });

  assert.equal((await goal("2026-11-02", "2026-11-08")).status, 201);
  assert.equal((await goal("2026-11-09", "2026-11-15", "at_least")).status, 201); // the next week is fine
  assert.ok(!(await goal("2026-11-08", "2026-11-10")).ok, "an overlapping goal was allowed");
  assert.ok(!(await goal("2026-11-01", "2026-11-30")).ok, "a goal containing another was allowed");
  assert.ok(!(await goal("2026-12-10", "2026-12-01")).ok, "end before start was allowed");
  const noDirection = await rest("goals", {
    jwt: user.jwt, method: "POST",
    body: { walker_id: walker.id, start_date: "2026-12-01", end_date: "2026-12-07", target_lb: 120 },
  });
  assert.ok(!noDirection.ok, "a goal without a direction was allowed");

  const kept = await rest(`goals?walker_id=eq.${walker.id}&select=start_date,direction&order=start_date`, { jwt: user.jwt });
  assert.deepEqual(kept.json, [
    { start_date: "2026-11-02", direction: "at_or_under" },
    { start_date: "2026-11-09", direction: "at_least" },
  ]);
});

test("at most one baseline is active; a user can turn it off, edit it and delete it", async () => {
  const walker = await createWalker(db);
  const user = await createUser();
  await grantAccess(db, user.id, walker.id);
  const body = (name) => ({ walker_id: walker.id, name, start_date: "2026-10-05", end_date: "2026-10-11" });

  const first = await rest("baselines", { jwt: user.jwt, method: "POST", body: body("October week") });
  assert.equal(first.status, 201, first.text);
  assert.equal(first.json[0].is_active, true);
  assert.ok(!(await rest("baselines", { jwt: user.jwt, method: "POST", body: body("second") })).ok,
    "two active baselines were allowed");

  const id = first.json[0].id;
  const off = await rest(`baselines?id=eq.${id}`, { jwt: user.jwt, method: "PATCH", body: { is_active: false, name: "Old week" } });
  assert.equal(off.status, 200, off.text);
  assert.equal((await rest("baselines", { jwt: user.jwt, method: "POST", body: body("second") })).status, 201);

  const del = await rest(`baselines?id=eq.${id}`, { jwt: user.jwt, method: "DELETE" });
  assert.ok(del.ok, del.text);
  const left = await rest(`baselines?walker_id=eq.${walker.id}&select=name`, { jwt: user.jwt });
  assert.deepEqual(left.json, [{ name: "second" }]);
});
