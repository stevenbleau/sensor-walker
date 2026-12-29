#!/usr/bin/env node
// npm run sim:delete
// Removes everything simulated from the LOCAL database: every walker flagged is_simulated with all
// of its rows, the simulated login, and the simulator's local files. Nothing else is touched.

import { existsSync, rmSync } from "node:fs";
import { deleteSimulatedUsers, localPath } from "./lib/login.mjs";
import { connect } from "./lib/stack.mjs";

const db = await connect();
try {
  const { rows } = await db.query("select public.delete_simulated_walkers() as n");
  const users = await deleteSimulatedUsers(db);
  for (const name of ["manifest.json", "device-ledger.json"]) {
    if (existsSync(localPath(name))) rmSync(localPath(name));
  }
  console.log(`Deleted ${rows[0].n} simulated walker(s) with all their data, and ${users} simulated login(s).`);
} finally {
  await db.end();
}
