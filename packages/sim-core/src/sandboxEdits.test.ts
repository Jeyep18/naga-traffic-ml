import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { TrafficSimulation } from "./engine";
import type { ScenarioEdit } from "./scenario";
import { type SimNetwork, VehicleTypeCode } from "./types";

const HERE = dirname(fileURLToPath(import.meta.url));
const NAGA_NETWORK_PATH = resolve(HERE, "../../../data/naga-centro-magsaysay/network.json");

function loadNagaNetwork(): SimNetwork {
  return JSON.parse(readFileSync(NAGA_NETWORK_PATH, "utf-8")) as SimNetwork;
}

describe("M3 Sandbox live edits, undo determinism, and invariants on Naga City", () => {
  const network = loadNagaNetwork();

  it("closes a major road live, reroutes traffic safely, and restores exact tick-0 hash on undo", () => {
    const sim = new TrafficSimulation(network, {
      seed: 20260730,
      maxVehicles: 400,
      spawnRatePerMin: 260,
      timeOfDay: "morning_rush",
      enableLocalBehaviors: true,
      enableCurbParking: true,
    });

    const baseHash0 = sim.computeStateHash();
    const panganiban = network.edges.find(
      (e) => e.name !== null && e.name.toLowerCase().includes("panganiban") && e.lengthM >= 40,
    );
    expect(panganiban).toBeDefined();
    const targetEdgeId = panganiban?.id ?? "";

    // Applying edit at tick 0 changes state hash; undoing restores exact bit-for-bit hash
    sim.applyEdits([{ type: "close_edge", edgeId: targetEdgeId }]);
    expect(sim.getClosedEdgeIds()).toEqual([targetEdgeId]);
    expect(sim.computeStateHash()).not.toBe(baseHash0);

    sim.applyEdits([]);
    expect(sim.getClosedEdgeIds()).toEqual([]);
    expect(sim.computeStateHash()).toBe(baseHash0);

    // Run 300 ticks, close road live mid-run, continue 300 more ticks with zero invariant violations
    for (let t = 0; t < 300; t++) sim.step();
    sim.applyEdits([{ type: "close_edge", edgeId: targetEdgeId }]);

    for (let t = 0; t < 300; t++) {
      sim.step();
      if (t % 25 === 0 || t === 299) {
        const violations = sim.checkInvariants();
        expect(violations, `Violations at post-close tick ${t}`).toEqual([]);
      }
    }

    // Fresh replay from tick 0 with same edit is bit-for-bit deterministic
    const replayA = new TrafficSimulation(network, {
      seed: 20260730,
      maxVehicles: 300,
      spawnRatePerMin: 220,
      timeOfDay: "morning_rush",
    });
    const replayB = new TrafficSimulation(network, {
      seed: 20260730,
      maxVehicles: 300,
      spawnRatePerMin: 220,
      timeOfDay: "morning_rush",
    });
    const edits: ScenarioEdit[] = [{ type: "close_edge", edgeId: targetEdgeId }];
    replayA.applyEdits(edits);
    replayB.applyEdits(edits);
    for (let t = 0; t < 250; t++) {
      replayA.step();
      replayB.step();
    }
    expect(replayA.computeStateHash()).toBe(replayB.computeStateHash());
    expect(replayA.checkInvariants()).toEqual([]);
  });

  it("counts trips cut off by closures as abandoned, never as arrivals, and blocks closed roads", () => {
    const sim = new TrafficSimulation(network, {
      seed: 20260730,
      maxVehicles: 400,
      spawnRatePerMin: 260,
      timeOfDay: "morning_rush",
    });
    for (let t = 0; t < 600; t++) sim.step();
    expect(sim.getMetrics().totalAbandoned).toBe(0);

    // Close the 6 roads holding the most vehicles
    const edgeOf = new Map<number, string>();
    const occupancy = new Map<string, number>();
    const readEdges = (): void => {
      edgeOf.clear();
      const buf = sim.packVehicleBuffer();
      for (let i = 0; i < buf.length; i += 8) {
        const info = sim.getVehicleInspectInfo(buf[i] ?? 0);
        // While crossing a junction, `edgeId` may already be stale, so only read settled vehicles
        if (info && !info.inIntersection) edgeOf.set(info.id, info.edgeId);
      }
    };
    readEdges();
    for (const id of edgeOf.values()) occupancy.set(id, (occupancy.get(id) ?? 0) + 1);
    const closed = Array.from(occupancy)
      .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
      .slice(0, 6)
      .map(([edgeId]) => edgeId);
    const closedSet = new Set(closed);
    const committed = new Set<number>();
    const buf = sim.packVehicleBuffer();
    for (let i = 0; i < buf.length; i += 8) {
      const info = sim.getVehicleInspectInfo(buf[i] ?? 0);
      if (info && (info.inIntersection || closedSet.has(info.edgeId))) committed.add(info.id);
    }
    sim.applyEdits(closed.map((edgeId) => ({ type: "close_edge", edgeId })));

    for (let t = 0; t < 900; t++) {
      sim.step();
      if (t % 25 !== 0) continue;
      expect(sim.checkInvariants()).toEqual([]);
      readEdges();
      for (const [id, edgeId] of edgeOf) {
        if (closedSet.has(edgeId)) expect(committed.has(id), `#${id} entered ${edgeId}`).toBe(true);
      }
    }
    const m = sim.getMetrics();
    expect(m.totalAbandoned).toBeGreaterThan(0);
    expect(m.totalSpawned).toBe(m.activeCount + m.totalArrived + m.totalAbandoned);
  });

  it("restores the exact run when curb parking is switched off and on at tick 0", () => {
    const config = { seed: 20260730, maxVehicles: 300, spawnRatePerMin: 220 };
    const fresh = new TrafficSimulation(network, config);
    const toggled = new TrafficSimulation(network, config);
    const close: ScenarioEdit = {
      type: "close_edge",
      edgeId: fresh.getCurbObstacles().find((o) => o.kind === "parked_indefinite")?.edgeId ?? "",
    };

    toggled.applyEdits([{ type: "set_curb_parking", enabled: false }]);
    expect(toggled.computeStateHash()).not.toBe(fresh.computeStateHash());
    toggled.applyEdits([]);
    expect(toggled.computeStateHash()).toBe(fresh.computeStateHash());

    // Switching parking back on in the same edit list that closes a road must match a clean replay
    toggled.applyEdits([{ type: "set_curb_parking", enabled: false }, close]);
    toggled.applyEdits([close]);
    fresh.applyEdits([close]);
    for (let t = 0; t < 200; t++) {
      fresh.step();
      toggled.step();
    }
    expect(toggled.computeStateHash()).toBe(fresh.computeStateHash());
  });

  it("keeps a disabled signal frozen when a shorter green is edited on it", () => {
    const sim = new TrafficSimulation(network, { seed: 1, maxVehicles: 1, spawnRatePerMin: 0 });
    const nodeId = sim.getSignalStates().find((s) => s.light === "green")?.nodeId ?? "";
    const read = () => sim.getSignalStates().find((s) => s.nodeId === nodeId);
    const phaseIndex = read()?.phaseIndex ?? 0;
    sim.applyEdits([{ type: "set_signal_timing", nodeId, phaseIndex, greenSec: 120 }]);
    while ((read()?.elapsedTicks ?? 0) < 200) sim.step();
    const edits: ScenarioEdit[] = [
      { type: "set_signal_timing", nodeId, phaseIndex, greenSec: 5 },
      { type: "toggle_signal", nodeId, enabled: false },
    ];
    sim.applyEdits(edits);
    sim.step();
    sim.applyEdits([...edits, { type: "set_jeepney_stops", policy: "marked_stops_only" }]);
    sim.step();
    expect(read()?.light).toBe("green");
    expect(read()?.phaseIndex).toBe(phaseIndex);
  });

  it("flips a two-way street to one-way by closing only its reverse sibling", () => {
    const sim = new TrafficSimulation(network, {
      seed: 777,
      maxVehicles: 350,
      spawnRatePerMin: 240,
      timeOfDay: "morning_rush",
    });

    const twoWayEdge = network.edges.find(
      (e) => !e.oneway && e.lengthM >= 35 && sim.getReverseEdgeId(e.id) !== null,
    );
    expect(twoWayEdge).toBeDefined();
    const edgeId = twoWayEdge?.id ?? "";
    const revId = sim.getReverseEdgeId(edgeId);
    expect(revId).not.toBeNull();

    sim.applyEdits([{ type: "set_oneway", edgeId, oneway: true }]);
    expect(sim.getClosedEdgeIds()).toEqual([revId]);
    expect(sim.getOneWayOverrideEdgeIds()).toEqual([edgeId]);

    for (let t = 0; t < 300; t++) {
      sim.step();
      if (t % 50 === 0) expect(sim.checkInvariants()).toEqual([]);
    }

    // Restoring two-way reopens the reverse edge cleanly
    sim.applyEdits([]);
    expect(sim.getClosedEdgeIds()).toEqual([]);
    expect(sim.getOneWayOverrideEdgeIds()).toEqual([]);
  });

  it("applies live signal timing edits, signal disable, and jeepney marked-stops-only policy cleanly", () => {
    const sim = new TrafficSimulation(network, {
      seed: 20260730,
      maxVehicles: 350,
      spawnRatePerMin: 240,
      timeOfDay: "morning_rush",
    });

    const sigNode = network.nodes.find(
      (n) => n.control === "signal" && (n.signalConfig?.phases.length ?? 0) >= 2,
    );
    expect(sigNode).toBeDefined();
    const nodeId = sigNode?.id ?? "";
    const baseHash0 = sim.computeStateHash();

    sim.applyEdits([
      { type: "set_signal_timing", nodeId, phaseIndex: 0, greenSec: 45 },
      { type: "set_jeepney_stops", policy: "marked_stops_only" },
    ]);
    expect(sim.getSignalPhaseGreenSecs(nodeId)?.[0]).toBe(45);
    expect(sim.getJeepneyStopPolicy()).toBe("marked_stops_only");
    expect(sim.computeStateHash()).not.toBe(baseHash0);

    // Undo restores exact tick-0 hash
    sim.applyEdits([]);
    expect(sim.getJeepneyStopPolicy()).toBe("anywhere");
    expect(sim.computeStateHash()).toBe(baseHash0);

    // Run with marked_stops_only + disabled signal + timing edit and verify zero invariants fail
    const secondSig = network.nodes.find((n) => n.control === "signal" && n.id !== nodeId);
    const edits: ScenarioEdit[] = [
      { type: "set_signal_timing", nodeId, phaseIndex: 0, greenSec: 45 },
      { type: "set_jeepney_stops", policy: "marked_stops_only" },
    ];
    if (secondSig) {
      edits.push({ type: "toggle_signal", nodeId: secondSig.id, enabled: false });
    }
    sim.applyEdits(edits);

    const stationEdgeIds = new Set(
      sim.stations.filter((s) => s.kind === "tricycle_etrike_station").map((s) => s.edgeId),
    );

    for (let t = 0; t < 400; t++) {
      sim.step();
      if (t % 20 === 0) {
        expect(sim.checkInvariants()).toEqual([]);
        // Verify any jeepney currently loading passengers is strictly on a marked station bay edge
        const buf = sim.packVehicleBuffer();
        const count = buf.length / 8;
        for (let i = 0; i < count; i++) {
          const type = buf[i * 8 + 6];
          const flags = buf[i * 8 + 7] ?? 0;
          if (type === VehicleTypeCode.Jeepney && (flags & 16) !== 0) {
            const vid = buf[i * 8] ?? 0;
            const info = sim.getVehicleInspectInfo(vid);
            expect(info).not.toBeNull();
            expect(stationEdgeIds.has(info?.edgeId ?? "")).toBe(true);
          }
        }
      }
    }
  });
});
