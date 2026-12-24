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
  /** Paved width (m) outside the lanes on each side, up to the curb. */
  readonly shoulderM?: number;
  readonly shoulderSource?: Provenance;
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

/** A pedestrian crossing mapped in OSM. */
export interface SimCrossing {
  readonly osmId: number;
  readonly x: number;
  readonly y: number;
}

export interface SimNetwork {
  readonly version: 1;
  readonly districtId: string;
  readonly nodes: readonly SimNode[];
  readonly edges: readonly SimEdge[];
  readonly pois: readonly SimPoi[];
  readonly crossings?: readonly SimCrossing[];
  /** Crosswalks painted or removed in the sandbox, by crossing place. */
  readonly crosswalkOverrides?: Readonly<Record<string, boolean>>;
}

/**
 * 0 = car, 1 = motorcycle, 2 = jeepney, 3 = tricycle, 4 = e-trike, 5 = bus.
 * Matches M4 Naga local fleet roster.
 */
export const enum VehicleTypeCode {
  Car = 0,
  Motorcycle = 1,
  Jeepney = 2,
  Tricycle = 3,
  ETrike = 4,
  Bus = 5,
}

export const VEHICLE_TYPE_COUNT = 6;

export interface VehicleProfile {
  readonly type: VehicleTypeCode;
  readonly label: string;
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
  /** Whether this narrow vehicle can filter along the side edge of a wide lane past slow traffic. */
  readonly canSideFilter: boolean;
}

export const VEHICLE_PROFILES: Readonly<Record<VehicleTypeCode, VehicleProfile>> = {
  [VehicleTypeCode.Car]: {
    type: VehicleTypeCode.Car,
    label: "Car",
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
    canSideFilter: false,
  },
  [VehicleTypeCode.Motorcycle]: {
    type: VehicleTypeCode.Motorcycle,
    label: "Motorcycle",
    lengthM: 2.0,
    widthM: 0.8,
    heightM: 1.15,
    desiredSpeedFactor: 1.08,
    maxSpeedMps: 15.0,
    aMax: 2.6,
    bComf: 3.0,
    bEmergency: 8.5,
    s0: 1.1,
    T: 0.9,
    politeness: 0.1,
    bSafe: 4.5,
    deltaAThreshold: 0.15,
    canSideFilter: true,
  },
  [VehicleTypeCode.Jeepney]: {
    type: VehicleTypeCode.Jeepney,
    label: "Jeepney",
    lengthM: 6.8,
    widthM: 2.0,
    heightM: 2.35,
    desiredSpeedFactor: 0.86,
    maxSpeedMps: 10.5,
    aMax: 1.35,
    bComf: 2.1,
    bEmergency: 6.5,
    s0: 2.3,
    T: 1.4,
    politeness: 0.2,
    bSafe: 3.5,
    deltaAThreshold: 0.4,
    canSideFilter: false,
  },
  [VehicleTypeCode.Tricycle]: {
    type: VehicleTypeCode.Tricycle,
    label: "Tricycle",
    lengthM: 2.6,
    widthM: 1.45,
    heightM: 1.75,
    desiredSpeedFactor: 0.74,
    maxSpeedMps: 8.3,
    aMax: 1.5,
    bComf: 2.3,
    bEmergency: 7.0,
    s0: 1.5,
    T: 1.3,
    politeness: 0.18,
    bSafe: 3.5,
    deltaAThreshold: 0.35,
    canSideFilter: false,
  },
  [VehicleTypeCode.ETrike]: {
    type: VehicleTypeCode.ETrike,
    label: "E-Trike",
    lengthM: 2.7,
    widthM: 1.35,
    heightM: 1.75,
    desiredSpeedFactor: 0.68,
    maxSpeedMps: 7.5,
    aMax: 1.3,
    bComf: 2.2,
    bEmergency: 6.8,
    s0: 1.5,
    T: 1.35,
    politeness: 0.22,
    bSafe: 3.5,
    deltaAThreshold: 0.35,
    canSideFilter: false,
  },
  [VehicleTypeCode.Bus]: {
    type: VehicleTypeCode.Bus,
    label: "CBD Bus",
    lengthM: 11.2,
    widthM: 2.45,
    heightM: 3.2,
    desiredSpeedFactor: 0.82,
    maxSpeedMps: 11.1,
    aMax: 1.0,
    bComf: 1.8,
    bEmergency: 5.5,
    s0: 3.0,
    T: 1.6,
    politeness: 0.35,
    bSafe: 3.0,
    deltaAThreshold: 0.55,
    canSideFilter: false,
  },
};

