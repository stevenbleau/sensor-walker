// Acceptance check 1 (plan section 10, milestone 2):
// "A fake device sends realistic batches to `ingest`, including offline gaps and resends."
// After a scenario with an offline gap and a resend, the database's totals equal the device's ledger:
// no sample lost, none doubled, the late data on the right days.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { definitions, device as deviceCfg } from "../config.mjs";
import { summarizeByDay, walks } from "../lib/definitions.mjs";
import { runOfflineResend } from "../lib/run-scenario.mjs";
import { connect } from "../lib/stack.mjs";
import { localDate } from "../lib/time.mjs";
import { close } from "./helpers.mjs";

let db, run;
before(async () => {
  db = await connect();
  run = await runOfflineResend(db);
});
after(async () => { await db.end(); });

test("the scenario really had an offline gap, a late backlog and a resend", () => {
  const { network, ledger, scenario } = run;
  const tz = scenario.timeZone;
  const offline = network.filter((n) => n.mode === "offline");
  assert.ok(offline.length >= 10, `only ${offline.length} uploads failed offline`);
  assert.ok(offline.every((n) => !n.delivered));
  assert.ok(offline.some((n) => n.samples.length > 0), "batches with samples were tried while offline");

  // Late: samples recorded on day 1 first reached the server in an upload made on day 2.
  const late = network.filter((n) => n.delivered && localDate(n.t, tz) === scenario.day2
    && n.samples.some((t) => localDate(t, tz) === scenario.day1));
  assert.ok(late.length >= 1, "no day 1 samples arrived on day 2");
  assert.ok(late[0].t - late[0].samples[0] > 8 * 3_600_000, "the backlog arrived hours late");
  assert.equal(late[0].mode, "ok");
  const backlog = ledger.uploads.filter((u) => u.ok && u.t === late[0].t);
  assert.equal(backlog[0].reason, "check_in", "the backlog went out at an hourly check-in");
  assert.ok(backlog.length >= 2, "the backlog was sent in more than one upload");
  assert.ok(backlog.every((u) => u.samples <= deviceCfg.maxSamplesPerUpload));

  // Resend: one upload reached the server, its reply was lost, and the same samples were sent again.
  const lost = network.filter((n) => n.mode === "lost_reply");
  assert.equal(lost.length, 1);
  assert.ok(lost[0].delivered && lost[0].status === 200 && lost[0].samples.length > 100);
  const again = network.find((n) => n.t > lost[0].t && n.delivered && n.mode === "ok");
  for (const t of lost[0].samples) assert.ok(again.samples.includes(t), "a sample from the lost-reply batch was not resent");
  assert.ok(again.samples.length > lost[0].samples.length, "the resend also carried the newer samples");
});

test("the batches are realistic: one sample a second, every 5 minutes in use, hourly check-ins with no samples", () => {
  const { ledger, scenario } = run;
  const times = ledger.samples.map((s) => s.t);
  assert.ok(times.every((t, i) => t % 1000 === 0 && (i === 0 || t > times[i - 1])), "one sample per whole second, in order");
  assert.ok(times[0] >= scenario.startMs && times[times.length - 1] < Date.now(), "timestamps are real past times");
  assert.ok(ledger.samples.some((s) => s.l < 0 || s.r < 0), "negative readings are sent as they are");

  // One connection can make several uploads (a backlog in parts, a command result), so count connections.
  const batches = [...new Set(ledger.uploads.filter((u) => u.reason === "batch").map((u) => u.t))];
  assert.ok(batches.length >= 8);
  for (let i = 1; i < batches.length; i++) {
    const gap = batches[i] - batches[i - 1];
    assert.ok(gap === 300_000 || gap > 600_000, `batches ${gap / 1000} s apart`);
  }
  // Online, a batch holds at most 5 minutes of samples.
  assert.ok(ledger.uploads.filter((u) => u.reason === "batch" && u.ok && u.t < scenario.offline[0][0]).every((u) => u.samples <= 300));

  const checkIns = ledger.uploads.filter((u) => u.reason === "check_in");
  assert.ok(checkIns.filter((u) => u.ok && u.samples === 0).length >= 3, "check-ins with no samples");
  const failedCheckIns = checkIns.filter((u) => !u.ok);
  assert.ok(failedCheckIns.length >= 5, "hourly check-ins kept trying while offline");
  for (const type of ["wake", "sleep", "zero", "check_in", "fault"]) {
    assert.ok(ledger.events.some((e) => e.type === type), `no ${type} event`);
  }
  assert.equal(ledger.events.filter((e) => e.type === "wake").length, 5, "one wake per walk");
});

