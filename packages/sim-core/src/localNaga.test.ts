import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { TrafficSimulation } from "./engine";
import { isBusCorridorEdge, resolveNagaStations } from "./nagaLocalData";
import { type SimNetwork, VEHICLE_BUFFER_STRIDE, VehicleTypeCode } from "./types";

function loadRealNagaNetwork(): SimNetwork {
  const path = resolve(process.cwd(), "../../data/naga-centro-magsaysay/network.json");
  return JSON.parse(readFileSync(path, "utf8")) as SimNetwork;
}

describe("M4 Local Naga Traffic behaviors", () => {
  it("resolves all 18 user-marked standby stations (including 6 adjusted pins) plus Bicol Central Station", () => {
    const net = loadRealNagaNetwork();
    const edgeById = new Map(net.edges.map((e) => [e.id, e]));
    const stations = resolveNagaStations(net);

    const busTerminals = stations.filter((s) => s.kind === "bus_terminal");
    const trikeStations = stations.filter((s) => s.kind === "tricycle_etrike_station");
    expect(busTerminals.length).toBe(1);
    expect(busTerminals[0]?.id).toBe("term-bicol-central");
    expect(trikeStations.length).toBe(18);

    const byId = new Map(stations.map((s) => [s.id, s]));
    expect(edgeById.get(byId.get("sta-adnu-gate")?.edgeId ?? "")?.name).toContain("Pedro Santos");
    expect(edgeById.get(byId.get("sta-bagumbayan-north")?.edgeId ?? "")?.name).toContain(
      "Bagumbayan",
    );
    expect(byId.get("sta-bagumbayan-north")?.sOnEdge ?? 0).toBeGreaterThan(130);
    expect(edgeById.get(byId.get("sta-mtvillanueva-bridge")?.edgeId ?? "")?.name).toContain(
      "Villanueva",
    );
    expect(edgeById.get(byId.get("sta-cityhall-miranda")?.edgeId ?? "")?.name).toContain("Miranda");
    expect(edgeById.get(byId.get("sta-magsaysay-rotonda")?.edgeId ?? "")?.name).toContain(
      "Leon Sa Aureus",
    );
    expect(edgeById.get(byId.get("sta-general-luna")?.edgeId ?? "")?.name).toContain("Abella");
  });

  it("spawns all 6 Naga vehicle classes, confines buses to the arterial bus corridor, caps bus/jeep counts, and prevents deadlocks", () => {
    const net = loadRealNagaNetwork();
    const edgeById = new Map(net.edges.map((e) => [e.id, e]));
    const sim = new TrafficSimulation(net, {
      seed: 20260730,
      maxVehicles: 1000,
      spawnRatePerMin: 720,
      timeOfDay: "morning_rush",
      enableCurbParking: true,
      enableLocalBehaviors: true,
    });

    let sawFiltering = false;
    let sawLoading = false;

    for (let t = 1; t <= 600; t++) {
      sim.step();
      const violations = sim.checkInvariants();
      expect(violations, `tick ${t}: ${violations.map((v) => v.detail).join("; ")}`).toEqual([]);
      if (t % 20 === 0) {
        const m = sim.getMetrics();
        if (m.filteringCount > 0) sawFiltering = true;
        if (m.loadingCount > 0) sawLoading = true;
        expect(m.fleetCounts.bus).toBeLessThanOrEqual(10);
        expect(m.fleetCounts.jeepney).toBeLessThanOrEqual(55);
      }
      // Every boarding/pickup vehicle must strictly be on curb lane 0 (Codex Medium #3)
      const stepBuf = sim.packVehicleBuffer();
      for (let bi = 0; bi < stepBuf.length; bi += VEHICLE_BUFFER_STRIDE) {
        const vid = stepBuf[bi] ?? -1;
        const info = sim.getVehicleInspectInfo(vid);
        if (
          info &&
          (info.statusLabel === "Curbside boarding" || info.statusLabel === "Station pickup")
        ) {
          expect(info.lane, `tick ${t}: vehicle #${vid} boarding on inner lane ${info.lane}`).toBe(
            0,
          );
        }
      }
    }

    // Verify every active CBD Bus stays strictly on Naga's designated bus corridor edges
    const buf = sim.packVehicleBuffer();
    let inspectedBuses = 0;
    for (let i = 0; i < buf.length; i += VEHICLE_BUFFER_STRIDE) {
      if (buf[i + 6] === VehicleTypeCode.Bus) {
        const info = sim.getVehicleInspectInfo(buf[i] ?? -1);
        if (info && !info.inIntersection) {
          inspectedBuses += 1;
          const edge = edgeById.get(info.edgeId);
          expect(
            edge && isBusCorridorEdge(edge),
            `bus on non-corridor edge ${info.edgeId} (${info.roadName})`,
          ).toBe(true);
        }
      }
    }
    expect(inspectedBuses).toBeGreaterThan(0);

    const m = sim.getMetrics(true);
    expect(m.fleetCounts.car).toBeGreaterThan(10);
    expect(m.fleetCounts.motorcycle).toBeGreaterThan(15);
    expect(m.fleetCounts.jeepney).toBeGreaterThan(3);
    expect(m.fleetCounts.tricycle).toBeGreaterThan(5);
    expect(m.fleetCounts.etrike).toBeGreaterThan(3);
    expect(m.fleetCounts.bus).toBeGreaterThan(0);
    expect(m.fleetCounts.bus).toBeLessThanOrEqual(10);
    expect(m.avgSpeedMps * 3.6).toBeGreaterThan(10);
    expect(m.parkedObstacleCount).toBeGreaterThan(40);
    expect(sawFiltering).toBe(true);
    expect(sawLoading).toBe(true);

    // Live per-edge congestion heatmap array matches edge count and marks active roads
    const congestion = sim.computeEdgeCongestion();
    expect(congestion.length).toBe(net.edges.length);
    let activeEdges = 0;
    for (let i = 0; i < congestion.length; i++) {
      if ((congestion[i] ?? 0) > 0) activeEdges += 1;
    }
    expect(activeEdges).toBeGreaterThan(30);

    // Toggling curbside parking off removes parked cars while retaining station standby queues
    const beforeObs = sim.getCurbObstacles().length;
    sim.setCurbParkingEnabled(false);
    const afterObs = sim.getCurbObstacles().length;
    expect(afterObs).toBeLessThan(beforeObs);
    expect(afterObs).toBeGreaterThan(0);

    // Switching time-of-day stays deterministic and invariant-clean
    sim.setTimeOfDay("evening_rush");
    for (let t = 0; t < 100; t++) {
      sim.step();
      expect(sim.checkInvariants()).toEqual([]);
    }
  });

  it("holds 0 world-space 2D OBB penetrations through tick 2,200 and counts only genuine destination arrivals (Codex High #1/#2)", () => {
    const net = loadRealNagaNetwork();
    const sim = new TrafficSimulation(net, {
      seed: 20260730,
      maxVehicles: 1000,
      spawnRatePerMin: 720,
      timeOfDay: "morning_rush",
      enableCurbParking: true,
      enableLocalBehaviors: true,
    });

    const codexCheckTicks = new Set([369, 371, 676, 1058, 2131]);
    let prevRemaining = new Map<number, number>();
    let verifiedGenuineArrivals = 0;

    for (let t = 1; t <= 2200; t++) {
      sim.step();
      if (codexCheckTicks.has(t) || t % 50 === 0) {
        const violations = sim.checkInvariants();
        expect(violations, `tick ${t}: ${violations.map((v) => v.detail).join("; ")}`).toEqual([]);
      }

      // Track every vehicle through tick 800 to confirm zero premature deadlock removals
      if (t <= 800) {
        const nextRemaining = new Map<number, number>();
        const buf = sim.packVehicleBuffer();
        for (let i = 0; i < buf.length; i += VEHICLE_BUFFER_STRIDE) {
          const vid = buf[i] ?? -1;
          const info = sim.getVehicleInspectInfo(vid);
          if (info) nextRemaining.set(vid, info.remainingEdges);
        }
        for (const [vid, rem] of prevRemaining.entries()) {
          if (!nextRemaining.has(vid)) {
            expect(
              rem,
              `tick ${t}: vehicle #${vid} departed with ${rem} remaining edges (premature removal)`,
            ).toBe(0);
            verifiedGenuineArrivals += 1;
          }
        }
        prevRemaining = nextRemaining;
      }
    }

    const finalM = sim.getMetrics();
    expect(verifiedGenuineArrivals).toBeGreaterThan(10);
    expect(finalM.totalSpawned).toBe(finalM.activeCount + finalM.totalArrived + finalM.totalTowed);
    expect(finalM.fleetCounts.bus).toBeLessThanOrEqual(10);
    expect(finalM.fleetCounts.jeepney).toBeLessThanOrEqual(55);
  });

  it("enforces shared fleet limits in public spawnTrip, updates tick-0 state hashes & standby queues cleanly, and tracks clipped trailing congestion (Codex Medium #1-#4, Low #1)", () => {
    const net = loadRealNagaNetwork();
    const nodeIdxById = new Map(net.nodes.map((n, idx) => [n.id, idx]));

    // 1. State hash sensitivity at tick 0 + standby queue sync without clobbering parked cars
    const simMorning = new TrafficSimulation(net, {
      seed: 20260730,
      maxVehicles: 1000,
      spawnRatePerMin: 260,
      timeOfDay: "morning_rush",
      enableCurbParking: true,
    });
    const simNight = new TrafficSimulation(net, {
      seed: 20260730,
      maxVehicles: 1000,
      spawnRatePerMin: 260,
      timeOfDay: "morning_rush",
      enableCurbParking: true,
    });
    const hashBefore = simMorning.computeStateHash();
    expect(simNight.computeStateHash()).toBe(hashBefore);
    const parkedBefore = simNight
      .getCurbObstacles()
      .filter((o) => o.kind === "parked_indefinite" || o.kind === "parked_momentary").length;
    const standbyMorning = simNight
      .getCurbObstacles()
      .filter(
        (o) => o.kind === "station_standby_trike" || o.kind === "station_standby_etrike",
      ).length;
    const verBefore = simNight.getCurbObstaclesVersion();

    simNight.setTimeOfDay("late_night");
    expect(simNight.computeStateHash()).not.toBe(hashBefore);
    expect(simNight.getCurbObstaclesVersion()).toBeGreaterThan(verBefore);
    const parkedAfterNight = simNight
      .getCurbObstacles()
      .filter((o) => o.kind === "parked_indefinite" || o.kind === "parked_momentary").length;
    const standbyNight = simNight
      .getCurbObstacles()
      .filter(
        (o) => o.kind === "station_standby_trike" || o.kind === "station_standby_etrike",
      ).length;
    expect(standbyMorning).toBeGreaterThan(standbyNight);
    expect(standbyNight).toBe(18);
    expect(parkedAfterNight).toBe(parkedBefore);

    // Toggling parking off and back on must preserve night standby queue count (18)
    simNight.setCurbParkingEnabled(false);
    simNight.setCurbParkingEnabled(true);
    const standbyAfterToggle = simNight
      .getCurbObstacles()
      .filter(
        (o) => o.kind === "station_standby_trike" || o.kind === "station_standby_etrike",
      ).length;
    expect(standbyAfterToggle).toBe(18);

    // 2. Shared admission fleet limits via public spawnTrip() even above maxVehicles=1000
    const capSim = new TrafficSimulation(net, {
      seed: 123,
      maxVehicles: 1500,
      spawnRatePerMin: 0,
      timeOfDay: "morning_rush",
      enableCurbParking: false,
      enableLocalBehaviors: true,
    });
    let spawnedBuses = 0;
    for (const e of net.edges) {
      if (!isBusCorridorEdge(e)) continue;
      const fromIdx = nodeIdxById.get(e.fromNode);
      const toIdx = nodeIdxById.get(e.toNode);
      if (fromIdx === undefined || toIdx === undefined) continue;
      if (capSim.spawnTrip(fromIdx, toIdx, VehicleTypeCode.Bus) !== null) {
        spawnedBuses += 1;
      }
      if (spawnedBuses >= 15) break;
    }
    expect(capSim.getMetrics().fleetCounts.bus).toBeLessThanOrEqual(10);
    expect(spawnedBuses).toBe(10);

    let spawnedJeeps = 0;
    for (const e of net.edges) {
      const fromIdx = nodeIdxById.get(e.fromNode);
      const toIdx = nodeIdxById.get(e.toNode);
      if (fromIdx === undefined || toIdx === undefined) continue;
      if (capSim.spawnTrip(fromIdx, toIdx, VehicleTypeCode.Jeepney) !== null) {
        spawnedJeeps += 1;
      }
      if (spawnedJeeps >= 65) break;
    }
    expect(capSim.getMetrics().fleetCounts.jeepney).toBeLessThanOrEqual(55);
    expect(spawnedJeeps).toBe(55);

    // 3. Clipped trailing occupancy keeps approach edge congestion non-zero during movement crossing (Low #1)
    const transSim = new TrafficSimulation(net, {
      seed: 20260730,
      maxVehicles: 100,
      spawnRatePerMin: 720,
      timeOfDay: "morning_rush",
      enableCurbParking: false,
    });
    let verifiedTrailingCongestion = false;
    for (let t = 1; t <= 120 && !verifiedTrailingCongestion; t++) {
      transSim.step();
      const buf = transSim.packVehicleBuffer();
      const cong = transSim.computeEdgeCongestion();
      for (let i = 0; i < buf.length; i += VEHICLE_BUFFER_STRIDE) {
        const info = transSim.getVehicleInspectInfo(buf[i] ?? -1);
        if (info && info.inIntersection) {
          const eIdx = net.edges.findIndex((e) => e.id === info.edgeId);
          if (eIdx >= 0 && (cong[eIdx] ?? 0) > 0) {
            verifiedTrailingCongestion = true;
            break;
          }
        }
      }
    }
    expect(verifiedTrailingCongestion).toBe(true);
  });
});
