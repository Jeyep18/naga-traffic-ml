import {
  applyBuildEdits,
  buildKey,
  type ScenarioEdit,
  type SimMetrics,
  type SimNetwork,
  type TimeOfDayId,
  TrafficSimulation,
  VEHICLE_BUFFER_STRIDE,
} from "@naga/sim-core";

import type {
  BaselineComparisonSample,
  BaselineComparisonSnapshot,
  ComparisonSeriesPoint,
  MainToWorkerMessage,
  SimSpeed,
  WorkerToMainMessage,
} from "./simProtocol";

interface WorkerScope {
  postMessage: (msg: WorkerToMainMessage, transfer?: Transferable[]) => void;
  onmessage: ((event: MessageEvent<MainToWorkerMessage>) => void) | null;
}

const workerSelf = globalThis as unknown as WorkerScope;

const TICK_INTERVAL_MS = 20;
const METRICS_INTERVAL_MS = 250;
const MAX_STEPS_PER_CYCLE = 10;
const BASELINE_SAMPLE_INTERVAL_TICKS = 25; // 2.5 s sim time
const BASELINE_CACHE_MAX_TICKS = 12000; // Keep full replay cache for first 20 min; slide cleanly beyond that
const BASELINE_STEPS_PER_CYCLE = 14;
const BASELINE_BUDGET_MS = 8; // Wall-clock cap so catch-up never overruns a cycle on slow phones
/** The first minutes fill an empty city, so they say little about a junction. */
const AREA_WARMUP_TICKS = 1800;
const SERIES_INTERVAL_TICKS = 50; // 5.0 s chart buckets
const MAX_SERIES_POINTS = 36;

interface BaseRunConfig {
  seed: number;
  maxVehicles: number;
  spawnRatePerMin: number;
  timeOfDay: TimeOfDayId;
  baseCurbParking: boolean;
  watchedNodeIds: readonly string[];
}

/** Average delay near the watched junctions, sampled as the run goes. */
class AreaMeter {
  private sum = 0;
  private samples = 0;

  read(target: TrafficSimulation, tick: number): number | null {
    if (watchedNodes.size === 0) return null;
    if (tick > AREA_WARMUP_TICKS) {
      for (const [node, delay] of target.getDelayByNode()) {
        if (watchedNodes.has(node)) this.sum += delay;
      }
      this.samples += 1;
    }
    return this.samples > 0 ? this.sum / this.samples : null;
  }
}

let cachedNetwork: SimNetwork | null = null;
let watchedNodes = new Set<number>();
let liveArea = new AreaMeter();
let baselineArea = new AreaMeter();
/** What the last street paint sent to the page was built from. */
let sentBuildKey = "";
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

// M3 Sandbox edit state + cached background Twin Baseline (Option A)
let activeEdits: ScenarioEdit[] = [];
let editedMidRun = false;
let baseConfig: BaseRunConfig | null = null;
let baselineCacheKey = "";
let baselineSim: TrafficSimulation | null = null;
let baselineCurrentTick = 0;
let baselineSamples = new Map<number, BaselineComparisonSample>();
let editedSample: BaselineComparisonSample | null = null;
let comparisonSeries: ComparisonSeriesPoint[] = [];
let lastSeriesBucketTick = -1;
let liveTick = 0;

function makeBaselineKey(cfg: BaseRunConfig): string {
  return `${cfg.seed}:${cfg.timeOfDay}:${cfg.maxVehicles}:${cfg.spawnRatePerMin}:${cfg.baseCurbParking ? 1 : 0}:${cfg.watchedNodeIds.join()}`;
}

function captureBaselineSample(
  targetSim: TrafficSimulation,
  area: AreaMeter,
): BaselineComparisonSample {
  const m = targetSim.getMetrics(false);
  return {
    tick: m.tick,
    simTimeSec: m.simTimeSec,
    avgTimeOnRoadSec: m.avgTimeOnRoadSec,
    avgSpeedMps: m.avgSpeedMps,
    stoppedCount: m.stoppedCount,
    totalArrived: m.totalArrived,
    totalAbandoned: m.totalAbandoned,
    totalTowed: m.totalTowed,
    activeCount: m.activeCount,
    areaDelay: area.read(targetSim, m.tick),
  };
}

