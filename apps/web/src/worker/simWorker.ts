import { type SimNetwork, TrafficSimulation, VEHICLE_BUFFER_STRIDE } from "@naga/sim-core";

import type { MainToWorkerMessage, SimSpeed, WorkerToMainMessage } from "./simProtocol";

interface WorkerScope {
  postMessage: (msg: WorkerToMainMessage, transfer?: Transferable[]) => void;
  onmessage: ((event: MessageEvent<MainToWorkerMessage>) => void) | null;
}

const workerSelf = globalThis as unknown as WorkerScope;

const TICK_INTERVAL_MS = 20;
const METRICS_INTERVAL_MS = 250;
const MAX_STEPS_PER_CYCLE = 10;

let cachedNetwork: SimNetwork | null = null;
let sim: TrafficSimulation | null = null;
let currentRunId = 0;
let running = false;
let simSpeed: SimSpeed = 1;
let accumSimSec = 0;
let lastWallMs = 0;
let lastMetricsMs = 0;
let lastObstacleVersion = -1;
let followedVehicleId: number | null = null;
let wasFollowingActive = false;
let timerId: ReturnType<typeof setInterval> | null = null;

function emitSnapshot(
  forceMetrics: boolean,
  forceObstacles = false,
  includeStations = false,
): void {
  if (!sim) return;

  const vehicles = sim.packVehicleBuffer();
  const signals = sim.getSignalStates();
  const count = vehicles.length / VEHICLE_BUFFER_STRIDE;

  const requestedFollowId = followedVehicleId;
  let followedInfo = null;
  let arrivedVehicleId: number | null = null;
  if (followedVehicleId !== null) {
    followedInfo = sim.getVehicleInspectInfo(followedVehicleId);
    if (followedInfo !== null) {
      wasFollowingActive = true;
    } else if (wasFollowingActive) {
      arrivedVehicleId = followedVehicleId;
      followedVehicleId = null;
      wasFollowingActive = false;
    }
  }

  const metrics = sim.getMetrics(false);
  const obstacleVersion = sim.getCurbObstaclesVersion();
  const shouldSendObstacles = forceObstacles || obstacleVersion !== lastObstacleVersion;
  if (shouldSendObstacles) {
    lastObstacleVersion = obstacleVersion;
  }

  const frameMsg: WorkerToMainMessage = {
    type: "frame",
    runId: currentRunId,
    tick: metrics.tick,
    simTimeSec: metrics.simTimeSec,
    vehicles,
    count,
    signals,
    followedVehicleId: requestedFollowId,
    followedInfo,
    arrivedVehicleId,
    ...(shouldSendObstacles ? { curbObstacles: sim.getCurbObstacles() } : {}),
    ...(includeStations ? { stations: [...sim.stations] } : {}),
  };
  workerSelf.postMessage(frameMsg, [vehicles.buffer]);

  const now = Date.now();
  if (forceMetrics || now - lastMetricsMs >= METRICS_INTERVAL_MS) {
    lastMetricsMs = now;
    const edgeCongestion = sim.computeEdgeCongestion();
    workerSelf.postMessage({ type: "metrics", runId: currentRunId, metrics, edgeCongestion }, [
      edgeCongestion.buffer,
    ]);
  }
}

function stepLoop(): void {
  if (!sim || !running) {
    lastWallMs = Date.now();
    return;
  }

  const now = Date.now();
  const dtWallSec = Math.min(0.1, Math.max(0, (now - lastWallMs) / 1000));
  lastWallMs = now;
  accumSimSec += dtWallSec * simSpeed;

  let steps = 0;
  while (accumSimSec >= sim.dtSec && steps < MAX_STEPS_PER_CYCLE) {
    sim.step();
    accumSimSec -= sim.dtSec;
    steps += 1;
  }

  if (accumSimSec > sim.dtSec * MAX_STEPS_PER_CYCLE) {
    accumSimSec = 0;
  }

  if (steps > 0) {
    emitSnapshot(false);
  }
}

function ensureTimer(): void {
  if (timerId !== null) return;
  lastWallMs = Date.now();
  timerId = setInterval(() => {
    try {
      stepLoop();
    } catch (err: unknown) {
      running = false;
      const message = err instanceof Error ? err.message : "Simulation worker step error.";
      workerSelf.postMessage({ type: "error", runId: currentRunId, message });
    }
  }, TICK_INTERVAL_MS);
}

workerSelf.onmessage = (event: MessageEvent<MainToWorkerMessage>) => {
  const msg = event.data;
  try {
    switch (msg.type) {
      case "init": {
        cachedNetwork = msg.network;
        currentRunId = msg.runId;
        sim = new TrafficSimulation(msg.network, {
          seed: msg.seed,
          maxVehicles: msg.maxVehicles,
          spawnRatePerMin: msg.spawnRatePerMin,
          timeOfDay: msg.timeOfDay,
          enableCurbParking: msg.enableCurbParking,
        });
        simSpeed = msg.speed;
        running = msg.running;
        accumSimSec = 0;
        followedVehicleId = null;
        wasFollowingActive = false;
        lastObstacleVersion = -1;

        const warmup = Math.max(0, Math.min(400, Math.floor(msg.warmupTicks)));
        for (let i = 0; i < warmup; i++) {
          sim.step();
        }
        lastWallMs = Date.now();
        lastMetricsMs = 0;
        ensureTimer();
        emitSnapshot(true, true, true);
        break;
      }
      case "set_running": {
        running = msg.running;
        lastWallMs = Date.now();
        accumSimSec = 0;
        emitSnapshot(true);
        break;
      }
      case "set_speed": {
        simSpeed = msg.speed;
        accumSimSec = 0;
        break;
      }
      case "set_max_vehicles": {
        sim?.setMaxVehicles(msg.maxVehicles);
        break;
      }
      case "set_spawn_rate": {
        sim?.setSpawnRatePerMin(msg.spawnRatePerMin);
        break;
      }
      case "set_time_of_day": {
        sim?.setTimeOfDay(msg.timeOfDay);
        emitSnapshot(true, false, false);
        break;
      }
      case "set_curb_parking": {
        sim?.setCurbParkingEnabled(msg.enabled);
        emitSnapshot(true, true, false);
        break;
      }
      case "reset": {
        if (!cachedNetwork) return;
        currentRunId = msg.runId;
        sim = new TrafficSimulation(cachedNetwork, {
          seed: msg.seed,
          maxVehicles: msg.maxVehicles,
          spawnRatePerMin: msg.spawnRatePerMin,
          timeOfDay: msg.timeOfDay,
          enableCurbParking: msg.enableCurbParking,
        });
        running = msg.running;
        accumSimSec = 0;
        followedVehicleId = null;
        wasFollowingActive = false;
        lastObstacleVersion = -1;
        lastWallMs = Date.now();
        lastMetricsMs = 0;
        emitSnapshot(true, true, false);
        break;
      }
      case "follow_vehicle": {
        followedVehicleId = msg.vehicleId;
        wasFollowingActive = msg.vehicleId !== null;
        emitSnapshot(false);
        break;
      }
    }
  } catch (err: unknown) {
    running = false;
    const message = err instanceof Error ? err.message : "Simulation worker command failed.";
    workerSelf.postMessage({ type: "error", runId: currentRunId, message });
  }
};
