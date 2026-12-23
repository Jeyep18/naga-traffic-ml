import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { TrafficSimulation } from "./engine";
import { longestQueuePhase } from "./signalControl";
import { policyPhase, signalFeatures, TRAINED_SIGNAL_POLICY } from "./signalPolicy";
import { SignalController } from "./signals";
import type { SignalObservation, SimNetwork, SimNode, SimOptions } from "./types";

const net = JSON.parse(
  readFileSync(resolve(process.cwd(), "../../data/naga-centro-magsaysay/network.json"), "utf8"),
) as SimNetwork;

const OPTIONS: SimOptions = {
  seed: 3,
  maxVehicles: 1000,
  spawnRatePerMin: 70,
  timeOfDay: "morning_rush",
};

function phase(id: string, movementId: string): SimNode["signalConfig"] {
  return {
    offsetSec: 0,
    timingSource: "estimated",
    phases: [
      {
        id,
        name: id,
        allowedMovementIds: [movementId],
        arbitration: "protected",
        greenSec: 20,
        yellowSec: 3,
        allRedSec: 1,
        minGreenSec: 10,
        maxGreenSec: 60,
      },
    ],
  };
}

const threePhaseNode: SimNode = {
  id: "n",
  osmId: 1,
  x: 0,
  y: 0,
  control: "signal",
  controlSource: "estimated",
  signalConfig: {
    offsetSec: 0,
    timingSource: "estimated",
    phases: ["a", "b", "c"].flatMap((id) => phase(id, `m-${id}`)?.phases ?? []),
  },
  movements: [],
};

function observation(phaseIndex: number, queues: number[]): SignalObservation {
  return {
    nodeIndex: 0,
    nodeId: "n",
    phaseIndex,
    greenSec: 10,
    canSwitch: true,
    phases: queues.map((queued) => ({ queued, detected: queued, redSec: 0, exitOccupancy: 0 })),
  };
}

describe("adaptive signal control", () => {
  it("holds green past its fixed time, up to the maximum, then moves to the next phase", () => {
    const ctrl = new SignalController([threePhaseNode]);
    ctrl.setAdaptive(true);
    for (let i = 0; i < 599; i++) ctrl.step();
    expect(ctrl.getSignalState(0)).toMatchObject({ phaseIndex: 0, light: "green" });
    ctrl.step();
    expect(ctrl.getSignalState(0)?.light).toBe("yellow");
    for (let i = 0; i < 40; i++) ctrl.step();
    expect(ctrl.getSignalState(0)).toMatchObject({ phaseIndex: 1, light: "green" });
  });

  it("switches to the requested phase only after minimum green, yellow, and all-red", () => {
    const ctrl = new SignalController([threePhaseNode]);
    ctrl.setAdaptive(true);
    for (let i = 0; i < 99; i++) ctrl.step();
    expect(ctrl.requestPhaseSwitch(0, 2)).toBe(false);
    ctrl.step();
    expect(ctrl.requestPhaseSwitch(0, 0)).toBe(false);
    expect(ctrl.requestPhaseSwitch(0, 7)).toBe(false);
    expect(ctrl.requestPhaseSwitch(0, 2)).toBe(true);
    expect(ctrl.requestPhaseSwitch(0, 1)).toBe(false); // Already changing
    for (let i = 0; i < 39; i++) {
      ctrl.step();
      expect(ctrl.isMovementGreen(0, "m-a") || ctrl.isMovementGreen(0, "m-c")).toBe(false);
    }
    ctrl.step();
    expect(ctrl.isMovementGreen(0, "m-c")).toBe(true);
    expect(ctrl.getRedTicks(0)).toEqual([40, 140, 0]);

    for (let i = 0; i < 100; i++) ctrl.step();
    ctrl.setSignalEnabled("n", false);
    expect(ctrl.requestPhaseSwitch(0, 0)).toBe(false);
  });

  it("serves the longest queue and keeps the current phase on a tie", () => {
    expect(longestQueuePhase(observation(0, [2, 5, 3]))).toBe(1);
    expect(longestQueuePhase(observation(2, [4, 1, 4]))).toBe(2);
    expect(longestQueuePhase(observation(1, [0, 0, 0]))).toBe(1);
  });

  it("does not leave a short queue on red for minutes", () => {
    const obs = observation(0, [5, 2]);
    const waited = (redSec: number): SignalObservation => ({
      ...obs,
      phases: obs.phases.map((p, i) => (i === 1 ? { ...p, redSec } : p)),
    });
    expect(longestQueuePhase(waited(60))).toBe(0);
    expect(longestQueuePhase(waited(120))).toBe(1);
  });

  it("runs longest-queue control on Naga deterministically with no violations", () => {
    const a = new TrafficSimulation(net, { ...OPTIONS, signalControl: "longest_queue" });
    const b = new TrafficSimulation(net, { ...OPTIONS, signalControl: "longest_queue" });
    const fixed = new TrafficSimulation(net, OPTIONS);
    for (let t = 1; t <= 3000; t++) {
      a.step();
      b.step();
      fixed.step();
      if (t % 10 === 0) expect(a.checkInvariants()).toEqual([]);
    }
    expect(a.computeStateHash()).toBe(b.computeStateHash());
    expect(a.getSignalStates()).not.toEqual(fixed.getSignalStates());
  });

  it("lets an outside controller reproduce the built-in rule through the public API", () => {
    const builtIn = new TrafficSimulation(net, { ...OPTIONS, signalControl: "longest_queue" });
    const outside = new TrafficSimulation(net, { ...OPTIONS, signalControl: "external" });
    for (let t = 1; t <= 3000; t++) {
      builtIn.step();
      outside.step();
      if (t % 50 !== 0) continue;
      const seen = outside.getSignalObservations();
      expect(seen).toHaveLength(39);
      for (const obs of seen) outside.requestSignalPhase(obs.nodeIndex, longestQueuePhase(obs));
    }
    expect(outside.getSignalStates()).toEqual(builtIn.getSignalStates());
    expect(outside.getMetrics(false)).toEqual(builtIn.getMetrics(false));
  });
});

