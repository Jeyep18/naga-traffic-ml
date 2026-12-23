import { describe, expect, it } from "vitest";

import {
  describeResult,
  readResult,
  readSpeed,
  readStopped,
  type ResultSample,
} from "./metricGuide";
import { RULE_EFFECTS } from "./ruleEffects";
import { describeEffect } from "./ruleGuide";

const at = (simTimeSec: number, avgTimeOnRoadSec: number): ResultSample => ({
  simTimeSec,
  avgTimeOnRoadSec,
  totalArrived: 100,
  avgSpeedMps: 3,
  stoppedCount: 50,
});

describe("reading a before and after result", () => {
  it("says less time on the road is better, and more is worse", () => {
    expect(readResult(at(600, 100), at(600, 200)).verdict).toBe("better");
    expect(readResult(at(600, 200), at(600, 100)).verdict).toBe("worse");
    expect(describeResult({ verdict: "worse", changePct: 12.4 })).toBe(
      "Worse: vehicles spend 12% more time on the road.",
    );
  });

  it("does not call a change within luck better or worse", () => {
    const tiny = 200 * (1 + (RULE_EFFECTS.luckPct * 0.9) / 100);
    expect(readResult(at(600, tiny), at(600, 200)).verdict).toBe("same");
  });

  it("waits until enough trips have finished", () => {
    expect(readResult(at(60, 100), at(60, 200)).verdict).toBe("too_early");
  });
});

describe("ratings", () => {
  it("get worse as traffic slows and more vehicles stand still", () => {
    expect([60, 0].map((kph) => readSpeed(kph).level)).toEqual(["good", "poor"]);
    expect([0, 100].map((n) => readStopped(n, 100).level)).toEqual(["good", "poor"]);
  });
});

describe("describing a measured rule", () => {
  const effect = {
    runs: 24,
    timeOnRoadPct: -10,
    plusMinusPct: 2,
    betterRuns: 23,
    timeOnRoadSec: { before: 250, after: 225 },
  };

  it("reports a clear gain, and says so when there is none", () => {
    expect(describeEffect(effect, "x")).toContain("went down 10.0%");
    expect(describeEffect(effect, "x")).toContain("better in 23 of 24 runs");
    expect(describeEffect({ ...effect, timeOnRoadPct: 1 }, "x")).toContain("No clear difference");
  });

  it("counts the runs that got worse when the rule costs time", () => {
    const text = describeEffect({ ...effect, timeOnRoadPct: 10, betterRuns: 2 }, "x");
    expect(text).toContain("went up 10.0%");
    expect(text).toContain("worse in 22 of 24 runs");
  });
});
