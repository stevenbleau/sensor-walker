// Acceptance check 3: a wrong token is rejected.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { batch, connect, createWalker, ingest, seconds, sha256Hex, stack, utcMidnightDaysAgo } from "./helpers.mjs";

let db;
before(async () => { db = await connect(); });
after(async () => { await db.end(); });

const start = utcMidnightDaysAgo(1) + 8 * 3_600_000;
const body = () => batch({ samples: seconds(start, 30, { l: 9.5, r: 8.5, lc: 9, rc: 9 }) });

async function rowCounts() {
  const { rows } = await db.query(
    `select (select count(*) from public.samples)::int as samples,
            (select count(*) from public.events)::int as events,
            (select count(*) from public.minute_summaries)::int as minutes,
            (select count(*) from public.walks)::int as walks`,
  );
  return rows[0];
}

test("a wrong token is rejected and nothing is written", async () => {
  const walker = await createWalker(db);
  const before = await rowCounts();

  const wrong = await ingest(randomBytes(32).toString("hex"), body());
  assert.equal(wrong.status, 401, wrong.text);
  assert.equal(wrong.json.accepted, undefined);

  // One character off the real token.
  const near = walker.token.slice(0, -1) + (walker.token.endsWith("0") ? "1" : "0");
  assert.equal((await ingest(near, body())).status, 401);

  // The stored hash is not a token.
  assert.equal((await ingest(sha256Hex(walker.token), body())).status, 401);

  // No token, and an empty one.
  assert.equal((await ingest(null, body())).status, 401);
  assert.equal((await ingest("", body())).status, 401);

  assert.deepEqual(await rowCounts(), before);
  const { rows } = await db.query("select last_seen_at from public.walkers where id = $1", [walker.id]);
  assert.equal(rows[0].last_seen_at, null);
});

test("a logged-in app key is not a walker token", async () => {
  const before = await rowCounts();
  const res = await ingest(null, body(), {
    headers: { apikey: stack().ANON_KEY, authorization: `Bearer ${stack().ANON_KEY}` },
  });
  assert.equal(res.status, 401, res.text);
  assert.deepEqual(await rowCounts(), before);
});

test("the right token is accepted, and only its hash is stored", async () => {
  const walker = await createWalker(db);
  const res = await ingest(walker.token, body());
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(res.json, { accepted: 30, commands: [] });

  const { rows } = await db.query("select * from public.walkers where id = $1", [walker.id]);
  assert.equal(rows[0].token_hash, sha256Hex(walker.token));
  // The SQL in docs/database.md for adding a walker by hand gives the same hash.
  const sql = await db.query("select encode(sha256($1::text::bytea), 'hex') as h", [walker.token]);
  assert.equal(sql.rows[0].h, rows[0].token_hash);
  assert.ok(!JSON.stringify(rows[0]).includes(walker.token), "the token itself must not be stored");
  assert.ok(rows[0].last_seen_at instanceof Date);
  assert.equal(rows[0].firmware_version, "0.1.0-test");
});

test("a token writes only to its own walker", async () => {
  const a = await createWalker(db);
  const b = await createWalker(db);
  assert.equal((await ingest(a.token, body())).status, 200);
  const { rows } = await db.query(
    "select walker_id, count(*)::int as n from public.samples where walker_id = any($1) group by 1",
    [[a.id, b.id]],
  );
  assert.deepEqual(rows, [{ walker_id: a.id, n: 30 }]);
});
