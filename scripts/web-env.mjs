#!/usr/bin/env node
// Writes web/.env.local for the LOCAL Supabase stack: the API address and the PUBLIC key.
// The public (publishable/anon) key is meant to be in the web app (plan section 9).
// The secret (service role) key is never written anywhere by this script.
//
// Usage: node scripts/web-env.mjs      (the stack must be running: npm run db:start)

import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const r = spawnSync("node", [join(repoRoot, "scripts", "supabase-local.mjs"), "status", "-o", "json"], { encoding: "utf8", cwd: repoRoot });
if (r.status !== 0) {
  console.error("The local Supabase stack is not running. Run `npm run db:start` first.\n" + r.stderr);
  process.exit(1);
}
const s = JSON.parse(r.stdout);
if (!/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(s.API_URL)) {
  console.error("This script only writes settings for the local stack. Refusing this address.");
  process.exit(1);
}
const publicKey = s.PUBLISHABLE_KEY || s.ANON_KEY;
const file = join(repoRoot, "web", [".env", "local"].join("."));
writeFileSync(file, [
  "# Written by scripts/web-env.mjs for the local Supabase stack. Git-ignored. Public values only.",
  `VITE_SUPABASE_URL=${s.API_URL}`,
  `VITE_SUPABASE_PUBLISHABLE_KEY=${publicKey}`,
  "",
].join("\n"));
console.log(`Wrote ${file} (local API address and the public key).`);
