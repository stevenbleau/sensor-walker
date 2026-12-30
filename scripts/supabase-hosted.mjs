#!/usr/bin/env node
// npm run supabase:hosted -- <any supabase CLI arguments>
//
// The same wrapper as scripts/supabase-local.mjs, with its working folder set to
// ~/.cache/sensor-walker/supabase-hosted. Commands for the HOSTED project (link, db push --remote,
// functions deploy, migration list --remote) go through this one, so the link to the hosted project
// never sits in the folder the local stack and its test runs share (supabase-workdir).
//
// The copy of supabase/ in that folder is refreshed from the repository before each command.
// Override the folder with SENSOR_WALKER_HOSTED_DIR.

import { homedir } from "node:os";
import { join } from "node:path";

export const hostedDir = () =>
  process.env.SENSOR_WALKER_HOSTED_DIR ?? join(homedir(), ".cache", "sensor-walker", "supabase-hosted");

// Local-stack commands have no business in the hosted folder, and a reset must never reach a hosted database.
const LOCAL_ONLY = { start: "npm run db:start", stop: "npm run db:stop", status: "npm run supabase -- status" };

const args = process.argv.slice(2);
if (LOCAL_ONLY[args[0]]) {
  console.error(`supabase:hosted: "${args[0]}" is for the local stack. Use \`${LOCAL_ONLY[args[0]]}\`.`);
  process.exit(1);
}
if (args[0] === "db" && args[1] === "reset") {
  console.error("supabase:hosted: \"db reset\" wipes a database and is not run from here. For the local stack: npm run db:reset");
  process.exit(1);
}

// supabase-local.mjs reads its folder when it is loaded, so set it first.
process.env.SENSOR_WALKER_STACK_DIR = hostedDir();
const { runSupabase } = await import("./supabase-local.mjs");
const result = runSupabase(args);
if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}
process.exit(result.status ?? 1);
