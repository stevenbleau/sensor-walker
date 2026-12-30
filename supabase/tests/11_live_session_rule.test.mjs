// One meaning of "session" (Steven, 2026-12-29: "Yes, same rule"): `live_feed`'s `session` is the
// walker's current or most recent session under the rule of public.walks and the values of
// app_config. Walking seconds at most walk_gap_seconds (60) apart are one session, so a pause of
// 59 seconds joins and a pause of 60 seconds ends it; under min_walk_seconds (10) of walking is not
// a session. `ended_at` is null while a walking second now would still join it ("this session"),
// and the stored walk's end after that ("last session").
// Everything is sent through `ingest`, as a walker sends it. Expected numbers are worked by hand:
// two wheel sensors and 50 mm a count, so a second of 6 and 8 counts is (6 + 8) / 2 x 50 = 350 mm.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { batch, connect, createUser, createWalker, grantAccess, ingest, iso, rest, seconds } from "./helpers.mjs";

let db;
before(async () => { db = await connect(); });
after(async () => { await db.end(); });

const STEP = { l: 30, r: 28, lc: 6, rc: 8 };   // 350 mm
const rpc = (name, args, jwt) => rest(`rpc/${name}`, { jwt, method: "POST", body: args });
const feedOf = async (walker, jwt) => (await rpc("live_feed", { p_walker: walker.id }, jwt)).json;
const session = async (walker, jwt) => (await feedOf(walker, jwt)).session;
const send = async (walker, { samples = [], events = [] }) => {
  const res = await ingest(walker.token, batch({ samples, events }));
  assert.equal(res.status, 200, res.text);
};
const ms = (text) => (text === null ? null : Date.parse(text));
const wholeSecond = () => Math.floor(Date.now() / 1000) * 1000;
/** The walks a signed-in user reads for the Activity list, latest first: what the page lists as sessions. */
const storedWalks = async (walker, jwt) =>
  (await rest(`walks?walker_id=eq.${walker.id}&select=started_at,ended_at,walking_seconds,distance_mm&order=started_at.desc`, { jwt })).json;
/** A session as the Live page gets it, next to a stored walk: same start, same distance, same length. */
const sameAsWalk = (s, walk) => {
  assert.equal(ms(s.started_at), ms(walk.started_at));
  assert.equal(s.distance_mm, walk.distance_mm);
  assert.equal(s.walking_seconds, walk.walking_seconds);
  assert.equal(s.counted, true);
};

async function rig() {
  const walker = await createWalker(db);
  const me = await createUser();
  await grantAccess(db, me.id, walker.id);
  return { walker, me };
}

test("the gap rule: a pause of 59 seconds is one session, a pause of 60 seconds ends it", async () => {
  const T = wholeSecond() - 900_000; // fifteen minutes ago: every session here is over

  // 15 walking seconds, T to T+14. Then nothing for 59 seconds (T+15 to T+73), walking again at T+74.
  const joined = await rig();
  await send(joined.walker, { samples: [...seconds(T, 15, STEP), ...seconds(T + 74_000, 12, STEP)] });
  let s = await session(joined.walker, joined.me.jwt);
  assert.deepEqual([ms(s.started_at), ms(s.ended_at), s.distance_mm, s.walking_seconds], [T, T + 85_000, 27 * 350, 27]);
  let walks = await storedWalks(joined.walker, joined.me.jwt);
  assert.equal(walks.length, 1);
  sameAsWalk(s, walks[0]);

  // The same with nothing for 60 seconds (T+15 to T+74), walking again at T+75: two sessions, and
  // the last one is the second alone.
  const split = await rig();
  await send(split.walker, { samples: [...seconds(T, 15, STEP), ...seconds(T + 75_000, 12, STEP)] });
  s = await session(split.walker, split.me.jwt);
  assert.deepEqual([ms(s.started_at), ms(s.ended_at), s.distance_mm, s.walking_seconds], [T + 75_000, T + 86_000, 12 * 350, 12]);
  walks = await storedWalks(split.walker, split.me.jwt);
  assert.equal(walks.length, 2);
  sameAsWalk(s, walks[0]);
});

test("the minimum length: 9 seconds of walking is not a session, 10 seconds is", async () => {
  const T = wholeSecond() - 900_000;
  const { walker, me } = await rig();

  // 9 walking seconds, long over: no session, as no walk is stored.
  await send(walker, { samples: seconds(T, 9, STEP) });
  assert.equal(await session(walker, me.jwt), null);
  assert.deepEqual(await storedWalks(walker, me.jwt), []);

  // The tenth second arrives late: now it is one. 10 x 350 mm.
  await send(walker, { samples: seconds(T + 9000, 1, STEP) });
  const s = await session(walker, me.jwt);
  assert.deepEqual([ms(s.started_at), ms(s.ended_at), s.distance_mm, s.walking_seconds, s.counted], [T, T + 9000, 3500, 10, true]);
  sameAsWalk(s, (await storedWalks(walker, me.jwt))[0]);

  // A later burst of 9 seconds, also long over, is not a session: the last session stays the one above.
  await send(walker, { samples: seconds(T + 300_000, 9, STEP) });
  assert.deepEqual(await session(walker, me.jwt), s);
});