export type TimeOfDayId = "morning_rush" | "midday" | "evening_rush" | "late_night";
export type JeepneyStopPolicy = "anywhere" | "marked_stops_only";

export interface FleetMixWeights {
  readonly car: number;
  readonly motorcycle: number;
  readonly jeepney: number;
  readonly tricycle: number;
  readonly etrike: number;
  readonly bus: number;
}

export interface TimeOfDayProfile {
  readonly id: TimeOfDayId;
  readonly label: string;
  readonly clockHint: string;
  /** Measured to stay steady for 30 simulated minutes; the network carries little more than this. */
  readonly defaultSpawnRatePerMin: number;
  readonly fleetMix: FleetMixWeights;
  /** Multiplier applied to POI categories when selecting origins vs destinations. */
  readonly originCategoryBoost: Readonly<Record<string, number>>;
  readonly destCategoryBoost: Readonly<Record<string, number>>;
}

export interface NagaStandbyStation {
  readonly id: string;
  readonly label: string;
  readonly area: string;
  readonly kind: "tricycle_etrike_station" | "bus_terminal";
  readonly isOfficial: boolean;
  readonly x: number;
  readonly y: number;
  readonly edgeId: string;
  readonly nodeId: string;
  readonly sOnEdge: number;
  readonly standbyCapacity: number;
}

export interface CurbObstacleSnapshot {
  readonly id: number;
  readonly kind:
    "parked_indefinite" | "parked_momentary" | "station_standby_trike" | "station_standby_etrike";
  readonly edgeId: string;
  readonly x: number;
  readonly y: number;
  readonly ux: number;
  readonly uy: number;
  readonly lengthM: number;
  readonly widthM: number;
  readonly stationId: string | null;
}

/** Fixed transferable buffer layout: 8 float32 values per active vehicle. */
export const VEHICLE_BUFFER_STRIDE = 8;

/** Bit flags packed into slot 7 (`stateFlags`) of the transferable vehicle buffer. */
export const enum VehicleStateFlags {
  None = 0,
  Braking = 1,
  WaitingAtSignal = 2,
  InIntersection = 4,
  Rerouted = 8,
  LoadingPassengers = 16,
  SideFiltering = 32,
  StandbyAtStation = 64,
  YieldingToPeople = 128,
}

/**
 * Who runs the traffic signals:
 * - `fixed`: each phase runs for its configured green time;
 * - `longest_queue`: every 5 s, switch to the phase with the most vehicles near its stop lines, plus a
 *   bonus for time spent on red;
 * - `ai`: every 5 s, the trained policy picks the phase;
 * - `external`: the caller decides through `requestSignalPhase` (used for training).
 * Outside `fixed`, a green lasts until switched or until the phase's maximum green.
 */
export type SignalControlMode = "fixed" | "longest_queue" | "ai" | "external";

export interface SignalPhaseObservation {
  /** Slow or stopped vehicles in the lanes this phase serves, within detector range. */
  readonly queued: number;
  /** All vehicles in those lanes within detector range. */
  readonly detected: number;
  /** Seconds since this phase last had green (0 while green). */
  readonly redSec: number;
  /** Average share (0..1) of the exit roads' space that is taken. */
  readonly exitOccupancy: number;
}

/** What a controller may see at one active signal with at least two phases. */
export interface SignalObservation {
  readonly nodeIndex: number;
  readonly nodeId: string;
  readonly phaseIndex: number;
  readonly greenSec: number;
  /** True when green has lasted at least its minimum, so a switch request would be accepted. */
  readonly canSwitch: boolean;
  readonly phases: readonly SignalPhaseObservation[];
}

export interface SignalRuntimeState {
  readonly nodeIndex: number;
  readonly nodeId: string;
  readonly phaseIndex: number;
  readonly light: SignalLight;
  readonly elapsedTicks: number;
  readonly remainingTicks: number;
}

