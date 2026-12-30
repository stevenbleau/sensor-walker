// The session on the Live page (Steven, 2026-12-29: "show distance in feet of the current session").
// Since 20261229000011_live_session_rule.sql a session is one stored walk, the same thing Activity
// lists (Steven, 2026-12-29: "Yes, same rule"): walking with pauses under the walk gap (60 s), at
// least the minimum length (10 s). Being awake, a `wake`, a `boot` or a `sleep` event does not
// start or end one. `live_feed` returns the current or latest one as `session`. The rule's own
// tests are in 11_live_session_rule.test.mjs; the two first tests here were written for the earlier
// meaning (one stretch of being awake) and now say what the same uploads give under the one rule.
// Everything is sent through `ingest`, as a walker sends it. Expected numbers are worked by hand.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { batch, connect, createUser, createWalker, grantAccess, ingest, iso, rest, seconds } from "./helpers.mjs";

let db;
before(async () => { db = await connect(); });
after(async () => { await db.end(); });

const rpc = (name, args, jwt) => rest(`rpc/${name}`, { jwt, method: "POST", body: args });
const session = async (walker, jwt) => (await rpc("live_feed", { p_walker: walker.id }, jwt)).json.session;
const send = async (walker, { samples = [], events = [] }) => {
  const res = await ingest(walker.token, batch({ samples, events }));
  assert.equal(res.status, 200, res.text);
};
const ms = (text) => (text === null ? null : Date.parse(text));

test("the session is the latest walk, not the time awake: two walks with a long pause are two sessions, and a sleep or a wake changes nothing", async () => {
  // Two wheel sensors, 50 mm a count (the defaults).
  const walker = await createWalker(db);
  const me = await createUser();
  await grantAccess(db, me.id, walker.id);
  const T = Math.floor(Date.now() / 1000) * 1000 - 600_000; // ten minutes ago, on a whole second

  // Never heard from: no session.
  assert.equal(await session(walker, me.jwt), null);

  // A boot alone is not a session.
  await send(walker, { events: [{ t: iso(T - 300_000), type: "boot", data: {} }] });
  assert.equal(await session(walker, me.jwt), null);

  // 10 walking seconds of 6 and 8 counts = (6 + 8) / 2 x 50 = 350 mm each. It starts at the first
  // walking second, not at the boot, and it is long over: it has its end.
  await send(walker, { samples: seconds(T - 299_000, 10, { l: 30, r: 28, lc: 6, rc: 8 }) });
  let s = await session(walker, me.jwt);
  assert.deepEqual([ms(s.started_at), ms(s.ended_at), s.distance_mm], [T - 299_000, T - 290_000, 10 * 350]);

  // It goes to sleep, and it wakes: neither changes the session.
  await send(walker, { events: [{ t: iso(T - 200_000), type: "sleep", data: {} }] });
  assert.deepEqual(await session(walker, me.jwt), s);
  await send(walker, { events: [{ t: iso(T), type: "wake", data: { source: "wheel" } }] });
  assert.deepEqual(await session(walker, me.jwt), s);

  // Walk 1: 20 seconds of 350 mm = 7,000 mm. A new session, from its own first second.
  const walk1 = seconds(T + 1000, 20, { l: 30, r: 28, lc: 6, rc: 8 });
  await send(walker, { samples: walk1 });
  s = await session(walker, me.jwt);
  assert.deepEqual([ms(s.started_at), s.distance_mm], [T + 1000, 7000]);

  // A pause of 90 seconds leaning on the walker (no counts), then walk 2: 15 seconds of 10 and 10
  // counts = 500 mm each = 7,500 mm. The pause is longer than the walk gap (60 s), so walk 2 is a
  // session of its own: 7,500 mm, not the 14,500 mm since the wake.
  const pause = seconds(T + 21_000, 90, { l: 12, r: 11, lc: 0, rc: 0 });
  const walk2 = seconds(T + 111_000, 15, { l: 31, r: 27, lc: 10, rc: 10 });
  await send(walker, { samples: [...pause, ...walk2] });
  const feed = (await rpc("live_feed", { p_walker: walker.id }, me.jwt)).json;
  assert.deepEqual([ms(feed.session.started_at), ms(feed.session.ended_at), feed.session.distance_mm], [T + 111_000, T + 125_000, 7500]);
  // It is the stored walk: 7,500 mm / 304.8 = 24.6 ft.
  assert.equal(feed.walk.distance_mm, 7500);
  assert.equal(ms(feed.walk.started_at), ms(feed.session.started_at));
  const { rows: walks } = await db.query("select count(*)::int as n from public.walks where walker_id = $1 and started_at >= $2", [walker.id, iso(T)]);
  assert.equal(walks[0].n, 2);

  // The same upload again (a resend) changes nothing.
  await send(walker, { samples: [...walk1, ...pause, ...walk2], events: [{ t: iso(T), type: "wake", data: { source: "wheel" } }] });
  assert.deepEqual(await session(walker, me.jwt), feed.session);

  // Asleep again, and an hourly check-in while asleep: the last session stays as it is.
  await send(walker, { events: [{ t: iso(T + 200_000), type: "sleep", data: {} }] });
  assert.deepEqual(await session(walker, me.jwt), feed.session);
  await send(walker, { events: [{ t: iso(T + 250_000), type: "check_in", data: {} }] });
  assert.deepEqual(await session(walker, me.jwt), feed.session);

  // Wake and walk 4 seconds, five minutes ago: under the minimum (10 s), so it is not a session
  // and the last session is still walk 2.
  await send(walker, {
    events: [{ t: iso(T + 300_000), type: "wake", data: { source: "load" } }],
    samples: seconds(T + 300_000, 4, { l: 30, r: 28, lc: 6, rc: 8 }),
  });
  assert.deepEqual(await session(walker, me.jwt), feed.session);
});

