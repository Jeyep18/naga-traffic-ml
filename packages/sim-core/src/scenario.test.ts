import { describe, expect, it } from "vitest";

import { CURRENT_SCENARIO_VERSION, DEFAULT_SCENARIO_V1, migrateScenario } from "./scenario";

describe("Scenario migration & strict v1 validation", () => {
  it("normalizes valid v1 scenarios and fills defaults safely", () => {
    const res = migrateScenario({
      v: 1,
      seed: 12345,
      demand: {
        spawnRatePerMin: 300,
        vehicleMix: { car: 2, motorcycle: 2, jeepney: 1, tricycle: 0 },
      },
      edits: [
        { type: "close_edge", edgeId: "e12" },
        { type: "set_oneway", edgeId: "e14", oneway: true },
        { type: "set_lanes", edgeId: "e15", lanes: 3 },
        { type: "set_signal_timing", nodeId: "n1", phaseIndex: 0, greenSec: 35 },
        { type: "toggle_signal", nodeId: "n2", enabled: false },
        { type: "set_jeepney_stops", policy: "marked_stops_only" },
        { type: "set_curb_parking", enabled: false },
      ],
    });
    expect(res.v).toBe(CURRENT_SCENARIO_VERSION);
    expect(res.seed).toBe(12345);
    expect(res.districtId).toBe(DEFAULT_SCENARIO_V1.districtId);
    expect(res.demand.vehicleMix.car).toBeCloseTo(0.4, 5);
    expect(res.demand.vehicleMix.motorcycle).toBeCloseTo(0.4, 5);
    expect(res.demand.vehicleMix.jeepney).toBeCloseTo(0.2, 5);
    expect(res.edits.length).toBe(7);
  });

  it("reads the traffic light control edit and rejects unknown controls", () => {
    const edit = { type: "set_signal_control", control: "ai" };
    expect(migrateScenario({ v: 1, edits: [edit] }).edits).toEqual([edit]);
    expect(() => migrateScenario({ v: 1, edits: [{ ...edit, control: "external" }] })).toThrow(
      /control/,
    );
  });

  it("rejects unknown future versions and missing version fields", () => {
    expect(() => migrateScenario({ v: 99 })).toThrow(/Unsupported scenario version 99/);
    expect(() => migrateScenario({ seed: 1 })).toThrow(/missing integer version/);
    expect(() => migrateScenario(null)).toThrow(/expected an object/);
  });

  it("rejects malformed edits, non-finite numbers, and overflowing weights", () => {
    expect(() => migrateScenario({ v: 1, edits: [null] })).toThrow(
      /Invalid scenario edit at index 0/,
    );
    expect(() => migrateScenario({ v: 1, edits: [{ type: "unknown_op", edgeId: "e1" }] })).toThrow(
      /Unknown scenario edit type/,
    );
    expect(() =>
      migrateScenario({ v: 1, edits: [{ type: "set_lanes", edgeId: "e1", lanes: 99 }] }),
    ).toThrow(/lanes/);
    expect(() =>
      migrateScenario({ v: 1, edits: [{ type: "set_jeepney_stops", policy: "invalid_mode" }] }),
    ).toThrow(/policy/);
    expect(() =>
      migrateScenario({ v: 1, edits: [{ type: "set_curb_parking", enabled: "yes" }] }),
    ).toThrow(/enabled/);
    expect(() => migrateScenario({ v: 1, demand: { vehicleMix: { car: Infinity } } })).toThrow(
      /finite number/,
    );
    expect(() => migrateScenario({ v: 1, demand: { vehicleMix: { car: Number.NaN } } })).toThrow(
      /finite number/,
    );
    expect(() =>
      migrateScenario({ v: 1, demand: { vehicleMix: { car: 1e308, motorcycle: 1e308 } } }),
    ).toThrow(/sum of weights must be finite/);
    expect(() => migrateScenario({ v: 1, demand: { vehicleMix: { car: -1 } } })).toThrow(
      /weights must be >= 0/,
    );
    expect(() => migrateScenario({ v: 1, seed: Number.POSITIVE_INFINITY })).toThrow(
      /finite number/,
    );
  });
});
