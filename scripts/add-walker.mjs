#!/usr/bin/env node
// npm run walker:add -- --label "Bench walker" --time-zone America/Chicago --wheel-sensors 1 --email you@example.com
//
// Adds a REAL walker (not flagged as simulated unless --simulated is given), generates its upload token, stores only the
// token's SHA-256 hash, lets one existing user see the walker, and prints ONCE the two lines to
// paste into firmware/include/secrets.h.
//
// Which project: the one the local environment file points at. That file is `.env.local` in the
// repository root (git-ignored; docs/hosted.md shows its two lines) and holds SUPABASE_URL and
// SUPABASE_SECRET_KEY.
// With no such file the script uses the local stack (`npm run db:start`).
//
// It never prints or writes the secret (service role) key, and never writes the token to any file.
// Plan section 9.

import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_ENV_FILE = join(repoRoot, [".env", "local"].join("."));

const USAGE = `Usage:
  npm run walker:add -- --label "<name>" --time-zone <IANA zone> --wheel-sensors <1|2> --email <user's email>

Options:
  --label                 What the walker is called in the app (1 to 80 characters). Not a person's name.
  --time-zone             For example America/Chicago. Days are grouped in this zone.
  --wheel-sensors         1 or 2: how many front wheels have a sensor. Must match WHEEL_SENSORS in firmware/include/config.h.
  --email                 An existing user's email. That user will see the walker in the web app.
  --distance-per-count    Millimeters per wheel count. Default 50, until the measured 10 m walk.
  --project-file <path>       Use this environment file instead of .env.local in the repository root.
  --simulated             Flag the walker as simulated: the web app then shows "Simulated data". For a walker
                          that only the live fake device will feed (npm run sim:live, docs/hosted.md).
`;

function fail(message) {
  console.error(`walker:add: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") { console.log(USAGE); process.exit(0); }
    if (!a.startsWith("--")) fail(`unexpected "${a}".\n\n${USAGE}`);
    const eq = a.indexOf("=");
    const key = eq === -1 ? a.slice(2) : a.slice(2, eq);
    if (key === "simulated" && eq === -1) { out.simulated = "true"; continue; }
    const value = eq === -1 ? argv[++i] : a.slice(eq + 1);
    if (value === undefined) fail(`--${key} needs a value.\n\n${USAGE}`);
    out[key] = value;
  }
  return out;
}

/** KEY=VALUE lines. Values are returned to the caller only; nothing is put in process.env or printed. */
function readEnvFile(file) {
  const out = {};
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || line.trim().startsWith("#")) continue;
    out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2");
  }
  return out;
}

function target(envFile, explicit) {
  if (existsSync(envFile)) {
    const env = readEnvFile(envFile);
    const url = env.SUPABASE_URL;
    const key = env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) fail(`${envFile} must define SUPABASE_URL and SUPABASE_SECRET_KEY (docs/hosted.md, "Environment files").`);
    if (!/^https?:\/\//.test(url)) fail(`SUPABASE_URL in ${envFile} must start with https://`);
    return { url: url.replace(/\/+$/, ""), key, from: envFile };
  }
  if (explicit) fail(`${envFile} does not exist.`);
  const r = spawnSync("node", [join(repoRoot, "scripts", "supabase-local.mjs"), "status", "-o", "json"], { encoding: "utf8", cwd: repoRoot });
  if (r.status !== 0) {
    fail("no environment file and the local stack is not running.\n" +
      "For a hosted project: make .env.local in the repository root (docs/hosted.md, \"Environment files\").\n" +
      "For the local stack: npm run db:start");
  }
  const s = JSON.parse(r.stdout);
  return { url: s.API_URL, key: s.SERVICE_ROLE_KEY, from: "the local stack (no .env.local found)" };
}

const args = parseArgs(process.argv.slice(2));
const label = (args.label ?? "").trim();
const timeZone = args["time-zone"];
const wheelSensors = Number(args["wheel-sensors"]);
const email = (args.email ?? "").trim().toLowerCase();
const distancePerCount = args["distance-per-count"] === undefined ? 50 : Number(args["distance-per-count"]);

if (!label || label.length > 80) fail(`--label is required, 1 to 80 characters.\n\n${USAGE}`);
if (!timeZone) fail(`--time-zone is required, for example America/Chicago.\n\n${USAGE}`);
try {
  new Intl.DateTimeFormat("en-US", { timeZone });
} catch {
  fail(`"${timeZone}" is not a time zone name. Use one like America/Chicago or Europe/Amsterdam.`);
}
if (wheelSensors !== 1 && wheelSensors !== 2) fail(`--wheel-sensors must be 1 or 2.\n\n${USAGE}`);
if (!/^[^@\s]+@[^@\s]+$/.test(email)) fail(`--email is required: the email of an existing user.\n\n${USAGE}`);
if (!(distancePerCount > 0)) fail("--distance-per-count must be a number above 0.");
if (args.simulated !== undefined && args.simulated !== "true" && args.simulated !== "false") fail("--simulated takes no value.");
const simulated = args.simulated === "true";

