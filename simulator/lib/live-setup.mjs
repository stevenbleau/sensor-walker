// Where a live fake device sends, made ready (I/O). Shared by `npm run sim:live` and `npm run sim:gui`.
//   local:  the simulated walker of the saved login (or --walker); a fresh token is set on it
//   remote: the address and token the caller gave
// Throws an Error with a message for the person at the terminal.

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { device as deviceCfg } from "../config.mjs";

/**
 * @param target   resolveTarget() output
 * @param command  "sim:live" or "sim:gui", for the messages
 * @returns {url, token, wheelSensors, label, distancePerCountMm}
 */
export async function prepareTarget(target, command) {
  if (target.mode !== "local") {
    // A device does not know its walker's row. The distance per count is the plan's value until measured.
    return { url: target.url, token: target.token, wheelSensors: target.wheelSensors, label: `the walker whose token is in ${target.tokenFrom}`, distancePerCountMm: deviceCfg.distancePerCountMm };
  }
  // The local stack: we are the owner here, so the walker's token can simply be set. Only for a
  // walker flagged as simulated.
  const { connect, sha256Hex, stack } = await import("./stack.mjs");
  const { loginFile } = await import("./login.mjs");
  let walkerId = target.walkerId;
  if (!walkerId) {
    try {
      walkerId = JSON.parse(readFileSync(loginFile, "utf8")).walker_id;
    } catch { /* handled below */ }
    if (!walkerId) throw new Error("no simulated walker yet. Run `npm run sim:year` first (it makes the walker and the local login).");
  }
  const db = await connect();
  try {
    const { rows } = await db.query(
      "select id, label, is_simulated, wheel_sensors, distance_per_count_mm from public.walkers where id::text = $1", [walkerId]);
    if (!rows.length) throw new Error("the saved login's walker is not in the local database. Run `npm run sim:year` first.");
    if (!rows[0].is_simulated) throw new Error(`the walker "${rows[0].label}" is not flagged as simulated. ${command} only feeds simulated walkers on the local stack.`);
    const token = randomBytes(32).toString("hex");
    await db.query("update public.walkers set token_hash = $2 where id = $1", [rows[0].id, sha256Hex(token)]);
    return {
      url: `${stack().FUNCTIONS_URL}/ingest`,
      token,
      wheelSensors: target.wheelSensors ?? rows[0].wheel_sensors,
      label: `"${rows[0].label}" on the local stack`,
      distancePerCountMm: Number(rows[0].distance_per_count_mm),
    };
  } finally {
    await db.end();
  }
}
