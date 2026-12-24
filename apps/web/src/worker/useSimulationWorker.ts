import {
  type CurbObstacleSnapshot,
  PEDESTRIAN_BUFFER_STRIDE,
  type SignalRuntimeState,
} from "@naga/sim-core";
import { type RefObject, useEffect, useRef } from "react";

import type { DistrictBundle } from "@/data/schemas";
import { tourArea } from "@/guide/suggestions";
import { TrafficSnapshotInterpolator } from "@/scene/trafficInterpolation";
import { useAppStore } from "@/store/useAppStore";

import type { MainToWorkerMessage, WorkerToMainMessage } from "./simProtocol";

export interface LiveSimFrameRef {
  interpolator: TrafficSnapshotInterpolator;
  people: TrafficSnapshotInterpolator;
  signalLightByNodeId: Map<string, SignalRuntimeState>;
  disabledSignalNodeIds: Set<string>;
  signalVersion: number;
  curbObstacles: CurbObstacleSnapshot[];
  obstacleVersion: number;
  edgeCongestion: Uint8Array | null;
  congestionVersion: number;
}

/**
 * Pure message dispatcher so run-generation filtering and stale follow-arrival guards
 * can be unit-tested deterministically without a live Worker global.
 */
export function applyWorkerMessage(
  msg: WorkerToMainMessage,
  activeRunId: number,
  frameState: LiveSimFrameRef,
  simSpeed: number,
  nowMs: number,
): boolean {
  if (msg.runId !== activeRunId) {
    return false;
  }

  if (msg.type === "frame") {
    frameState.interpolator.pushFrame(msg.vehicles, nowMs, simSpeed);
    frameState.people.pushFrame(msg.people, nowMs, simSpeed);
    frameState.signalLightByNodeId.clear();
    for (let i = 0; i < msg.signals.length; i++) {
      const sig = msg.signals[i];
      if (sig) frameState.signalLightByNodeId.set(sig.nodeId, sig);
    }
    frameState.signalVersion += 1;

    if (msg.curbObstacles !== undefined) {
      frameState.curbObstacles = msg.curbObstacles;
      frameState.obstacleVersion += 1;
    }

    const st = useAppStore.getState();
    if (msg.stations !== undefined) {
      st.setStations(msg.stations);
    }
    if (msg.streetPaint !== undefined) st.setStreetPaint(msg.streetPaint);
    if (st.selectedNodeId !== null) {
      const liveSig = frameState.signalLightByNodeId.get(st.selectedNodeId) ?? null;
      if (
        st.selectedSignalState?.nodeId !== liveSig?.nodeId ||
        st.selectedSignalState?.light !== liveSig?.light ||
        st.selectedSignalState?.phaseIndex !== liveSig?.phaseIndex
      ) {
        st.setSelectedSignalState(liveSig);
      }
    }

    if (msg.arrivedVehicleId !== null && msg.arrivedVehicleId === st.followedVehicleId) {
      st.handleFollowedVehicleArrived(msg.arrivedVehicleId);
    } else if (
      st.followedVehicleId !== null &&
      msg.followedVehicleId === st.followedVehicleId &&
      (msg.followedInfo === null || msg.followedInfo.id === st.followedVehicleId)
    ) {
      st.setFollowedVehicleInfo(msg.followedInfo);
    }
    return true;
  }

  if (msg.type === "metrics") {
    if (msg.edgeCongestion !== undefined) {
      frameState.edgeCongestion = msg.edgeCongestion;
      frameState.congestionVersion += 1;
    }
    if (msg.disabledSignalNodeIds !== undefined) {
      frameState.disabledSignalNodeIds = new Set(msg.disabledSignalNodeIds);
      frameState.signalVersion += 1;
    }
    const st = useAppStore.getState();
    st.setSimMetrics(msg.metrics);
    st.setSandboxRuntimeState({
      ...(msg.closedEdgeIds !== undefined ? { closedEdgeIds: msg.closedEdgeIds } : {}),
      ...(msg.oneWayOverrideEdgeIds !== undefined
        ? { oneWayOverrideEdgeIds: msg.oneWayOverrideEdgeIds }
        : {}),
      ...(msg.disabledSignalNodeIds !== undefined
        ? { disabledSignalNodeIds: msg.disabledSignalNodeIds }
        : {}),
      ...(msg.signalTimings !== undefined ? { signalTimings: msg.signalTimings } : {}),
      ...(msg.comparison !== undefined ? { comparison: msg.comparison } : {}),
    });
    if (st.selectedNodeId !== null) {
      st.setSelectedSignalState(frameState.signalLightByNodeId.get(st.selectedNodeId) ?? null);
    }
    return true;
  }

  useAppStore.getState().setWorkerError(msg.message);
  return true;
}

