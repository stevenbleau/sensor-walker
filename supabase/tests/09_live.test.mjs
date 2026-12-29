// Live feed (Steven, 2026-12-29): an upload may carry `now`, the walker's current reading.
// It is kept as ONE row per walker (walker_live), newest wins, validated like the rest, and it
// never touches samples, summaries or walks. Row Level Security: a signed-in user reads the row of
// a walker they have access to; only ingest writes it.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
  batch, connect, createUser, createWalker, grantAccess, ingest, iso, rest, seconds, stack, totals,
} from "./helpers.mjs";

let db;
before(async () => { db = await connect(); });
after(async () => { await db.end(); });

const second = (ms) => Math.floor(ms / 1000) * 1000;
const reading = (ms, more = {}) => ({ t: iso(second(ms)), l: 41.5, r: 38.2, lc: 11, rc: 0, in_use: true, moving: true, sleeping: false, ...more });
const liveRow = async (id) => (await db.query("select * from public.walker_live where walker_id = $1", [id])).rows[0] ?? null;
const rpc = (name, args, jwt) => rest(`rpc/${name}`, { jwt, method: "POST", body: args });

test("an upload with `now` and no samples is valid and stores the walker's one live row", async () => {
  const walker = await createWalker(db);
  const t = Date.now();
  const res = await ingest(walker.token, { ...batch(), now: reading(t) });
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(res.json, { accepted: 0, commands: [] });

  const row = await liveRow(walker.id);
  assert.equal(row.t.getTime(), second(t));
  assert.equal(row.l, 41.5);
  assert.equal(row.r, 38.2);
  assert.deepEqual([row.lc, row.rc, row.in_use, row.moving, row.sleeping], [11, 0, true, true, false]);
  assert.equal(row.asleep_since, null);
  assert.ok(Math.abs(row.received_at.getTime() - Date.now()) < 10_000, "received_at is the server's clock");

  // It is not a sample: nothing else was written.
  const all = await totals(db, walker.id);
  assert.equal(all.samples[0].n, 0);
  assert.deepEqual([all.minutes, all.walks, all.days, all.events], [[], [], [], []]);
});

test("only the newest `now` is kept: one row per walker, and an older one never replaces a newer one", async () => {
  const walker = await createWalker(db);
  const t = Date.now();
  for (let i = 0; i < 5; i++) {
    assert.equal((await ingest(walker.token, { ...batch(), now: reading(t + i * 1000, { l: 10 + i }) })).status, 200);
  }
  const { rows } = await db.query("select count(*)::int as n from public.walker_live where walker_id = $1", [walker.id]);
  assert.equal(rows[0].n, 1);
  assert.equal((await liveRow(walker.id)).l, 14);

  // A late upload (a retry that was held up) carries an older reading: accepted, but not stored over the newer one.
  const before = await liveRow(walker.id);
  const late = await ingest(walker.token, { ...batch(), now: reading(t - 60_000, { l: 99, sleeping: true }) });
  assert.equal(late.status, 200, late.text);
  assert.deepEqual(await liveRow(walker.id), before);

  // The same second again (a resend) is fine and changes nothing that matters.
  assert.equal((await ingest(walker.token, { ...batch(), now: reading(t + 4000, { l: 14 }) })).status, 200);
  assert.equal((await liveRow(walker.id)).l, 14);
});

test("`now` does not touch samples, summaries or walks, and samples do not touch `now`", async () => {
  const walker = await createWalker(db);
  const start = second(Date.now()) - 120_000;
  const samples = seconds(start, 60, { l: 30, r: 25, lc: 10, rc: 10 });

  assert.equal((await ingest(walker.token, batch({ samples }))).status, 200);
  const without = await totals(db, walker.id);
  assert.equal(await liveRow(walker.id), null, "an upload without `now` makes no live row");

  // The same samples again with a wild `now` on top: every total is unchanged.
  const again = await ingest(walker.token, { ...batch({ samples }), now: reading(Date.now(), { l: 900, r: 900, lc: 500, rc: 500 }) });
  assert.equal(again.status, 200, again.text);
  assert.equal(again.json.accepted, 60);
  assert.deepEqual(await totals(db, walker.id), without);
  assert.equal(without.samples[0].n, 60);
  assert.equal(without.walks.length, 1);
  assert.equal((await liveRow(walker.id)).l, 900);

  // And a `now` alone, many times: still unchanged.
  for (let i = 1; i <= 3; i++) await ingest(walker.token, { ...batch(), now: reading(Date.now() + i * 1000) });
  assert.deepEqual(await totals(db, walker.id), without);
});

