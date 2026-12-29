// Not an acceptance check on its own: the simulator's pure logic, tested with no database and no network.
// Section 5 arithmetic against hand-worked numbers, local days across daylight saving, the same seed
// giving the same year, and the fake device against an in-memory server.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { definitions, device as deviceCfg, history } from "../config.mjs";
import { averageWeight, enoughData, summarize, summarizeByDay, walks } from "../lib/definitions.mjs";
import { FakeDevice, makeNetwork } from "../lib/device.mjs";
import { generateDays, manifestDay, planDays, targetLb, toUploads } from "../lib/history.mjs";
import { addDays, iso, localDate, localMidnightUtc } from "../lib/time.mjs";
import { buildOfflineResendScenario } from "../scenarios/offline-resend.mjs";

const T0 = Date.parse("2026-12-01T15:00:00Z");
const sec = (i, l, r, lc, rc) => ({ t: T0 + i * 1000, l, r, lc, rc });

test("section 5 by hand: walking seconds, sums, peak, distance, active time", () => {
  const samples = [
    sec(0, 30, 20, 0, 0), // standing: in use (over 4 lb), not walking
    sec(1, 30, 20, 10, 10), // walking, 50 lb
    sec(2, 40, 20, 10, 8), // walking, 60 lb
    sec(3, -1, 10, 0, 0), // a wheel counted one second ago: still a walking second; -1 counts as 0, so 10 lb
    sec(4, 2, 2, 0, 0), // not walking; in use only because a wheel moved within 10 seconds
    sec(20, 2, 2, 0, 0), // not in use at all (a device would not record it; the database must cope)
  ];
  const total = summarize(samples, definitions, 50);
  assert.equal(total.walking_seconds, 3);
  assert.equal(total.active_seconds, 5);
  assert.equal(total.weight_sum_left_lb, 30 + 40 + 0);
  assert.equal(total.weight_sum_right_lb, 20 + 20 + 10);
  assert.equal(total.peak_weight_lb, 60);
  assert.equal(total.distance_mm, ((10 + 10 + 10 + 8) / 2) * 50);
  assert.equal(averageWeight(total), 120 / 3);
  assert.equal(enoughData(total, definitions), false);
});

test("section 5 by hand: walks join across gaps up to 60 seconds and need 10 walking seconds", () => {
  const run = (from, n) => Array.from({ length: n }, (_, i) => sec(from + i, 30, 30, 5, 5));
  // 20 s walking, 40 s away, 15 s walking (same walk), then 200 s away, then only 5 s (too short to keep).
  const samples = [...run(0, 20), ...run(60, 15), ...run(275, 5)];
  const found = walks(samples, definitions, 50);
  assert.equal(found.length, 1);
  assert.equal(found[0].walking_seconds, 35);
  assert.equal(found[0].started_at, T0);
  assert.equal(found[0].ended_at, T0 + 74_000);
  assert.equal(found[0].weight_sum_lb, 35 * 60);
  assert.equal(found[0].distance_mm, 35 * 5 * 50);
});

test("local days follow daylight saving changes", () => {
  const tz = "America/New_York";
  const hours = (date) => (localMidnightUtc(addDays(date, 1), tz) - localMidnightUtc(date, tz)) / 3_600_000;
  assert.equal(iso(localMidnightUtc("2026-03-08", tz)), "2026-03-08T05:00:00Z");
  assert.equal(hours("2026-03-08"), 23);
  assert.equal(hours("2026-11-01"), 25);
  assert.equal(hours("2026-07-01"), 24);
  assert.equal(localDate(Date.parse("2026-11-02T04:30:00Z"), tz), "2026-11-01");
  assert.equal(localDate(Date.parse("2026-03-09T03:30:00Z"), tz), "2026-03-08");
  const byDay = summarizeByDay(
    [{ t: Date.parse("2026-11-02T04:59:59Z"), l: 9, r: 9, lc: 1, rc: 1 }, { t: Date.parse("2026-11-02T05:00:00Z"), l: 9, r: 9, lc: 1, rc: 1 }],
    definitions, 50, tz);
  assert.deepEqual([...byDay.keys()], ["2026-11-01", "2026-11-02"]);
});

const fixed = { endDate: "2026-12-28", nowMs: Date.parse("2026-12-29T03:00:00Z") };
function wholeYear(cfg) {
  const hash = createHash("sha256");
  const days = [];
  for (const day of generateDays({ cfg, defs: definitions, deviceCfg, ...fixed })) {
    hash.update(JSON.stringify([day.date, day.kind, day.samples, day.events]));
    days.push({ ...manifestDay(day, definitions, deviceCfg.distancePerCountMm), uploads: day.index > 360 ? toUploads(day, deviceCfg) : null, raw: day });
  }
  return { hash: hash.digest("hex"), days };
}

