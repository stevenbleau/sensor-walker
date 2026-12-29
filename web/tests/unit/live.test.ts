// The Live page's rules, by hand-worked examples (web/src/lib/live.ts).
import { describe, expect, it } from "vitest";
import { secondPoints, type SampleRow } from "../../src/lib/aggregate";
import {
  agoWords, clockText, currentSpeedMmPerS, isCurrent, liveState, mergeSamples, runs, statusLine, trailingSpeedMmPerS, walkInProgress, windowDistanceMm, zeroScale,
  type LiveRow, type LiveState, type StatusWords,
} from "../../src/lib/live";

const T0 = Date.UTC(2026, 11, 29, 15, 0, 0);
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const sample = (s: number, lc = 6, rc = 7, l = 55.5, r = 50.2): SampleRow => ({ t: at(s), l, r, lc, rc });
const row = (over: Partial<LiveRow> = {}): LiveRow => ({
  t: at(10), l: 55.5, r: 50.2, lc: 6, rc: 7, in_use: true, moving: true, sleeping: false, asleep_since: null, received_at: at(10), ...over,
});

describe("the state of the feed", () => {
  it("is live or awake only while the reading is fresh; then stale; asleep stays asleep; no row is never", () => {
    expect(liveState(row(), 1, 0, 5)).toBe("live");
    expect(liveState(row({ in_use: false, moving: false }), 5, 0, 5)).toBe("awake");
    expect(liveState(row(), 5.01, 0, 5)).toBe("stale");
    expect(liveState(row({ in_use: false }), 600, 0, 5)).toBe("stale");
    expect(liveState(row({ sleeping: true, in_use: false }), 3000, 0, 5)).toBe("asleep");
    expect(liveState(null, 0, 0, 5)).toBe("never");
  });
  it("says so when it is this page that cannot reach the database, whatever the walker last said", () => {
    expect(liveState(row(), 1, 6, 5)).toBe("unreachable");
    expect(liveState(null, 0, 6, 5)).toBe("unreachable");
    expect(liveState(row(), 1, 4, 5)).toBe("live");
  });
  it("only live and awake show numbers as current", () => {
    expect((["live", "awake", "asleep", "stale", "never", "unreachable"] as const).filter(isCurrent)).toEqual(["live", "awake"]);
  });
});

describe("the header's status line", () => {
  const words: StatusWords = { ageSeconds: 0, asleepSince: "5:07 pm", lastReadingAt: "2:50:57 pm", heardBefore: false };
  const line = (state: LiveState, over: Partial<StatusWords> = {}) => statusLine(state, { ...words, ...over });
  it("names every state in a few words", () => {
    expect(line("live").text).toBe("Live");
    expect(line("awake").text).toBe("Awake, not in use");
    expect(line("asleep").text).toBe("Asleep since 5:07 pm");
    expect(line("asleep", { asleepSince: null }).text).toBe("Asleep");
    expect(line("stale", { ageSeconds: 12.9 }).text).toBe("No update for 12 seconds");
    expect(line("stale", { ageSeconds: 200 }).text).toBe("No update for 3 minutes");
    expect(line("never").text).toBe("Not heard from yet");
    expect(line("never", { heardBefore: true }).text).toBe("No live reading yet");
    expect(line("unreachable").text).toBe("This page is not getting updates");
  });
  it("gives a current reading's age only when it is over a second old", () => {
    expect([0, 0.9, 1, 1.99].map((ageSeconds) => line("live", { ageSeconds }).detail)).toEqual([null, null, null, null]);
    expect(line("live", { ageSeconds: 2 }).detail).toBe("updated 2 seconds ago");
    expect(line("awake", { ageSeconds: 4.7 }).detail).toBe("updated 4 seconds ago");
    for (const state of ["asleep", "stale", "never", "unreachable"] as const) expect(line(state, { ageSeconds: 30 }).detail, state).toBeNull();
  });
  it("tells a screen reader the state, in words that do not change from one second to the next", () => {
    for (const state of ["live", "awake", "asleep", "stale", "never", "unreachable"] as const) {
      expect(line(state, { ageSeconds: 7 }).announce, state).toBe(line(state, { ageSeconds: 8 }).announce);
      expect(line(state, { ageSeconds: 7 }).announce, state).not.toBe("");
    }
    expect(line("stale", { ageSeconds: 7 }).announce).toBe("No update since 2:50:57 pm");
    expect(line("live", { ageSeconds: 3 }).announce).toBe("Live");
    expect(line("asleep").announce).toBe("Asleep since 5:07 pm");
  });
});

