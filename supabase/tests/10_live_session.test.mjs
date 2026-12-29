// The session on the Live page (Steven, 2026-12-29: "show distance in feet of the current session").
// A session is one stretch of the walker being awake: from its latest `wake` or `boot` event (or,
// with no such event, its first sample after the last `sleep` event) to its `sleep` event. It can
// hold several walks and the pauses between them. `live_feed` returns it as `session`.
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

test("the session's distance is what was sent since the wake, across two walks with a pause; it resets after a sleep and a wake", async () => {
  // Two wheel sensors, 50 mm a count (the defaults).
  const walker = await createWalker(db);
  const me = await createUser();
  await grantAccess(db, me.id, walker.id);
  const T = Math.floor(Date.now() / 1000) * 1000 - 600_000; // ten minutes ago, on a whole second

  // Never heard from: no session.
  assert.equal(await session(walker, me.jwt), null);

  // An earlier session: boot, then 10 walking seconds of 6 and 8 counts = (6 + 8) / 2 x 50 = 350 mm each.
  await send(walker, {
    events: [{ t: iso(T - 300_000), type: "boot", data: {} }],
    samples: seconds(T - 299_000, 10, { l: 30, r: 28, lc: 6, rc: 8 }),
  });
  let s = await session(walker, me.jwt);
  assert.deepEqual([ms(s.started_at), s.ended_at, s.distance_mm], [T - 300_000, null, 10 * 350]);

  // It goes to sleep: the session has an end. It is still the last session's number.
  await send(walker, { events: [{ t: iso(T - 200_000), type: "sleep", data: {} }] });
  s = await session(walker, me.jwt);
  assert.deepEqual([ms(s.started_at), ms(s.ended_at), s.distance_mm], [T - 300_000, T - 200_000, 3500]);

  // It wakes: a new session from the wake, with nothing of the earlier one in it.
  await send(walker, { events: [{ t: iso(T), type: "wake", data: { source: "wheel" } }] });
  s = await session(walker, me.jwt);
  assert.deepEqual([ms(s.started_at), s.ended_at, s.distance_mm], [T, null, 0]);

  // Walk 1: 20 seconds of 350 mm = 7,000 mm.
  const walk1 = seconds(T + 1000, 20, { l: 30, r: 28, lc: 6, rc: 8 });
  await send(walker, { samples: walk1 });
  assert.equal((await session(walker, me.jwt)).distance_mm, 7000);

  // A pause of 90 seconds leaning on the walker (no counts), then walk 2: 15 seconds of 10 and 10
  // counts = 500 mm each = 7,500 mm. The pause is longer than the walk gap (60 s), so these are two walks.
  const pause = seconds(T + 21_000, 90, { l: 12, r: 11, lc: 0, rc: 0 });
  const walk2 = seconds(T + 111_000, 15, { l: 31, r: 27, lc: 10, rc: 10 });
  await send(walker, { samples: [...pause, ...walk2] });
  const feed = (await rpc("live_feed", { p_walker: walker.id }, me.jwt)).json;
  assert.deepEqual([ms(feed.session.started_at), feed.session.ended_at, feed.session.distance_mm], [T, null, 7000 + 7500]);
  // 14,500 mm / 304.8 = 47.57 ft. The latest walk alone is 7,500 mm: the session is not the walk.
  assert.equal(feed.walk.distance_mm, 7500);
  const { rows: walks } = await db.query("select count(*)::int as n from public.walks where walker_id = $1 and started_at >= $2", [walker.id, iso(T)]);
  assert.equal(walks[0].n, 2);

  // The same upload again (a resend) changes nothing.
  await send(walker, { samples: [...walk1, ...pause, ...walk2], events: [{ t: iso(T), type: "wake", data: { source: "wheel" } }] });
  assert.equal((await session(walker, me.jwt)).distance_mm, 14_500);

  // Asleep again: the number stays, as the last session's, with its end.
  await send(walker, { events: [{ t: iso(T + 200_000), type: "sleep", data: {} }] });
  s = await session(walker, me.jwt);
  assert.deepEqual([ms(s.started_at), ms(s.ended_at), s.distance_mm], [T, T + 200_000, 14_500]);

  // An hourly check-in while asleep is not a wake.
  await send(walker, { events: [{ t: iso(T + 250_000), type: "check_in", data: {} }] });
  assert.deepEqual(await session(walker, me.jwt), s);

  // Wake and walk 4 seconds: it starts again from zero. 4 x 350 = 1,400 mm.
  await send(walker, {
    events: [{ t: iso(T + 300_000), type: "wake", data: { source: "load" } }],
    samples: seconds(T + 300_000, 4, { l: 30, r: 28, lc: 6, rc: 8 }),
  });
  s = await session(walker, me.jwt);
  assert.deepEqual([ms(s.started_at), s.ended_at, s.distance_mm], [T + 300_000, null, 1400]);
});

test("with no wake or boot event, the session starts at the first reading after the last sleep", async () => {
  const walker = await createWalker(db);
  const me = await createUser();
  await grantAccess(db, me.id, walker.id);
  const T = Math.floor(Date.now() / 1000) * 1000 - 600_000;

  // No events at all: from the first sample. 5 x 350 mm.
  await send(walker, { samples: seconds(T, 5, { l: 30, r: 28, lc: 6, rc: 8 }) });
  let s = await session(walker, me.jwt);
  assert.deepEqual([ms(s.started_at), s.ended_at, s.distance_mm], [T, null, 1750]);

  await send(walker, { events: [{ t: iso(T + 10_000), type: "sleep", data: {} }] });
  s = await session(walker, me.jwt);
  assert.deepEqual([ms(s.started_at), ms(s.ended_at), s.distance_mm], [T, T + 10_000, 1750]);

  // Readings after the sleep with the wake event lost: a new session from the first of them. 3 x 500 mm.
  await send(walker, { samples: seconds(T + 60_000, 3, { l: 30, r: 28, lc: 10, rc: 10 }) });
  s = await session(walker, me.jwt);
  assert.deepEqual([ms(s.started_at), s.ended_at, s.distance_mm], [T + 60_000, null, 1500]);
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
    samples: seconds(T, 5, { l: 30, r: 28, lc: 6, rc: 8 }),
  });
  assert.equal((await session(walker, me.jwt)).distance_mm, 1750);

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