test("the first seconds of a walk: counted from the first second, marked as not yet a session, and the number never steps back when it becomes one", async () => {
  const { walker, me } = await rig();
  const now = wholeSecond();

  // A session from ten minutes ago: 20 seconds, 7,000 mm.
  await send(walker, { samples: seconds(now - 600_000, 20, STEP) });
  const earlier = await session(walker, me.jwt);
  assert.deepEqual([ms(earlier.ended_at), earlier.distance_mm, earlier.counted], [now - 581_000, 7000, true]);

  // Walking again, 9 seconds up to now: not a stored walk yet. The feed gives the stretch itself,
  // going on, from its first second, marked as not counted. 9 x 350 = 3,150 mm.
  const start = now - 8000;
  await send(walker, { samples: seconds(start, 9, STEP) });
  let s = await session(walker, me.jwt);
  assert.deepEqual(s, { started_at: s.started_at, ended_at: null, distance_mm: 3150, walking_seconds: 9, counted: false });
  assert.equal(ms(s.started_at), start);
  assert.equal((await storedWalks(walker, me.jwt)).length, 1);
  // `walk` is still the stored walk, as before.
  assert.equal((await feedOf(walker, me.jwt)).walk.distance_mm, 7000);

  // Second by second it only grows, through the tenth second where it becomes the stored walk.
  let before = 0;
  for (let n = 1; n <= 12; n++) {
    const other = await rig();
    await send(other.walker, { samples: seconds(now - 600_000, 20, STEP) });
    await send(other.walker, { samples: seconds(start, n, STEP) });
    const x = await session(other.walker, other.me.jwt);
    assert.deepEqual([ms(x.started_at), x.ended_at, x.distance_mm, x.walking_seconds, x.counted], [start, null, n * 350, n, n >= 10], `after ${n} s`);
    assert.ok(x.distance_mm > before, `after ${n} s the distance went from ${before} to ${x.distance_mm}`);
    before = x.distance_mm;
  }

  // The tenth second on the first walker: the same start, more distance, now the stored walk.
  await send(walker, { samples: seconds(start + 9000, 1, STEP) });
  s = await session(walker, me.jwt);
  assert.deepEqual([ms(s.started_at), s.ended_at, s.distance_mm, s.counted], [start, null, 3500, true]);
  sameAsWalk(s, (await storedWalks(walker, me.jwt))[0]);

  // A short burst joins across a pause under the gap, exactly as the stored rule joins it:
  // 4 seconds, 30 seconds of nothing, 4 seconds up to now = one stretch of 8 walking seconds.
  const burst = await rig();
  await send(burst.walker, { samples: [...seconds(now - 37_000, 4, STEP), ...seconds(now - 3000, 4, STEP)] });
  s = await session(burst.walker, burst.me.jwt);
  assert.deepEqual([ms(s.started_at), s.ended_at, s.distance_mm, s.walking_seconds, s.counted], [now - 37_000, null, 8 * 350, 8, false]);
});

test("a walker paused inside the gap is still in this session; once the gap has passed it is the last session, equal to the stored walk", async () => {
  const now = wholeSecond();

  // 20 seconds of walking that stopped 30 seconds ago: still this session (no end), with the stored walk's numbers.
  const paused = await rig();
  await send(paused.walker, { samples: seconds(now - 49_000, 20, STEP) });
  let s = await session(paused.walker, paused.me.jwt);
  assert.deepEqual([ms(s.started_at), s.ended_at, s.distance_mm, s.walking_seconds], [now - 49_000, null, 7000, 20]);
  sameAsWalk(s, (await storedWalks(paused.walker, paused.me.jwt))[0]);
  // Standing with weight on the walker and the wheels still does not end it or add to it.
  await send(paused.walker, { samples: seconds(now - 27_000, 20, { l: 12, r: 11, lc: 0, rc: 0 }) });
  s = await session(paused.walker, paused.me.jwt);
  assert.deepEqual([ms(s.started_at), s.ended_at, s.distance_mm], [now - 49_000, null, 7000]);

  // The same walk, stopped 75 seconds ago: the last session, with its end, its final distance and its length.
  const over = await rig();
  await send(over.walker, { samples: seconds(now - 94_000, 20, STEP) });
  s = await session(over.walker, over.me.jwt);
  assert.deepEqual([ms(s.started_at), ms(s.ended_at), s.distance_mm, s.walking_seconds], [now - 94_000, now - 75_000, 7000, 20]);
  const [walk] = await storedWalks(over.walker, over.me.jwt);
  sameAsWalk(s, walk);
  assert.equal(ms(s.ended_at), ms(walk.ended_at));

  // Events do not make or end a session: a sleep and a wake leave it as it is.
  await send(over.walker, { events: [{ t: iso(now - 60_000), type: "sleep", data: {} }, { t: iso(now - 5000), type: "wake", data: { source: "wheel" } }] });
  assert.deepEqual(await session(over.walker, over.me.jwt), s);
});

