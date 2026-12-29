// Puts the generated year into the local database (I/O). See docs/simulator.md, "How a year gets in".
//
// The simulator never computes or inserts a summary. Every minute, walk and day is built by the
// database's own code from per-second samples:
//   - days ingest would still store (inside the retention period): sent to the `ingest` function,
//     in 5-minute batches, exactly as a device sends them;
//   - older days (ingest drops samples that old): the per-second samples are put in `samples`
//     directly, then `rebuild_summaries` runs for that day, which is the function ingest runs;
//   - then `purge_old_samples` removes the old per-second samples, as retention would have.

import { mkdirSync, writeFileSync } from "node:fs";
import { generateDays, manifestDay, toUploads, trendDescription } from "./history.mjs";
import { ensureLogin, localPath } from "./login.mjs";
import { createSimulatedWalker, postIngest } from "./stack.mjs";
import { addDays, iso, localDate, localMidnightUtc } from "./time.mjs";

export const manifestFile = localPath("manifest.json");

async function loadDirect(db, walkerId, day) {
  await db.query("begin");
  try {
    await db.query(
      `insert into public.samples (walker_id, t, l, r, lc, rc)
       select $1, to_timestamp(x.t), x.l, x.r, x.lc, x.rc
       from unnest($2::bigint[], $3::real[], $4::real[], $5::smallint[], $6::smallint[]) as x(t, l, r, lc, rc)`,
      [walkerId, day.samples.map((s) => s.t / 1000), day.samples.map((s) => s.l), day.samples.map((s) => s.r),
        day.samples.map((s) => s.lc), day.samples.map((s) => s.rc)],
    );
    if (day.events.length) {
      await db.query(
        `insert into public.events (walker_id, t, type, data)
         select $1, to_timestamp(x.t), x.type, x.data::jsonb
         from unnest($2::bigint[], $3::text[], $4::text[]) as x(t, type, data)
         on conflict (walker_id, t, type) do nothing`,
        [walkerId, day.events.map((e) => e.t / 1000), day.events.map((e) => e.type), day.events.map((e) => JSON.stringify(e.data))],
      );
    }
    if (day.samples.length) {
      await db.query("select public.rebuild_summaries($1, $2, $3)",
        [walkerId, iso(day.samples[0].t), iso(day.samples[day.samples.length - 1].t)]);
    }
    await db.query("commit");
  } catch (err) {
    await db.query("rollback");
    throw err;
  }
}

async function loadThroughIngest(token, day, deviceCfg) {
  let requests = 0;
  for (const body of toUploads(day, deviceCfg)) {
    const res = await postIngest(token, body);
    if (res.status !== 200 || res.json?.accepted !== body.samples.length) {
      throw new Error(`ingest refused a simulated upload for ${day.date}: ${res.status} ${res.text}`);
    }
    requests += 1;
  }
  return requests;
}

/**
 * Generates and loads the year. Returns the manifest (also written to simulator/.local/manifest.json).
 * `nowMs` is the moment the year ends; it must be the real time, because retention is measured from now.
 */
export async function loadHistory(db, { cfg, defs, deviceCfg, nowMs = Date.now(), log = () => {} }) {
  // A second run replaces the previous simulated year (only that walker: simulated and same label).
  await db.query("delete from public.walkers where is_simulated and label = $1", [cfg.label]);

  const { rows: [config] } = await db.query("select sample_retention_days from public.app_config");
  const retentionDays = config.sample_retention_days;
  const endDate = localDate(nowMs, cfg.timeZone);
  // ingest stores samples newer than (retention - 1) days. Two days of margin keeps whole days on one path.
  const ingestFrom = nowMs - (retentionDays - 2) * 86_400_000;

  const walker = await createSimulatedWalker(db, {
    label: cfg.label, timeZone: cfg.timeZone, distancePerCountMm: deviceCfg.distancePerCountMm,
  });
  const login = await ensureLogin(db, walker.id);

  const days = [];
  const counts = { samples: 0, events: 0, direct_days: 0, ingest_days: 0, ingest_requests: 0, purged_samples: 0 };
  let purged = false;
  const purge = async () => {
    const { rows } = await db.query("select public.purge_old_samples($1) as n", [walker.id]);
    counts.purged_samples = Number(rows[0].n);
    purged = true;
  };

  for (const day of generateDays({ cfg, defs, deviceCfg, endDate, nowMs })) {
    const entry = manifestDay(day, defs, deviceCfg.distancePerCountMm);
    const viaIngest = localMidnightUtc(day.date, cfg.timeZone) >= ingestFrom;
    if (day.samples.length || day.events.length) {
      if (viaIngest) {
        if (!purged) await purge();
        counts.ingest_requests += await loadThroughIngest(walker.token, day, deviceCfg);
        counts.ingest_days += 1;
      } else {
        await loadDirect(db, walker.id, day);
        counts.direct_days += 1;
      }
    }
    entry.loaded_via = entry.samples || entry.events ? (viaIngest ? "ingest" : "direct") : "nothing";
    counts.samples += entry.samples;
    counts.events += entry.events;
    days.push(entry);
    if (day.index % 30 === 0) log(`  day ${day.index + 1} of ${cfg.days} (${day.date})`);
  }
  if (!purged) await purge();

  const sum = (key) => days.reduce((a, d) => a + d[key], 0);
  const manifest = {
    simulated: true,
    note: "Made by the simulator. Not a measurement of anything. Totals here were computed by the generator, not read from the database.",
    seed: cfg.seed,
    generated_at: iso(nowMs),
    walker: { id: walker.id, label: walker.label, time_zone: cfg.timeZone, distance_per_count_mm: deviceCfg.distancePerCountMm },
    login_email: login.email,
    start_date: addDays(endDate, -(cfg.days - 1)),
    end_date: endDate,
    days_total: cfg.days,
    trend: trendDescription(cfg),
    definitions: defs,
    retention: {
      sample_retention_days: retentionDays,
      loaded_through_ingest_from: days.find((d) => d.loaded_via === "ingest")?.date ?? null,
      ...counts,
    },
    quiet_days: days.filter((d) => d.kind === "quiet").map((d) => d.date),
    missing_days: days.filter((d) => d.kind === "missing").map((d) => d.date),
    totals: {
      walking_seconds: sum("walking_seconds"),
      weight_sum_left_lb: sum("weight_sum_left_lb"),
      weight_sum_right_lb: sum("weight_sum_right_lb"),
      distance_mm: sum("distance_mm"),
      walks: days.reduce((a, d) => a + d.walks.length, 0),
    },
    days,
  };
  mkdirSync(localPath(""), { recursive: true });
  writeFileSync(manifestFile, JSON.stringify(manifest, null, 1) + "\n");
  return manifest;
}