/**
 * Manages the simulation Web Worker lifecycle cleanly outside React render loops.
 * Terminates automatically whenever `bundle` becomes `null` (including WebGL context loss).
 */
export function useSimulationWorker(bundle: DistrictBundle | null): RefObject<LiveSimFrameRef> {
  const frameRef = useRef<LiveSimFrameRef>({
    interpolator: new TrafficSnapshotInterpolator(),
    people: new TrafficSnapshotInterpolator(PEDESTRIAN_BUFFER_STRIDE),
    signalLightByNodeId: new Map(),
    disabledSignalNodeIds: new Set(),
    signalVersion: 0,
    curbObstacles: [],
    obstacleVersion: 0,
    edgeCongestion: null,
    congestionVersion: 0,
  });

  const workerRef = useRef<Worker | null>(null);
  const activeRunIdRef = useRef(0);

  const simRunning = useAppStore((s) => s.simRunning);
  const simSpeed = useAppStore((s) => s.simSpeed);
  const simSeed = useAppStore((s) => s.simSeed);
  const simResetNonce = useAppStore((s) => s.simResetNonce);
  const maxVehicles = useAppStore((s) => s.maxVehicles);
  const spawnRatePerMin = useAppStore((s) => s.spawnRatePerMin);
  const timeOfDay = useAppStore((s) => s.timeOfDay);
  const sandboxEdits = useAppStore((s) => s.sandboxEdits);
  const followedVehicleId = useAppStore((s) => s.followedVehicleId);
  const selectedNodeId = useAppStore((s) => s.selectedNodeId);

  const simSpeedRef = useRef(simSpeed);
  useEffect(() => {
    simSpeedRef.current = simSpeed;
  }, [simSpeed]);

  // Spawn worker when the road network & WebGL are ready; terminate immediately if bundle becomes null.
  // Keyed on the network, not the bundle, so scenery arriving later does not restart the simulation.
  const network = bundle?.network ?? null;
  useEffect(() => {
    if (!network) return;

    const worker = new Worker(new URL("./simWorker.ts", import.meta.url), { type: "module" });
    workerRef.current = worker;
    activeRunIdRef.current += 1;
    const runId = activeRunIdRef.current;

    const frameState = frameRef.current;
    frameState.interpolator.clear();
    frameState.people.clear();
    frameState.signalLightByNodeId.clear();
    frameState.disabledSignalNodeIds.clear();
    frameState.curbObstacles = [];
    frameState.obstacleVersion += 1;
    frameState.edgeCongestion = null;
    frameState.congestionVersion += 1;

    const store = useAppStore.getState();

    worker.onmessage = (event: MessageEvent<WorkerToMainMessage>) => {
      applyWorkerMessage(
        event.data,
        activeRunIdRef.current,
        frameState,
        simSpeedRef.current,
        performance.now(),
      );
    };

    worker.onerror = (ev) => {
      useAppStore.getState().setWorkerError(ev.message || "Simulation worker crashed.");
    };

    const initMsg: MainToWorkerMessage = {
      type: "init",
      runId,
      network: {
        version: network.version,
        districtId: network.districtId,
        nodes: network.nodes,
        edges: network.edges,
        pois: network.pois,
        crossings: network.crossings,
      },
      seed: store.simSeed,
      maxVehicles: store.maxVehicles,
      spawnRatePerMin: store.spawnRatePerMin,
      timeOfDay: store.timeOfDay,
      enableCurbParking: store.enableCurbParking,
      edits: store.sandboxEdits,
      running: store.simRunning,
      speed: store.simSpeed,
      warmupTicks: 150,
    };
    worker.postMessage(initMsg);

    return () => {
      activeRunIdRef.current += 1;
      worker.terminate();
      workerRef.current = null;
    };
  }, [network]);

  // Immediately populate cached signal state on node selection, even while paused (Medium #8)
  useEffect(() => {
    const st = useAppStore.getState();
    if (selectedNodeId === null) {
      if (st.selectedSignalState !== null) st.setSelectedSignalState(null);
      return;
    }
    const cached = frameRef.current.signalLightByNodeId.get(selectedNodeId) ?? null;
    st.setSelectedSignalState(cached);
  }, [selectedNodeId]);

  useEffect(() => {
    workerRef.current?.postMessage({
      type: "set_running",
      running: simRunning,
    } satisfies MainToWorkerMessage);
  }, [simRunning]);

  useEffect(() => {
    workerRef.current?.postMessage({
      type: "set_speed",
      speed: simSpeed,
    } satisfies MainToWorkerMessage);
  }, [simSpeed]);

  useEffect(() => {
    workerRef.current?.postMessage({
      type: "set_max_vehicles",
      maxVehicles,
    } satisfies MainToWorkerMessage);
  }, [maxVehicles]);

  useEffect(() => {
    workerRef.current?.postMessage({
      type: "set_spawn_rate",
      spawnRatePerMin,
    } satisfies MainToWorkerMessage);
  }, [spawnRatePerMin]);

  useEffect(() => {
    workerRef.current?.postMessage({
      type: "set_time_of_day",
      timeOfDay,
    } satisfies MainToWorkerMessage);
  }, [timeOfDay]);

  const mountedEditsRef = useRef(sandboxEdits);
  useEffect(() => {
    if (sandboxEdits === mountedEditsRef.current) return;
    mountedEditsRef.current = sandboxEdits;
    workerRef.current?.postMessage({
      type: "apply_edits",
      edits: sandboxEdits,
    } satisfies MainToWorkerMessage);
  }, [sandboxEdits]);

  useEffect(() => {
    workerRef.current?.postMessage({
      type: "follow_vehicle",
      vehicleId: followedVehicleId,
    } satisfies MainToWorkerMessage);
  }, [followedVehicleId]);

  // Handle explicit Reset / Replay from 00:00 with fresh run generation so in-flight frames are rejected
  const mountedResetRef = useRef(0);
  useEffect(() => {
    if (simResetNonce === mountedResetRef.current) return;
    mountedResetRef.current = simResetNonce;
    activeRunIdRef.current += 1;
    const runId = activeRunIdRef.current;

    frameRef.current.interpolator.clear();
    frameRef.current.people.clear();
    frameRef.current.signalLightByNodeId.clear();
    frameRef.current.curbObstacles = [];
    frameRef.current.obstacleVersion += 1;
    frameRef.current.edgeCongestion = null;
    frameRef.current.congestionVersion += 1;

    const st = useAppStore.getState();
    workerRef.current?.postMessage({
      type: "reset",
      runId,
      seed: simSeed,
      maxVehicles: st.maxVehicles,
      spawnRatePerMin: st.spawnRatePerMin,
      timeOfDay: st.timeOfDay,
      enableCurbParking: st.enableCurbParking,
      edits: st.sandboxEdits,
      running: st.simRunning,
      watchedNodeIds: tourArea(st.tour)?.zoneNodeIds ?? [],
    } satisfies MainToWorkerMessage);
  }, [simResetNonce, simSeed]);

  return frameRef;
}
