#!/usr/bin/env node
// npm run sim:year [-- --seed 123]
// Fills the LOCAL database with one year of simulated history for one walker, flagged is_simulated,
// and makes the local login. Writes simulator/.local/manifest.json and simulator/.local/login.json.

import { averageWeight } from "./lib/definitions.mjs";
import { definitions, device, history } from "./config.mjs";
import { loadHistory, manifestFile } from "./lib/load-history.mjs";
import { loginFile } from "./lib/login.mjs";
import { connect } from "./lib/stack.mjs";

const args = process.argv.slice(2);
const cfg = { ...history };
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--seed" && /^\d+$/.test(args[i + 1] ?? "")) cfg.seed = Number(args[++i]);
  else {
    console.error("usage: npm run sim:year [-- --seed <whole number>]");
    process.exit(2);
  }
}

const started = Date.now();
const db = await connect();
try {
  console.log(`Generating ${cfg.days} days of SIMULATED history, seed ${cfg.seed} ...`);
  const m = await loadHistory(db, { cfg, defs: definitions, deviceCfg: device, log: console.log });
  const first = m.days.find((d) => d.enough_data);
  const last = [...m.days].reverse().find((d) => d.enough_data);
  console.log(`
SIMULATED DATA. Walker "${m.walker.label}" (${m.walker.id}), ${m.start_date} to ${m.end_date}, ${m.walker.time_zone}.
  Trend written down: ${m.trend.start_lb} lb falling to ${m.trend.end_lb} lb (${m.trend.slope_lb_per_day.toFixed(4)} lb a day).
  First full day ${first.date}: ${averageWeight(first).toFixed(1)} lb. Last full day ${last.date}: ${averageWeight(last).toFixed(1)} lb.
  ${m.quiet_days.length} quiet days, ${m.missing_days.length} missing days, ${m.totals.walks} walks, ${(m.totals.walking_seconds / 3600).toFixed(1)} hours of walking.
  ${m.retention.samples} per-second samples generated: ${m.retention.direct_days} days loaded directly and rebuilt,
  ${m.retention.ingest_days} days sent through ingest in ${m.retention.ingest_requests} uploads, ${m.retention.purged_samples} old samples purged.
  Manifest: ${manifestFile}
  Login for the web app (local only): ${loginFile}
  Took ${((Date.now() - started) / 1000).toFixed(0)} s. Remove everything simulated with: npm run sim:delete`);
} finally {
  await db.end();
}