test("`now` is validated like the rest: a bad one refuses the whole upload and stores nothing", async () => {
  const walker = await createWalker(db);
  const t = Date.now();
  const ok = reading(t);
  const sample = { t: iso(second(t) - 5000), l: 9, r: 9, lc: 1, rc: 1 };
  const bad = [
    ["not an object", 5],
    ["an array", [ok]],
    ["no time", { ...ok, t: undefined }],
    ["time with an offset", { ...ok, t: "2026-12-28T23:10:01+01:00" }],
    ["time far in the future", { ...ok, t: iso(second(t) + 2 * 3_600_000) }],
    ["pounds as text", { ...ok, l: "41.5" }],
    ["missing right leg", { ...ok, r: undefined }],
    ["absurd weight", { ...ok, r: 1e9 }],
    ["negative count", { ...ok, lc: -1 }],
    ["fractional count", { ...ok, rc: 0.5 }],
    ["in_use as text", { ...ok, in_use: "yes" }],
    ["no moving", { ...ok, moving: undefined }],
    ["sleeping as a number", { ...ok, sleeping: 0 }],
  ];
  for (const [label, now] of bad) {
    const res = await ingest(walker.token, { ...batch({ samples: [sample] }), now });
    assert.equal(res.status, 400, `${label}: ${res.status} ${res.text}`);
    assert.match(res.json.error, /^now/);
  }
  assert.equal(await liveRow(walker.id), null);
  assert.equal((await totals(db, walker.id)).samples[0].n, 0, "the samples of a refused upload are not stored either");

  // Unknown keys are dropped, not stored and not an error. `now: null` means none.
  assert.equal((await ingest(walker.token, { ...batch(), now: { ...ok, note: "hello", walker_id: "x" } })).status, 200);
  assert.equal((await liveRow(walker.id)).l, 41.5);
  assert.equal((await ingest(walker.token, { ...batch(), now: null })).status, 200);
});

test("going to sleep: the upload says so, `asleep_since` is kept across check-ins and cleared on waking", async () => {
  const walker = await createWalker(db);
  const t = second(Date.now()) - 10_000;
  await ingest(walker.token, { ...batch(), now: reading(t) });
  assert.equal((await liveRow(walker.id)).asleep_since, null);

  await ingest(walker.token, { ...batch(), now: reading(t + 1000, { in_use: false, moving: false, sleeping: true, lc: 0 }) });
  let row = await liveRow(walker.id);
  assert.equal(row.sleeping, true);
  assert.equal(row.asleep_since.getTime(), t + 1000);

  // A check-in while still asleep: a newer reading, the same sleep.
  await ingest(walker.token, { ...batch(), now: reading(t + 5000, { in_use: false, moving: false, sleeping: true, lc: 0 }) });
  row = await liveRow(walker.id);
  assert.equal(row.t.getTime(), t + 5000);
  assert.equal(row.asleep_since.getTime(), t + 1000);

  // Awake again.
  await ingest(walker.token, { ...batch(), now: reading(t + 6000) });
  row = await liveRow(walker.id);
  assert.deepEqual([row.sleeping, row.asleep_since], [false, null]);

  // The next sleep starts its own count.
  await ingest(walker.token, { ...batch(), now: reading(t + 8000, { sleeping: true }) });
  assert.equal((await liveRow(walker.id)).asleep_since.getTime(), t + 8000);
});

