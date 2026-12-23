import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  PEDESTRIAN_BUFFER_STRIDE,
  resolveNagaStations,
  TrafficSimulation,
  VEHICLE_PROFILES,
  VEHICLE_BUFFER_STRIDE,
  VehicleTypeCode,
} from "@naga/sim-core";
import * as THREE from "three";
import { describe, expect, it } from "vitest";

import { NetworkFileSchema } from "@/data/schemas";
import {
  buildBusCorridorOverlayGeometry,
  buildClosedRoadsOverlayGeometry,
  buildOneWayArrowsGeometry,
} from "@/scene/geometryBuilders";
import {
  buildNoEntrySignGeometry,
  buildYieldSignGeometry,
  computeRoadRuleSigns,
} from "@/scene/RoadRulesLayer";
import {
  buildTrafficLightHardwareGeometry,
  computePoleRoadClearanceM,
  computeSignalPlacements,
} from "@/scene/SignalAssembly";
import { type InterpolatedPose, TrafficSnapshotInterpolator } from "@/scene/trafficInterpolation";
import { buildVehicleGeometry, DETAIL_LEVELS } from "@/scene/vehicleModels";
import { useAppStore } from "@/store/useAppStore";
import type { WorkerToMainMessage } from "@/worker/simProtocol";
import { applyWorkerMessage, type LiveSimFrameRef } from "@/worker/useSimulationWorker";

function makeBuf(rows: readonly (readonly number[])[]): Float32Array {
  const buf = new Float32Array(rows.length * VEHICLE_BUFFER_STRIDE);
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (!r) continue;
    for (let j = 0; j < VEHICLE_BUFFER_STRIDE; j++) {
      buf[i * VEHICLE_BUFFER_STRIDE + j] = r[j] ?? 0;
    }
  }
  return buf;
}

