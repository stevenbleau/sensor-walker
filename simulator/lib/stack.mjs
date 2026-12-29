// Talking to the LOCAL Supabase stack (I/O). The simulator refuses anything that is not local.
// Keys are read from `supabase status` at run time and are never written to disk, except the
// public anon key, which goes into the git-ignored login file for the web app.

import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

const LOCAL = /^(https?|postgres(ql)?):\/\/([^@/]*@)?(127\.0\.0\.1|localhost)[:/]/;

let cached;
export function stack() {
  if (cached) return cached;
  const r = spawnSync("node", [join(repoRoot, "scripts", "supabase-local.mjs"), "status", "-o", "json"], {
    encoding: "utf8", cwd: repoRoot,
  });
  if (r.status !== 0) {
    throw new Error("The local Supabase stack is not running. Run `npm run db:start` first.\n" + r.stderr);
  }
  const s = JSON.parse(r.stdout);
  for (const url of [s.API_URL, s.DB_URL]) {
    if (!LOCAL.test(url)) throw new Error("The simulator only runs against the local stack. Refusing this address.");
  }
  cached = s;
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

/** A walker flagged as simulated. The token is returned to the caller and only its hash is stored. */
export async function createSimulatedWalker(db, { label, timeZone, distancePerCountMm = 50 }) {
  const token = randomBytes(32).toString("hex");
  const { rows } = await db.query(
    `insert into public.walkers (label, time_zone, token_hash, distance_per_count_mm, is_simulated)
     values ($1, $2, $3, $4, true) returning id`,
    [label, timeZone, sha256Hex(token), distancePerCountMm],
  );
  return { id: rows[0].id, token, label, timeZone, distancePerCountMm };
}

/** One upload to the ingest function, exactly as the firmware will send it. */
export async function postIngest(token, body) {
  const res = await fetch(`${stack().FUNCTIONS_URL}/ingest`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-walker-token": token },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch { /* leave null */ }
  return { status: res.status, json, text };
}

/** Auth admin API (service role). Used only to make and remove the simulated login. */
export async function authAdmin(path, { method = "GET", body } = {}) {
  const s = stack();
  const res = await fetch(`${s.API_URL}/auth/v1/admin/${path}`, {
    method,
    headers: { "content-type": "application/json", apikey: s.SERVICE_ROLE_KEY, authorization: `Bearer ${s.SERVICE_ROLE_KEY}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`auth admin ${method} ${path} failed: ${res.status} ${text}`);
  return text ? JSON.parse(text) : null;
}
