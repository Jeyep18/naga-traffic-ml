import { describe, expect, it } from "vitest";

import { computeIdmAcceleration, evaluateMobilLaneChange } from "./idm";
import { SeededRng } from "./prng";

describe("SeededRng", () => {
  it("produces identical deterministic sequences for the same seed and differs across seeds", () => {
    const a = new SeededRng(42);
    const b = new SeededRng(42);
    const c = new SeededRng(43);

    const seqA = Array.from({ length: 10 }, () => a.nextFloat());
    const seqB = Array.from({ length: 10 }, () => b.nextFloat());
    const seqC = Array.from({ length: 10 }, () => c.nextFloat());

    expect(seqA).toEqual(seqB);
    expect(seqA).not.toEqual(seqC);
    for (const v of seqA) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });
});

describe("IDM car-following formula", () => {
  const params = {
    v0: 10.0, // 36 km/h
    aMax: 2.0,
    bComf: 2.0,
    s0: 2.0,
    T: 1.5,
    bEmergency: 8.0,
  };

  it("matches exact free-flow IDM acceleration with delta = 4", () => {
    // At v = 0 on free road: a = aMax * (1 - 0) = 2.0
    expect(computeIdmAcceleration(0, params, null, 0)).toBeCloseTo(2.0, 10);

    // At v = 5, v0 = 10: a = 2 * (1 - (0.5)^4) = 2 * (1 - 0.0625) = 1.875
    expect(computeIdmAcceleration(5, params, null, 0)).toBeCloseTo(1.875, 10);

    // At v = v0 = 10: a = 0
    expect(computeIdmAcceleration(10, params, null, 0)).toBeCloseTo(0.0, 10);
  });

  it("matches exact car-following interaction term and brakes cleanly for stationary leader", () => {
    // Following at v = 10, leader v = 10 (deltaV = 0), gap = s* = s0 + v*T = 2 + 15 = 17 m
    // Free term = 0, interaction term = (17/17)^2 = 1 -> a = 2 * (0 - 1) = -2.0
    expect(computeIdmAcceleration(10, params, 17, 10)).toBeCloseTo(-2.0, 10);

    // Approaching stationary red light at v = 10, leader v = 0, gap = 25 m:
    // s* = 2 + 10*1.5 + (10*10)/(2*sqrt(4)) = 2 + 15 + 25 = 42
    // a = 2 * (0 - (42/25)^2) = -2 * 2.8224 = -5.6448
    expect(computeIdmAcceleration(10, params, 25, 0)).toBeCloseTo(-5.6448, 4);

    // Clamps emergency braking at -bEmergency
    expect(computeIdmAcceleration(10, params, 1.0, 0)).toBe(-8.0);
  });
});

describe("MOBIL lane-change safety and incentive", () => {
  it("never accepts a lane change when the gap is physically unsafe or forces hard braking", () => {
    // Unsafe physical gap behind
    expect(
      evaluateMobilLaneChange({
        aMeBefore: -1.0,
        aMeAfter: 1.5,
        aOldFollowerBefore: 0,
        aOldFollowerAfter: 0.5,
        aNewFollowerBefore: 0,
        aNewFollowerAfter: -1.0,
        newGapAhead: 15,
        newGapBehind: 0.8, // too small!
        minSafeGap: 2.0,
        politeness: 0.25,
        bSafe: 4.0,
        deltaAThreshold: 0.2,
        mandatoryBonus: 6.0,
      }),
    ).toBe(false);

    // New follower deceleration exceeds -bSafe (-5.2 < -4.0), even with mandatory bonus!
    expect(
      evaluateMobilLaneChange({
        aMeBefore: -1.5,
        aMeAfter: 1.8,
        aOldFollowerBefore: 0,
        aOldFollowerAfter: 0.5,
        aNewFollowerBefore: 0,
        aNewFollowerAfter: -5.2,
        newGapAhead: 15,
        newGapBehind: 6.0,
        minSafeGap: 2.0,
        politeness: 0.25,
        bSafe: 4.0,
        deltaAThreshold: 0.2,
        mandatoryBonus: 6.0,
      }),
    ).toBe(false);
  });

  it("accepts a safe lane change when net acceleration gain exceeds threshold", () => {
    expect(
      evaluateMobilLaneChange({
        aMeBefore: -0.5,
        aMeAfter: 1.4, // +1.9 gain
        aOldFollowerBefore: -0.2,
        aOldFollowerAfter: 0.4,
        aNewFollowerBefore: 0.2,
        aNewFollowerAfter: -0.6, // safe (> -4.0)
        newGapAhead: 20,
        newGapBehind: 12,
        minSafeGap: 2.0,
        politeness: 0.25,
        bSafe: 4.0,
        deltaAThreshold: 0.2,
        mandatoryBonus: 0,
      }),
    ).toBe(true);
  });
});