test("Row Level Security: a user reads the live row of their own walker only; nobody but ingest writes it", async () => {
  const [mine, theirs] = [await createWalker(db), await createWalker(db)];
  const [me, other, stranger] = await Promise.all([createUser(), createUser(), createUser()]);
  await grantAccess(db, me.id, mine.id);
  await grantAccess(db, other.id, theirs.id);
  for (const w of [mine, theirs]) assert.equal((await ingest(w.token, { ...batch(), now: reading(Date.now()) })).status, 200);

  const { rows } = await db.query("select relrowsecurity from pg_class where oid = 'public.walker_live'::regclass");
  assert.equal(rows[0].relrowsecurity, true);

  const seen = await rest("walker_live?select=walker_id,l", { jwt: me.jwt });
  assert.equal(seen.status, 200, seen.text);
  assert.deepEqual(seen.json, [{ walker_id: mine.id, l: 41.5 }]);
  assert.deepEqual((await rest(`walker_live?walker_id=eq.${theirs.id}`, { jwt: me.jwt })).json, []);
  assert.deepEqual((await rest("walker_live?select=walker_id", { jwt: stranger.jwt })).json, []);

  // Anonymous: nothing at all.
  const anon = await rest("walker_live?select=walker_id");
  assert.ok(anon.status === 401 || anon.status === 403 || (anon.status === 200 && anon.json.length === 0), anon.text);
  assert.notEqual(anon.status, 200);

  // No user can insert, change or delete a live row, not even their own walker's.
  const before = await liveRow(mine.id);
  const fake = { walker_id: mine.id, t: iso(second(Date.now())), l: 1, r: 1, lc: 0, rc: 0, in_use: false, moving: false, sleeping: false };
  for (const [path, method, body] of [
    ["walker_live", "POST", fake],
    [`walker_live?walker_id=eq.${mine.id}`, "PATCH", { l: 500 }],
    [`walker_live?walker_id=eq.${mine.id}`, "DELETE", undefined],
  ]) {
    for (const jwt of [me.jwt, undefined]) {
      const res = await rest(path, { jwt, method, body });
      assert.ok(res.status === 401 || res.status === 403, `${method} as ${jwt ? "user" : "anonymous"}: ${res.status} ${res.text}`);
    }
  }
  assert.deepEqual(await liveRow(mine.id), before);

  // A user cannot run the upload function either.
  const direct = await rpc("ingest_batch", { p_token_hash: "0".repeat(64), p_body: {} }, me.jwt);
  assert.ok(direct.status === 401 || direct.status === 403 || direct.status === 404, direct.text);
});