describe("TrafficSnapshotInterpolator, Worker protocol, SignalAssembly & M2 smoke test", () => {
  it("interpolates vehicle positions and unit headings smoothly across snapshots", () => {
    const interp = new TrafficSnapshotInterpolator();
    interp.pushFrame(makeBuf([[1, 10, 20, 1, 0, 5, 0, 0]]), 1000, 1);
    interp.pushFrame(makeBuf([[1, 12, 22, 0, 1, 7, 0, 1]]), 1100, 1);

    const out: InterpolatedPose = { id: 0, x: 0, y: 0, ux: 0, uy: 0, speed: 0, type: 0, flags: 0 };
    expect(interp.sampleSlot(0, 0.5, out)).toBe(true);
    expect(out.id).toBe(1);
    expect(out.x).toBeCloseTo(11, 5);
    expect(out.y).toBeCloseTo(21, 5);
    expect(out.speed).toBeCloseTo(6, 5);
    expect(out.ux).toBeCloseTo(Math.SQRT1_2, 5);
    expect(out.uy).toBeCloseTo(Math.SQRT1_2, 5);
  });

  it("rejects stale worker runId frames and mismatched follow arrivals (Medium #5)", () => {
    const frameState: LiveSimFrameRef = {
      interpolator: new TrafficSnapshotInterpolator(),
      people: new TrafficSnapshotInterpolator(PEDESTRIAN_BUFFER_STRIDE),
      signalLightByNodeId: new Map(),
      disabledSignalNodeIds: new Set(),
      signalVersion: 0,
      curbObstacles: [],
      obstacleVersion: 0,
      edgeCongestion: null,
      congestionVersion: 0,
    };

    const store = useAppStore.getState();
    store.followVehicle(20);
    expect(useAppStore.getState().followedVehicleId).toBe(20);
    expect(useAppStore.getState().followedVehicleInfo).toBeNull();

    // Stale frame from runId 1 after reset bumped activeRunId to 2 (with reused vehicle ID 20!)
    const staleResetMsg: WorkerToMainMessage = {
      type: "frame",
      runId: 1,
      tick: 500,
      simTimeSec: 50,
      vehicles: makeBuf([[20, 5, 5, 1, 0, 4, 0, 0]]),
      people: new Float32Array(),
      count: 1,
      signals: [],
      followedVehicleId: 20,
      followedInfo: null,
      arrivedVehicleId: 20,
    };
    expect(applyWorkerMessage(staleResetMsg, 2, frameState, 1, 1000)).toBe(false);
    expect(useAppStore.getState().followedVehicleId).toBe(20);
    expect(frameState.interpolator.getVehicleCount()).toBe(0);

    // Current runId 2, but delayed arrival belongs to previously followed car #10, NOT car #20
    const staleFollowMsg: WorkerToMainMessage = {
      type: "frame",
      runId: 2,
      tick: 10,
      simTimeSec: 1,
      vehicles: makeBuf([[20, 15, 25, 1, 0, 6, 0, 0]]),
      people: new Float32Array(),
      count: 1,
      signals: [],
      followedVehicleId: 10,
      followedInfo: {
        id: 10,
        type: VehicleTypeCode.Car,
        typeLabel: "Car",
        edgeId: "e1",
        roadName: "Old St",
        lane: 0,
        speedMps: 3,
        x: 0,
        y: 0,
        tripElapsedSec: 10,
        waitSec: 0,
        rerouteCount: 0,
        inIntersection: false,
        remainingEdges: 2,
        statusLabel: "Cruising",
      },
      arrivedVehicleId: 10,
    };
    expect(applyWorkerMessage(staleFollowMsg, 2, frameState, 1, 1100)).toBe(true);
    expect(useAppStore.getState().followedVehicleId).toBe(20);
    expect(useAppStore.getState().followedVehicleInfo).toBeNull();
  });

  it("raycasts instanced cars reliably after reset, move to x=200, and slot compaction (Medium #6)", () => {
    const geo = new THREE.BoxGeometry(4.4, 1.5, 1.8);
    const mat = new THREE.MeshBasicMaterial();
    const mesh = new THREE.InstancedMesh(geo, mat, 10);
    mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 10000);
    mesh.count = 0;

    // First raycast while empty (simulates click on empty reset frame)
    const raycaster = new THREE.Raycaster(new THREE.Vector3(0, 20, 0), new THREE.Vector3(0, -1, 0));
    expect(raycaster.intersectObject(mesh).length).toBe(0);

    // Spawn 2 cars: slot 0 at x=0, slot 1 at x=200
    const m0 = new THREE.Matrix4().makeTranslation(0, 0.75, 0);
    const m1 = new THREE.Matrix4().makeTranslation(200, 0.75, 0);
    mesh.count = 2;
    mesh.setMatrixAt(0, m0);
    mesh.setMatrixAt(1, m1);
    mesh.instanceMatrix.needsUpdate = true;

    raycaster.set(new THREE.Vector3(200, 20, 0), new THREE.Vector3(0, -1, 0));
    const hitsBeforeCompact = raycaster.intersectObject(mesh);
    expect(hitsBeforeCompact.length).toBeGreaterThan(0);
    expect(hitsBeforeCompact[0]?.instanceId).toBe(1);

    // Compact slot 0 away so x=200 car moves into slot 0
    mesh.count = 1;
    mesh.setMatrixAt(0, m1);
    mesh.instanceMatrix.needsUpdate = true;
    const hitsAfterCompact = raycaster.intersectObject(mesh);
    expect(hitsAfterCompact.length).toBeGreaterThan(0);
    expect(hitsAfterCompact[0]?.instanceId).toBe(0);

    geo.dispose();
    mat.dispose();
  });

  it("runs a 60-simulated-second Naga smoke test and streams clean interpolated buffers", () => {
    const netPath = resolve(process.cwd(), "../../data/naga-centro-magsaysay/network.json");
    const parsed = NetworkFileSchema.parse(JSON.parse(readFileSync(netPath, "utf8")));

    const sim = new TrafficSimulation(
      {
        version: parsed.version,
        districtId: parsed.districtId,
        nodes: parsed.nodes,
        edges: parsed.edges,
        pois: parsed.pois,
      },
      {
        seed: 20260730,
        maxVehicles: 300,
        spawnRatePerMin: 240,
      },
    );

    const interp = new TrafficSnapshotInterpolator();
    for (let t = 1; t <= 600; t++) {
      sim.step();
      if (t === 599 || t === 600) {
        interp.pushFrame(sim.packVehicleBuffer(), 1000 + t * 100, 1);
      }
    }

    const metrics = sim.getMetrics(true);
    expect(sim.checkInvariants()).toEqual([]);
    expect(metrics.simTimeSec).toBe(60);
    expect(metrics.activeCount).toBeGreaterThan(50);
    expect(metrics.avgSpeedMps).toBeGreaterThan(1.5);
    expect(interp.getVehicleCount()).toBe(metrics.activeCount);

    const out: InterpolatedPose = { id: 0, x: 0, y: 0, ux: 0, uy: 0, speed: 0, type: 0, flags: 0 };
    const firstId = interp.getVehicleIdAtSlot(0);
    expect(firstId).not.toBeNull();
    expect(interp.sampleVehicleById(firstId ?? -1, 0.5, out)).toBe(true);
    expect(Number.isFinite(out.x)).toBe(true);
    expect(Number.isFinite(out.y)).toBe(true);
  });

  it("syncs vehicle cap, clears paused signal state on switch, and resets over-cap benchmarks (Medium #8/#9)", () => {
    const store = useAppStore.getState();
    store.setQuality("normal");
    expect(useAppStore.getState().maxVehicles).toBe(1000);

    // Simulate 800 active cars, then switch to Low Q (300 cap) and start 300 Bench -> clean reset
    store.setSimMetrics({
      tick: 500,
      simTimeSec: 50,
      activeCount: 800,
      totalSpawned: 820,
      totalArrived: 20,
      totalAbandoned: 0,
      totalTowed: 0,
      queuedDemand: 0,
      stoppedCount: 40,
      avgSpeedMps: 5,
      avgTravelTimeSec: 30,
      avgTimeOnRoadSec: 30,
      totalReroutes: 0,
      stateHash: 0,
      fleetCounts: { car: 200, motorcycle: 280, jeepney: 100, tricycle: 120, etrike: 70, bus: 30 },
      parkedObstacleCount: 40,
      loadingCount: 12,
      filteringCount: 8,
      pedestrians: null,
    });
    store.setQuality("low");
    expect(useAppStore.getState().maxVehicles).toBe(300);

    const nonceBefore = useAppStore.getState().simResetNonce;
    store.startBenchmark(600);
    expect(useAppStore.getState().simResetNonce).toBe(nonceBefore + 1);
    expect(useAppStore.getState().spawnRatePerMin).toBe(600);

    // Paused signal node switch must clear prior node's signal countdown immediately
    store.selectNode("nA");
    store.setSelectedSignalState({
      nodeIndex: 0,
      nodeId: "nA",
      phaseIndex: 0,
      light: "green",
      elapsedTicks: 10,
      remainingTicks: 200,
    });
    store.selectNode("nB");
    expect(useAppStore.getState().selectedSignalState).toBeNull();

    // Follow arrival matching ID clears cleanly
    store.followVehicle(42);
    expect(useAppStore.getState().cameraMode).toBe("follow");
    store.handleFollowedVehicleArrived(99); // Wrong ID ignored
    expect(useAppStore.getState().followedVehicleId).toBe(42);
    store.handleFollowedVehicleArrived(42); // Matching ID clears
    expect(useAppStore.getState().cameraMode).toBe("overview");
    expect(useAppStore.getState().followedVehicleId).toBeNull();
    expect(useAppStore.getState().followedNotice).toContain("#42");
  });

  it("places all 47 Naga cantilever traffic light bases clear of nearby lanes and turn paths (Medium #7)", () => {
    const netPath = resolve(process.cwd(), "../../data/naga-centro-magsaysay/network.json");
    const parsed = NetworkFileSchema.parse(JSON.parse(readFileSync(netPath, "utf8")));
    const signalNodes = parsed.nodes.filter((n) => n.control === "signal");
    const placements = computeSignalPlacements(signalNodes, parsed.edges);

    expect(placements.length).toBe(signalNodes.length);
    for (const p of placements) {
      const nearbyEdges = parsed.edges.filter((e) => {
        const p0 = e.points[0];
        const p1 = e.points[e.points.length - 1];
        return (
          e.fromNode === p.node.id ||
          e.toNode === p.node.id ||
          (p0 && Math.hypot(p0[0] - p.node.x, p0[1] - p.node.y) < 35) ||
          (p1 && Math.hypot(p1[0] - p.node.x, p1[1] - p.node.y) < 35)
        );
      });
      const clearance = computePoleRoadClearanceM(p.poleX, p.poleY, nearbyEdges, p.node);
      expect(
        clearance,
        `node ${p.node.id} pole clearance ${clearance.toFixed(2)} m`,
      ).toBeGreaterThan(0);
      expect(Math.hypot(p.ux, p.uy)).toBeCloseTo(1, 3);
    }

    const hwGeo = buildTrafficLightHardwareGeometry();
    expect(hwGeo.getAttribute("position").count).toBeGreaterThan(100);
    hwGeo.dispose();
  });

  it("builds every vehicle class to its simulated size at every detail level", () => {
    for (const cls of [
      VehicleTypeCode.Car,
      VehicleTypeCode.Motorcycle,
      VehicleTypeCode.Jeepney,
      VehicleTypeCode.Tricycle,
      VehicleTypeCode.ETrike,
      VehicleTypeCode.Bus,
    ]) {
      const profile = VEHICLE_PROFILES[cls];
      let previousCount = Infinity;
      for (const detail of DETAIL_LEVELS) {
        const geo = buildVehicleGeometry(cls, detail);
        const count = geo.getAttribute("position").count;
        expect(count).toBeLessThan(previousCount);
        previousCount = count;
        geo.computeBoundingBox();
        const size = geo.boundingBox?.getSize(new THREE.Vector3()) ?? new THREE.Vector3();
        const label = `class ${cls} detail ${detail}`;
        // Never larger than the footprint the simulation keeps clear, and never visibly smaller.
        expect(size.x, `${label} length`).toBeLessThanOrEqual(profile.lengthM + 0.02);
        expect(size.z, `${label} width`).toBeLessThanOrEqual(profile.widthM + 0.02);
        // The far model drops handlebars and wheels, which are under a pixel at that distance.
        if (detail < 2) {
          expect(size.x, `${label} length`).toBeGreaterThan(profile.lengthM * 0.92);
          expect(size.z, `${label} width`).toBeGreaterThan(profile.widthM * 0.85);
        }
        geo.dispose();
      }
    }
  });

  it("resolves all 18 Naga standby stations + Bicol Central Station and updates M4 store state cleanly", () => {
    const netPath = resolve(process.cwd(), "../../data/naga-centro-magsaysay/network.json");
    const parsed = NetworkFileSchema.parse(JSON.parse(readFileSync(netPath, "utf8")));
    const stations = resolveNagaStations({
      version: parsed.version,
      districtId: parsed.districtId,
      nodes: parsed.nodes,
      edges: parsed.edges,
      pois: parsed.pois,
    });

    expect(stations.length).toBe(19);
    expect(stations.filter((s) => s.kind === "bus_terminal").length).toBe(1);
    expect(stations.filter((s) => s.kind === "tricycle_etrike_station").length).toBe(18);

    const store = useAppStore.getState();
    store.setStations(stations);
    store.selectStation("sta-sm-south");
    expect(useAppStore.getState().selectedStationId).toBe("sta-sm-south");
    expect(useAppStore.getState().selectedEdgeId).toBeNull();
    expect(useAppStore.getState().selectedNodeId).toBeNull();

    store.setSpawnRatePerMin(260);
    store.setTimeOfDay("late_night");
    expect(useAppStore.getState().timeOfDay).toBe("late_night");
    expect(useAppStore.getState().spawnRatePerMin).toBe(25);
    store.setTimeOfDay("morning_rush");
    expect(useAppStore.getState().spawnRatePerMin).toBe(60);

    store.setEnableCurbParking(false);
    expect(useAppStore.getState().enableCurbParking).toBe(false);
    store.setEnableCurbParking(true);
    expect(useAppStore.getState().enableCurbParking).toBe(true);
    store.selectStation(null);
  });

  it("builds one-way asphalt arrows, bus corridor overlay, and No-Entry / Yield roadside signs cleanly", () => {
    const netPath = resolve(process.cwd(), "../../data/naga-centro-magsaysay/network.json");
    const parsed = NetworkFileSchema.parse(JSON.parse(readFileSync(netPath, "utf8")));

    const arrowsGeo = buildOneWayArrowsGeometry(parsed.edges);
    expect(arrowsGeo.getAttribute("position").count).toBeGreaterThan(300);
    arrowsGeo.dispose();

    // Links too short for a whole arrow get none: it would be painted inside the junction
    const shortOneWay = parsed.edges.filter((e) => e.oneway && e.lengthM < 12);
    expect(shortOneWay.length).toBeGreaterThan(0);
    const shortArrowGeo = buildOneWayArrowsGeometry(shortOneWay);
    expect(shortArrowGeo.getAttribute("position").count).toBe(0);
    shortArrowGeo.dispose();
    // Ordinary short blocks still show their direction
    const blocks = parsed.edges.filter((e) => e.oneway && e.lengthM >= 25);
    for (const block of blocks) {
      const geo = buildOneWayArrowsGeometry([block]);
      expect(geo.getAttribute("position").count).toBeGreaterThan(0);
      geo.dispose();
    }

    const busGeo = buildBusCorridorOverlayGeometry(parsed.edges);
    expect(busGeo.getAttribute("position").count).toBeGreaterThan(500);
    busGeo.dispose();

    const signs = computeRoadRuleSigns(parsed.nodes, parsed.edges);
    expect(signs.noEntry.length).toBeGreaterThan(30);
    expect(signs.yieldSigns.length).toBeGreaterThan(20);

    // No-Entry sign must place its white prohibition bar strictly on the front (+X) face (Codex Medium #5)
    const noEntryGeo = buildNoEntrySignGeometry();
    const nePos = noEntryGeo.getAttribute("position") as THREE.BufferAttribute;
    const neCol = noEntryGeo.getAttribute("color") as THREE.BufferAttribute;
    expect(nePos.count).toBe(neCol.count);
    let whiteVerts = 0;
    let redRearVerts = 0;
    for (let i = 0; i < nePos.count; i++) {
      const x = nePos.getX(i);
      const r = neCol.getX(i);
      const g = neCol.getY(i);
      const b = neCol.getZ(i);
      if (r > 0.85 && g > 0.85 && b > 0.85) {
        whiteVerts += 1;
        expect(x).toBeGreaterThan(0);
      }
      if (r > 0.5 && g < 0.2 && x < -0.001) {
        redRearVerts += 1;
      }
    }
    expect(whiteVerts).toBeGreaterThan(0);
    expect(redRearVerts).toBe(0);
    noEntryGeo.dispose();

    // Yield sign triangle must point strictly DOWN (apex at y ≈ 2.35 - 0.5, flat top at y ≈ 2.35 + 0.25)
    const yieldGeo = buildYieldSignGeometry();
    const yPos = yieldGeo.getAttribute("position") as THREE.BufferAttribute;
    const yCol = yieldGeo.getAttribute("color") as THREE.BufferAttribute;
    expect(yPos.count).toBe(yCol.count);
    let minTriY = Infinity;
    let maxTriY = -Infinity;
    for (let i = 0; i < yPos.count; i++) {
      const r = yCol.getX(i);
      const g = yCol.getY(i);
      if (r > 0.5 && g < 0.2) {
        const y = yPos.getY(i);
        if (y < minTriY) minTriY = y;
        if (y > maxTriY) maxTriY = y;
      }
    }
    // Downward-pointing equilateral triangle centered at y = 2.35 has lower reach (~0.5) > upper reach (~0.25)
    expect(2.35 - minTriY).toBeGreaterThan(maxTriY - 2.35 + 0.15);
    expect(minTriY).toBeCloseTo(2.35 - 0.5, 2);
    expect(maxTriY).toBeCloseTo(2.35 + 0.25, 2);
    yieldGeo.dispose();
  });

  it("supports M3 sandbox edits, undo/redo history, closed-road overlay geometry, and baseline comparison dispatch", () => {
    const netPath = resolve(process.cwd(), "../../data/naga-centro-magsaysay/network.json");
    const parsed = NetworkFileSchema.parse(JSON.parse(readFileSync(netPath, "utf8")));
    const firstEdge = parsed.edges[0];
    expect(firstEdge).toBeDefined();
    const edgeId = firstEdge?.id ?? "";

    // Closed-road barricade geometry emits upward-facing quads + end X stripes
    const closedGeo = buildClosedRoadsOverlayGeometry(parsed.edges, [edgeId]);
    const pos = closedGeo.getAttribute("position");
    const norm = closedGeo.getAttribute("normal") as THREE.BufferAttribute;
    expect(pos.count).toBeGreaterThanOrEqual(18);
    for (let i = 0; i < norm.count; i++) {
      expect(norm.getY(i)).toBeCloseTo(1, 5);
    }
    closedGeo.dispose();

    // Store Undo / Redo & edit deduplication
    const store = useAppStore.getState();
    store.clearAllSandboxEdits();
    store.toggleCloseEdge(edgeId);
    expect(useAppStore.getState().sandboxEdits).toEqual([{ type: "close_edge", edgeId }]);
    expect(useAppStore.getState().undoStack.length).toBeGreaterThanOrEqual(1);

    store.setJeepneyStopPolicy("marked_stops_only");
    expect(useAppStore.getState().sandboxEdits.length).toBe(2);
    expect(useAppStore.getState().jeepneyStopPolicy).toBe("marked_stops_only");

    store.setSignalPhaseGreen("n1", 0, 45, 30);
    expect(useAppStore.getState().sandboxEdits.length).toBe(3);
    // Returning signal to base default removes the override cleanly
    store.setSignalPhaseGreen("n1", 0, 30, 30);
    expect(useAppStore.getState().sandboxEdits.length).toBe(2);

    store.undoSandboxEdit();
    expect(useAppStore.getState().sandboxEdits.length).toBe(3);
    store.redoSandboxEdit();
    expect(useAppStore.getState().sandboxEdits.length).toBe(2);

    // Worker comparison + runtime edit state dispatch updates store and disabledSignalNodeIds
    const frameState: LiveSimFrameRef = {
      interpolator: new TrafficSnapshotInterpolator(),
      people: new TrafficSnapshotInterpolator(PEDESTRIAN_BUFFER_STRIDE),
      signalLightByNodeId: new Map(),
      disabledSignalNodeIds: new Set(),
      signalVersion: 0,
      curbObstacles: [],
      obstacleVersion: 0,
      edgeCongestion: null,
      congestionVersion: 0,
    };

    const metricsMsg: WorkerToMainMessage = {
      type: "metrics",
      runId: 7,
      metrics: {
        tick: 300,
        simTimeSec: 30,
        activeCount: 110,
        totalSpawned: 120,
        totalArrived: 10,
        totalAbandoned: 0,
        totalTowed: 0,
        queuedDemand: 0,
        stoppedCount: 15,
        avgSpeedMps: 6.5,
        avgTravelTimeSec: 24,
        avgTimeOnRoadSec: 24,
        totalReroutes: 2,
        stateHash: 0,
        fleetCounts: { car: 30, motorcycle: 40, jeepney: 12, tricycle: 16, etrike: 10, bus: 2 },
        parkedObstacleCount: 42,
        loadingCount: 4,
        filteringCount: 3,
        pedestrians: null,
      },
      closedEdgeIds: [edgeId],
      disabledSignalNodeIds: ["n1"],
      signalTimings: { n1: [45, 25] },
      comparison: {
        baselineReady: true,
        editedMidRun: false,
        editedSample: null,
        baselineSample: {
          tick: 300,
          simTimeSec: 30,
          avgTimeOnRoadSec: 28,
          avgSpeedMps: 5.5,
          stoppedCount: 22,
          totalArrived: 8,
          totalAbandoned: 0,
          totalTowed: 0,
          activeCount: 112,
          areaDelay: null,
        },
        series: [
          {
            simTimeSec: 15,
            baselineSpeedKph: 18,
            editedSpeedKph: 20,
            baselineStopped: 18,
            editedStopped: 12,
          },
          {
            simTimeSec: 30,
            baselineSpeedKph: 19.8,
            editedSpeedKph: 23.4,
            baselineStopped: 22,
            editedStopped: 15,
          },
        ],
      },
    };
    expect(applyWorkerMessage(metricsMsg, 7, frameState, 1, 5000)).toBe(true);
    expect(frameState.disabledSignalNodeIds.has("n1")).toBe(true);
    expect(useAppStore.getState().closedEdgeIds).toEqual([edgeId]);
    expect(useAppStore.getState().baselineComparison?.baselineReady).toBe(true);
    expect(useAppStore.getState().baselineComparison?.baselineSample?.stoppedCount).toBe(22);

    // Resent identical runtime state keeps references, so the 3D scene never rebuilds geometry
    const before = useAppStore.getState();
    applyWorkerMessage(structuredClone(metricsMsg), 7, frameState, 1, 5250);
    expect(useAppStore.getState().closedEdgeIds).toBe(before.closedEdgeIds);
    expect(useAppStore.getState().signalTimings).toBe(before.signalTimings);

    // Clean up store edits for subsequent tests
    store.clearAllSandboxEdits();
  });
});