function invalidateBaselineCache(): void {
  baselineSim = null;
  baselineCacheKey = "";
  baselineCurrentTick = 0;
  baselineSamples = new Map();
  comparisonSeries = [];
  lastSeriesBucketTick = -1;
}

/** The live run keeps its history under the old settings, so it no longer matches a fresh baseline. */
function handleBaseConfigChange(patch: Partial<BaseRunConfig>): void {
  if (!baseConfig) return;
  baseConfig = { ...baseConfig, ...patch };
  invalidateBaselineCache();
  if (sim && activeEdits.length > 0 && sim.getMetrics(false).tick > 0) editedMidRun = true;
}

function ensureBaselineSim(): void {
  if (!cachedNetwork || !baseConfig || activeEdits.length === 0) return;
  const desiredKey = makeBaselineKey(baseConfig);
  if (baselineSim && baselineCacheKey === desiredKey) return;

  baselineCacheKey = desiredKey;
  baselineSamples = new Map();
  comparisonSeries = [];
  lastSeriesBucketTick = -1;
  baselineCurrentTick = 0;
  baselineSim = new TrafficSimulation(cachedNetwork, {
    seed: baseConfig.seed,
    maxVehicles: baseConfig.maxVehicles,
    spawnRatePerMin: baseConfig.spawnRatePerMin,
    timeOfDay: baseConfig.timeOfDay,
    enableCurbParking: baseConfig.baseCurbParking,
  });
  baselineArea = new AreaMeter();
  baselineSamples.set(0, captureBaselineSample(baselineSim, baselineArea));
}

/**
 * Advances the lazy cached unedited baseline twin in small non-blocking chunks
 * only while the user has active sandbox edits. Never freezes behind `currentSimTick`
 * so Before vs After comparisons stay apples-to-apples at any simulation duration.
 */
function advanceBaselineChunk(currentSimTick: number): boolean {
  if (activeEdits.length === 0 || !cachedNetwork || !baseConfig) return false;
  ensureBaselineSim();
  if (!baselineSim) return false;

  const targetTick =
    Math.ceil(
      Math.max(BASELINE_SAMPLE_INTERVAL_TICKS, currentSimTick) / BASELINE_SAMPLE_INTERVAL_TICKS,
    ) * BASELINE_SAMPLE_INTERVAL_TICKS;
  if (baselineCurrentTick >= targetTick) return false;

  let stepped = 0;
  const startMs = performance.now();
  while (
    baselineCurrentTick < targetTick &&
    stepped < BASELINE_STEPS_PER_CYCLE &&
    performance.now() - startMs < BASELINE_BUDGET_MS
  ) {
    baselineSim.step();
    baselineCurrentTick += 1;
    stepped += 1;
    if (baselineCurrentTick % BASELINE_SAMPLE_INTERVAL_TICKS === 0) {
      baselineSamples.set(baselineCurrentTick, captureBaselineSample(baselineSim, baselineArea));
      // Keep the full 0..20 min replay cache intact, and evict only mid-tail entries past 20 min
      if (baselineCurrentTick > BASELINE_CACHE_MAX_TICKS) {
        const pruneTick = baselineCurrentTick - BASELINE_SAMPLE_INTERVAL_TICKS * 8;
        if (pruneTick > BASELINE_CACHE_MAX_TICKS) {
          baselineSamples.delete(pruneTick);
        }
      }
    }
  }
  return stepped > 0;
}

function buildComparisonSnapshot(metrics: SimMetrics): BaselineComparisonSnapshot | null {
  if (activeEdits.length === 0) return null;

  // Require at least one full 2.5 s bucket so tick-0 (0 vehicles, 0 km/h) never skews deltas or chart left edge
  if (!editedSample) {
    return {
      baselineReady: false,
      baselineSample: null,
      editedSample: null,
      series: [...comparisonSeries],
      editedMidRun,
    };
  }

  const sample = baselineSamples.get(editedSample.tick) ?? null;

  const seriesBucket = Math.floor(metrics.tick / SERIES_INTERVAL_TICKS) * SERIES_INTERVAL_TICKS;
  if (sample && seriesBucket >= SERIES_INTERVAL_TICKS && seriesBucket > lastSeriesBucketTick) {
    lastSeriesBucketTick = seriesBucket;
    comparisonSeries.push({
      simTimeSec: metrics.simTimeSec,
      baselineSpeedKph: Math.round(sample.avgSpeedMps * 3.6 * 10) / 10,
      editedSpeedKph: Math.round(metrics.avgSpeedMps * 3.6 * 10) / 10,
      baselineStopped: sample.stoppedCount,
      editedStopped: metrics.stoppedCount,
    });
    if (comparisonSeries.length > MAX_SERIES_POINTS) {
      comparisonSeries.shift();
    }
  }

  return {
    baselineReady: sample !== null,
    baselineSample: sample,
    editedSample,
    series: [...comparisonSeries],
    editedMidRun,
  };
}