test("live_feed: one read gives the live row, the recent samples, the latest walk and today's sums, for the caller's walker only", async () => {
  const walker = await createWalker(db, { timeZone: "America/Chicago", wheelSensors: 1 });
  const [me, other] = await Promise.all([createUser(), createUser()]);
  await grantAccess(db, me.id, walker.id);

  // Nothing yet: a walker that never connected.
  let feed = (await rpc("live_feed", { p_walker: walker.id }, me.jwt)).json;
  assert.equal(feed.live, null);
  assert.equal(feed.last_seen_at, null);
  assert.deepEqual(feed.samples, []);
  assert.equal(feed.walk, null);
  assert.equal(feed.today.walking_seconds, 0);
  assert.equal(feed.walk_gap_seconds, 60);

  // 30 walking seconds that ended a moment ago: 12 counts a second on the one sensor.
  const end = second(Date.now()) - 2000;
  const samples = seconds(end - 29_000, 30, (i) => ({ l: 20 + i, r: 10, lc: 12, rc: 0 }));
  const res = await ingest(walker.token, { ...batch({ samples }), now: reading(end, { l: 49, r: 10, lc: 12 }) });
  assert.equal(res.status, 200, res.text);

  const call = await rpc("live_feed", { p_walker: walker.id }, me.jwt);
  assert.equal(call.status, 200, call.text);
  feed = call.json;
  assert.ok(Math.abs(Date.parse(feed.server_now) - Date.now()) < 10_000);
  assert.equal(Date.parse(feed.live.t), end);
  assert.deepEqual([feed.live.l, feed.live.r, feed.live.lc, feed.live.in_use, feed.live.sleeping], [49, 10, 12, true, false]);
  assert.equal(feed.live.walker_id, undefined);
  assert.equal(feed.samples.length, 30);
  assert.deepEqual(feed.samples.map((s) => Date.parse(s.t)), samples.map((s) => Date.parse(s.t)));
  assert.deepEqual(feed.samples[29], { t: feed.samples[29].t, l: 49, r: 10, lc: 12, rc: 0 });
  // The walk and today's sums are the database's own: 30 walking seconds, 30 x 12 counts x 50 mm on one sensor.
  assert.equal(feed.walk.walking_seconds, 30);
  assert.equal(feed.walk.distance_mm, 30 * 12 * 50);
  assert.equal(Date.parse(feed.walk.ended_at), end);

  // Today's sums are for the walker's LOCAL day (America/Chicago), and equal daily_summaries for it.
  const { rows: [local] } = await db.query("select (now() at time zone 'America/Chicago')::date::text as day");
  assert.equal(feed.today.date, local.day);
  const { rows: days } = await db.query(
    `select coalesce(sum(walking_seconds), 0)::int as w, coalesce(sum(distance_mm), 0)::float8 as d,
            coalesce(sum(weight_sum_left_lb + weight_sum_right_lb), 0)::float8 as lb
     from public.daily_summaries where walker_id = $1 and day = $2::date`, [walker.id, local.day]);
  assert.equal(feed.today.walking_seconds, days[0].w);
  assert.equal(feed.today.distance_mm, days[0].d);
  assert.equal(feed.today.weight_sum_left_lb + feed.today.weight_sum_right_lb, days[0].lb);

  // p_after: only the samples after it (what the page asks for once a second).
  const tail = (await rpc("live_feed", { p_walker: walker.id, p_after: iso(end - 3000) }, me.jwt)).json;
  assert.deepEqual(tail.samples.map((s) => Date.parse(s.t)), [end - 2000, end - 1000, end]);

  // Samples older than the window are not sent.
  const short = (await rpc("live_feed", { p_walker: walker.id, p_seconds: 10 }, me.jwt)).json;
  assert.ok(short.samples.length <= 10 && short.samples.length >= 6, String(short.samples.length));

  // Another user, and nobody: nothing about this walker.
  const foreign = await rpc("live_feed", { p_walker: walker.id }, other.jwt);
  assert.equal(foreign.status, 200, foreign.text);
  assert.equal(foreign.json, null);
  const anon = await rpc("live_feed", { p_walker: walker.id });
  assert.ok(anon.status === 401 || anon.status === 403 || anon.status === 404, `${anon.status} ${anon.text}`);
});

test("uploads without `now` keep working exactly as before (older firmware, the simulator)", async () => {
  const walker = await createWalker(db);
  const start = second(Date.now()) - 600_000;
  const res = await ingest(walker.token, {
    firmware: "0.4.0",
    sent_at: iso(start + 300_000),
    samples: seconds(start, 20, { l: 9.4, r: 8.7, lc: 9, rc: 9 }),
    events: [{ t: iso(start - 2000), type: "wake", data: { source: "wheel" } }],
    command_results: [],
  });
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(res.json, { accepted: 20, commands: [] });
  const all = await totals(db, walker.id);
  assert.equal(all.samples[0].n, 20);
  assert.equal(all.walks.length, 1);
  assert.equal(await liveRow(walker.id), null);
  const { rows } = await db.query("select last_seen_at, firmware_version from public.walkers where id = $1", [walker.id]);
  assert.ok(rows[0].last_seen_at instanceof Date);
  assert.equal(rows[0].firmware_version, "0.4.0");
  assert.equal(stack().API_URL.includes("127.0.0.1") || stack().API_URL.includes("localhost"), true);
});