test("no sample lost, none doubled: the database holds exactly the ledger's samples", async () => {
  const { rows } = await db.query(
    `select (extract(epoch from t) * 1000)::float8 as t, l, r, lc, rc from public.samples where walker_id = $1 order by t`,
    [run.walker.id]);
  assert.equal(run.device.queue.length, 0, "nothing is left on the device");
  assert.equal(rows.length, run.ledger.samples.length);
  assert.deepEqual(rows, run.ledger.samples);
});

test("the late data is on the right days: daily totals equal the ledger's", async () => {
  const { ledger, scenario, walker } = run;
  const expected = summarizeByDay(ledger.samples, definitions, deviceCfg.distancePerCountMm, scenario.timeZone);
  assert.deepEqual([...expected.keys()], [scenario.day1, scenario.day2]);
  const { rows } = await db.query(
    `select day::text, active_seconds, walking_seconds, weight_sum_left_lb, weight_sum_right_lb, peak_weight_lb,
            distance_mm, avg_weight_lb
     from public.daily_summaries where walker_id = $1 order by day`, [walker.id]);
  assert.deepEqual(rows.map((r) => r.day), [scenario.day1, scenario.day2]);
  for (const row of rows) {
    const want = expected.get(row.day);
    assert.equal(row.walking_seconds, want.walking_seconds, row.day);
    assert.equal(row.active_seconds, want.active_seconds, row.day);
    assert.equal(row.distance_mm, want.distance_mm, row.day);
    close(row.weight_sum_left_lb, want.weight_sum_left_lb, `${row.day} left sum`);
    close(row.weight_sum_right_lb, want.weight_sum_right_lb, `${row.day} right sum`);
    close(row.peak_weight_lb, want.peak_weight_lb, `${row.day} peak`, 1e-4);
    close(row.avg_weight_lb, (want.weight_sum_left_lb + want.weight_sum_right_lb) / want.walking_seconds, `${row.day} average`);
  }
  // Day 1 holds walks made while offline (B, and C up to midnight): far more than walk A alone.
  const onDay1 = (w) => localDate(w.startMs, scenario.timeZone) === scenario.day1;
  const walkA = scenario.walkPlan[0].movingSeconds;
  const day1Moving = scenario.walkPlan.filter(onDay1).reduce((a, w) => a + w.movingSeconds, 0);
  assert.ok(expected.get(scenario.day1).walking_seconds > walkA + 600);
  assert.ok(expected.get(scenario.day1).walking_seconds < day1Moving, "walk C's minutes after midnight belong to day 2");
});

test("walks in the database equal the walks worked out from the ledger", async () => {
  const want = walks(run.ledger.samples, definitions, deviceCfg.distancePerCountMm);
  const { rows } = await db.query(
    `select (extract(epoch from started_at) * 1000)::float8 as started_at, (extract(epoch from ended_at) * 1000)::float8 as ended_at,
            walking_seconds, weight_sum_lb, distance_mm
     from public.walks where walker_id = $1 order by started_at`, [run.walker.id]);
  assert.ok(want.length >= 5);
  assert.equal(rows.length, want.length);
  rows.forEach((row, i) => {
    assert.equal(row.started_at, want[i].started_at);
    assert.equal(row.ended_at, want[i].ended_at);
    assert.equal(row.walking_seconds, want[i].walking_seconds);
    assert.equal(row.distance_mm, want[i].distance_mm);
    close(row.weight_sum_lb, want[i].weight_sum_lb, `walk ${i} weight sum`);
  });
});

test("events are stored once each, and both zero commands got their result", async () => {
  const { ledger, commands, walker } = run;
  const { rows } = await db.query(
    `select (extract(epoch from t) * 1000)::float8 as t, type, data from public.events where walker_id = $1 order by t, type`,
    [walker.id]);
  const want = [...ledger.events].sort((a, b) => a.t - b.t || (a.type < b.type ? -1 : 1));
  assert.deepEqual(rows, want.map((e) => ({ t: e.t, type: e.type, data: e.data })));

  const { rows: stored } = await db.query(
    "select id, status, result, sent_at, completed_at from public.commands where walker_id = $1", [walker.id]);
  const byId = Object.fromEntries(stored.map((c) => [c.id, c]));
  assert.equal(byId[commands.whileInUse].status, "failed");
  assert.deepEqual(byId[commands.whileInUse].result, { reason: "readings not steady" });
  assert.equal(byId[commands.whileIdle].status, "done");
  assert.deepEqual(Object.keys(byId[commands.whileIdle].result).sort(), ["new", "old"]);
  assert.ok(stored.every((c) => c.sent_at && c.completed_at));
  assert.equal(ledger.commands.length, 2, "each command ran once");

  const { rows: [w] } = await db.query("select is_simulated, firmware_version, last_seen_at from public.walkers where id = $1", [walker.id]);
  assert.equal(w.is_simulated, true);
  assert.equal(w.firmware_version, deviceCfg.firmware);
  assert.ok(Date.now() - w.last_seen_at.getTime() < 120_000);
});