describe("trained signal policy", () => {
  it("gives every phase its own detectors, the signal's timing, and its strongest rival", () => {
    const obs: SignalObservation = {
      nodeIndex: 0,
      nodeId: "n",
      phaseIndex: 0,
      greenSec: 30,
      canSwitch: true,
      phases: [
        { queued: 1, detected: 2, redSec: 0, exitOccupancy: 0.5 },
        { queued: 4, detected: 6, redSec: 30, exitOccupancy: 0.25 },
      ],
    };
    expect(signalFeatures(obs)).toEqual([
      [0.1, 0.2, 0, 0.5, 1, 0.5, 0.4, 0.6, 0.5, 0.25],
      [0.4, 0.6, 0.5, 0.25, 0, 0.5, 0.1, 0.2, 0, 0.5],
    ]);
  });

  it("runs from a sandbox edit exactly as it did in the tests, and undo restores fixed timing", () => {
    const edited = new TrafficSimulation(net, OPTIONS);
    const untouched = new TrafficSimulation(net, OPTIONS);
    const outside = new TrafficSimulation(net, { ...OPTIONS, signalControl: "external" });
    edited.applyEdits([{ type: "set_signal_control", control: "ai" }]);
    expect(edited.computeStateHash()).not.toBe(untouched.computeStateHash());
    edited.applyEdits([]);
    expect(edited.computeStateHash()).toBe(untouched.computeStateHash());

    edited.applyEdits([{ type: "set_signal_control", control: "ai" }]);
    for (let t = 1; t <= 3000; t++) {
      edited.step();
      outside.step();
      if (t % 10 === 0) expect(edited.checkInvariants()).toEqual([]);
      if (t % 50 !== 0) continue;
      for (const obs of outside.getSignalObservations()) {
        outside.requestSignalPhase(obs.nodeIndex, policyPhase(TRAINED_SIGNAL_POLICY, obs));
      }
    }
    expect(edited.getMetrics(false)).toEqual(outside.getMetrics(false));

    // Changing control mid-run is safe in both directions
    for (const control of ["longest_queue", "fixed", "ai", "fixed"] as const) {
      edited.applyEdits([{ type: "set_signal_control", control }]);
      for (let t = 1; t <= 300; t++) {
        edited.step();
        expect(edited.checkInvariants()).toEqual([]);
      }
    }
  });
});

describe("towing", () => {
  it("clears wedged vehicles, counts them apart from arrivals, and keeps every trip accounted for", () => {
    const sim = new TrafficSimulation(net, { ...OPTIONS, seed: 3, spawnRatePerMin: 200 });
    let m = sim.getMetrics(false);
    // Far too much traffic always wedges someone sooner or later; when depends on the seed
    for (let t = 1; t <= 9000 && m.totalTowed === 0; t++) {
      sim.step();
      if (t % 50 !== 0) continue;
      expect(sim.checkInvariants()).toEqual([]);
      m = sim.getMetrics(false);
    }
    expect(m.totalTowed).toBeGreaterThan(0);
    expect(m.totalTowed).toBeLessThan(m.totalArrived * 0.1);
    expect(m.totalSpawned).toBe(m.activeCount + m.totalArrived + m.totalAbandoned + m.totalTowed);
  });
});
