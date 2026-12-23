import type {
  CurbObstacleSnapshot,
  NagaStandbyStation,
  ScenarioEdit,
  SignalRuntimeState,
  SimMetrics,
  SimNetwork,
  StreetPaint,
  TimeOfDayId,
  VehicleInspectInfo,
} from "@naga/sim-core";

export type SimSpeed = 0.5 | 1 | 2 | 4 | 8;

export interface BaselineComparisonSample {
  readonly tick: number;
  readonly simTimeSec: number;
  readonly avgTimeOnRoadSec: number;
  readonly avgSpeedMps: number;
  readonly stoppedCount: number;
  readonly totalArrived: number;
  readonly totalAbandoned: number;
  readonly totalTowed: number;
  readonly activeCount: number;
  /** Vehicles' worth of delay near the watched junctions, on average so far. Null when none are. */
  readonly areaDelay: number | null;
}

export interface ComparisonSeriesPoint {
  readonly simTimeSec: number;
  readonly baselineSpeedKph: number;
  readonly editedSpeedKph: number;
  readonly baselineStopped: number;
  readonly editedStopped: number;
}

export interface BaselineComparisonSnapshot {
  readonly baselineReady: boolean;
  readonly baselineSample: BaselineComparisonSample | null;
  /** The live run at the same tick as `baselineSample`. */
  readonly editedSample: BaselineComparisonSample | null;
  readonly series: readonly ComparisonSeriesPoint[];
  readonly editedMidRun: boolean;
}

export type MainToWorkerMessage =
  | {
      type: "init";
      runId: number;
      network: SimNetwork;
      seed: number;
      maxVehicles: number;
      spawnRatePerMin: number;
      timeOfDay: TimeOfDayId;
      enableCurbParking: boolean;
      edits: ScenarioEdit[];
      running: boolean;
      speed: SimSpeed;
      warmupTicks: number;
    }
  | { type: "set_running"; running: boolean }
  | { type: "set_speed"; speed: SimSpeed }
  | { type: "set_max_vehicles"; maxVehicles: number }
  | { type: "set_spawn_rate"; spawnRatePerMin: number }
  | { type: "set_time_of_day"; timeOfDay: TimeOfDayId }
  | { type: "apply_edits"; edits: ScenarioEdit[] }
  | {
      type: "reset";
      runId: number;
      seed: number;
      maxVehicles: number;
      spawnRatePerMin: number;
      timeOfDay: TimeOfDayId;
      enableCurbParking: boolean;
      edits: ScenarioEdit[];
      running: boolean;
      /** Junctions whose delay is measured in both runs. */
      watchedNodeIds: readonly string[];
    }
  | { type: "follow_vehicle"; vehicleId: number | null };

export type WorkerToMainMessage =
  | {
      type: "frame";
      runId: number;
      tick: number;
      simTimeSec: number;
      vehicles: Float32Array;
      count: number;
      signals: SignalRuntimeState[];
      followedVehicleId: number | null;
      followedInfo: VehicleInspectInfo | null;
      arrivedVehicleId: number | null;
      curbObstacles?: CurbObstacleSnapshot[];
      stations?: NagaStandbyStation[];
      /** People on foot, seven values each (`PEDESTRIAN_BUFFER_STRIDE`). */
      people: Float32Array;
      streetPaint?: StreetPaint;
    }
  | {
      type: "metrics";
      runId: number;
      metrics: SimMetrics;
      edgeCongestion?: Uint8Array;
      comparison?: BaselineComparisonSnapshot | null;
      closedEdgeIds?: string[];
      oneWayOverrideEdgeIds?: string[];
      disabledSignalNodeIds?: string[];
      signalTimings?: Record<string, number[]>;
    }
  | {
      type: "error";
      runId: number;
      message: string;
    };
