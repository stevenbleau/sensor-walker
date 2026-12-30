#!/usr/bin/env node
// Plan section 9: "Add a check that fails if a secret key appears in the built web app."
//
// Scans every file in web/dist. It fails (exit 1) on:
//   - a Supabase secret key (sb_secret_…),
//   - any JWT whose payload says role "service_role" (the legacy service role key, whatever project made it),
//   - the running local stack's own secret values (service role key, secret key, JWT secret, database URL),
//   - a private key block, or a variable that is named like a secret key and has a value.
// The public (publishable/anon) key is meant to be in the web app and is not reported.
//
// Usage: node scripts/check-web-secrets.mjs [folder] [--patterns-only]     (default folder: web/dist)
// --patterns-only does not ask a local stack for its secret values (there is none where the site
// is built for publishing, .github/workflows/pages.yml).

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function files(dir) {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

function jwtRole(token) {
  try {
    const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
    return typeof payload.role === "string" ? payload.role : null;
  } catch {
    return null;
  }
}

/** Every secret found under `dir`. `known` is a list of {name, value} to look for literally. */
export function scan(dir, known = []) {
  const found = [];
  for (const file of files(dir)) {
    const text = readFileSync(file).toString("latin1");
    const where = relative(dir, file);
    const add = (what) => found.push({ file: where, what });

    if (/sb_secret_[A-Za-z0-9_-]{8,}/.test(text)) add("a Supabase secret key (sb_secret_…)");
    for (const m of text.matchAll(/eyJ[A-Za-z0-9_-]{5,}\.eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{10,}/g)) {
      const role = jwtRole(m[0]);
      if (role && role !== "anon") add(`a key (JWT) with role "${role}"`);
    }
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)) add("a private key");
    if (/(SERVICE_ROLE_KEY|SUPABASE_SECRET_KEY|JWT_SECRET|WALKER_TOKEN)["']?\s*[:=]\s*["'][^"']{8,}["']/.test(text)) {
      add("a variable named like a secret key, with a value");
    }
    for (const k of known) {
      if (k.value && k.value.length >= 12 && text.includes(k.value)) add(`the local stack's ${k.name}`);
    }
  }
  return found;
}

/** The running local stack's secret values, or [] when it is not running. */
export function localStackSecrets() {
  const r = spawnSync("node", [join(repoRoot, "scripts", "supabase-local.mjs"), "status", "-o", "json"], { encoding: "utf8", cwd: repoRoot });
  if (r.status !== 0) return [];
  try {
    const s = JSON.parse(r.stdout);
    return [
      { name: "service role key", value: s.SERVICE_ROLE_KEY },
      { name: "secret key", value: s.SECRET_KEY },
      { name: "JWT secret", value: s.JWT_SECRET },
      { name: "database URL", value: s.DB_URL },
    ].filter((k) => k.value);
  } catch {
    return [];
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const patternsOnly = argv.includes("--patterns-only");
  const dir = resolve(argv.find((a) => !a.startsWith("--")) ?? join(repoRoot, "web", "dist"));
  if (!existsSync(dir)) {
    console.error(`${dir} does not exist. Build the web app first: npm run web:build`);
    process.exit(1);
  }
  const known = patternsOnly ? [] : localStackSecrets();
  const found = scan(dir, known);
  if (found.length) {
    console.error("SECRET FOUND in the built web app. Do not publish this build.");
    for (const f of found) console.error(`  ${f.file}: ${f.what}`);
    process.exit(1);
  }
  console.log(`No secret key in ${relative(repoRoot, dir)} (${files(dir).length} files checked` +
    `${known.length ? ", including the local stack's own secret values" : patternsOnly ? "; patterns only" : "; the local stack is not running, so only patterns were checked"}).`);
}