const t = target(args["project-file"] ? resolve(args["project-file"]) : DEFAULT_ENV_FILE, Boolean(args["project-file"]));
const isLocal = /^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(t.url + "/");
console.log(`Project: ${t.url}  (from ${t.from})`);

/** Never let a key leak through an error message. */
const clean = (text) => String(text ?? "").split(t.key).join("[secret key]");

// Plain HTTPS calls with the secret key: the auth admin API and the REST API.
async function call(path, { method = "GET", body } = {}) {
  let res;
  try {
    res = await fetch(`${t.url}${path}`, {
      method,
      headers: {
        apikey: t.key,
        authorization: `Bearer ${t.key}`,
        ...(body === undefined ? {} : { "content-type": "application/json", prefer: "return=representation" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (e) {
    return { ok: false, error: `could not reach ${t.url} (${clean(e.cause?.code ?? e.message)})` };
  }
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch { /* leave null */ }
  if (!res.ok) return { ok: false, error: `${res.status} ${clean(json?.message ?? json?.msg ?? json?.error ?? text).slice(0, 300)}` };
  return { ok: true, json };
}

// 1. The user must already exist. Public sign-up is off; the owner adds users (docs/hosted.md).
let userId = null;
for (let page = 1; page <= 50 && !userId; page++) {
  const r = await call(`/auth/v1/admin/users?page=${page}&per_page=200`);
  if (!r.ok) fail(`could not list users: ${r.error}. Is the secret key in the environment file right?`);
  const users = r.json?.users ?? [];
  userId = users.find((u) => (u.email ?? "").toLowerCase() === email)?.id ?? null;
  if (users.length < 200) break;
}
if (!userId) fail(`no user with the email ${email}. Add the user first (docs/hosted.md, "First user"). Nothing was created.`);

// 2. One walker per label, so a second run does not quietly make a twin.
const existing = await call(`/rest/v1/walkers?select=id&label=eq.${encodeURIComponent(label)}`);
if (!existing.ok) fail(`could not read walkers: ${existing.error}. Are the migrations applied to this project?`);
if (existing.json.length) fail(`a walker labeled "${label}" already exists. Choose another label. Nothing was created.`);

// 3. The token: random, shown once below, and only its hash stored.
const token = randomBytes(32).toString("hex");
const tokenHash = createHash("sha256").update(token).digest("hex");

const made = await call("/rest/v1/walkers?select=id,is_simulated", {
  method: "POST",
  body: {
    label, time_zone: timeZone, token_hash: tokenHash, wheel_sensors: wheelSensors, distance_per_count_mm: distancePerCount,
    ...(simulated ? { is_simulated: true } : {}),
  },
});
if (!made.ok || !made.json?.[0]?.id) fail(`could not add the walker: ${made.error ?? "no row came back"}`);
const walker = made.json[0];

const access = await call("/rest/v1/walker_access", { method: "POST", body: { user_id: userId, walker_id: walker.id } });
if (!access.ok) {
  await call(`/rest/v1/walkers?id=eq.${walker.id}`, { method: "DELETE" });
  fail(`could not link the walker to ${email}: ${access.error}. The walker was removed again.`);
}

console.log(`
Walker added: "${label}"
  id             ${walker.id}
  time zone      ${timeZone}
  wheel sensors  ${wheelSensors}
  simulated      ${walker.is_simulated ? "yes" : "no"}
  visible to     ${email}

${simulated
    ? `This walker is flagged as simulated: the web app shows "Simulated data" for it.
To feed it with the live fake device, save the token below (the 64 characters between the quotes)
as the only line of a file outside the repository, then:
  npm run sim:live -- --url ${t.url} --token-file <that file> --wheel-sensors ${wheelSensors}
The token is shown only now. It is not saved anywhere: only its hash is in the database.`
    : `Paste these two lines into firmware/include/secrets.h, replacing the two example lines there.
The token is shown only now. It is not saved anywhere: only its hash is in the database.
If you lose it, delete this walker and add a new one.`}

#define SUPABASE_URL "${t.url}"
#define WALKER_TOKEN "${token}"
`);
if (isLocal && !simulated) {
  console.log("Note: this is the LOCAL stack. The firmware only uploads over https, so a real board cannot\n" +
    "reach it. Use a hosted project for the bench test (docs/hosted.md).\n");
}
if (wheelSensors !== 1 && !simulated) {
  console.log("Reminder: set WHEEL_SENSORS to 2 in firmware/include/config.h to match.\n");
}