test("a late batch that joins two walks: the last session becomes the one joined walk", async () => {
  const T = wholeSecond() - 900_000;
  const { walker, me } = await rig();

  // Two sessions 85 seconds apart: T to T+14 and T+100 to T+114.
  await send(walker, { samples: [...seconds(T, 15, STEP), ...seconds(T + 100_000, 15, STEP)] });
  let s = await session(walker, me.jwt);
  assert.deepEqual([ms(s.started_at), ms(s.ended_at), s.distance_mm, s.walking_seconds], [T + 100_000, T + 114_000, 15 * 350, 15]);
  assert.equal((await storedWalks(walker, me.jwt)).length, 2);

  // The walker had been out of range: five walking seconds from the middle arrive late
  // (T+50 to T+54). The pauses are now 35 and 45 seconds, so it was one session all along.
  await send(walker, { samples: seconds(T + 50_000, 5, STEP) });
  s = await session(walker, me.jwt);
  assert.deepEqual([ms(s.started_at), ms(s.ended_at), s.distance_mm, s.walking_seconds], [T, T + 114_000, 35 * 350, 35]);
  const walks = await storedWalks(walker, me.jwt);
  assert.equal(walks.length, 1);
  sameAsWalk(s, walks[0]);
});

test("the gap and the minimum are read from app_config, not written into live_feed", async () => {
  const now = wholeSecond();
  const { rows: [was] } = await db.query("select walk_gap_seconds, min_walk_seconds from public.app_config");
  assert.deepEqual(was, { walk_gap_seconds: 60, min_walk_seconds: 10 });
  try {
    await db.query("update public.app_config set walk_gap_seconds = 20, min_walk_seconds = 5");
    // 6 walking seconds that stopped 30 seconds ago: with a minimum of 5 it is a session, and with
    // a gap of 20 it is over. With 10 and 60 it would be neither.
    const short = await rig();
    await send(short.walker, { samples: seconds(now - 35_000, 6, STEP) });
    const feed = await feedOf(short.walker, short.me.jwt);
    assert.equal(feed.walk_gap_seconds, 20);
    assert.deepEqual([ms(feed.session.started_at), ms(feed.session.ended_at), feed.session.distance_mm, feed.session.counted], [now - 35_000, now - 30_000, 2100, true]);
    // 4 walking seconds up to now: under the minimum of 5, so not counted yet.
    const starting = await rig();
    await send(starting.walker, { samples: seconds(now - 3000, 4, STEP) });
    const s = await session(starting.walker, starting.me.jwt);
    assert.deepEqual([s.ended_at, s.walking_seconds, s.counted], [null, 4, false]);
  } finally {
    await db.query("update public.app_config set walk_gap_seconds = $1, min_walk_seconds = $2", [was.walk_gap_seconds, was.min_walk_seconds]);
  }
});

test("another user's walker stays invisible, the answer keeps its keys, and the function still runs with the caller's rights", async () => {
  const now = wholeSecond();
  const { walker, me } = await rig();
  const theirs = await rig();
  await send(walker, { samples: seconds(now - 19_000, 20, STEP) });
  await send(theirs.walker, { samples: seconds(now - 600_000, 5, STEP) });

  // The keys an older web app reads are all there, with the same shapes.
  const feed = await feedOf(walker, me.jwt);
  assert.deepEqual(Object.keys(feed).sort(), ["last_seen_at", "live", "samples", "server_now", "session", "today", "walk", "walk_gap_seconds"]);
  assert.deepEqual(Object.keys(feed.session).sort(), ["counted", "distance_mm", "ended_at", "started_at", "walking_seconds"]);
  assert.deepEqual([typeof feed.session.started_at, feed.session.ended_at, typeof feed.session.distance_mm], ["string", null, "number"]);
  assert.deepEqual(Object.keys(feed.walk).sort(), ["distance_mm", "ended_at", "started_at", "walking_seconds"]);
  assert.equal(feed.session.distance_mm, 7000);

  // The other user: nothing at all of this walker, and nothing of it in their own walker's feed.
  const foreign = await rpc("live_feed", { p_walker: walker.id }, theirs.me.jwt);
  assert.equal(foreign.status, 200, foreign.text);
  assert.equal(foreign.json, null);
  const own = await feedOf(theirs.walker, theirs.me.jwt);
  assert.equal(own.session, null);   // their 5 seconds, long over, are not a session
  assert.equal(own.walk, null);
  assert.deepEqual(own.samples, []);
  // Nobody signed out can ask.
  const anon = await rpc("live_feed", { p_walker: walker.id });
  assert.ok(anon.status === 401 || anon.status === 403 || anon.status === 404, `${anon.status} ${anon.text}`);

  // Security invoker, one function of that name, not open to the public.
  const { rows } = await db.query(
    `select p.prosecdef, has_function_privilege('anon', p.oid, 'execute') as anon,
            has_function_privilege('authenticated', p.oid, 'execute') as authed
     from pg_proc p where p.proname = 'live_feed' and p.pronamespace = 'public'::regnamespace`);
  assert.deepEqual(rows, [{ prosecdef: false, anon: false, authed: true }]);
});