describe("words and clocks", () => {
  it("how long ago, in whole units rounded down", () => {
    expect([0.4, 1, 1.9, 42, 119, 120, 200, 7199, 7200].map(agoWords))
      .toEqual(["0 seconds", "1 second", "1 second", "42 seconds", "119 seconds", "2 minutes", "3 minutes", "119 minutes", "2 hours"]);
  });
  it("walking time as a clock", () => {
    expect([0, 5, 65, 3599, 3725].map(clockText)).toEqual(["0:00", "0:05", "1:05", "59:59", "1:02:05"]);
  });
});

describe("samples held by the page", () => {
  it("merges reads: one per second, in order, late arrivals slotted in, old ones dropped", () => {
    const held = [sample(1), sample(2), sample(5)];
    const merged = mergeSamples(held, [sample(4), sample(5, 1, 1), sample(6)], T0 + 2000);
    expect(merged.map((s) => s.t)).toEqual([at(2), at(4), at(5), at(6)]);
    expect(merged[2].lc).toBe(1); // the newer copy of a second replaces the older
  });
});

describe("speed", () => {
  // Two wheel sensors, 50 mm a count: (6 + 7) / 2 x 50 = 325 mm in a second.
  const points = (list: SampleRow[]) => secondPoints(list, 3, 50, 1, 2);
  it("is the distance over the trailing window divided by the walking seconds in it", () => {
    const p = points([sample(0), sample(1), sample(2, 12, 14), sample(3), sample(4)]);
    const v = trailingSpeedMmPerS(p, 3);
    expect(v[0]).toBeCloseTo(325);
    expect(v[1]).toBeCloseTo(325);
    expect(v[2]).toBeCloseTo((325 + 325 + 650) / 3);
    expect(v[4]).toBeCloseTo((650 + 325 + 325) / 3);
  });
  it("has no value for a second that is not a walking second, and never divides by seconds stood still", () => {
    // Counts stop at second 1. With a moving window of 3, seconds 2 and 3 still count as walking; 4 on do not.
    const p = points([sample(0), sample(1), sample(2, 0, 0), sample(3, 0, 0), sample(4, 0, 0), sample(5, 0, 0)]);
    const v = trailingSpeedMmPerS(p, 5);
    expect(p.map((x) => x.moving)).toEqual([true, true, true, true, false, false]);
    expect(v[3]).toBeCloseTo(650 / 4);
    expect(v[4]).toBeNull();
    expect(v[5]).toBeNull();
  });
  it("the current speed belongs to the newest reading's own second", () => {
    const p = points([sample(8), sample(9), sample(10)]);
    const v = trailingSpeedMmPerS(p, 5);
    expect(currentSpeedMmPerS(row(), p, v)).toBeCloseTo(325);
    // In use and standing still: 0, a reading.
    const still = points([sample(4), sample(5, 0, 0), sample(6, 0, 0), sample(7, 0, 0), sample(8, 0, 0), sample(9, 0, 0), sample(10, 0, 0)]);
    expect(currentSpeedMmPerS(row({ moving: false }), still, trailingSpeedMmPerS(still, 5))).toBe(0);
    // Not in use, no reading at all, or samples that have not caught up with the reading: no value.
    expect(currentSpeedMmPerS(row({ in_use: false }), p, v)).toBeNull();
    expect(currentSpeedMmPerS(null, p, v)).toBeNull();
    expect(currentSpeedMmPerS(row({ t: at(20) }), p, v)).toBeNull();
    expect(currentSpeedMmPerS(row(), [], [])).toBeNull();
  });
});

