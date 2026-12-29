// Milestone 4: a walker has one or two wheel sensors. The Latest view works out distance per
// second in the browser, so it must use the same rule as the database:
// (left counts + right counts) / wheel sensors x distance per count.

import { describe, expect, it } from "vitest";
import { secondPoints } from "../../src/lib/aggregate";

const at = (i: number) => new Date(Date.UTC(2026, 11, 28, 15, 0, i)).toISOString();

describe("distance per second with one or two wheel sensors", () => {
  // One wheel counting 20 a second, the other 0 (no sensor), 50 mm a count.
  const oneWheel = [0, 1, 2].map((i) => ({ t: at(i), l: 30, r: 30, lc: 20, rc: 0 }));

  it("one sensor: 20 counts is 1000 mm, not 500 mm", () => {
    const pts = secondPoints(oneWheel, 2, 50, 1, 1);
    expect(pts.map((p) => p.distanceMm)).toEqual([1000, 1000, 1000]);
    expect(pts.every((p) => p.moving)).toBe(true);
  });

  it("two sensors, the default: the average of the two wheels, as before", () => {
    const both = [0, 1].map((i) => ({ t: at(i), l: 30, r: 30, lc: 12, rc: 8 }));
    expect(secondPoints(both, 2, 50).map((p) => p.distanceMm)).toEqual([500, 500]); // (12 + 8) / 2 x 50
    expect(secondPoints(both, 2, 50, 1, 2).map((p) => p.distanceMm)).toEqual([500, 500]);
    expect(secondPoints(oneWheel, 2, 50).map((p) => p.distanceMm)).toEqual([500, 500, 500]);
  });

  it("weight is not affected by the setting", () => {
    expect(secondPoints(oneWheel, 2, 50, 1, 1)[0].weightLb).toBe(60);
  });
});
