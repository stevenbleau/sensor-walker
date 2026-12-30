// The Live page's rules, by hand-worked examples (web/src/lib/live.ts).
import { describe, expect, it } from "vitest";
import { secondPoints, type SampleRow } from "../../src/lib/aggregate";
import { lengthText } from "../../src/lib/format";
import {
  agoWords, clockText, currentSpeedMmPerS, feetText, isCurrent, liveState, mergeSamples, runs, sessionInProgress, sessionLabel, sessionMeaning, sessionNote, sessionNoteFull, sessionOf, trailingSpeedMmPerS, walkInProgress, windowDistanceMm, zeroScale,
  type LiveRow,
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

describe("words and clocks", () => {
  it("how long ago, in whole units rounded down", () => {
    expect([0.4, 1, 1.9, 42, 119, 120, 200, 7199, 7200].map(agoWords))
      .toEqual(["0 seconds", "1 second", "1 second", "42 seconds", "119 seconds", "2 minutes", "3 minutes", "119 minutes", "2 hours"]);
  });
  it("walking time as a clock", () => {
    expect([0, 5, 65, 3599, 3725].map(clockText)).toEqual(["0:00", "0:05", "1:05", "59:59", "1:02:05"]);
  });
});

describe("the session", () => {
  // One rule (docs/web.md): a session is a stored walk. Going on while the walk gap has not passed.
  const open = { startedAt: at(-600), endedAt: null, distanceMm: 14_500, walkingSeconds: 220, counted: true };
  const ended = { ...open, endedAt: at(-70) };
  const starting = { startedAt: at(-5), endedAt: null, distanceMm: 1950, walkingSeconds: 6, counted: false };
  it("is always whole feet with a thousands separator, never miles", () => {
    // 14,500 mm / 304.8 = 47.57 ft. 304,800 mm = 1,000 ft. 3 miles = 15,840 ft.
    expect([0, 152, 153, 14_500, 304_800, 3 * 5280 * 304.8].map((mm) => feetText(mm, 304.8))).toEqual(["0", "0", "1", "48", "1,000", "15,840"]);
  });
  it("is in progress only while the reading is current and the walk gap has not passed", () => {
    expect((["live", "awake", "asleep", "stale", "never", "unreachable"] as const).map((state) => sessionInProgress(open, state)))
      .toEqual([true, true, false, false, false, false]);
    expect(sessionInProgress(ended, "live")).toBe(false);
    expect(sessionInProgress(null, "live")).toBe(false);
  });
  it("says in one line what it counts, and never calls a session that is over 'this session'", () => {
    expect([sessionLabel(open, true), sessionNote(open, true, "5:31 pm", 10)]).toEqual(["This session", "since 5:31 pm"]);
    // Over: the label says so, with its start and its length to the second (220 s).
    expect([sessionLabel(ended, false), sessionNote(ended, false, "5:31 pm", 10)]).toEqual(["Last session", "5:31 pm, 3 min 40 s"]);
    // Over, and it began before today (seen just after midnight): the day and the start, and no
    // length, so that it stays on one line of the tile. The full text keeps the length.
    expect(sessionNote(ended, false, "11:55 pm", 10, "yesterday")).toBe("yesterday 11:55 pm");
    expect(sessionNote(ended, false, "8:12 am", 10, "Dec 20,")).toBe("Dec 20, 8:12 am");
    expect(sessionNote(ended, false, "5:31 pm", 10, null)).toBe("5:31 pm, 3 min 40 s");
    expect(sessionNoteFull(ended, false, "Yesterday 11:55 pm")).toBe("Yesterday 11:55 pm, 3 min 40 s");
    expect(sessionNoteFull(ended, false, "Today 5:31 pm")).toBe("Today 5:31 pm, 3 min 40 s");
    // Going on across midnight: it is going on now, so the day is not said.
    expect(sessionNote(open, true, "11:58 pm", 10, "yesterday")).toBe("since 11:58 pm");
    expect([sessionNoteFull(open, true, "Yesterday 11:58 pm"), sessionNoteFull(starting, true, "Today 5:41 pm"), sessionNoteFull(null, false, null)]).toEqual([null, null, null]);
    // Going on by the database's word, but the reading is old: not called "this session".
    expect(sessionLabel(open, false)).toBe("Last session");
    // Nothing recorded yet: the label stays, there is no note, and the rule is said once.
    expect([sessionLabel(null, false), sessionNote(null, false, null, 10)]).toEqual(["This session", null]);
    expect(sessionMeaning(60, 10)).toBe("A session is 10 s or more of walking, with pauses under 60 s.");
    expect(sessionMeaning(45, 8)).toBe("A session is 8 s or more of walking, with pauses under 45 s.");
  });
  it("the first seconds of a walk are shown as this session and marked as not yet one", () => {
    expect([sessionLabel(starting, true), sessionNote(starting, true, "5:41 pm", 10)]).toEqual(["This session", "under 10 s so far"]);
    expect(sessionNote(starting, true, "5:41 pm", 8)).toBe("under 8 s so far");
    // Never "last session": it is not a session.
    expect(sessionLabel(starting, false)).toBe("This session");
  });
  it("a length to the second", () => {
    expect([0, 40, 60, 220, 3600, 3725, 7260].map(lengthText)).toEqual(["0 s", "40 s", "1 min", "3 min 40 s", "1 h", "1 h 2 min 5 s", "2 h 1 min"]);
  });
  it("comes from the database's session under the one rule; from an older database, from its stored walk by the same rule", () => {
    const walk = { started_at: at(-100), ended_at: at(-81), walking_seconds: 20, distance_mm: 6500 };
    const base = { server_now: at(0), walk_gap_seconds: 60, walk };
    // The database of today: its session as sent, also the first seconds of a walk.
    expect(sessionOf({ ...base, session: { started_at: at(-100), ended_at: at(-81), distance_mm: 6500, walking_seconds: 20, counted: true } }))
      .toEqual({ startedAt: at(-100), endedAt: at(-81), distanceMm: 6500, walkingSeconds: 20, counted: true });
    expect(sessionOf({ ...base, session: { started_at: at(-4), ended_at: null, distance_mm: 1625, walking_seconds: 5, counted: false } }))
      .toEqual({ startedAt: at(-4), endedAt: null, distanceMm: 1625, walkingSeconds: 5, counted: false });
    expect(sessionOf({ ...base, walk: null, session: null })).toBeNull();
    // A database from before the rule: its `session` is the time awake (it has no length). It is
    // not shown. The stored walk is, by the same rule: over once the gap has passed.
    const awake = { started_at: at(-5000), ended_at: null, distance_mm: 900_000 };
    expect(sessionOf({ ...base, session: awake })).toEqual({ startedAt: at(-100), endedAt: at(-81), distanceMm: 6500, walkingSeconds: 20, counted: true });
    // 81 s after the last walking second is over; 60 s after is still going on; 61 s is over.
    const endedAgo = (s: number) => sessionOf({ ...base, session: awake, walk: { ...walk, ended_at: at(-s) } })?.endedAt;
    expect([0, 59, 60, 61].map(endedAgo)).toEqual([null, null, null, at(-61)]);
    // No stored walk and an old database: nothing to show, and nothing breaks.
    expect(sessionOf({ ...base, walk: null, session: awake })).toBeNull();
    // An answer with no `session` key at all (before 20261229000010): the same.
    expect(sessionOf({ ...base, session: undefined as never })).toEqual({ startedAt: at(-100), endedAt: at(-81), distanceMm: 6500, walkingSeconds: 20, counted: true });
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