describe("distance covered within the window", () => {
  // Two wheel sensors, 50 mm a count: (6 + 7) / 2 x 50 = 325 mm in a walking second.
  it("starts from 0 at the window's left edge, climbs while walking and stays level while not", () => {
    // Seconds 0 to 2 walking, 3 and 4 in use with no counts, 5 walking twice as fast.
    const p = secondPoints([sample(0), sample(1), sample(2), sample(3, 0, 0), sample(4, 0, 0), sample(5, 12, 14)], 3, 50, 1, 2);
    expect(windowDistanceMm(p, T0).map((d) => d.mm)).toEqual([325, 650, 975, 975, 975, 1625]);
    // The window has moved on two seconds: what was walked before its left edge is not in it.
    expect(windowDistanceMm(p, T0 + 2000).map((d) => d.mm)).toEqual([325, 325, 325, 975]);
    expect(windowDistanceMm(p, T0 + 2000)[0].tMs).toBe(T0 + 2000);
    expect(windowDistanceMm([], T0)).toEqual([]);
  });
  it("uses the walker's number of wheel sensors and distance per count, as everywhere else", () => {
    // One sensor, 48 mm a count: 6 counts = 288 mm a second.
    const one = secondPoints([sample(0, 6, 0), sample(1, 6, 0)], 3, 48, 1, 1);
    expect(windowDistanceMm(one, T0).map((d) => d.mm)).toEqual([288, 576]);
  });
  it("a second with no reading gets no point: the line has a gap and picks up at the same level", () => {
    const p = secondPoints([sample(0), sample(1), sample(5), sample(6)], 3, 50, 1, 2);
    const d = windowDistanceMm(p, T0);
    expect(d.map((x) => x.tMs - T0)).toEqual([0, 1000, 5000, 6000]);
    const drawn = runs(d.map((x) => ({ tMs: x.tMs, value: x.mm })));
    expect(drawn.map((run) => run.map((x) => x.value))).toEqual([[325, 650], [975, 1300]]);
  });
});

describe("the walk in progress", () => {
  const walk = { started_at: at(-100), ended_at: at(0), walking_seconds: 90, distance_mm: 29250 };
  it("is the latest walk while the walker is in use and walked within the walk gap", () => {
    expect(walkInProgress(walk, row({ t: at(30) }), 60)).toBe(walk);
    expect(walkInProgress(walk, row({ t: at(60) }), 60)).toBe(walk);
    expect(walkInProgress(walk, row({ t: at(61) }), 60)).toBeNull();
    expect(walkInProgress(walk, row({ t: at(30), in_use: false }), 60)).toBeNull();
    expect(walkInProgress(walk, row({ t: at(30), sleeping: true }), 60)).toBeNull();
    expect(walkInProgress(null, row(), 60)).toBeNull();
    expect(walkInProgress(walk, null, 60)).toBeNull();
  });
});

describe("the chart", () => {
  it("breaks the line at a missing second and at a second with no value; nothing becomes zero", () => {
    const pts = [0, 1, 2, 5, 6, 7, 8].map((s) => ({ tMs: T0 + s * 1000, value: s === 7 ? null : 100 + s }));
    const r = runs(pts);
    expect(r.map((run) => run.map((p) => p.value))).toEqual([[100, 101, 102], [105, 106], [108]]);
    expect(runs(pts, T0 + 2000).map((run) => run.length)).toEqual([1, 2, 1]);
    expect(runs([])).toEqual([]);
  });
  it("scales from zero to a round number at or above the largest value", () => {
    expect(zeroScale(105.7, 20)).toEqual({ max: 150, ticks: [0, 50, 100, 150] });
    expect(zeroScale(3, 20)).toEqual({ max: 20, ticks: [0, 10, 20] });
    expect(zeroScale(0.73, 1)).toEqual({ max: 1, ticks: [0, 0.5, 1] });
    expect(zeroScale(0, 1).max).toBe(1);
  });
});
