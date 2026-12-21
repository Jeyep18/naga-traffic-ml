import type {
  CurbObstacleSnapshot,
  NagaStandbyStation,
  SignalRuntimeState,
  SimMetrics,
  SimNetwork,
  TimeOfDayId,
  VehicleInspectInfo,
} from "@naga/sim-core";

export type SimSpeed = 0.5 | 1 | 2 | 4 | 8;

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
      running: boolean;
      speed: SimSpeed;
      warmupTicks: number;
    }
  | { type: "set_running"; running: boolean }
  | { type: "set_speed"; speed: SimSpeed }
  | { type: "set_max_vehicles"; maxVehicles: number }
  | { type: "set_spawn_rate"; spawnRatePerMin: number }
  | { type: "set_time_of_day"; timeOfDay: TimeOfDayId }
  | { type: "set_curb_parking"; enabled: boolean }
  | {
      type: "reset";
      runId: number;
      seed: number;
      maxVehicles: number;
      spawnRatePerMin: number;
      timeOfDay: TimeOfDayId;
      enableCurbParking: boolean;
      running: boolean;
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
    }
  | {
      type: "metrics";
      runId: number;
      metrics: SimMetrics;
      edgeCongestion?: Uint8Array;
    }
  | {
      type: "error";
      runId: number;
      message: string;
    };