test("with no events at all the session is the same: it starts at its first walking second, and a sleep does not end it", async () => {
  const walker = await createWalker(db);
  const me = await createUser();
  await grantAccess(db, me.id, walker.id);
  const T = Math.floor(Date.now() / 1000) * 1000 - 600_000;

  // No events at all, 12 walking seconds: a session from the first sample. 12 x 350 mm.
  await send(walker, { samples: seconds(T, 12, { l: 30, r: 28, lc: 6, rc: 8 }) });
  let s = await session(walker, me.jwt);
  assert.deepEqual([ms(s.started_at), ms(s.ended_at), s.distance_mm], [T, T + 11_000, 4200]);

  // A sleep event one second after its last walking second: its end is still its last walking second.
  await send(walker, { events: [{ t: iso(T + 12_000), type: "sleep", data: {} }] });
  assert.deepEqual(await session(walker, me.jwt), s);

  // Readings 40 seconds later with the wake event lost: under the walk gap, so they belong to the
  // same session, sleep event or not. 3 x 500 mm more.
  await send(walker, { samples: seconds(T + 52_000, 3, { l: 30, r: 28, lc: 10, rc: 10 }) });
  s = await session(walker, me.jwt);
  assert.deepEqual([ms(s.started_at), ms(s.ended_at), s.distance_mm], [T, T + 54_000, 4200 + 1500]);
});

test("the session's distance follows the walker's wheel sensors and distance per count, like every other distance", async () => {
  // One sensor, 48 mm a count: 12 counts = 576 mm a second (not halved).
  const walker = await createWalker(db, { wheelSensors: 1, distancePerCountMm: 48 });
  const me = await createUser();
  await grantAccess(db, me.id, walker.id);
  const T = Math.floor(Date.now() / 1000) * 1000 - 600_000;
  await send(walker, {
    events: [{ t: iso(T), type: "wake", data: { source: "wheel" } }],
    samples: seconds(T, 30, { l: 20, r: 19, lc: 12, rc: 0 }),
  });
  const feed = (await rpc("live_feed", { p_walker: walker.id }, me.jwt)).json;
  assert.equal(feed.session.distance_mm, 30 * 576);
  // The same samples through the database's own sums give the same distance.
  assert.equal(feed.session.distance_mm, feed.walk.distance_mm);
  const { rows } = await db.query("select coalesce(sum(distance_mm), 0)::float8 as d from public.minute_summaries where walker_id = $1", [walker.id]);
  assert.equal(feed.session.distance_mm, rows[0].d);
});

test("a user without access gets nothing of the session, and nobody signed out can ask", async () => {
  const walker = await createWalker(db);
  const [me, other] = await Promise.all([createUser(), createUser()]);
  await grantAccess(db, me.id, walker.id);
  // The other user has a walker of their own, so they are a real user of the app.
  const theirs = await createWalker(db);
  await grantAccess(db, other.id, theirs.id);
  const T = Math.floor(Date.now() / 1000) * 1000 - 600_000;
  await send(walker, {
    events: [{ t: iso(T), type: "wake", data: { source: "wheel" } }],
    samples: seconds(T, 12, { l: 30, r: 28, lc: 6, rc: 8 }),
  });
  assert.equal((await session(walker, me.jwt)).distance_mm, 4200);

  const foreign = await rpc("live_feed", { p_walker: walker.id }, other.jwt);
  assert.equal(foreign.status, 200, foreign.text);
  assert.equal(foreign.json, null);
  // Their own walker: a feed, and no session of anyone else's in it.
  assert.equal((await rpc("live_feed", { p_walker: theirs.id }, other.jwt)).json.session, null);
  const anon = await rpc("live_feed", { p_walker: walker.id });
  assert.ok(anon.status === 401 || anon.status === 403 || anon.status === 404, `${anon.status} ${anon.text}`);

  // The function still runs with the caller's rights and is not open to the public.
  const { rows } = await db.query(
    `select p.prosecdef, has_function_privilege('anon', p.oid, 'execute') as anon,
            has_function_privilege('authenticated', p.oid, 'execute') as authed
     from pg_proc p where p.proname = 'live_feed' and p.pronamespace = 'public'::regnamespace`);
  assert.deepEqual(rows, [{ prosecdef: false, anon: false, authed: true }]);
});