export interface FleetCounts {
  readonly car: number;
  readonly motorcycle: number;
  readonly jeepney: number;
  readonly tricycle: number;
  readonly etrike: number;
  readonly bus: number;
}

export interface PedestrianMetrics {
  readonly people: number;
  readonly crossing: number;
  readonly waitingToCross: number;
  readonly waitingForRide: number;
  readonly gathered: number;
  readonly totalCrossings: number;
  readonly avgCrossingWaitSec: number;
  readonly totalPickedUp: number;
  readonly totalDroppedOff: number;
  /** People who waited 6 minutes for a ride and walked instead. */
  readonly totalGaveUp: number;
}

/** A painted crosswalk between two curbs. */
export interface CrosswalkPaint {
  readonly ax: number;
  readonly ay: number;
  readonly bx: number;
  readonly by: number;
  readonly halfDepthM: number;
  readonly source: Provenance;
}

/** A painted line across an edge's lanes; `x, y` is its middle and `ux, uy` the travel direction. */
export interface StopLinePaint {
  readonly x: number;
  readonly y: number;
  readonly ux: number;
  readonly uy: number;
  readonly widthM: number;
}

/** A place where people cross, with or without a crosswalk. */
export interface CrossingPlace {
  readonly id: string;
  readonly edgeId: string;
  readonly reverseEdgeId: string | null;
  /** Distance (m) along `edgeId`. */
  readonly s: number;
  readonly x: number;
  readonly y: number;
  readonly marked: boolean;
}

/** What vehicles near a junction are held up by. */
export type DelayCause =
  | "red_light"
  | "people"
  | "pickup"
  | "road_ahead_full"
  /** Stopped or crawling at the front of a queue, waiting for a gap in other traffic. */
  | "giving_way"
  /** Under the speed limit but rolling: pulling away, turning, or behind something slow. */
  | "slow_moving";

export interface StreetPaint {
  readonly crosswalks: readonly CrosswalkPaint[];
  readonly stopLines: readonly StopLinePaint[];
  /** Every place with room for a crosswalk. */
  readonly crossingPlaces: readonly CrossingPlace[];
}

export interface SimMetrics {
  readonly tick: number;
  readonly simTimeSec: number;
  readonly activeCount: number;
  readonly totalSpawned: number;
  readonly totalArrived: number;
  /** Trips ended short of their destination because closures left no route (not in `totalArrived`). */
  readonly totalAbandoned: number;
  /** Vehicles removed after blocking a junction for 60 s with no way out (not in `totalArrived`). */
  readonly totalTowed: number;
  readonly queuedDemand: number;
  readonly stoppedCount: number;
  readonly avgSpeedMps: number;
  readonly avgTravelTimeSec: number;
  /**
   * Time on the road so far per vehicle that entered, finished or not. Unlike `avgTravelTimeSec`,
   * it does not look better when a jam lets only the short trips finish.
   */
  readonly avgTimeOnRoadSec: number;
  readonly totalReroutes: number;
  readonly stateHash: number;
  readonly fleetCounts: FleetCounts;
  readonly parkedObstacleCount: number;
  readonly loadingCount: number;
  readonly filteringCount: number;
  /** Null when the run has no people. */
  readonly pedestrians: PedestrianMetrics | null;
}

export interface VehicleInspectInfo {
  readonly id: number;
  readonly type: VehicleTypeCode;
  readonly typeLabel: string;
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
  readonly statusLabel: string;
}

export interface InvariantViolation {
  readonly kind: "overlap" | "red_light" | "conservation" | "nan_state" | "pedestrian_hit";
  readonly detail: string;
}

export interface SimOptions {
  readonly seed: number;
  readonly maxVehicles: number;
  readonly spawnRatePerMin: number;
  readonly dtSec?: number;
  readonly timeOfDay?: TimeOfDayId;
  readonly fleetMix?: Partial<FleetMixWeights>;
  readonly enableCurbParking?: boolean;
  readonly enableLocalBehaviors?: boolean;
  readonly enablePedestrians?: boolean;
  readonly jeepneyStopPolicy?: JeepneyStopPolicy;
  readonly signalControl?: SignalControlMode;
}
