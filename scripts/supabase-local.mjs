#!/usr/bin/env node
// Runs the project-local Supabase CLI against a copy of supabase/ kept outside the repository.
//
// Why: the edge runtime container bind-mounts supabase/functions. When the repository sits in
// iCloud Drive, Docker Desktop's file sharing hangs on that path and jams the whole Docker daemon
// (seen 2026-12-28, Docker 28.0.4, CLI 3.8.0). A copy under ~/.cache mounts normally.
// The copy is refreshed on every run, so the repository stays the only source of truth.
//
// Usage: node scripts/supabase-local.mjs <any supabase CLI arguments>
// Override the copy's location with SENSOR_WALKER_STACK_DIR.

import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const stackDir = process.env.SENSOR_WALKER_STACK_DIR ??
  join(homedir(), ".cache", "sensor-walker", "supabase-workdir");

// Everything the CLI reads. supabase/.temp (CLI state) is left alone in the copy.
const SYNCED = ["config.jsonc", "migrations", "functions"];
// Commands that only look at running containers do not need a fresh copy.
const NO_SYNC = new Set(["status", "stop", "--help", "--version"]);

function sameFile(a, b) {
  if (!existsSync(b) || !statSync(b).isFile()) return false;
  return readFileSync(a).equals(readFileSync(b));
}

// Mirrors in place. Directories are never deleted and recreated, because the running edge
// runtime has supabase/functions bind-mounted and would be left holding a removed folder.
function mirror(from, to) {
  if (statSync(from).isDirectory()) {
    if (existsSync(to) && !statSync(to).isDirectory()) rmSync(to);
    mkdirSync(to, { recursive: true });
    const wanted = new Set(readdirSync(from));
    for (const name of readdirSync(to)) {
      if (!wanted.has(name)) rmSync(join(to, name), { recursive: true });
    }
    for (const name of wanted) mirror(join(from, name), join(to, name));
  } else if (!sameFile(from, to)) {
    if (existsSync(to) && statSync(to).isDirectory()) rmSync(to, { recursive: true });
    copyFileSync(from, to);
  }
}

export function syncStackDir() {
  if (stackDir.includes("Mobile Documents")) {
    throw new Error(`SENSOR_WALKER_STACK_DIR must be outside iCloud Drive: ${stackDir}`);
  }
  const target = join(stackDir, "supabase");
  mkdirSync(target, { recursive: true });
  for (const name of SYNCED) {
    const from = join(repoRoot, "supabase", name);
    const to = join(target, name);
    if (existsSync(from)) mirror(from, to);
    else if (existsSync(to)) rmSync(to, { recursive: true });
  }
}

export function runSupabase(args, options = {}) {
  if (!NO_SYNC.has(args[0])) syncStackDir();
  // SENSOR_WALKER_SUPABASE_CLI lets a test put a stand-in in the CLI's place.
  const cli = process.env.SENSOR_WALKER_SUPABASE_CLI ?? join(repoRoot, "node_modules", ".bin", "supabase");
  if (!existsSync(cli)) throw new Error("Supabase CLI is not installed. Run `npm install` first.");
  return spawnSync(cli, ["--workdir", stackDir, ...args], { stdio: "inherit", ...options });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = runSupabase(process.argv.slice(2));
  if (result.error) {
    console.error(result.error.message);
    process.exit(1);
  }
  process.exit(result.status ?? 1);
}