function emitMetricsOnly(metrics: SimMetrics): void {
  if (!sim) return;
  const edgeCongestion = sim.computeEdgeCongestion();
  workerSelf.postMessage(
    {
      type: "metrics",
      runId: currentRunId,
      metrics,
      edgeCongestion,
      comparison: buildComparisonSnapshot(metrics),
      closedEdgeIds: sim.getClosedEdgeIds(),
      oneWayOverrideEdgeIds: sim.getOneWayOverrideEdgeIds(),
      disabledSignalNodeIds: sim.getDisabledSignalNodeIds(),
      signalTimings: sim.getSignalTimingsMap(),
    },
    [edgeCongestion.buffer],
  );
}

function emitSnapshot(
  forceMetrics: boolean,
  forceObstacles = false,
  includeStations = false,
): void {
  if (!sim) return;

  const vehicles = sim.packVehicleBuffer();
  const people = sim.packPedestrianBuffer();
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
    people,
    count,
    signals,
    followedVehicleId: requestedFollowId,
    followedInfo,
    arrivedVehicleId,
    ...(shouldSendObstacles ? { curbObstacles: sim.getCurbObstacles() } : {}),
    ...(includeStations ? { stations: [...sim.stations], streetPaint: sim.getStreetPaint() } : {}),
  };
  workerSelf.postMessage(frameMsg, [vehicles.buffer, people.buffer]);

  const now = Date.now();
  if (forceMetrics || now - lastMetricsMs >= METRICS_INTERVAL_MS) {
    lastMetricsMs = now;
    emitMetricsOnly(metrics);
  }
}

/** Both runs are sampled at the same ticks, so growing numbers are compared at the same time. */
function stepLiveSim(live: TrafficSimulation): void {
  live.step();
  liveTick += 1;
  if (liveTick % BASELINE_SAMPLE_INTERVAL_TICKS === 0) {
    editedSample = captureBaselineSample(live, liveArea);
  }
}

