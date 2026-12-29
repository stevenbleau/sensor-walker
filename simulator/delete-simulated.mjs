#!/usr/bin/env node
// npm run sim:delete
// Removes everything simulated from the LOCAL database: every walker flagged is_simulated with all
// of its rows, the simulated login, and the simulator's manifest and ledger files. Nothing else is touched.
//
// The login's saved password is kept (in simulator/.local/login.json), so the next `npm run sim:year`
// brings back the same email and password. To forget it as well:
//   npm run sim:delete -- --forget-login

import { existsSync, rmSync } from "node:fs";
import { deleteSimulatedUsers, localPath } from "./lib/login.mjs";
import { connect } from "./lib/stack.mjs";

const db = await connect();
try {
  const { rows } = await db.query("select public.delete_simulated_walkers() as n");
  const forgetLogin = process.argv.includes("--forget-login");
  const users = await deleteSimulatedUsers(db, { forgetLogin });
  for (const name of ["manifest.json", "device-ledger.json"]) {
    if (existsSync(localPath(name))) rmSync(localPath(name));
  }
  console.log(`Deleted ${rows[0].n} simulated walker(s) with all their data, and ${users} simulated login(s).`);
  console.log(forgetLogin ? "The saved password was removed too." : "The saved password was kept: the next `npm run sim:year` makes the same login again.");
} finally {
  await db.end();
}
