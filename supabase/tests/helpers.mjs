// Shared helpers for the milestone 1 tests. They talk to the local stack only.
// Keys are read from `supabase status` at run time and are never written to disk.

import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

let cachedStack;
export function stack() {
  if (cachedStack) return cachedStack;
  const r = spawnSync("node", [join(repoRoot, "scripts", "supabase-local.mjs"), "status", "-o", "json"], {
    encoding: "utf8",
    cwd: repoRoot,
  });
  if (r.status !== 0) {
    throw new Error("The local Supabase stack is not running. Run `npm run db:start` first.\n" + r.stderr);
  }
  const s = JSON.parse(r.stdout);
  if (!/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(s.API_URL)) {
    throw new Error(`Refusing to run tests against a non-local stack: ${s.API_URL}`);
  }
  cachedStack = s;
  return s;
}

export async function connect() {
  const client = new pg.Client({ connectionString: stack().DB_URL });
  await client.connect();
  return client;
}

export function sha256Hex(text) {
  return createHash("sha256").update(text).digest("hex");
}

/** Creates a walker the way the owner would: a random token, only its hash stored. */
export async function createWalker(db, { label = "test walker", timeZone = "UTC", distancePerCountMm = 50, wheelSensors } = {}) {
  const token = randomBytes(32).toString("hex");
  // wheelSensors left out: the column's default (2) applies, as for every walker before milestone 4.
  const { rows } = await db.query(
    `insert into public.walkers (label, time_zone, token_hash, distance_per_count_mm, wheel_sensors)
     values ($1, $2, $3, $4, coalesce($5, 2)) returning id`,
    [`${label} ${randomBytes(3).toString("hex")}`, timeZone, sha256Hex(token), distancePerCountMm, wheelSensors ?? null],
  );
  return { id: rows[0].id, token };
}

export async function ingest(token, body, { headers = {} } = {}) {
  const res = await fetch(`${stack().FUNCTIONS_URL}/ingest`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token === null ? {} : { "x-walker-token": token }), ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch { /* leave null */ }
  return { status: res.status, json, text };
}

export function batch({ samples = [], events = [], commandResults = [] } = {}) {
  return {
    firmware: "0.1.0-test",
    sent_at: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
    samples,
    events,
    command_results: commandResults,
  };
}

export function iso(ms) {
  return new Date(ms).toISOString().replace(".000Z", "Z");
}

/** n one-second samples starting at startMs. `each` may be an object or a function of the index. */
export function seconds(startMs, n, each) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const v = typeof each === "function" ? each(i) : each;
    out.push({ t: iso(startMs + i * 1000), l: v.l, r: v.r, lc: v.lc, rc: v.rc });
  }
  return out;
}

/** Midnight UTC, `daysAgo` days before today. Tests use recent days so samples are inside retention. */
export function utcMidnightDaysAgo(daysAgo) {
  const now = new Date();
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - daysAgo * 86_400_000;
}

export function dateString(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

// ---- Auth and REST, as the web app will use them (public anon key + a user's session) ----

export async function createUser() {
  const s = stack();
  const email = `user-${randomBytes(6).toString("hex")}@example.test`;
  const password = randomBytes(12).toString("hex");
  const res = await fetch(`${s.API_URL}/auth/v1/admin/users`, {
    method: "POST",
    headers: { "content-type": "application/json", apikey: s.SERVICE_ROLE_KEY, authorization: `Bearer ${s.SERVICE_ROLE_KEY}` },
    body: JSON.stringify({ email, password, email_confirm: true }),
  });
  if (!res.ok) throw new Error(`could not create test user: ${res.status} ${await res.text()}`);
  const user = await res.json();
  const login = await fetch(`${s.API_URL}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { "content-type": "application/json", apikey: s.ANON_KEY },
    body: JSON.stringify({ email, password }),
  });
  if (!login.ok) throw new Error(`could not sign in test user: ${login.status} ${await login.text()}`);
  const session = await login.json();
  return { id: user.id, email, jwt: session.access_token };
}

/** REST call with the public key. Pass a user's jwt to act as that user; omit it to act as anonymous. */
export async function rest(path, { jwt, method = "GET", body, headers = {} } = {}) {
  const s = stack();
  const res = await fetch(`${s.REST_URL}/${path}`, {
    method,
    headers: {
      apikey: s.ANON_KEY,
      authorization: `Bearer ${jwt ?? s.ANON_KEY}`,
      ...(body === undefined ? {} : { "content-type": "application/json", prefer: "return=representation" }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch { /* leave null */ }
  return { status: res.status, ok: res.ok, json, text };
}

export async function grantAccess(db, userId, walkerId) {
  await db.query("insert into public.walker_access (user_id, walker_id) values ($1, $2)", [userId, walkerId]);
}

/** Everything a resend could change, in a stable order (walk IDs are left out: they are not totals). */
export async function totals(db, walkerId) {
  const q = async (sql) => (await db.query(sql, [walkerId])).rows;
  return {
    samples: await q(`select count(*)::int as n, coalesce(sum(lc), 0)::int as lc, coalesce(sum(rc), 0)::int as rc,
                             coalesce(sum(l::float8), 0) as l, coalesce(sum(r::float8), 0) as r
                      from public.samples where walker_id = $1`),
    minutes: await q(`select minute_start, active_seconds, walking_seconds, weight_sum_left_lb, weight_sum_right_lb,
                             peak_weight_lb, distance_mm
                      from public.minute_summaries where walker_id = $1 order by minute_start`),
    walks: await q(`select started_at, ended_at, walking_seconds, weight_sum_lb, peak_weight_lb, distance_mm
                    from public.walks where walker_id = $1 order by started_at`),
    days: await q(`select day::text, active_seconds, walking_seconds, weight_sum_left_lb, weight_sum_right_lb,
                          peak_weight_lb, distance_mm, avg_weight_lb, avg_speed_mm_per_s, enough_data
                   from public.daily_summaries where walker_id = $1 order by day`),
    events: await q(`select t, type, data from public.events where walker_id = $1 order by t, type`),
  };
}

export async function day(db, walkerId, dayString) {
  const { rows } = await db.query(
    "select * from public.daily_summaries where walker_id = $1 and day = $2::date",
    [walkerId, dayString],
  );
  return rows[0] ?? null;
}