function stepLoop(): void {
  if (!sim) {
    lastWallMs = Date.now();
    return;
  }

  if (!running) {
    lastWallMs = Date.now();
    // Even while paused, let the cached baseline twin finish catching up if user applied an edit
    if (activeEdits.length > 0) {
      const m = sim.getMetrics(false);
      const advanced = advanceBaselineChunk(m.tick);
      if (advanced && Date.now() - lastMetricsMs >= METRICS_INTERVAL_MS) {
        lastMetricsMs = Date.now();
        emitMetricsOnly(m);
      }
    }
    return;
  }

  const now = Date.now();
  const dtWallSec = Math.min(0.1, Math.max(0, (now - lastWallMs) / 1000));
  lastWallMs = now;
  accumSimSec += dtWallSec * simSpeed;

  let steps = 0;
  while (accumSimSec >= sim.dtSec && steps < MAX_STEPS_PER_CYCLE) {
    stepLiveSim(sim);
    accumSimSec -= sim.dtSec;
    steps += 1;
  }

  if (accumSimSec > sim.dtSec * MAX_STEPS_PER_CYCLE) {
    accumSimSec = 0;
  }

  if (activeEdits.length > 0) {
    advanceBaselineChunk(sim.getMetrics(false).tick);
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
        baseConfig = {
          seed: msg.seed,
          maxVehicles: msg.maxVehicles,
          spawnRatePerMin: msg.spawnRatePerMin,
          timeOfDay: msg.timeOfDay,
          baseCurbParking: true,
          watchedNodeIds: [],
        };
        watchedNodes = new Set();
        liveArea = new AreaMeter();
        activeEdits = msg.edits;
        sentBuildKey = buildKey(activeEdits);
        editedMidRun = false;
        liveTick = 0;
        editedSample = null;
        invalidateBaselineCache();

        sim = new TrafficSimulation(applyBuildEdits(msg.network, activeEdits), {
          seed: msg.seed,
          maxVehicles: msg.maxVehicles,
          spawnRatePerMin: msg.spawnRatePerMin,
          timeOfDay: msg.timeOfDay,
          enableCurbParking: true,
        });
        if (activeEdits.length > 0) {
          sim.applyEdits(activeEdits);
        } else if (!msg.enableCurbParking) {
          sim.setCurbParkingEnabled(false);
        }

        simSpeed = msg.speed;
        running = msg.running;
        accumSimSec = 0;
        followedVehicleId = null;
        wasFollowingActive = false;
        lastObstacleVersion = -1;

        const warmup = Math.max(0, Math.min(400, Math.floor(msg.warmupTicks)));
        for (let i = 0; i < warmup; i++) {
          stepLiveSim(sim);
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
        if (baseConfig && baseConfig.maxVehicles !== msg.maxVehicles) {
          handleBaseConfigChange({ maxVehicles: msg.maxVehicles });
        }
        break;
      }
      case "set_spawn_rate": {
        sim?.setSpawnRatePerMin(msg.spawnRatePerMin);
        if (baseConfig && baseConfig.spawnRatePerMin !== msg.spawnRatePerMin) {
          handleBaseConfigChange({ spawnRatePerMin: msg.spawnRatePerMin });
        }
        break;
      }
      case "set_time_of_day": {
        sim?.setTimeOfDay(msg.timeOfDay);
        if (baseConfig && baseConfig.timeOfDay !== msg.timeOfDay) {
          handleBaseConfigChange({ timeOfDay: msg.timeOfDay });
        }
        emitSnapshot(true, false, false);
        break;
      }
      case "apply_edits": {
        activeEdits = msg.edits;
        if (sim) {
          const curTick = sim.getMetrics(false).tick;
          if (activeEdits.length === 0) {
            editedMidRun = false;
            comparisonSeries = [];
            lastSeriesBucketTick = -1;
          } else {
            if (curTick > 0) editedMidRun = true;
            ensureBaselineSim();
            advanceBaselineChunk(curTick);
          }
          sim.applyEdits(activeEdits);
          emitSnapshot(true, true, false);
        }
        break;
      }
      case "reset": {
        if (!cachedNetwork) return;
        currentRunId = msg.runId;
        const nextBaseConfig: BaseRunConfig = {
          seed: msg.seed,
          maxVehicles: msg.maxVehicles,
          spawnRatePerMin: msg.spawnRatePerMin,
          timeOfDay: msg.timeOfDay,
          baseCurbParking: true,
          watchedNodeIds: msg.watchedNodeIds,
        };
        watchedNodes = new Set(
          msg.watchedNodeIds.map((id) => cachedNetwork?.nodes.findIndex((n) => n.id === id) ?? -1),
        );
        liveArea = new AreaMeter();
        const nextKey = makeBaselineKey(nextBaseConfig);
        baseConfig = nextBaseConfig;
        // Past the full-cache window old samples were pruned, so a replay needs a fresh twin
        if (nextKey !== baselineCacheKey || baselineCurrentTick > BASELINE_CACHE_MAX_TICKS) {
          invalidateBaselineCache();
        } else {
          // Reuse cached baseline samples across Replay from 00:00!
          comparisonSeries = [];
          lastSeriesBucketTick = -1;
        }
        activeEdits = msg.edits;
        editedMidRun = false;
        liveTick = 0;
        editedSample = null;

        sim = new TrafficSimulation(applyBuildEdits(cachedNetwork, activeEdits), {
          seed: msg.seed,
          maxVehicles: msg.maxVehicles,
          spawnRatePerMin: msg.spawnRatePerMin,
          timeOfDay: msg.timeOfDay,
          enableCurbParking: true,
        });
        if (activeEdits.length > 0) {
          sim.applyEdits(activeEdits);
          ensureBaselineSim();
        } else if (!msg.enableCurbParking) {
          sim.setCurbParkingEnabled(false);
        }

        running = msg.running;
        accumSimSec = 0;
        followedVehicleId = null;
        wasFollowingActive = false;
        lastObstacleVersion = -1;
        lastWallMs = Date.now();
        lastMetricsMs = 0;
        const nextBuildKey = buildKey(activeEdits);
        const rebuilt = nextBuildKey !== sentBuildKey;
        sentBuildKey = nextBuildKey;
        emitSnapshot(true, true, rebuilt);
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
