/** Pure TypeScript types for the deterministic 2D traffic engine (no DOM, no rendering). */

export type Provenance = "osm" | "estimated";
export type ControlType = "none" | "yield" | "signal";
export type TurnType = "straight" | "right" | "left" | "uturn";
export type PhaseArbitration = "protected" | "permissive_reservation";
export type SignalLight = "green" | "yellow" | "all_red";
export type Point2D = readonly [number, number];

export interface SimTurnMovement {
  readonly id: string;
  readonly fromEdge: string;
  readonly fromLane: number;
  readonly toEdge: string;
  readonly toLane: number;
  readonly turnType: TurnType;
  readonly points: readonly Point2D[];
  readonly lengthM: number;
  readonly segLengths: readonly number[];
  readonly segUnits: readonly Point2D[];
  readonly conflictsWith: readonly string[];
}

export interface SimSignalPhase {
  readonly id: string;
  readonly name: string;
  readonly allowedMovementIds: readonly string[];
  readonly arbitration: PhaseArbitration;
  readonly greenSec: number;
  readonly yellowSec: number;
  readonly allRedSec: number;
  readonly minGreenSec: number;
  readonly maxGreenSec: number;
}

export interface SimSignalConfig {
  readonly phases: readonly SimSignalPhase[];
  readonly offsetSec: number;
  readonly timingSource: Provenance;
}

export interface SimNode {
  readonly id: string;
  readonly osmId: number;
  readonly x: number;
  readonly y: number;
  readonly control: ControlType;
  readonly controlSource: Provenance;
  readonly signalConfig: SimSignalConfig | null;
  readonly movements: readonly SimTurnMovement[];
}

export interface SimEdge {
  readonly id: string;
  readonly osmWayId: number | null;
  readonly fromNode: string;
  readonly toNode: string;
  readonly name: string | null;
  readonly highway: string;
  readonly oneway: boolean;
  readonly onewaySource: Provenance;
  readonly lanes: number;
  readonly lanesSource: Provenance;
  readonly laneWidthM: number;
  readonly laneWidthSource: Provenance;
  readonly maxSpeedMps: number;
  readonly speedSource: Provenance;
  readonly lengthM: number;
  readonly startOffsetM: number;
  readonly stopLineOffsetM: number;
  readonly points: readonly Point2D[];
  readonly segLengths: readonly number[];
  readonly segUnits: readonly Point2D[];
}

export interface SimPoi {
  readonly id: string;
  readonly name: string | null;
  readonly category: string;
  readonly x: number;
  readonly y: number;
  readonly nearestNodeId: string;
  readonly weight: number;
}

export interface SimNetwork {
  readonly version: 1;
  readonly districtId: string;
  readonly nodes: readonly SimNode[];
  readonly edges: readonly SimEdge[];
  readonly pois: readonly SimPoi[];
}

/** 0 = car, 1 = motorcycle, 2 = jeepney, 3 = tricycle (M4-ready numeric codes). */
export const enum VehicleTypeCode {
  Car = 0,
  Motorcycle = 1,
  Jeepney = 2,
  Tricycle = 3,
}

export interface VehicleProfile {
  readonly type: VehicleTypeCode;
  readonly lengthM: number;
  readonly widthM: number;
  readonly heightM: number;
  readonly desiredSpeedFactor: number;
  readonly maxSpeedMps: number;
  readonly aMax: number;
  readonly bComf: number;
  readonly bEmergency: number;
  readonly s0: number;
  readonly T: number;
  readonly politeness: number;
  readonly bSafe: number;
  readonly deltaAThreshold: number;
}

export const VEHICLE_PROFILES: Readonly<Record<VehicleTypeCode, VehicleProfile>> = {
  [VehicleTypeCode.Car]: {
    type: VehicleTypeCode.Car,
    lengthM: 4.4,
    widthM: 1.8,
    heightM: 1.5,
    desiredSpeedFactor: 1.0,
    maxSpeedMps: 13.9, // 50 km/h urban cap
    aMax: 2.0,
    bComf: 2.4,
    bEmergency: 8.0,
    s0: 2.0,
    T: 1.15,
    politeness: 0.25,
    bSafe: 4.0,
    deltaAThreshold: 0.25,
  },
  [VehicleTypeCode.Motorcycle]: {
    type: VehicleTypeCode.Motorcycle,
    lengthM: 2.0,
    widthM: 0.8,
    heightM: 1.1,
    desiredSpeedFactor: 1.08,
    maxSpeedMps: 15.0,
    aMax: 2.6,
    bComf: 3.0,
    bEmergency: 8.5,
    s0: 1.1,
    T: 1.0,
    politeness: 0.1,
    bSafe: 4.5,
    deltaAThreshold: 0.15,
  },
  [VehicleTypeCode.Jeepney]: {
    type: VehicleTypeCode.Jeepney,
    lengthM: 6.8,
    widthM: 2.0,
    heightM: 2.3,
    desiredSpeedFactor: 0.85,
    maxSpeedMps: 10.5,
    aMax: 1.2,
    bComf: 2.0,
    bEmergency: 6.5,
    s0: 2.4,
    T: 1.6,
    politeness: 0.2,
    bSafe: 3.5,
    deltaAThreshold: 0.4,
  },
  [VehicleTypeCode.Tricycle]: {
    type: VehicleTypeCode.Tricycle,
    lengthM: 2.6,
    widthM: 1.3,
    heightM: 1.6,
    desiredSpeedFactor: 0.72,
    maxSpeedMps: 8.3,
    aMax: 1.4,
    bComf: 2.2,
    bEmergency: 7.0,
    s0: 1.6,
    T: 1.4,
    politeness: 0.2,
    bSafe: 3.5,
    deltaAThreshold: 0.35,
  },
};

/** Fixed transferable buffer layout: 8 float32 values per active vehicle. */
export const VEHICLE_BUFFER_STRIDE = 8;

/** Bit flags packed into slot 7 (`stateFlags`) of the transferable vehicle buffer. */
export const enum VehicleStateFlags {
  None = 0,
  Braking = 1,
  WaitingAtSignal = 2,
  InIntersection = 4,
  Rerouted = 8,
}

export interface SignalRuntimeState {
  readonly nodeIndex: number;
  readonly nodeId: string;
  readonly phaseIndex: number;
  readonly light: SignalLight;
  readonly elapsedTicks: number;
  readonly remainingTicks: number;
}

export interface SimMetrics {
  readonly tick: number;
  readonly simTimeSec: number;
  readonly activeCount: number;
  readonly totalSpawned: number;
  readonly totalArrived: number;
  readonly queuedDemand: number;
  readonly stoppedCount: number;
  readonly avgSpeedMps: number;
  readonly avgTravelTimeSec: number;
  readonly totalReroutes: number;
  readonly stateHash: number;
}

export interface VehicleInspectInfo {
  readonly id: number;
  readonly type: VehicleTypeCode;
  readonly edgeId: string;
  readonly roadName: string | null;
  readonly lane: number;
  readonly speedMps: number;
  readonly x: number;
  readonly y: number;
  readonly tripElapsedSec: number;
  readonly waitSec: number;
  readonly rerouteCount: number;
  readonly inIntersection: boolean;
  readonly remainingEdges: number;
}

export interface InvariantViolation {
  readonly kind: "overlap" | "red_light" | "conservation" | "nan_state";
  readonly detail: string;
}

export interface SimOptions {
  readonly seed: number;
  readonly maxVehicles: number;
  readonly spawnRatePerMin: number;
  readonly dtSec?: number;
}
