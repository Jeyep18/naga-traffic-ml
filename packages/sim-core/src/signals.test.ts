import { describe, expect, it } from "vitest";

import { SignalController } from "./signals";
import type { SimNode } from "./types";

describe("SignalController", () => {
  const signalNode: SimNode = {
    id: "n1",
    osmId: 1,
    x: 0,
    y: 0,
    control: "signal",
    controlSource: "osm",
    signalConfig: {
      offsetSec: 0,
      timingSource: "estimated",
      phases: [
        {
          id: "p0",
          name: "East-West",
          allowedMovementIds: ["m-ew"],
          arbitration: "protected",
          greenSec: 10,
          yellowSec: 3,
          allRedSec: 1,
          minGreenSec: 5,
          maxGreenSec: 60,
        },
        {
          id: "p1",
          name: "North-South",
          allowedMovementIds: ["m-ns"],
          arbitration: "protected",
          greenSec: 8,
          yellowSec: 3,
          allRedSec: 1,
          minGreenSec: 5,
          maxGreenSec: 60,
        },
      ],
    },
    movements: [],
  };

  it("cycles deterministically through green, yellow, all_red, and next phase", () => {
    const ctrl = new SignalController([signalNode]);

    // t = 0.0 -> phase 0 green
    expect(ctrl.getSignalState(0)?.phaseIndex).toBe(0);
    expect(ctrl.getSignalState(0)?.light).toBe("green");
    expect(ctrl.isMovementGreen(0, "m-ew")).toBe(true);
    expect(ctrl.isMovementGreen(0, "m-ns")).toBe(false);

    // Advance 10.0 s (100 ticks of 0.1 s) -> enters yellow
    for (let i = 0; i < 100; i++) ctrl.step(0.1);
    expect(ctrl.getSignalState(0)?.phaseIndex).toBe(0);
    expect(ctrl.getSignalState(0)?.light).toBe("yellow");
    // Vehicles behind stop line cannot enter on yellow
    expect(ctrl.isMovementGreen(0, "m-ew")).toBe(false);

    // Advance 3.0 s -> enters all_red
    for (let i = 0; i < 30; i++) ctrl.step(0.1);
    expect(ctrl.getSignalState(0)?.light).toBe("all_red");
    expect(ctrl.isMovementGreen(0, "m-ew")).toBe(false);
    expect(ctrl.isMovementGreen(0, "m-ns")).toBe(false);

    // Advance 1.0 s -> switches to phase 1 green!
    for (let i = 0; i < 10; i++) ctrl.step(0.1);
    expect(ctrl.getSignalState(0)?.phaseIndex).toBe(1);
    expect(ctrl.getSignalState(0)?.light).toBe("green");
    expect(ctrl.isMovementGreen(0, "m-ns")).toBe(true);
    expect(ctrl.isMovementGreen(0, "m-ew")).toBe(false);

    // Advance full phase 1 (8 + 3 + 1 = 12 s) -> wraps cleanly back to phase 0 green
    for (let i = 0; i < 120; i++) ctrl.step(0.1);
    expect(ctrl.getSignalState(0)?.phaseIndex).toBe(0);
    expect(ctrl.getSignalState(0)?.light).toBe("green");
  });

  it("supports live green-time edits, safe mid-green shortening, signal toggle, and reset", () => {
    const ctrl = new SignalController([signalNode]);

    // Lengthen phase 0 from 10 s to 20 s
    expect(ctrl.setPhaseGreenSec("n1", 0, 20)).toBe(true);
    expect(ctrl.getPhaseGreenSecs("n1")).toEqual([20, 8]);

    // Advance 12 s -> still green (past original 10 s!)
    for (let i = 0; i < 120; i++) ctrl.step(0.1);
    expect(ctrl.getSignalState(0)?.light).toBe("green");
    expect(ctrl.isMovementGreen(0, "m-ew")).toBe(true);

    // Shorten phase 0 to 8 s mid-green -> must safely enter yellow on the next tick (never jump straight to conflicting green)
    expect(ctrl.setPhaseGreenSec("n1", 0, 8)).toBe(true);
    ctrl.step(0.1);
    expect(ctrl.getSignalState(0)?.light).toBe("yellow");
    expect(ctrl.isMovementGreen(0, "m-ew")).toBe(false);
    expect(ctrl.isMovementGreen(0, "m-ns")).toBe(false);

    // Clamps out-of-range edits to [minGreenSec, maxGreenSec]
    expect(ctrl.setPhaseGreenSec("n1", 0, 1)).toBe(true);
    expect(ctrl.getPhaseGreenSecs("n1")?.[0]).toBe(5);
    expect(ctrl.setPhaseGreenSec("n1", 0, 500)).toBe(true);
    expect(ctrl.getPhaseGreenSecs("n1")?.[0]).toBe(60);

    // Disable signal -> acts as unsignalized (movements allowed subject to box clearance)
    expect(ctrl.setSignalEnabled("n1", false)).toBe(true);
    expect(ctrl.isMovementGreen(0, "m-ew")).toBe(true);
    expect(ctrl.isMovementGreen(0, "m-ns")).toBe(true);

    // Reset restores defaults cleanly
    ctrl.resetAllOverrides();
    expect(ctrl.getPhaseGreenSecs("n1")).toEqual([10, 8]);
    expect(ctrl.isMovementGreen(0, "m-ew")).toBe(false);
  });
});
