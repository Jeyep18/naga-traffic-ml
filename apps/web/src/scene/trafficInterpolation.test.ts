import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { TrafficSimulation, VEHICLE_BUFFER_STRIDE, VehicleTypeCode } from "@naga/sim-core";
import * as THREE from "three";
import { describe, expect, it } from "vitest";

import { NetworkFileSchema } from "@/data/schemas";
import {
  buildTrafficLightHardwareGeometry,
  computePoleRoadClearanceM,
  computeSignalPlacements,
} from "@/scene/SignalAssembly";
import { type InterpolatedPose, TrafficSnapshotInterpolator } from "@/scene/trafficInterpolation";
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
      signalLightByNodeId: new Map(),
      signalVersion: 0,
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
      count: 1,
      signals: [],
      followedVehicleId: 10,
      followedInfo: {
        id: 10,
        type: VehicleTypeCode.Car,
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
      queuedDemand: 0,
      stoppedCount: 40,
      avgSpeedMps: 5,
      avgTravelTimeSec: 30,
      totalReroutes: 0,
      stateHash: 0,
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
});
