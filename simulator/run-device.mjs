#!/usr/bin/env node
// npm run sim:device
// Plays the fake device scenario (offline gap, late backlog, lost reply and resend, two zero commands)
// against the LOCAL stack, on a new walker flagged is_simulated. Prints the device's ledger next to
// what the database holds, and writes the ledger to simulator/.local/device-ledger.json.

import { mkdirSync, writeFileSync } from "node:fs";
import { definitions, device as deviceCfg } from "./config.mjs";
import { averageWeight, summarizeByDay } from "./lib/definitions.mjs";
import { localPath } from "./lib/login.mjs";
import { runOfflineResend } from "./lib/run-scenario.mjs";
import { connect } from "./lib/stack.mjs";
import { iso } from "./lib/time.mjs";

const db = await connect();
let mismatch = false;
try {
  const run = await runOfflineResend(db);
  const { ledger, network, walker } = run;
  const expected = summarizeByDay(ledger.samples, definitions, deviceCfg.distancePerCountMm, walker.timeZone);
  const { rows } = await db.query(
    `select day::text, walking_seconds, avg_weight_lb, distance_mm from public.daily_summaries where walker_id = $1 order by day`,
    [walker.id]);
  const { rows: [stored] } = await db.query("select count(*)::int as n from public.samples where walker_id = $1", [walker.id]);

  console.log(`SIMULATED DATA. Walker "${walker.label}" (${walker.id})`);
  console.log(`Uploads tried: ${network.length}. Never reached the server (offline): ${network.filter((n) => n.mode === "offline").length}. ` +
    `Reached it but the reply was lost (then resent): ${network.filter((n) => n.mode === "lost_reply").length}.`);
  console.log(`Samples recorded by the device: ${ledger.samples.length}. Stored in the database: ${stored.n}.`);
  console.log("Day          walking s (device / database)   average lb (device / database)");
  for (const [day, total] of expected) {
    const row = rows.find((r) => r.day === day);
    const avg = averageWeight(total);
    console.log(`${day}   ${String(total.walking_seconds).padStart(6)} / ${String(row?.walking_seconds ?? "none").padEnd(6)}` +
      `                 ${avg?.toFixed(2)} / ${row ? Number(row.avg_weight_lb).toFixed(2) : "none"}`);
    if (!row || row.walking_seconds !== total.walking_seconds || Math.abs(Number(row.avg_weight_lb) - avg) > 1e-6) mismatch = true;
  }
  if (stored.n !== ledger.samples.length || rows.length !== expected.size) mismatch = true;
  for (const c of ledger.commands) console.log(`Command ${c.type}: ${c.status} ${JSON.stringify(c.result)}`);

  mkdirSync(localPath(""), { recursive: true });
  writeFileSync(localPath("device-ledger.json"), JSON.stringify({
    simulated: true,
    walker: { id: walker.id, label: walker.label, time_zone: walker.timeZone },
    samples: ledger.samples.map((s) => ({ ...s, t: iso(s.t) })),
    events: ledger.events.map((e) => ({ ...e, t: iso(e.t) })),
    uploads: ledger.uploads.map((u) => ({ ...u, t: iso(u.t) })),
    commands: ledger.commands.map((c) => ({ ...c, t: iso(c.t) })),
    network: network.map((n) => ({ t: iso(n.t), mode: n.mode, delivered: n.delivered, status: n.status, samples: n.samples.length })),
  }, null, 1) + "\n");
  console.log(mismatch ? "MISMATCH between the ledger and the database." : "The database matches the ledger.");
  console.log(`Ledger: ${localPath("device-ledger.json")}. Remove everything simulated with: npm run sim:delete`);
} finally {
  await db.end();
}
process.exit(mismatch ? 1 : 0);