let year;
test("the same seed gives the same year, sample for sample; another seed gives a different one", () => {
  year = wholeYear(history);
  assert.equal(wholeYear(history).hash, year.hash);
  assert.notEqual(wholeYear({ ...history, seed: history.seed + 1 }).hash, year.hash);
});

test("the generated year has the day kinds it promises", () => {
  const kinds = planDays(history);
  assert.equal(kinds.length, 365);
  const count = (k) => kinds.filter((x) => x === k).length;
  assert.ok(count("quiet") >= 10, `quiet days: ${count("quiet")}`);
  assert.ok(count("missing") >= history.missingBlockDays + 3, `missing days: ${count("missing")}`);
  assert.match(kinds.join(","), new RegExp(`(missing,){${history.missingBlockDays}}`), "one two-week gap");
  assert.equal(targetLb(history, 0), 124);
  assert.equal(targetLb(history, 364), 106);

  for (const d of year.days) {
    if (d.kind === "missing") assert.equal(d.samples + d.events, 0, `${d.date} is missing but has data`);
    if (d.kind === "quiet") assert.ok(d.walking_seconds > 0 && !d.enough_data, `${d.date} is quiet but has ${d.walking_seconds} s`);
    if (d.kind === "normal") assert.ok(d.enough_data, `${d.date} is normal but has only ${d.walking_seconds} s`);
    assert.equal(d.active_seconds, d.samples, "a device records only seconds in use");
    // Every sample is one whole second inside its own local day, in order, with no repeats.
    const from = localMidnightUtc(d.date, history.timeZone);
    const to = localMidnightUtc(addDays(d.date, 1), history.timeZone);
    let prev = from - 1000;
    for (const s of d.raw.samples) {
      assert.ok(s.t > prev && s.t < to && s.t % 1000 === 0, `${d.date}: sample out of place`);
      prev = s.t;
    }
  }
  const lengths = year.days.flatMap((d) => d.walks.map((w) => w.walking_seconds));
  assert.ok(Math.min(...lengths) < 60 && Math.max(...lengths) > 1200, "walks of very different lengths");
});

test("a day's uploads carry every sample and event once, in batches of at most 5 minutes", () => {
  for (const d of year.days.filter((x) => x.uploads)) {
    const sent = d.uploads.flatMap((u) => u.samples.map((s) => s.t));
    assert.deepEqual(sent, d.raw.samples.map((s) => iso(s.t)));
    assert.equal(d.uploads.reduce((a, u) => a + u.events.length, 0), d.raw.events.length);
    for (const u of d.uploads) {
      if (!u.samples.length) continue;
      const span = Date.parse(u.samples[u.samples.length - 1].t) - Date.parse(u.samples[0].t);
      assert.ok(span < deviceCfg.batchIntervalSeconds * 1000);
      assert.ok(Date.parse(u.sent_at) > Date.parse(u.samples[u.samples.length - 1].t), "sent after its last sample");
    }
  }
});

test("fake device against an in-memory server: offline gap and lost reply lose nothing and double nothing", async () => {
  const scenario = buildOfflineResendScenario({ nowMs: fixed.nowMs, timeZone: history.timeZone, motionCfg: history });
  const stored = new Map(); // what a server that skips repeats would hold
  let received = 0;
  const network = makeNetwork({
    send: async (body) => {
      for (const s of body.samples) {
        received += 1;
        if (!stored.has(s.t)) stored.set(s.t, s);
      }
      return { status: 200, json: { accepted: body.samples.length, commands: [] } };
    },
    offline: scenario.offline,
    loseReplyAfter: scenario.loseReplyAfter,
  });
  const device = new FakeDevice({ cfg: deviceCfg, defs: definitions, physical: scenario.physical, transport: network.transport });
  await device.run(scenario.startMs, scenario.endMs);

  assert.equal(device.queue.length, 0, "nothing is left on the device");
  assert.equal(stored.size, device.ledger.samples.length);
  assert.ok(received > stored.size, "the resend really delivered some samples twice");
  assert.ok(device.ledger.samples.length > 3000);
  assert.ok(network.log.some((n) => n.mode === "offline"));
  // A sample was recorded for exactly the seconds in use: every ledger sample is in use by definition.
  const total = summarize(device.ledger.samples, definitions, 50);
  assert.equal(total.active_seconds, total.samples);
});
