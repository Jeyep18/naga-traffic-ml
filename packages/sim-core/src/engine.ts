/**
 * Pure TypeScript, deterministic 2D traffic microsimulation engine (M4 Local Naga Traffic).
 *
 * Guarantees enforced on every fixed 0.1 s tick:
 * - Zero Math.random, zero transcendental Math.* calls, zero **, zero DOM globals.
 * - Fixed dtSec = 0.1 s enforced at construction.
 * - Continuous finite-body tracking across approach -> turn movement -> exit seams.
 * - Six Naga vehicle classes: Car, Motorcycle (sub-lane side-filtering), Jeepney (curbside stops),
 *   Tricycle & E-Trike (18 user-marked Naga standby stations), and CBD Bus (Bicol Central Station routes).
 * - Momentary & indefinite curbside parked vehicles that slow or divert passing traffic.
 * - True 2D (longitudinal + lateral band) zero-overlap invariant, zero red-light runs,
 *   strict legal entry lane for every turn, and strict vehicle conservation.
 */

import { computeIdmAcceleration, evaluateMobilLaneChange, type IdmParams } from "./idm";
import { laneRightOffset, samplePolylinePose, type SampledPose } from "./kinematics";
import {
  isBusCorridorEdge,
  NAGA_BUS_CORRIDOR_TARGETS,
  resolveNagaStations,
  TIME_OF_DAY_PROFILES,
} from "./nagaLocalData";
import {
  boardingTicks,
  PedestrianModel,
  type StreetView,
  type VehicleApproach,
  WalkSignal,
} from "./pedestrians";
import { SeededRng } from "./prng";
import { findRoute, type RoutableEdge } from "./router";
import type { ScenarioEdit } from "./scenario";
import { longestQueuePhase, SIGNAL_DECISION_TICKS, SIGNAL_SENSOR_RANGE_M } from "./signalControl";
import { policyPhase, TRAINED_SIGNAL_POLICY } from "./signalPolicy";
import { SignalController } from "./signals";
import {
  type CurbObstacleSnapshot,
  type DelayCause,
  type FleetCounts,
  type FleetMixWeights,
  type InvariantViolation,
  type JeepneyStopPolicy,
  type NagaStandbyStation,
  type SignalRuntimeState,
  type SignalControlMode,
  type SignalObservation,
  type SimEdge,
  type SimMetrics,
  type SimNetwork,
  type SimNode,
  type SimOptions,
  type SimTurnMovement,
  type StreetPaint,
  type TimeOfDayId,
  VEHICLE_BUFFER_STRIDE,
  VEHICLE_PROFILES,
  type VehicleInspectInfo,
  type VehicleProfile,
  VehicleStateFlags,
  VehicleTypeCode,
} from "./types";
import {
  buildWalkNetwork,
  crossSite,
  edgeSiteConflicts,
  type SiteConflict,
  MIN_MARKED_BLOCK_M,
  stopLineBeforeCrosswalk,
  type WalkSite,
} from "./walkNetwork";

const FIXED_DT_SEC = 0.1;
const HARD_MIN_GAP_M = 0.35;
const MANDATORY_LC_DIST_M = 120.0;
const LANE_CHANGE_COOLDOWN_TICKS = 20;
const REROUTE_WAIT_THRESHOLD_TICKS = 180; // 18 s stopped off-signal before trial-and-error congestion reroute
/** A vehicle blocking a junction this long (60 s) is towed, since wedged vehicles cannot reverse. */
const TOW_AFTER_TICKS = 600;
/** Below this speed (m/s) a vehicle in detector range counts as queued. */
const QUEUED_SPEED_MPS = 1.5;
const WRONG_LANE_REROUTE_TICKS = 60; // 6 s blocked in wrong turn lane before taking a legal turn / shift
const MAX_REROUTES_PER_TRIP = 6;

const LATERAL_SLEW_MPS = 2.2;
const SIDE_FILTER_LAT_M = 1.62; // Right-edge/curbside motorcycle filtering offset (0.32 m clearance from 1.8 m car)
const CURB_PARKED_LAT_M = 1.68; // Curb/sidewalk-edge offset for parked cars (latMin = +0.78 m)
const STATION_STANDBY_LAT_M = 2.12; // Sidewalk-edge standby queue offset (latMin >= +1.39 m, clear of moving lanes)
const SPATIAL_CELL_M = 12;
/** Half size (m) of the box that keeps vehicles off a person on the road. */
const PERSON_BOX_HALF_M = 0.18;
/** Closer than this (m) to the middle of a person, a vehicle would touch them. */
const PERSON_BODY_M = 0.15;
const SEATS: Readonly<Partial<Record<VehicleTypeCode, number>>> = {
  [VehicleTypeCode.Car]: 3,
  [VehicleTypeCode.Jeepney]: 18,
  [VehicleTypeCode.Tricycle]: 4,
  [VehicleTypeCode.ETrike]: 5,
};
const PASSENGER_SEED_SALT = 0x71c9e24b;

interface SpatialEntry {
  /** > 0 for vehicles, 0 for stationary curb obstacles, minus the person's id for people on the road. */
  readonly vehicleId: number;
  readonly obstacleId: number;
  x: number;
  y: number;
  ux: number;
  uy: number;
  speed: number;
  readonly halfL: number;
  readonly halfW: number;
  cellMinX: number;
  cellMaxX: number;
  cellMinY: number;
  cellMaxY: number;
}

interface CompiledMovement {
  readonly index: number;
  /** Turn path from the effective (possibly set back) stop line to the exit lane. */
  data: SimTurnMovement;
  /** Length (m) of the approach stretch prepended to `data` by a set-back stop line. */
  approachM: number;
  readonly nodeIdx: number;
  readonly fromEdgeIdx: number;
  readonly toEdgeIdx: number;
  readonly conflictsWithIdx: ReadonlySet<number>;
}

interface CompiledEdge extends RoutableEdge {
  readonly data: SimEdge;
  /** Distances (m) of bends sharper than about 3 degrees. */
  readonly bendS: readonly number[];
  stopLineS: number;
  /** True when no stop position on this short link is clear of passing traffic. */
  keepClear: boolean;
  readonly entryOffsetS: number;
}

/** Approach lanes and exit roads of one signal phase, for controller observations. */
interface PhaseLanes {
  readonly laneKeys: ReadonlySet<number>;
  readonly exitEdgeIndices: readonly number[];
}

type TrailSegment =
  | {
      readonly kind: "edge";
      readonly edgeIdx: number;
      readonly lane: number;
      readonly entryS: number;
      readonly exitS: number;
      readonly lateralOffsetM: number;
    }
  | {
      readonly kind: "movement";
      readonly movementIdx: number;
      readonly nodeIdx: number;
      readonly lengthM: number;
    };

/** Physical 2D span of a vehicle (or curb obstacle) along a single lane or movement. */
interface SegmentSpan {
  readonly vehicle: VehicleInternal | null;
  readonly obstacleId: number;
  readonly speed: number;
  readonly backS: number;
  readonly frontS: number;
  readonly latMin: number;
  readonly latMax: number;
  readonly isTrailing: boolean;
  readonly isObstacle: boolean;
}

interface CurbObstacleInternal {
  readonly id: number;
  readonly kind: CurbObstacleSnapshot["kind"];
  readonly edgeIdx: number;
  readonly lane: number;
  readonly s: number;
  readonly lengthM: number;
  readonly widthM: number;
  readonly lateralOffsetM: number;
  readonly stationId: string | null;
  remainingTicks: number; // -1 for indefinite / permanent station standby
  x: number;
  y: number;
  ux: number;
  uy: number;
}

interface CrossingRecord {
  readonly vehicleId: number;
  readonly nodeIdx: number;
  readonly movementId: string;
  readonly vehicleLane: number;
  readonly movementFromLane: number;
  readonly signalWasGreen: boolean;
}

interface VehicleInternal {
  readonly id: number;
  readonly type: VehicleTypeCode;
  readonly profile: VehicleProfile;
  readonly spawnTick: number;
  readonly destNodeIdx: number;
  routeEdgeIndices: number[];
  routePos: number;

  location: "edge" | "movement";
  edgeIdx: number;
  lane: number;
  movementIdx: number;
  /** Front-bumper distance (m) along current edge or movement polyline. */
  s: number;
  speed: number;
  accel: number;

  /** Deterministic lateral offset (m) relative to lane centerline (+ right/curb, - left). */
  lateralOffsetM: number;
  targetLateralOffsetM: number;

  /** Planned curbside passenger stop position on current edge (for Jeepneys & station Trikes), or -1. */
  plannedStopS: number;
  stopDwellTicks: number;
  stopCompletedOnEdge: boolean;

  trail: TrailSegment[];

  x: number;
  y: number;
  ux: number;
  uy: number;
  stateFlags: number;

  laneChangeCooldown: number;
  edgeWaitTicks: number;
  /** Monotonic ticks frozen at < 0.25 m/s (never reset by failed reroutes; resets only on real forward motion). */
  stuckTicks: number;
  boxStuckTicks: number;
  wrongLaneWaitTicks: number;
  totalWaitTicks: number;
  rerouteCount: number;
  knownPenalties: Map<number, number>;
  /** Passengers who may still get off (jeepneys and tricycles). */
  passengers: number;
  /** People stepping on at the current stop. */
  boarding: number;
}

const HASH_F64_BUF = new ArrayBuffer(8);
const HASH_F64_VIEW = new DataView(HASH_F64_BUF);

function fnvMixInt(hash: number, val: number): number {
  let h = hash ^ (val & 0xff);
  h = Math.imul(h, 0x01000193);
  h ^= (val >>> 8) & 0xff;
  h = Math.imul(h, 0x01000193);
  h ^= (val >>> 16) & 0xff;
  h = Math.imul(h, 0x01000193);
  h ^= (val >>> 24) & 0xff;
  return Math.imul(h, 0x01000193) >>> 0;
}

function fnvMixFloat64(hash: number, val: number): number {
  HASH_F64_VIEW.setFloat64(0, val === 0 ? 0 : val, true);
  let h = fnvMixInt(hash, HASH_F64_VIEW.getInt32(0, true));
  h = fnvMixInt(h, HASH_F64_VIEW.getInt32(4, true));
  return h;
}

/** Distances along an edge where its direction changes by more than about 3 degrees. */
function findBends(e: SimEdge): number[] {
  const out: number[] = [];
  let s = 0;
  for (let i = 1; i < e.segUnits.length; i++) {
    s += e.segLengths[i - 1] ?? 0;
    const a = e.segUnits[i - 1];
    const b = e.segUnits[i];
    if (a && b && a[0] * b[0] + a[1] * b[1] < 0.9986) out.push(s);
  }
  return out;
}

function lateralBandsOverlap(aMin: number, aMax: number, bMin: number, bMax: number): boolean {
  return aMin < bMax - 0.0005 && bMin < aMax - 0.0005;
}

/**
 * Pure IEEE-754 2D Oriented Bounding Box (SAT) penetration depth (m).
 * Uses only `+ - * /` and `Math.abs` (zero trig, zero Math.sqrt).
 * Returns `> 0` iff the two physical footprints strictly intersect, `<= 0` if separated.
 */
function obbPenetrationM(
  ax: number,
  ay: number,
  aux: number,
  auy: number,
  aHL: number,
  aHW: number,
  bx: number,
  by: number,
  bux: number,
  buy: number,
  bHL: number,
  bHW: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  // Fast bounding-box pre-reject before projecting 4 SAT axes
  const maxReach = aHL + aHW + bHL + bHW;
  if (Math.abs(dx) > maxReach || Math.abs(dy) > maxReach) return -1;

  // Right vectors in 2D map coords (+x East, +y North): r = (uy, -ux)
  const arx = auy;
  const ary = -aux;
  const brx = buy;
  const bry = -bux;

  // Axis 1: aFwd = (aux, auy)
  let cDist = Math.abs(dx * aux + dy * auy);
  let aProj = aHL;
  let bProj = bHL * Math.abs(bux * aux + buy * auy) + bHW * Math.abs(brx * aux + bry * auy);
  let minPen = aProj + bProj - cDist;
  if (minPen <= 0) return minPen;

  // Axis 2: aRight = (arx, ary)
  cDist = Math.abs(dx * arx + dy * ary);
  aProj = aHW;
  bProj = bHL * Math.abs(bux * arx + buy * ary) + bHW * Math.abs(brx * arx + bry * ary);
  let pen = aProj + bProj - cDist;
  if (pen <= 0) return pen;
  if (pen < minPen) minPen = pen;

  // Axis 3: bFwd = (bux, buy)
  cDist = Math.abs(dx * bux + dy * buy);
  aProj = aHL * Math.abs(aux * bux + auy * buy) + aHW * Math.abs(arx * bux + ary * buy);
  bProj = bHL;
  pen = aProj + bProj - cDist;
  if (pen <= 0) return pen;
  if (pen < minPen) minPen = pen;

  // Axis 4: bRight = (brx, bry)
  cDist = Math.abs(dx * brx + dy * bry);
  aProj = aHL * Math.abs(aux * brx + auy * bry) + aHW * Math.abs(arx * brx + ary * bry);
  bProj = bHW;
  pen = aProj + bProj - cDist;
  if (pen <= 0) return pen;
  if (pen < minPen) minPen = pen;

  return minPen;
}

function spatialCellKey(cx: number, cy: number): number {
  return ((cx + 32768) << 16) | ((cy + 32768) & 0xffff);
}

const SIGNAL_CONTROL_CODES = { fixed: 0, longest_queue: 1, external: 2, ai: 3 } as const;

/** Derives the curb-parking RNG stream from the run seed. */
const PARKING_SEED_SALT = 0x5f3759df;

/** How far the end of the longest vehicle (an 11.2 m bus) can swing out in a U-turn. */
const SWING_M = 6;

export class TrafficSimulation {
  readonly dtSec: number;
  readonly seed: number;
  private maxVehicles: number;
  private spawnRatePerMin: number;
  private timeOfDay: TimeOfDayId;
  private fleetMix: FleetMixWeights;
  private readonly baseCurbParking: boolean;
  private enableCurbParking: boolean;
  private readonly enableLocalBehaviors: boolean;
  private jeepneyStopPolicy: JeepneyStopPolicy;

  private readonly rng: SeededRng;
  /** Separate stream so toggling curb parking never shifts trip demand or the rest of the run. */
  private parkingRng: SeededRng;
  /** Per junction: vehicles committed to pass straight through it from a keep-clear link. */
  private readonly keepClearReservations: Map<number, { vehicleId: number; movIdx: number }[]> =
    new Map();
  readonly signals: SignalController;
  private signalControl: SignalControlMode;
  private readonly baseSignalControl: SignalControlMode;
  /** Signals with a phase to choose, in node order. */
  private readonly choiceSignals: { nodeIndex: number; phases: PhaseLanes[] }[] = [];

  private readonly network: SimNetwork;
  private readonly nodes: readonly SimNode[];
  private readonly edges: CompiledEdge[];
  private readonly arterialEdges: RoutableEdge[];
  private readonly baseArterialAllowed: boolean[] = [];
  private readonly reverseEdgeByIdx: Map<number, number> = new Map();
  private readonly activeClosedEdgeIndices: Set<number> = new Set();
  private readonly activeOnewayEdgeIndices: Set<number> = new Set();
  private readonly disabledSignalNodeIds: Set<string> = new Set();
  private readonly edgeIndexById: Map<string, number>;
  private readonly nodeIndexById: Map<string, number>;
  private readonly outgoingByNode: number[][];

  private readonly movements: CompiledMovement[];
  private readonly movementsByEdgePair: Map<string, CompiledMovement[]>;
  private readonly movementByExactLane: Map<string, CompiledMovement>;

  // Resolved M4 Naga standby stations & CBD Bus Terminal anchors
  readonly stations: readonly NagaStandbyStation[];
  private readonly trikeStationNodeIndices: number[] = [];
  private readonly trikeStationEdgeIndices: Set<number> = new Set();
  private readonly trikeStationStopSByEdge: Map<number, number> = new Map();
  private readonly busTerminalNodeIdx: number = -1;
  private readonly busCorridorNodeIndices: number[] = [];

  // Time-of-day weighted origin and destination pools
  private odNodeIndices: number[] = [];
  private originWeights: number[] = [];
  private originTotalWeight = 0;
  private destWeights: number[] = [];
  private destTotalWeight = 0;

  // Dynamic & indefinite curbside obstacles (parked cars + station standby trikes/e-trikes)
  private curbObstacles: CurbObstacleInternal[] = [];
  private curbObstaclesVersion = 0;
  private nextObstacleId = 1;
  private parkableEdgeIndices: number[] = [];

  // Live 2D physical OBB spatial index preventing any cross-lane / corner / bend physical penetration
  private spatialCells: Map<number, SpatialEntry[]> = new Map();
  private spatialByVehicleId: Map<number, SpatialEntry> = new Map();

  private vehicles: VehicleInternal[] = [];
  private nextVehicleId = 1;
  private tick = 0;
  private spawnBudget = 0;
  private queuedDemand = 0;
  private totalSpawned = 0;
  private totalArrived = 0;
  /** Trips that ended short of their destination because road closures left no route. */
  private totalAbandoned = 0;
  /** Vehicles removed after blocking a junction for `TOW_AFTER_TICKS`. */
  private totalTowed = 0;
  private totalTravelTimeSec = 0;
  private vehicleTicks = 0;
  private totalReroutes = 0;
  private redLightViolations = 0;
  private lastTickCrossings: CrossingRecord[] = [];

  // People on foot, and where vehicle paths meet the places they cross
  private readonly people: PedestrianModel | null;
  readonly walkSites: readonly WalkSite[];
  private readonly passengerRng: SeededRng;
  private readonly edgeConflicts: SiteConflict[][] = [];
  private readonly movementConflicts: SiteConflict[][] = [];
  /** Room (m) to keep free for a marked crosswalk at the start of each edge. */
  private readonly exitCrosswalkM: Float64Array;
  /** Per site, the signal phases during which people may cross; null without a light. */
  private readonly walkPhases: (boolean[] | null)[] = [];
  private readonly approachesBySite: Map<number, VehicleApproach[]> = new Map();
  private readonly personEntries: Map<number, SpatialEntry> = new Map();
  private readonly conflictsAhead: { conflict: SiteConflict; distM: number; onEdge: boolean }[] =
    [];
  private readonly streetView: StreetView = {
    approaches: (siteIdx) => this.approachesBySite.get(siteIdx) ?? [],
    walkSignal: (siteIdx) => this.walkSignal(siteIdx),
    bodyDistance: (x, y) => this.bodyDistance(x, y),
  };

  private readonly scratchPose: SampledPose = { x: 0, y: 0, ux: 1, uy: 0 };
  private readonly checkPose: SampledPose = { x: 0, y: 0, ux: 1, uy: 0 };

  constructor(network: SimNetwork, options: SimOptions) {
    const requestedDt = options.dtSec ?? FIXED_DT_SEC;
    if (!Number.isFinite(requestedDt) || requestedDt !== FIXED_DT_SEC) {
      throw new RangeError(
        `TrafficSimulation requires fixed timestep dtSec = ${FIXED_DT_SEC} s (received ${requestedDt}).`,
      );
    }
    this.dtSec = FIXED_DT_SEC;
    this.seed = options.seed >>> 0;
    this.maxVehicles = Math.max(1, Math.floor(options.maxVehicles));
    this.spawnRatePerMin = Math.max(0, options.spawnRatePerMin);
    this.timeOfDay = options.timeOfDay ?? "morning_rush";
    const profileMix = TIME_OF_DAY_PROFILES[this.timeOfDay].fleetMix;
    this.fleetMix = this.normalizeMix({ ...profileMix, ...options.fleetMix });
    const isNagaDistrict = network.districtId.includes("naga");
    this.enableLocalBehaviors = options.enableLocalBehaviors ?? isNagaDistrict;
    this.baseCurbParking = options.enableCurbParking ?? isNagaDistrict;
    this.enableCurbParking = this.baseCurbParking;
    this.jeepneyStopPolicy = options.jeepneyStopPolicy ?? "anywhere";

    this.rng = new SeededRng(this.seed);
    this.parkingRng = new SeededRng(this.seed ^ PARKING_SEED_SALT);
    this.network = network;
    this.nodes = network.nodes;
    this.signals = new SignalController(network.nodes, this.dtSec);
    this.baseSignalControl = options.signalControl ?? "fixed";
    this.signalControl = this.baseSignalControl;
    this.signals.setAdaptive(this.signalControl !== "fixed");

    this.nodeIndexById = new Map();
    this.outgoingByNode = [];
    for (let i = 0; i < network.nodes.length; i++) {
      const n = network.nodes[i];
      if (!n) continue;
      this.nodeIndexById.set(n.id, i);
      this.outgoingByNode.push([]);
    }

    this.edges = [];
    this.arterialEdges = [];
    this.edgeIndexById = new Map();
    for (let i = 0; i < network.edges.length; i++) {
      const e = network.edges[i];
      if (!e) continue;
      const fromIdx = this.nodeIndexById.get(e.fromNode) ?? -1;
      const toIdx = this.nodeIndexById.get(e.toNode) ?? -1;

      let entryOffsetS = Math.max(0, e.startOffsetM);
      let stopLineS = e.lengthM - Math.max(0, e.stopLineOffsetM);
      if (stopLineS <= entryOffsetS + 0.5) {
        entryOffsetS = e.lengthM * 0.2;
        stopLineS = e.lengthM * 0.8;
      }

      const baseTime = e.lengthM / (e.maxSpeedMps > 0.5 ? e.maxSpeedMps : 0.5);
      const ce: CompiledEdge = {
        index: i,
        data: e,
        fromNodeIdx: fromIdx,
        toNodeIdx: toIdx,
        baseTravelTimeSec: baseTime,
        closed: false,
        bendS: findBends(e),
        stopLineS,
        keepClear: false,
        entryOffsetS,
      };
      this.edges.push(ce);

      // Strict arterial bus corridor subgraph so 11.2 m CBD buses stay exclusively on wide passable avenues
      const isBusAllowed = isNagaDistrict ? isBusCorridorEdge(e) : true;
      this.baseArterialAllowed.push(isBusAllowed);
      this.arterialEdges.push({
        index: i,
        fromNodeIdx: fromIdx,
        toNodeIdx: toIdx,
        baseTravelTimeSec: baseTime,
        closed: !isBusAllowed,
      });

      this.edgeIndexById.set(e.id, i);
      if (fromIdx >= 0) {
        this.outgoingByNode[fromIdx]?.push(i);
      }
      // Keep curb parking off very short links and narrow 1-lane bus corridors so heavy coaches stay fluid
      const allowCurbParkingHere =
        stopLineS - entryOffsetS >= 52 && e.highway !== "trunk" && !(isBusAllowed && e.lanes === 1);
      if (allowCurbParkingHere) {
        this.parkableEdgeIndices.push(i);
      }
    }

    // Index reverse-direction sibling edges (for two-way -> one-way sandbox edits)
    for (let i = 0; i < this.edges.length; i++) {
      const e = this.edges[i];
      if (!e || e.fromNodeIdx < 0 || e.toNodeIdx < 0) continue;
      const revOuts = this.outgoingByNode[e.toNodeIdx];
      if (!revOuts) continue;
      let fallbackRev = -1;
      for (let j = 0; j < revOuts.length; j++) {
        const candIdx = revOuts[j];
        if (candIdx === undefined || candIdx === i) continue;
        const cand = this.edges[candIdx];
        if (!cand || cand.toNodeIdx !== e.fromNodeIdx) continue;
        if (cand.data.name === e.data.name) {
          this.reverseEdgeByIdx.set(i, candIdx);
          fallbackRev = -1;
          break;
        }
        if (fallbackRev < 0) fallbackRev = candIdx;
      }
      if (fallbackRev >= 0) {
        this.reverseEdgeByIdx.set(i, fallbackRev);
      }
    }

    // Compile all explicit turn movements & symmetric integer conflict sets
    this.movements = [];
    this.movementsByEdgePair = new Map();
    this.movementByExactLane = new Map();
    const movIndexById = new Map<string, number>();

    for (let ni = 0; ni < network.nodes.length; ni++) {
      const node = network.nodes[ni];
      if (!node) continue;
      for (let mi = 0; mi < node.movements.length; mi++) {
        const m = node.movements[mi];
        if (!m) continue;
        const fromEdgeIdx = this.edgeIndexById.get(m.fromEdge) ?? -1;
        const toEdgeIdx = this.edgeIndexById.get(m.toEdge) ?? -1;
        if (fromEdgeIdx < 0 || toEdgeIdx < 0) continue;

        const mIdx = this.movements.length;
        movIndexById.set(m.id, mIdx);
        const cm: CompiledMovement = {
          index: mIdx,
          data: m,
          approachM: 0,
          nodeIdx: ni,
          fromEdgeIdx,
          toEdgeIdx,
          conflictsWithIdx: new Set<number>(),
        };
        this.movements.push(cm);

        const pairKey = `${fromEdgeIdx}:${toEdgeIdx}`;
        const list = this.movementsByEdgePair.get(pairKey);
        if (list) list.push(cm);
        else this.movementsByEdgePair.set(pairKey, [cm]);

        this.movementByExactLane.set(`${fromEdgeIdx}:${m.fromLane}:${toEdgeIdx}`, cm);
      }
    }

    for (let i = 0; i < this.movements.length; i++) {
      const cm = this.movements[i];
      if (!cm) continue;
      const set = cm.conflictsWithIdx as Set<number>;
      for (let j = 0; j < cm.data.conflictsWith.length; j++) {
        const cid = cm.data.conflictsWith[j];
        if (!cid) continue;
        const cIdx = movIndexById.get(cid);
        if (cIdx !== undefined) set.add(cIdx);
      }
    }

    // Keep waiting vehicles clear of cross-movements and exit lanes, then derive conflict sets
    // from the true finite-width 2D envelopes of the resulting turn paths.
    this.compileChoiceSignals();
    const enablePedestrians = options.enablePedestrians ?? isNagaDistrict;
    const walkNetwork = enablePedestrians ? buildWalkNetwork(network) : null;
    this.walkSites = walkNetwork?.sites ?? [];
    this.exitCrosswalkM = new Float64Array(this.edges.length);
    for (const site of this.walkSites) this.keepCrosswalkClear(site);
    this.setBackStopLines();
    this.extendMovementsToStopLines();
    this.compileSiteConflicts();
    this.augmentPhysicalMovementConflicts();

    // Resolve the 18 user-marked tricycle/e-trike standby stations + Bicol Central Station
    this.stations = this.enableLocalBehaviors ? resolveNagaStations(network) : [];
    for (let i = 0; i < this.stations.length; i++) {
      const st = this.stations[i];
      if (!st) continue;
      const nIdx = this.nodeIndexById.get(st.nodeId);
      const eIdx = this.edgeIndexById.get(st.edgeId);
      if (st.kind === "bus_terminal" && nIdx !== undefined) {
        this.busTerminalNodeIdx = nIdx;
      } else if (st.kind === "tricycle_etrike_station") {
        if (nIdx !== undefined) this.trikeStationNodeIndices.push(nIdx);
        if (eIdx !== undefined) {
          this.trikeStationEdgeIndices.add(eIdx);
          this.trikeStationStopSByEdge.set(eIdx, st.sOnEdge);
        }
      }
    }

    // Snap CBD bus corridor endpoints strictly to nodes that lie on the bus corridor subgraph
    if (this.busTerminalNodeIdx >= 0) {
      for (let i = 0; i < NAGA_BUS_CORRIDOR_TARGETS.length; i++) {
        const pt = NAGA_BUS_CORRIDOR_TARGETS[i];
        if (!pt) continue;
        const nearest = this.findNearestConnectedNode(pt[0], pt[1], true);
        if (nearest >= 0 && nearest !== this.busTerminalNodeIdx) {
          this.busCorridorNodeIndices.push(nearest);
        }
      }
    }

    this.rebuildOdPools();
    this.rebuildCurbObstacles();
    this.passengerRng = new SeededRng(this.seed ^ PASSENGER_SEED_SALT);
    this.people =
      walkNetwork &&
      new PedestrianModel(
        walkNetwork,
        network,
        this.seed,
        this.timeOfDay,
        // Rides pass often enough on through roads, not on side streets
        this.edges.map(
          (e) => e.data.highway !== "residential" && e.stopLineS - e.entryOffsetS >= 45,
        ),
        this.stations.flatMap((st) => {
          const edgeIdx = this.edgeIndexById.get(st.edgeId);
          return st.kind === "tricycle_etrike_station" && edgeIdx !== undefined
            ? [{ edgeIdx, s: st.sOnEdge }]
            : [];
        }),
      );
    this.rebuildPhysicalGrid();
    this.people?.settle(this.streetView);
    this.updatePersonEntries();
  }

  /** Moves the stop line behind a marked crosswalk and keeps room for it past the junction. */
  private keepCrosswalkClear(site: WalkSite): void {
    if (!site.marked || site.nodeIdx < 0) return;
    for (const idx of [site.edgeIdx, site.reverseEdgeIdx]) {
      const edge = this.edges[idx];
      if (!edge) continue;
      const stopS = stopLineBeforeCrosswalk(site, edge.data, idx);
      if (stopS !== null) edge.stopLineS = Math.min(edge.stopLineS, stopS);
      else {
        const s = idx === site.edgeIdx ? site.s : edge.data.lengthM - site.s;
        this.exitCrosswalkM[idx] = Math.max(0, s + site.halfDepthM + 0.3 - edge.entryOffsetS);
      }
    }
  }

  private compileSiteConflicts(): void {
    const edgeData = this.edges.map((e) => e.data);
    const sitesByNode = new Map<number, WalkSite[]>();
    for (const e of this.edges) this.edgeConflicts[e.index] = [];
    for (const m of this.movements) this.movementConflicts[m.index] = [];
    for (const site of this.walkSites) {
      if (site.nodeIdx >= 0) {
        const list = sitesByNode.get(site.nodeIdx);
        if (list) list.push(site);
        else sitesByNode.set(site.nodeIdx, [site]);
      }
      for (const idx of [site.edgeIdx, site.reverseEdgeIdx]) {
        const edge = this.edges[idx];
        if (!edge) continue;
        for (const c of edgeSiteConflicts(site, edgeData, idx)) {
          if (c.s >= edge.entryOffsetS && c.s <= edge.stopLineS) this.edgeConflicts[idx]?.push(c);
        }
      }
      this.walkPhases.push(this.phasesForWalking(site));
    }
    for (const list of this.edgeConflicts) list.sort((a, b) => a.s - b.s);
    for (const m of this.movements) {
      const list = this.movementConflicts[m.index];
      for (const site of sitesByNode.get(m.nodeIdx) ?? []) {
        const hit = crossSite(site, m.data.points, m.data.segLengths);
        if (hit) list?.push({ siteIdx: site.index, lane: 0, ...hit, uPerRight: 1 });
      }
      list?.sort((a, b) => a.s - b.s);
    }
  }

  /**
   * People walk while nothing drives off this arm and nothing comes straight onto it. Turning
   * vehicles may still cross their path and must let them pass.
   */
  private phasesForWalking(site: WalkSite): boolean[] | null {
    const node = this.nodes[site.nodeIdx];
    if (!site.marked || node?.control !== "signal" || !node.signalConfig) return null;
    const arm = [site.edgeIdx, site.reverseEdgeIdx].map((i) => this.edges[i]?.data.id);
    const phases = node.signalConfig.phases.map((phase) => {
      const allowed = new Set(phase.allowedMovementIds);
      return !node.movements.some(
        (m) =>
          allowed.has(m.id) &&
          (arm.includes(m.fromEdge) || (m.turnType === "straight" && arm.includes(m.toEdge))),
      );
    });
    return phases.includes(true) ? phases : null;
  }

  private walkSignal(siteIdx: number): WalkSignal {
    const site = this.walkSites[siteIdx];
    const phases = this.walkPhases[siteIdx];
    const state = site && phases ? this.signals.getSignalState(site.nodeIdx) : null;
    if (!site || !phases || !state || this.disabledSignalNodeIds.has(state.nodeId)) {
      return WalkSignal.None;
    }
    if (state.light !== "green" || !phases[state.phaseIndex]) return WalkSignal.Wait;
    // Do not start when the light is about to change, unless the green is short anyway
    const needTicks = (site.lengthM / 1.3) * 10 - 40;
    return state.remainingTicks >= needTicks || state.elapsedTicks < 30
      ? WalkSignal.Walk
      : WalkSignal.Wait;
  }

  /** Lists the crossing places in use along a vehicle's path, as far as it may drive now. */
  private listConflictsAhead(v: VehicleInternal, lookM: number, behindM: number): void {
    const out = this.conflictsAhead;
    out.length = 0;
    const active = this.people?.activeSites;
    if (!active) return;
    const add = (list: SiteConflict[] | undefined, lane: number, offset: number, edge: boolean) => {
      for (const c of list ?? []) {
        if (active[c.siteIdx] !== 1 || (edge && c.lane !== lane)) continue;
        const distM = c.s + offset;
        if (distM > lookM) break;
        if (distM >= -behindM) out.push({ conflict: c, distM, onEdge: edge });
      }
    };
    let cm: CompiledMovement | null;
    let toMovement: number;
    if (v.location === "edge") {
      const edge = this.edges[v.edgeIdx];
      if (!edge) return;
      add(this.edgeConflicts[v.edgeIdx], v.lane, -v.s, true);
      toMovement = edge.stopLineS - v.s;
      const next = v.routeEdgeIndices[v.routePos + 1];
      if (toMovement > lookM || next === undefined) return;
      cm = this.pickLegalMovement(v.edgeIdx, v.lane, next);
      const isSignal = this.nodes[edge.toNodeIdx]?.control === "signal";
      if (cm && isSignal && !this.signals.isMovementGreen(edge.toNodeIdx, cm.data.id)) return;
    } else {
      cm = this.movements[v.movementIdx] ?? null;
      toMovement = -v.s;
    }
    const to = cm && this.edges[cm.toEdgeIdx];
    if (!cm || !to) return;
    add(this.movementConflicts[cm.index], 0, toMovement, false);
    const toLane = Math.min(to.data.lanes - 1, cm.data.toLane);
    const offset = toMovement + cm.data.lengthM - to.entryOffsetS;
    add(this.edgeConflicts[cm.toEdgeIdx], toLane, offset, true);
  }

  private approachTo(v: VehicleInternal, c: SiteConflict, distM: number): VehicleApproach {
    const site = this.walkSites[c.siteIdx];
    return {
      vehicleId: v.id,
      u: c.u + c.uPerRight * v.lateralOffsetM,
      halfW: v.profile.widthM * 0.5,
      lengthM: v.profile.lengthM,
      speed: v.speed,
      distM,
      halfDepthM: site?.halfDepthM ?? 0.5,
    };
  }

  /** Moves everyone on foot, knowing where each vehicle is heading. */
  private stepPeople(): void {
    const { people } = this;
    if (!people) return;
    this.approachesBySite.clear();
    for (const v of this.vehicles) {
      const lookM = 14 + v.speed * 3 + (v.speed * v.speed) / 4;
      this.listConflictsAhead(v, lookM, v.profile.lengthM + 3);
      for (const { conflict, distM } of this.conflictsAhead) {
        const list = this.approachesBySite.get(conflict.siteIdx);
        const a = this.approachTo(v, conflict, distM);
        if (list) list.push(a);
        else this.approachesBySite.set(conflict.siteIdx, [a]);
      }
    }
    people.step(this.streetView);
    this.updatePersonEntries();
  }

  private updatePersonEntries(): void {
    for (const e of this.personEntries.values()) this.removeSpatialEntryFromCells(e);
    this.personEntries.clear();
    for (const p of this.people?.people ?? []) {
      // On the sidewalk, only people within reach of a passing vehicle matter
      if (!this.people?.isOnRoad(p) && this.bodyDistance(p.x, p.y, SWING_M) >= SWING_M) continue;
      const entry: SpatialEntry = {
        vehicleId: -p.id,
        obstacleId: 0,
        x: p.x,
        y: p.y,
        ux: 1,
        uy: 0,
        speed: p.moving,
        halfL: PERSON_BOX_HALF_M,
        halfW: PERSON_BOX_HALF_M,
        cellMinX: 0,
        cellMaxX: -1,
        cellMinY: 0,
        cellMaxY: -1,
      };
      this.personEntries.set(p.id, entry);
      this.insertSpatialEntry(entry);
    }
  }

  private bodyDistance(x: number, y: number, reachM = 1): number {
    let best = reachM;
    const minX = Math.floor((x - reachM) / SPATIAL_CELL_M);
    const maxX = Math.floor((x + reachM) / SPATIAL_CELL_M);
    const minY = Math.floor((y - reachM) / SPATIAL_CELL_M);
    const maxY = Math.floor((y + reachM) / SPATIAL_CELL_M);
    for (let cx = minX; cx <= maxX; cx++) {
      for (let cy = minY; cy <= maxY; cy++) {
        for (const e of this.spatialCells.get(spatialCellKey(cx, cy)) ?? []) {
          if (e.vehicleId < 0) continue;
          const dx = x - e.x;
          const dy = y - e.y;
          const along = Math.max(0, Math.abs(dx * e.ux + dy * e.uy) - e.halfL);
          const across = Math.max(0, Math.abs(dy * e.ux - dx * e.uy) - e.halfW);
          if (along >= best || across >= best) continue;
          const d = Math.sqrt(along * along + across * across);
          if (d < best) best = d;
        }
      }
    }
    return best;
  }

  /** Distance (m) a vehicle may still drive before it must stop for people, or Infinity. */
  private stopForPeople(v: VehicleInternal): number {
    const { people } = this;
    if (!people) return Infinity;
    this.listConflictsAhead(v, 8 + v.speed * 2 + (v.speed * v.speed) / 3, 0);
    for (const { conflict, distM } of this.conflictsAhead) {
      const a = this.approachTo(v, conflict, distM);
      if (people.mustStop(conflict.siteIdx, a)) return Math.max(0, distM - a.halfDepthM - 0.5);
    }
    return Infinity;
  }

  /**
   * Augments centerline `conflictsWith` sets with true finite-width 2D OBB swept-envelope checks
   * at every junction so non-intersecting narrow or curved movements that would brush physically
   * never enter the junction simultaneously and lock face-to-face.
   */
  private augmentPhysicalMovementConflicts(): void {
    const movsByNode = new Map<number, CompiledMovement[]>();
    for (let i = 0; i < this.movements.length; i++) {
      const cm = this.movements[i];
      if (!cm) continue;
      const list = movsByNode.get(cm.nodeIdx);
      if (list) list.push(cm);
      else movsByNode.set(cm.nodeIdx, [cm]);
    }

    const poseA: SampledPose = { x: 0, y: 0, ux: 1, uy: 0 };
    const poseB: SampledPose = { x: 0, y: 0, ux: 1, uy: 0 };
    const sampleMovement = (cm: CompiledMovement): SampledPose[] => {
      const len = cm.data.lengthM;
      const steps = Math.max(2, Math.min(8 + Math.ceil(cm.approachM / 1.8), Math.ceil(len / 1.8)));
      const out: SampledPose[] = [];
      for (let k = 0; k <= steps; k++) {
        const s = (len * k) / steps;
        const p: SampledPose = { x: 0, y: 0, ux: 1, uy: 0 };
        samplePolylinePose(cm.data.points, cm.data.segLengths, cm.data.segUnits, s, 0, p);
        out.push(p);
      }
      return out;
    };

    // A set-back approach also crosses the first car length of an exit lane, where a vehicle that
    // just left the box may still be, so its path conflicts with every movement into that lane.
    const sampleExit = (cm: CompiledMovement): SampledPose[] => {
      const e = this.edges[cm.toEdgeIdx];
      const out: SampledPose[] = [];
      if (!e) return out;
      const lane = Math.min(e.data.lanes - 1, cm.data.toLane);
      const rightOff = laneRightOffset(lane, e.data.lanes, e.data.laneWidthM, e.data.oneway);
      for (let k = 0; k <= 4; k++) {
        const p: SampledPose = { x: 0, y: 0, ux: 1, uy: 0 };
        const s = Math.min(e.stopLineS, e.entryOffsetS + k * 1.5);
        samplePolylinePose(e.data.points, e.data.segLengths, e.data.segUnits, s, rightOff, p);
        out.push(p);
      }
      return out;
    };

    // Representative swept envelope half-extents for turning/crossing movements (covers 6.8 m jeepney
    // and 4.4 m car turning arcs so opposing left turns never enter the box simultaneously and lock).
    // Clean opposing straight lanes on two-way streets are skipped below.
    const sweepHL = 2.6;
    const sweepHW = 1.15;

    for (const list of movsByNode.values()) {
      if (list.length < 2) continue;
      const samples = list.map((cm) => sampleMovement(cm));

      for (let i = 0; i < list.length; i++) {
        const mA = list[i];
        const sA = samples[i];
        if (!mA || !sA) continue;
        const setA = mA.conflictsWithIdx as Set<number>;

        for (let j = i + 1; j < list.length; j++) {
          const mB = list[j];
          const sB = samples[j];
          if (!mB || !sB) continue;
          if (setA.has(mB.index)) continue;
          // Same-approach lanes into the same exit edge may run side by side, but only where two
          // real vehicle widths fit all the way; tight turns that squeeze together must alternate.
          const isParallelPair = mA.fromEdgeIdx === mB.fromEdgeIdx && mA.toEdgeIdx === mB.toEdgeIdx;
          // Opposing straight movements on clean two-way streets stay non-conflicting unless a
          // real 6.8 m x 2.1 m vehicle envelope genuinely overlaps on a jogged/bent junction.
          const pA0 = sA[0];
          const pB0 = sB[0];
          const isOpposingStraight =
            mA.data.turnType === "straight" &&
            mB.data.turnType === "straight" &&
            pA0 !== undefined &&
            pB0 !== undefined &&
            pA0.ux * pB0.ux + pA0.uy * pB0.uy < -0.7;
          const hl = isParallelPair ? 3.4 : isOpposingStraight ? 2.1 : sweepHL;
          const hw = isParallelPair ? 1.05 : isOpposingStraight ? 0.95 : sweepHW;
          const penThresh = isParallelPair ? 0 : isOpposingStraight ? 0.12 : -0.18;

          const pathA = mB.approachM > 1 ? [...sA, ...sampleExit(mA)] : sA;
          const pathB = mA.approachM > 1 ? [...sB, ...sampleExit(mB)] : sB;
          let touches = false;
          for (let ai = 0; ai < pathA.length && !touches; ai++) {
            const pa = pathA[ai];
            if (!pa) continue;
            poseA.x = pa.x;
            poseA.y = pa.y;
            poseA.ux = pa.ux;
            poseA.uy = pa.uy;
            for (let bi = 0; bi < pathB.length; bi++) {
              const pb = pathB[bi];
              if (!pb) continue;
              poseB.x = pb.x;
              poseB.y = pb.y;
              poseB.ux = pb.ux;
              poseB.uy = pb.uy;
              if (
                obbPenetrationM(
                  poseA.x,
                  poseA.y,
                  poseA.ux,
                  poseA.uy,
                  hl,
                  hw,
                  poseB.x,
                  poseB.y,
                  poseB.ux,
                  poseB.uy,
                  hl,
                  hw,
                ) > penThresh
              ) {
                touches = true;
                break;
              }
            }
          }

          if (touches) {
            setA.add(mB.index);
            (mB.conflictsWithIdx as Set<number>).add(mA.index);
          }
        }
      }
    }
  }

  /**
   * Moves stop lines back (up to 12 m) to where a waiting car is clear of every vehicle passing
   * through the junction on another approach, including the long rigid jeepneys and buses that swing
   * wide in turns and the first meters of each exit lane. Without this a turning vehicle meets the
   * waiting one, and both freeze for good because neither can reverse.
   */
  private setBackStopLines(): void {
    const hasBusCorridor = this.baseArterialAllowed.includes(false);
    const jeepney = VEHICLE_PROFILES[VehicleTypeCode.Jeepney];
    const bus = VEHICLE_PROFILES[VehicleTypeCode.Bus];
    const sampleLane = (e: CompiledEdge, lane: number, s: number): SampledPose => {
      const d = e.data;
      const p: SampledPose = { x: 0, y: 0, ux: 1, uy: 0 };
      const rightOff = laneRightOffset(lane, d.lanes, d.laneWidthM, d.oneway);
      samplePolylinePose(d.points, d.segLengths, d.segUnits, Math.max(0, s), rightOff, p);
      return p;
    };

    interface Sweep {
      readonly fromEdgeIdx: number;
      readonly fromLane: number;
      readonly halfL: number;
      readonly halfW: number;
      readonly poses: SampledPose[];
    }
    const sweepsByNode = new Map<number, Sweep[]>();
    for (const cm of this.movements) {
      const from = this.edges[cm.fromEdgeIdx];
      const to = this.edges[cm.toEdgeIdx];
      if (!from || !to) continue;
      const usesBus =
        hasBusCorridor &&
        this.baseArterialAllowed[cm.fromEdgeIdx] === true &&
        this.baseArterialAllowed[cm.toEdgeIdx] === true;
      const profile = usesBus ? bus : jeepney;
      const halfL = profile.lengthM * 0.5;
      const toLane = Math.min(to.data.lanes - 1, cm.data.toLane);
      const poses: SampledPose[] = [];
      for (let c = halfL; c > 0; c -= 0.5) {
        poses.push(sampleLane(from, cm.data.fromLane, from.stopLineS - c));
      }
      for (let c = 0; c < cm.data.lengthM; c += 0.5) {
        const p: SampledPose = { x: 0, y: 0, ux: 1, uy: 0 };
        samplePolylinePose(cm.data.points, cm.data.segLengths, cm.data.segUnits, c, 0, p);
        poses.push(p);
      }
      const exitEndS = Math.min(to.stopLineS, to.entryOffsetS + 18);
      for (let c = to.entryOffsetS; c <= exitEndS; c += 0.5) poses.push(sampleLane(to, toLane, c));
      const sweep: Sweep = {
        fromEdgeIdx: cm.fromEdgeIdx,
        fromLane: cm.data.fromLane,
        halfL,
        halfW: profile.widthM * 0.5 + 0.1,
        poses,
      };
      const list = sweepsByNode.get(cm.nodeIdx);
      if (list) list.push(sweep);
      else sweepsByNode.set(cm.nodeIdx, [sweep]);
    }

    const car = VEHICLE_PROFILES[VehicleTypeCode.Car];
    const waitHalfL = car.lengthM * 0.5;
    for (const edge of this.edges) {
      const sweeps = sweepsByNode.get(edge.toNodeIdx) ?? [];
      const widest = hasBusCorridor && this.baseArterialAllowed[edge.index] ? bus : jeepney;
      const waitHalfW = widest.widthM * 0.5;
      const countHits = (stopS: number, giveUpAt: number, carOnly = false): number => {
        let hits = 0;
        for (let lane = 0; lane < edge.data.lanes; lane++) {
          const w = sampleLane(edge, lane, stopS - waitHalfL);
          for (const sweep of sweeps) {
            if (sweep.fromEdgeIdx === edge.index && sweep.fromLane === lane) continue;
            for (const p of sweep.poses) {
              const dx = p.x - w.x;
              const dy = p.y - w.y;
              const reach = waitHalfL + sweep.halfL + 2.5;
              if (dx * dx + dy * dy > reach * reach) continue;
              const pen = obbPenetrationM(
                w.x,
                w.y,
                w.ux,
                w.uy,
                waitHalfL,
                waitHalfW,
                p.x,
                p.y,
                p.ux,
                p.uy,
                carOnly ? waitHalfL : sweep.halfL,
                carOnly ? car.widthM * 0.5 : sweep.halfW,
              );
              if (pen > 0 && ++hits >= giveUpAt) return hits;
            }
          }
        }
        return hits;
      };

      const origStopS = edge.stopLineS;
      let bestHits = Infinity;
      for (let back = 0; back <= 12 && bestHits > 0; back += 0.5) {
        const stopS = origStopS - back;
        // Past 2.5 m keep room for a whole car, or its tail would block the upstream junction
        if (back > 0 && stopS < edge.entryOffsetS + (back > 2.5 ? 6 : 1.8)) break;
        const hits = countHits(stopS, bestHits);
        if (hits < bestHits) {
          bestHits = hits;
          edge.stopLineS = stopS;
        }
      }
      edge.keepClear =
        edge.stopLineS - edge.entryOffsetS < 12 && countHits(edge.stopLineS, 1, true) > 0;
    }
  }

  private compileChoiceSignals(): void {
    const movementById = new Map(this.movements.map((m) => [m.data.id, m]));
    for (let i = 0; i < this.nodes.length; i++) {
      const node = this.nodes[i];
      const phases = node?.control === "signal" ? node.signalConfig?.phases : undefined;
      if (!phases || phases.length < 2) continue;
      this.choiceSignals.push({
        nodeIndex: i,
        phases: phases.map((phase) => {
          const served = phase.allowedMovementIds.flatMap((id) => movementById.get(id) ?? []);
          return {
            laneKeys: new Set(served.map((m) => (m.fromEdgeIdx << 4) | m.data.fromLane)),
            exitEdgeIndices: [...new Set(served.map((m) => m.toEdgeIdx))],
          };
        }),
      });
    }
  }

  /** Prepends the lane stretch between a set-back stop line and the mapped turn path. */
  private extendMovementsToStopLines(): void {
    const pose: SampledPose = { x: 0, y: 0, ux: 1, uy: 0 };
    for (const cm of this.movements) {
      const edge = this.edges[cm.fromEdgeIdx];
      const first = cm.data.points[0];
      if (!edge || !first) continue;
      const d = edge.data;
      const rightOff = laneRightOffset(cm.data.fromLane, d.lanes, d.laneWidthM, d.oneway);
      samplePolylinePose(d.points, d.segLengths, d.segUnits, edge.stopLineS, rightOff, pose);
      const gapX = first[0] - pose.x;
      const gapY = first[1] - pose.y;
      const gapM = Math.sqrt(gapX * gapX + gapY * gapY);
      if (gapM < 0.1) continue;

      const prefix: [number, number][] = [[pose.x, pose.y]];
      const steps = Math.ceil(gapM / 2);
      for (let k = 1; k < steps; k++) {
        const s = edge.stopLineS + (gapM * k) / steps;
        samplePolylinePose(d.points, d.segLengths, d.segUnits, s, rightOff, pose);
        prefix.push([pose.x, pose.y]);
      }
      const segLengths: number[] = [];
      const segUnits: [number, number][] = [];
      let approachM = 0;
      for (let k = 0; k < prefix.length; k++) {
        const a = prefix[k];
        const b = prefix[k + 1] ?? first;
        if (!a) continue;
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const len = Math.sqrt(dx * dx + dy * dy);
        segLengths.push(len);
        segUnits.push(len > 1e-6 ? [dx / len, dy / len] : [pose.ux, pose.uy]);
        approachM += len;
      }
      cm.approachM = approachM;
      cm.data = {
        ...cm.data,
        points: [...prefix, ...cm.data.points],
        segLengths: [...segLengths, ...cm.data.segLengths],
        segUnits: [...segUnits, ...cm.data.segUnits],
        lengthM: cm.data.lengthM + approachM,
      };
    }
  }

  private normalizeMix(raw: FleetMixWeights): FleetMixWeights {
    const car = Math.max(0, raw.car);
    const motorcycle = Math.max(0, raw.motorcycle);
    const jeepney = Math.max(0, raw.jeepney);
    const tricycle = Math.max(0, raw.tricycle);
    const etrike = Math.max(0, raw.etrike);
    const bus = Math.max(0, raw.bus);
    const sum = car + motorcycle + jeepney + tricycle + etrike + bus;
    if (sum <= 0) {
      return { car: 1, motorcycle: 0, jeepney: 0, tricycle: 0, etrike: 0, bus: 0 };
    }
    return {
      car: car / sum,
      motorcycle: motorcycle / sum,
      jeepney: jeepney / sum,
      tricycle: tricycle / sum,
      etrike: etrike / sum,
      bus: bus / sum,
    };
  }

  private findNearestConnectedNode(tx: number, ty: number, requireBusCorridor = false): number {
    let bestIdx = -1;
    let bestDistSq = Infinity;
    for (let i = 0; i < this.nodes.length; i++) {
      const n = this.nodes[i];
      const outs = this.outgoingByNode[i];
      if (!n || !outs || outs.length === 0) continue;
      if (requireBusCorridor) {
        let hasBusOut = false;
        for (let k = 0; k < outs.length; k++) {
          const eIdx = outs[k];
          if (eIdx !== undefined && this.arterialEdges[eIdx] && !this.arterialEdges[eIdx].closed) {
            hasBusOut = true;
            break;
          }
        }
        if (!hasBusOut) continue;
      }
      const dx = n.x - tx;
      const dy = n.y - ty;
      const dSq = dx * dx + dy * dy;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  private rebuildOdPools(): void {
    const profile = TIME_OF_DAY_PROFILES[this.timeOfDay];
    const oWeights = new Float64Array(this.nodes.length);
    const dWeights = new Float64Array(this.nodes.length);

    for (let i = 0; i < this.nodes.length; i++) {
      const outs = this.outgoingByNode[i];
      if (!outs || outs.length === 0) continue;
      let baseW = 0.35;
      for (let j = 0; j < outs.length; j++) {
        const e = this.edges[outs[j] ?? -1];
        if (e && (e.data.highway === "primary" || e.data.highway === "secondary")) {
          baseW += 0.45;
        }
      }
      oWeights[i] = baseW;
      dWeights[i] = baseW;
    }

    for (let i = 0; i < this.network.pois.length; i++) {
      const poi = this.network.pois[i];
      if (!poi) continue;
      const nIdx = this.nodeIndexById.get(poi.nearestNodeId);
      if (nIdx === undefined || (this.outgoingByNode[nIdx]?.length ?? 0) === 0) continue;
      const oBoost = profile.originCategoryBoost[poi.category] ?? 1.0;
      const dBoost = profile.destCategoryBoost[poi.category] ?? 1.0;
      oWeights[nIdx] = (oWeights[nIdx] ?? 0) + poi.weight * 1.5 * oBoost;
      dWeights[nIdx] = (dWeights[nIdx] ?? 0) + poi.weight * 1.5 * dBoost;
    }

    this.odNodeIndices = [];
    this.originWeights = [];
    this.destWeights = [];
    let oSum = 0;
    let dSum = 0;
    for (let i = 0; i < this.nodes.length; i++) {
      const ow = oWeights[i] ?? 0;
      const dw = dWeights[i] ?? 0;
      if (ow > 0 || dw > 0) {
        this.odNodeIndices.push(i);
        this.originWeights.push(ow);
        this.destWeights.push(dw);
        oSum += ow;
        dSum += dw;
      }
    }
    this.originTotalWeight = oSum;
    this.destTotalWeight = dSum;
  }

  private rebuildCurbObstacles(): void {
    this.curbObstacles = [];
    this.rebuildStationStandbyQueues();
    this.rebuildParkedCars();
  }

  /** Updates ONLY the 18 station standby queues (e.g. daytime 3/bay vs late-night 1/bay) without touching parked cars. */
  private rebuildStationStandbyQueues(): void {
    const keptParked = this.curbObstacles.filter(
      (o) => o.kind !== "station_standby_trike" && o.kind !== "station_standby_etrike",
    );
    this.curbObstacles = keptParked;
    this.curbObstaclesVersion += 1;
    if (!this.enableLocalBehaviors) {
      this.rebuildPhysicalGrid();
      return;
    }

    const standbyPerBay = this.timeOfDay === "late_night" ? 1 : 3;
    for (let i = 0; i < this.stations.length; i++) {
      const st = this.stations[i];
      if (!st || st.kind !== "tricycle_etrike_station" || st.standbyCapacity <= 0) continue;
      const edgeIdx = this.edgeIndexById.get(st.edgeId);
      if (edgeIdx === undefined) continue;
      const edge = this.edges[edgeIdx];
      if (!edge) continue;

      const count = Math.min(st.standbyCapacity, standbyPerBay);
      for (let k = 0; k < count; k++) {
        const sPos = Math.min(
          edge.stopLineS - 5.0,
          Math.max(edge.entryOffsetS + 5.0, st.sOnEdge - k * 3.8),
        );
        if (sPos <= edge.entryOffsetS + 3.0 || sPos >= edge.stopLineS - 3.0) continue;
        const isETrike = (i + k) % 3 === 0;
        const len = isETrike ? 2.7 : 2.6;
        const wid = isETrike ? 1.35 : 1.45;
        this.tryAddCurbObstacleChecked(
          isETrike ? "station_standby_etrike" : "station_standby_trike",
          edgeIdx,
          sPos,
          len,
          wid,
          STATION_STANDBY_LAT_M,
          st.id,
          -1,
        );
      }
    }
    this.rebuildPhysicalGrid();
  }

  /**
   * Rebuilds ONLY indefinite & momentary parked cars without disturbing station standby queues.
   * Reseeds the parking stream, restarts obstacle IDs, and ignores sandbox closures, so switching
   * parking off and on at tick 0 restores exactly the layout a fresh run starts with.
   */
  private rebuildParkedCars(): void {
    this.curbObstacles = this.curbObstacles.filter(
      (o) => o.kind !== "parked_indefinite" && o.kind !== "parked_momentary",
    );
    this.curbObstaclesVersion += 1;
    this.parkingRng = new SeededRng(this.seed ^ PARKING_SEED_SALT);
    this.nextObstacleId = this.curbObstacles.reduce((max, o) => Math.max(max, o.id), 0) + 1;
    if (
      !this.enableLocalBehaviors ||
      !this.enableCurbParking ||
      this.parkableEdgeIndices.length === 0
    ) {
      this.rebuildPhysicalGrid();
      return;
    }

    const targetIndefinite = Math.min(34, Math.floor(this.parkableEdgeIndices.length * 0.14));
    const usedEdges = new Set<number>(this.trikeStationEdgeIndices);
    let attempts = 0;
    let placed = 0;

    while (placed < targetIndefinite && attempts < targetIndefinite * 5) {
      attempts += 1;
      const eIdx =
        this.parkableEdgeIndices[this.parkingRng.nextInt(this.parkableEdgeIndices.length)];
      if (eIdx === undefined || usedEdges.has(eIdx)) continue;
      const edge = this.edges[eIdx];
      if (!edge) continue;
      const span = edge.stopLineS - edge.entryOffsetS;
      if (span < 42) continue;

      const sPos = edge.entryOffsetS + 16 + this.parkingRng.nextFloat() * Math.max(4, span - 32);
      if (!this.isSpotClearOfVehicles(eIdx, 0, sPos, 6.0)) continue;
      if (
        !this.tryAddCurbObstacleChecked(
          "parked_indefinite",
          eIdx,
          sPos,
          4.4,
          1.8,
          CURB_PARKED_LAT_M,
          null,
          -1,
        )
      ) {
        continue;
      }
      usedEdges.add(eIdx);
      placed += 1;
    }

    const targetMomentary = Math.min(12, Math.floor(this.parkableEdgeIndices.length * 0.06));
    for (let m = 0; m < targetMomentary; m++) {
      this.trySpawnMomentaryParkedCar(true);
    }
    this.rebuildPhysicalGrid();
  }

  private tryAddCurbObstacleChecked(
    kind: CurbObstacleSnapshot["kind"],
    edgeIdx: number,
    s: number,
    lengthM: number,
    widthM: number,
    lateralOffsetM: number,
    stationId: string | null,
    remainingTicks: number,
  ): boolean {
    const edge = this.edges[edgeIdx];
    if (!edge) return false;
    const rightOff =
      laneRightOffset(0, edge.data.lanes, edge.data.laneWidthM, edge.data.oneway) + lateralOffsetM;
    const centerS = Math.max(0, s - lengthM * 0.5);
    samplePolylinePose(
      edge.data.points,
      edge.data.segLengths,
      edge.data.segUnits,
      centerS,
      rightOff,
      this.scratchPose,
    );
    if (!this.canPassCurbObstacle(edge, s, lengthM, widthM, lateralOffsetM)) return false;
    const { x, y } = this.scratchPose;
    if (this.tick > 0 && this.people?.anyoneWithin(x, y, lengthM * 0.5 + 0.9)) return false;
    // Ensure a newly spawned parked car never physically overlaps an active vehicle on ANY edge
    const halfL = lengthM * 0.5 + 0.15;
    const halfW = widthM * 0.5 + 0.15;
    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i];
      if (!v) continue;
      if (
        obbPenetrationM(
          this.scratchPose.x,
          this.scratchPose.y,
          this.scratchPose.ux,
          this.scratchPose.uy,
          halfL,
          halfW,
          v.x,
          v.y,
          v.ux,
          v.uy,
          v.profile.lengthM * 0.5,
          v.profile.widthM * 0.5,
        ) > 0
      ) {
        return false;
      }
    }
    this.addCurbObstacle(
      kind,
      edgeIdx,
      s,
      lengthM,
      widthM,
      lateralOffsetM,
      stationId,
      remainingTicks,
    );
    return true;
  }

  /**
   * Whether traffic can always get past an obstacle here, so it never blocks the lane for good:
   * - on multi-lane roads, wide vehicles must change lanes, which needs room before the turn pocket;
   * - on single-lane roads, a jeepney squeezing past must fit, also on bends.
   */
  private canPassCurbObstacle(
    edge: CompiledEdge,
    s: number,
    lengthM: number,
    widthM: number,
    lateralOffsetM: number,
  ): boolean {
    const jeepney = VEHICLE_PROFILES[VehicleTypeCode.Jeepney];
    const halfL = jeepney.lengthM * 0.5;
    const halfW = jeepney.widthM * 0.5;
    const innerLat = lateralOffsetM - widthM * 0.5;
    const needsRoom = innerLat < halfW + 0.06;
    if (needsRoom && edge.data.lanes > 1 && edge.stopLineS - s < MANDATORY_LC_DIST_M + 12) {
      return false;
    }
    const d = edge.data;
    const laneOff = laneRightOffset(0, d.lanes, d.laneWidthM, d.oneway);
    const passLat = needsRoom ? Math.min(-0.35, innerLat - halfW - 0.14) : 0;
    const obs: SampledPose = { x: 0, y: 0, ux: 1, uy: 0 };
    const pass: SampledPose = { x: 0, y: 0, ux: 1, uy: 0 };
    const centerS = Math.max(0, s - lengthM * 0.5);
    samplePolylinePose(d.points, d.segLengths, d.segUnits, centerS, laneOff + lateralOffsetM, obs);
    const reach = halfL + lengthM * 0.5 + 1;
    for (let c = Math.max(0, centerS - reach); c <= centerS + reach; c += 0.5) {
      samplePolylinePose(d.points, d.segLengths, d.segUnits, c, laneOff + passLat, pass);
      if (
        obbPenetrationM(
          obs.x,
          obs.y,
          obs.ux,
          obs.uy,
          lengthM * 0.5,
          widthM * 0.5,
          pass.x,
          pass.y,
          pass.ux,
          pass.uy,
          halfL,
          halfW + 0.02,
        ) > 0
      ) {
        return false;
      }
    }
    return true;
  }

  private addCurbObstacle(
    kind: CurbObstacleSnapshot["kind"],
    edgeIdx: number,
    s: number,
    lengthM: number,
    widthM: number,
    lateralOffsetM: number,
    stationId: string | null,
    remainingTicks: number,
  ): void {
    const edge = this.edges[edgeIdx];
    if (!edge) return;
    const rightOff =
      laneRightOffset(0, edge.data.lanes, edge.data.laneWidthM, edge.data.oneway) + lateralOffsetM;
    const centerS = Math.max(0, s - lengthM * 0.5);
    samplePolylinePose(
      edge.data.points,
      edge.data.segLengths,
      edge.data.segUnits,
      centerS,
      rightOff,
      this.scratchPose,
    );

    this.curbObstacles.push({
      id: this.nextObstacleId++,
      kind,
      edgeIdx,
      lane: 0,
      s,
      lengthM,
      widthM,
      lateralOffsetM,
      stationId,
      remainingTicks,
      x: this.scratchPose.x,
      y: this.scratchPose.y,
      ux: this.scratchPose.ux,
      uy: this.scratchPose.uy,
    });
    this.curbObstaclesVersion += 1;
  }

  private trySpawnMomentaryParkedCar(ignoreClosures = false): boolean {
    if (!this.enableCurbParking || this.parkableEdgeIndices.length === 0) return false;
    for (let attempt = 0; attempt < 6; attempt++) {
      const eIdx =
        this.parkableEdgeIndices[this.parkingRng.nextInt(this.parkableEdgeIndices.length)];
      if (eIdx === undefined) continue;
      const edge = this.edges[eIdx];
      if (!edge || (edge.closed && !ignoreClosures)) continue;
      const span = edge.stopLineS - edge.entryOffsetS;
      if (span < 42) continue;

      const sPos = edge.entryOffsetS + 16 + this.parkingRng.nextFloat() * Math.max(4, span - 32);
      if (!this.isSpotClearOfVehicles(eIdx, 0, sPos, 10.0)) continue;
      let conflict = false;
      for (let i = 0; i < this.curbObstacles.length; i++) {
        const obs = this.curbObstacles[i];
        if (obs && obs.edgeIdx === eIdx && Math.abs(obs.s - sPos) < 12) {
          conflict = true;
          break;
        }
      }
      if (conflict) continue;

      const dwellTicks = 180 + this.parkingRng.nextInt(280); // 18-46 s momentary stop
      if (
        this.tryAddCurbObstacleChecked(
          "parked_momentary",
          eIdx,
          sPos,
          4.4,
          1.8,
          CURB_PARKED_LAT_M,
          null,
          dwellTicks,
        )
      ) {
        return true;
      }
    }
    return false;
  }

  private stepCurbObstacles(): void {
    if (!this.enableCurbParking) return;
    let momentaryCount = 0;
    let changed = false;
    const kept: CurbObstacleInternal[] = [];
    for (let i = 0; i < this.curbObstacles.length; i++) {
      const obs = this.curbObstacles[i];
      if (!obs) continue;
      if (obs.remainingTicks < 0) {
        kept.push(obs);
        continue;
      }
      obs.remainingTicks -= 1;
      if (obs.remainingTicks > 0) {
        kept.push(obs);
        if (obs.kind === "parked_momentary") momentaryCount += 1;
      } else {
        changed = true;
      }
    }
    this.curbObstacles = kept;
    if (changed) {
      this.curbObstaclesVersion += 1;
    }

    // Periodically rotate momentary drop-off cars (every 30 ticks = 3 s)
    if (this.tick % 30 === 0 && momentaryCount < 12) {
      if (this.trySpawnMomentaryParkedCar()) {
        changed = true;
      }
    }
    if (changed) {
      this.rebuildPhysicalGrid();
    }
  }

  private insertSpatialEntry(entry: SpatialEntry): void {
    const reach = entry.halfL + entry.halfW + 0.25;
    const minX = Math.floor((entry.x - reach) / SPATIAL_CELL_M);
    const maxX = Math.floor((entry.x + reach) / SPATIAL_CELL_M);
    const minY = Math.floor((entry.y - reach) / SPATIAL_CELL_M);
    const maxY = Math.floor((entry.y + reach) / SPATIAL_CELL_M);
    entry.cellMinX = minX;
    entry.cellMaxX = maxX;
    entry.cellMinY = minY;
    entry.cellMaxY = maxY;
    for (let cx = minX; cx <= maxX; cx++) {
      for (let cy = minY; cy <= maxY; cy++) {
        const key = spatialCellKey(cx, cy);
        const bucket = this.spatialCells.get(key);
        if (bucket) bucket.push(entry);
        else this.spatialCells.set(key, [entry]);
      }
    }
  }

  private removeSpatialEntryFromCells(entry: SpatialEntry): void {
    for (let cx = entry.cellMinX; cx <= entry.cellMaxX; cx++) {
      for (let cy = entry.cellMinY; cy <= entry.cellMaxY; cy++) {
        const bucket = this.spatialCells.get(spatialCellKey(cx, cy));
        if (!bucket) continue;
        const idx = bucket.indexOf(entry);
        if (idx >= 0) {
          const last = bucket.pop();
          if (last !== undefined && idx < bucket.length) {
            bucket[idx] = last;
          }
        }
      }
    }
  }

  private rebuildPhysicalGrid(): void {
    this.spatialCells.clear();
    this.spatialByVehicleId.clear();

    for (let i = 0; i < this.curbObstacles.length; i++) {
      const obs = this.curbObstacles[i];
      if (!obs) continue;
      this.insertSpatialEntry({
        vehicleId: 0,
        obstacleId: obs.id,
        x: obs.x,
        y: obs.y,
        ux: obs.ux,
        uy: obs.uy,
        speed: 0,
        halfL: obs.lengthM * 0.5,
        halfW: obs.widthM * 0.5,
        cellMinX: 0,
        cellMaxX: -1,
        cellMinY: 0,
        cellMaxY: -1,
      });
    }

    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i];
      if (!v) continue;
      const entry: SpatialEntry = {
        vehicleId: v.id,
        obstacleId: 0,
        x: v.x,
        y: v.y,
        ux: v.ux,
        uy: v.uy,
        speed: v.speed,
        halfL: v.profile.lengthM * 0.5,
        halfW: v.profile.widthM * 0.5,
        cellMinX: 0,
        cellMaxX: -1,
        cellMinY: 0,
        cellMaxY: -1,
      };
      this.spatialByVehicleId.set(v.id, entry);
      this.insertSpatialEntry(entry);
    }
    this.updatePersonEntries();
  }

  private upsertVehicleInGrid(v: VehicleInternal): void {
    const existing = this.spatialByVehicleId.get(v.id);
    if (existing) {
      const reach = existing.halfL + existing.halfW + 0.25;
      const minX = Math.floor((v.x - reach) / SPATIAL_CELL_M);
      const maxX = Math.floor((v.x + reach) / SPATIAL_CELL_M);
      const minY = Math.floor((v.y - reach) / SPATIAL_CELL_M);
      const maxY = Math.floor((v.y + reach) / SPATIAL_CELL_M);
      existing.x = v.x;
      existing.y = v.y;
      existing.ux = v.ux;
      existing.uy = v.uy;
      existing.speed = v.speed;
      if (
        minX === existing.cellMinX &&
        maxX === existing.cellMaxX &&
        minY === existing.cellMinY &&
        maxY === existing.cellMaxY
      ) {
        return;
      }
      this.removeSpatialEntryFromCells(existing);
      this.insertSpatialEntry(existing);
      return;
    }
    const entry: SpatialEntry = {
      vehicleId: v.id,
      obstacleId: 0,
      x: v.x,
      y: v.y,
      ux: v.ux,
      uy: v.uy,
      speed: v.speed,
      halfL: v.profile.lengthM * 0.5,
      halfW: v.profile.widthM * 0.5,
      cellMinX: 0,
      cellMaxX: -1,
      cellMinY: 0,
      cellMaxY: -1,
    };
    this.spatialByVehicleId.set(v.id, entry);
    this.insertSpatialEntry(entry);
  }

  private removeVehicleFromGrid(vehicleId: number): void {
    const existing = this.spatialByVehicleId.get(vehicleId);
    if (!existing) return;
    this.removeSpatialEntryFromCells(existing);
    this.spatialByVehicleId.delete(vehicleId);
  }

  /**
   * Independent 2D physical footprint clearance check against all other active vehicles and curb obstacles.
   * Uses pure arithmetic 4-axis SAT (`obbPenetrationM`) on the spatial grid.
   */
  private isPhysicalPoseClear(
    selfVehicleId: number,
    x: number,
    y: number,
    ux: number,
    uy: number,
    halfL: number,
    halfW: number,
    marginM = 0.005,
    maxOtherSpeedMps = Infinity,
  ): boolean {
    const padHL = halfL + marginM;
    const padHW = halfW + marginM;
    const reach = padHL + padHW + 0.5;
    const minX = Math.floor((x - reach) / SPATIAL_CELL_M);
    const maxX = Math.floor((x + reach) / SPATIAL_CELL_M);
    const minY = Math.floor((y - reach) / SPATIAL_CELL_M);
    const maxY = Math.floor((y + reach) / SPATIAL_CELL_M);

    for (let cx = minX; cx <= maxX; cx++) {
      for (let cy = minY; cy <= maxY; cy++) {
        const bucket = this.spatialCells.get(spatialCellKey(cx, cy));
        if (!bucket) continue;
        for (let bi = 0; bi < bucket.length; bi++) {
          const other = bucket[bi];
          if (!other || other.vehicleId === selfVehicleId) continue;
          if (other.speed > maxOtherSpeedMps) continue;
          if (
            obbPenetrationM(
              x,
              y,
              ux,
              uy,
              padHL,
              padHW,
              other.x,
              other.y,
              other.ux,
              other.uy,
              other.halfL,
              other.halfW,
            ) > 0
          ) {
            return false;
          }
        }
      }
    }
    return true;
  }

  setMaxVehicles(maxVehicles: number): void {
    this.maxVehicles = Math.max(1, Math.floor(maxVehicles));
  }

  setSpawnRatePerMin(ratePerMin: number): void {
    this.spawnRatePerMin = Math.max(0, ratePerMin);
  }

  setSignalControl(mode: SignalControlMode): void {
    this.signalControl = mode;
    this.signals.setAdaptive(mode !== "fixed");
  }

  getSignalControl(): SignalControlMode {
    return this.signalControl;
  }

  /** What a controller may see at every active signal with at least two phases, in node order. */
  getSignalObservations(): SignalObservation[] {
    const queued = new Map<number, number>();
    const detected = new Map<number, number>();
    const usedM = new Map<number, number>();
    for (const v of this.vehicles) {
      const edge = v.location === "edge" ? this.edges[v.edgeIdx] : undefined;
      if (!edge) continue;
      // 2 m is the usual standstill gap
      usedM.set(v.edgeIdx, (usedM.get(v.edgeIdx) ?? 0) + v.profile.lengthM + 2);
      if (edge.stopLineS - v.s > SIGNAL_SENSOR_RANGE_M) continue;
      const key = (v.edgeIdx << 4) | v.lane;
      detected.set(key, (detected.get(key) ?? 0) + 1);
      if (v.speed < QUEUED_SPEED_MPS) queued.set(key, (queued.get(key) ?? 0) + 1);
    }

    const out: SignalObservation[] = [];
    for (const { nodeIndex, phases } of this.choiceSignals) {
      const state = this.signals.getSignalState(nodeIndex);
      const redTicks = this.signals.getRedTicks(nodeIndex);
      if (!state || !redTicks) continue;
      out.push({
        nodeIndex,
        nodeId: state.nodeId,
        phaseIndex: state.phaseIndex,
        greenSec: state.light === "green" ? state.elapsedTicks / 10 : 0,
        canSwitch: this.signals.canSwitch(nodeIndex),
        phases: phases.map((phase, p) => {
          let q = 0;
          let d = 0;
          for (const key of phase.laneKeys) {
            q += queued.get(key) ?? 0;
            d += detected.get(key) ?? 0;
          }
          let occupancy = 0;
          for (const eIdx of phase.exitEdgeIndices) {
            const exit = this.edges[eIdx];
            if (!exit) continue;
            const roomM = Math.max(1, (exit.stopLineS - exit.entryOffsetS) * exit.data.lanes);
            occupancy += Math.min(1, (usedM.get(eIdx) ?? 0) / roomM);
          }
          return {
            queued: q,
            detected: d,
            redSec: (redTicks[p] ?? 0) / 10,
            exitOccupancy: occupancy / Math.max(1, phase.exitEdgeIndices.length),
          };
        }),
      });
    }
    return out;
  }

  /**
   * Delay now building up at each junction, as a count of fully stopped vehicles: a vehicle at half
   * the speed limit counts as half. This is the training reward, never a controller input.
   */
  getDelayByNode(): Map<number, number> {
    const out = new Map<number, number>();
    for (const v of this.vehicles) {
      const edge = this.edges[v.edgeIdx];
      if (!edge) continue;
      const delay = 1 - Math.min(1, v.speed / Math.max(1, edge.data.maxSpeedMps));
      out.set(edge.toNodeIdx, (out.get(edge.toNodeIdx) ?? 0) + delay);
    }
    return out;
  }

  /**
   * The delay of `getDelayByNode`, split by what holds up the first vehicle of each queue. Everyone
   * behind it waits for the same reason.
   */
  getDelayCauses(): Map<number, Record<DelayCause, number>> {
    const lanes = new Map<number, VehicleInternal[]>();
    const usedM = new Map<number, number>();
    const out = new Map<number, Record<DelayCause, number>>();
    const add = (v: VehicleInternal, edge: CompiledEdge, cause: DelayCause): void => {
      const delay = 1 - Math.min(1, v.speed / Math.max(1, edge.data.maxSpeedMps));
      let row = out.get(edge.toNodeIdx);
      if (!row) {
        row = {
          red_light: 0,
          people: 0,
          pickup: 0,
          road_ahead_full: 0,
          giving_way: 0,
          slow_moving: 0,
        };
        out.set(edge.toNodeIdx, row);
      }
      row[cause] += delay;
    };
    const inJunction: VehicleInternal[] = [];
    for (const v of this.vehicles) {
      if (v.location !== "edge") {
        inJunction.push(v);
        continue;
      }
      usedM.set(v.edgeIdx, (usedM.get(v.edgeIdx) ?? 0) + v.profile.lengthM + 2);
      const key = v.edgeIdx * 16 + v.lane;
      const list = lanes.get(key);
      if (list) list.push(v);
      else lanes.set(key, [v]);
    }
    const causeOf = (v: VehicleInternal): DelayCause => {
      const f = v.stateFlags;
      if (f & (VehicleStateFlags.LoadingPassengers | VehicleStateFlags.StandbyAtStation)) {
        return "pickup";
      }
      if (f & VehicleStateFlags.WaitingAtSignal) return "red_light";
      if (f & VehicleStateFlags.YieldingToPeople) return "people";
      if (v.speed > 2) return "slow_moving";
      const next = this.edges[v.routeEdgeIndices[v.routePos + 1] ?? -1];
      if (next) {
        const roomM = Math.max(1, (next.stopLineS - next.entryOffsetS) * next.data.lanes);
        if ((usedM.get(next.index) ?? 0) / roomM > 0.7) return "road_ahead_full";
      }
      return "giving_way";
    };
    for (const list of lanes.values()) {
      list.sort((a, b) => b.s - a.s);
      let cause: DelayCause = "slow_moving";
      let ahead: VehicleInternal | null = null;
      for (const v of list) {
        const edge = this.edges[v.edgeIdx];
        if (!edge) continue;
        // A new queue starts behind a gap, or at a vehicle that has its own reason to stop
        const inQueue = ahead !== null && ahead.s - ahead.profile.lengthM - v.s < 12;
        const own = causeOf(v);
        if (!inQueue || own === "pickup" || own === "people") cause = own;
        add(v, edge, cause);
        ahead = v;
      }
    }
    for (const v of inJunction) {
      const edge = this.edges[v.edgeIdx];
      if (edge) add(v, edge, causeOf(v));
    }
    return out;
  }

  /**
   * Asks a signal to serve `phaseIndex` next. Yellow and all-red always run first.
   * Returns false when nothing changes: already serving it, below minimum green, or switched off.
   */
  requestSignalPhase(nodeIndex: number, phaseIndex: number): boolean {
    return this.signals.requestPhaseSwitch(nodeIndex, phaseIndex);
  }

  setTimeOfDay(profileId: TimeOfDayId): void {
    this.timeOfDay = profileId;
    const prof = TIME_OF_DAY_PROFILES[profileId];
    this.fleetMix = this.normalizeMix(prof.fleetMix);
    this.rebuildOdPools();
    this.rebuildStationStandbyQueues();
    this.people?.setTimeOfDay(profileId);
  }

  setCurbParkingEnabled(enabled: boolean): void {
    if (this.enableCurbParking === enabled) return;
    this.enableCurbParking = enabled;
    if (!enabled) {
      this.curbObstacles = this.curbObstacles.filter(
        (o) => o.kind !== "parked_indefinite" && o.kind !== "parked_momentary",
      );
      this.curbObstaclesVersion += 1;
      this.rebuildPhysicalGrid();
    } else {
      this.rebuildParkedCars();
    }
  }

  /**
   * Idempotently reconciles the canonical list of M3 sandbox edits against the base network.
   * Safe to call live mid-run or at tick 0. No edit touches the main RNG stream, so undoing any
   * edit at tick 0 restores the exact state hash.
   */
  applyEdits(edits: readonly ScenarioEdit[]): void {
    // 1. Restore base network overrides cleanly
    for (let i = 0; i < this.edges.length; i++) {
      const edge = this.edges[i];
      const art = this.arterialEdges[i];
      if (edge) edge.closed = false;
      if (art) art.closed = !(this.baseArterialAllowed[i] ?? false);
    }
    this.activeClosedEdgeIndices.clear();
    this.activeOnewayEdgeIndices.clear();
    this.disabledSignalNodeIds.clear();
    this.signals.resetAllOverrides();
    this.jeepneyStopPolicy = "anywhere";
    let desiredCurbParking = this.baseCurbParking;
    let desiredSignalControl = this.baseSignalControl;

    const explicitClosed = new Set<number>();

    // 2. Replay canonical edit list in order
    for (let i = 0; i < edits.length; i++) {
      const edit = edits[i];
      if (!edit) continue;

      switch (edit.type) {
        case "close_edge": {
          const eIdx = this.edgeIndexById.get(edit.edgeId);
          if (eIdx !== undefined) {
            const edge = this.edges[eIdx];
            const art = this.arterialEdges[eIdx];
            if (edge) edge.closed = true;
            if (art) art.closed = true;
            explicitClosed.add(eIdx);
            this.activeClosedEdgeIndices.add(eIdx);
          }
          break;
        }
        case "set_oneway": {
          const eIdx = this.edgeIndexById.get(edit.edgeId);
          if (eIdx !== undefined) {
            const revIdx = this.reverseEdgeByIdx.get(eIdx);
            if (edit.oneway) {
              if (revIdx !== undefined) {
                const revEdge = this.edges[revIdx];
                const revArt = this.arterialEdges[revIdx];
                if (revEdge) revEdge.closed = true;
                if (revArt) revArt.closed = true;
                this.activeClosedEdgeIndices.add(revIdx);
                this.activeOnewayEdgeIndices.add(eIdx);
              }
            } else {
              this.activeOnewayEdgeIndices.delete(eIdx);
              if (revIdx !== undefined && !explicitClosed.has(revIdx)) {
                const revEdge = this.edges[revIdx];
                const revArt = this.arterialEdges[revIdx];
                if (revEdge) revEdge.closed = false;
                if (revArt) revArt.closed = !(this.baseArterialAllowed[revIdx] ?? false);
                this.activeClosedEdgeIndices.delete(revIdx);
              }
            }
          }
          break;
        }
        case "set_signal_timing": {
          this.signals.setPhaseGreenSec(edit.nodeId, edit.phaseIndex, edit.greenSec);
          break;
        }
        case "toggle_signal": {
          this.signals.setSignalEnabled(edit.nodeId, edit.enabled);
          if (!edit.enabled) this.disabledSignalNodeIds.add(edit.nodeId);
          else this.disabledSignalNodeIds.delete(edit.nodeId);
          break;
        }
        case "set_smart_light":
          this.signals.setSmart(edit.nodeId);
          break;
        case "set_signal_control": {
          desiredSignalControl = edit.control;
          break;
        }
        case "set_jeepney_stops": {
          this.jeepneyStopPolicy = edit.policy;
          break;
        }
        case "set_curb_parking": {
          desiredCurbParking = edit.enabled;
          break;
        }
        // Built into the network before the run, see `applyBuildEdits`
        case "add_signal":
        case "set_crosswalk":
        case "set_lanes":
          break;
      }
    }

    // 3. Reconcile curb parking toggle (no-op if unchanged; uses its own RNG stream)
    this.setCurbParkingEnabled(desiredCurbParking);
    this.setSignalControl(desiredSignalControl);
    this.people?.setOnlyBays(this.jeepneyStopPolicy === "marked_stops_only");

    // 4. Cancel active mid-block jeepney stop plans when switched to marked-stops-only
    if (this.jeepneyStopPolicy === "marked_stops_only") {
      for (let i = 0; i < this.vehicles.length; i++) {
        const v = this.vehicles[i];
        if (
          v &&
          v.type === VehicleTypeCode.Jeepney &&
          v.plannedStopS > 0 &&
          !this.trikeStationEdgeIndices.has(v.edgeIdx)
        ) {
          v.plannedStopS = -1;
          v.stopDwellTicks = 0;
        }
      }
    }

    // 5. Deterministically reroute active vehicles whose remaining route hits any closed edge
    if (this.activeClosedEdgeIndices.size > 0 && this.vehicles.length > 0) {
      this.rerouteVehiclesAroundClosedEdges();
    }
  }

  private rerouteVehiclesAroundClosedEdges(): void {
    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i];
      if (!v) continue;

      // Vehicles inside an intersection are already committed to routePos + 1; reroute only from routePos + 2 onward.
      const checkStart = v.location === "movement" ? v.routePos + 2 : v.routePos + 1;
      let hitsClosed = false;
      for (let r = checkStart; r < v.routeEdgeIndices.length; r++) {
        const eIdx = v.routeEdgeIndices[r];
        if (eIdx !== undefined && this.edges[eIdx]?.closed) {
          hitsClosed = true;
          break;
        }
      }
      if (!hitsClosed) continue;

      const anchorRoutePos = v.location === "movement" ? v.routePos + 1 : v.routePos;
      const anchorEdgeIdx = v.routeEdgeIndices[anchorRoutePos];
      if (anchorEdgeIdx === undefined) continue;
      const anchorEdge = this.edges[anchorEdgeIdx];
      if (!anchorEdge) continue;

      const routeEdges = v.type === VehicleTypeCode.Bus ? this.arterialEdges : this.edges;
      const reroutePenalties = new Map(v.knownPenalties);
      const outEdges = this.outgoingByNode[anchorEdge.toNodeIdx] ?? [];
      const openLegalOuts: number[] = [];

      for (let k = 0; k < outEdges.length; k++) {
        const outIdx = outEdges[k];
        if (outIdx === undefined) continue;
        const hasLegal = this.movementsByEdgePair.has(`${anchorEdge.index}:${outIdx}`);
        if (!hasLegal) {
          reroutePenalties.set(outIdx, 1e9);
        } else if (!routeEdges[outIdx]?.closed) {
          openLegalOuts.push(outIdx);
        }
      }

      const newTail = findRoute(
        this.nodes.length,
        this.outgoingByNode,
        routeEdges,
        anchorEdge.toNodeIdx,
        v.destNodeIdx,
        reroutePenalties,
        this.seed,
        v.id,
      );

      const prefix = v.routeEdgeIndices.slice(0, anchorRoutePos + 1);
      if (
        newTail &&
        newTail.length > 0 &&
        newTail[0] !== undefined &&
        this.movementsByEdgePair.has(`${anchorEdge.index}:${newTail[0]}`)
      ) {
        v.routeEdgeIndices = prefix.concat(newTail);
        v.rerouteCount += 1;
        this.totalReroutes += 1;
      } else if (openLegalOuts.length > 0 && openLegalOuts[0] !== undefined) {
        // Destination unreachable due to road closures: divert cleanly onto first deterministic open exit
        v.routeEdgeIndices = prefix.concat([openLegalOuts[0]]);
        v.rerouteCount += 1;
        this.totalReroutes += 1;
      } else {
        // Complete dead-end at barricade: end the trip at the end of the current edge (counted as abandoned)
        v.routeEdgeIndices = prefix;
      }
    }
  }

  getClosedEdgeIds(): string[] {
    const indices = Array.from(this.activeClosedEdgeIndices).sort((a, b) => a - b);
    const out: string[] = [];
    for (let i = 0; i < indices.length; i++) {
      const id = this.edges[indices[i] ?? -1]?.data.id;
      if (id) out.push(id);
    }
    return out;
  }

  getOneWayOverrideEdgeIds(): string[] {
    const indices = Array.from(this.activeOnewayEdgeIndices).sort((a, b) => a - b);
    const out: string[] = [];
    for (let i = 0; i < indices.length; i++) {
      const id = this.edges[indices[i] ?? -1]?.data.id;
      if (id) out.push(id);
    }
    return out;
  }

  getDisabledSignalNodeIds(): string[] {
    return Array.from(this.disabledSignalNodeIds).sort();
  }

  getReverseEdgeId(edgeId: string): string | null {
    const eIdx = this.edgeIndexById.get(edgeId);
    if (eIdx === undefined) return null;
    const revIdx = this.reverseEdgeByIdx.get(eIdx);
    if (revIdx === undefined) return null;
    return this.edges[revIdx]?.data.id ?? null;
  }

  getJeepneyStopPolicy(): JeepneyStopPolicy {
    return this.jeepneyStopPolicy;
  }

  getSignalPhaseGreenSecs(nodeId: string): number[] | null {
    return this.signals.getPhaseGreenSecs(nodeId);
  }

  getSignalTimingsMap(): Record<string, number[]> {
    const out: Record<string, number[]> = {};
    for (let i = 0; i < this.nodes.length; i++) {
      const node = this.nodes[i];
      if (!node || node.control !== "signal") continue;
      const secs = this.signals.getPhaseGreenSecs(node.id);
      if (secs) out[node.id] = secs;
    }
    return out;
  }

  getCurbObstaclesVersion(): number {
    return this.curbObstaclesVersion;
  }

  getCurbObstacles(): CurbObstacleSnapshot[] {
    return this.curbObstacles.map((o) => ({
      id: o.id,
      kind: o.kind,
      edgeId: this.edges[o.edgeIdx]?.data.id ?? "unknown",
      x: o.x,
      y: o.y,
      ux: o.ux,
      uy: o.uy,
      lengthM: o.lengthM,
      widthM: o.widthM,
      stationId: o.stationId,
    }));
  }

  /** Advance simulation by exactly one fixed timestep (`dtSec = 0.1 s`). */
  step(): void {
    this.tick += 1;
    this.vehicleTicks += this.vehicles.length;
    this.lastTickCrossings = [];

    // 1. Step fixed-time traffic signals & momentary curb-parking timers
    this.signals.step(this.dtSec);
    this.stepCurbObstacles();

    // 2. Spawn new trips up to active vehicle cap
    this.spawnVehicles();
    this.stepPeople();

    // 3. Build deterministic 2D occupancy tables covering vehicles (head + trail) & curb obstacles
    const edgeLaneSpans = new Map<number, SegmentSpan[]>();
    const movementSpans = new Map<number, SegmentSpan[]>();
    const activeMovementsByNode = new Map<number, Set<number>>();
    const edgeHeadOccupants = new Map<number, VehicleInternal[]>();

    this.populateOccupancyTables(
      edgeLaneSpans,
      movementSpans,
      activeMovementsByNode,
      edgeHeadOccupants,
    );

    // 4. Evaluate MOBIL lane changes on multi-lane edges
    const changedLanes = this.stepLaneChanges(edgeLaneSpans, edgeHeadOccupants);
    if (changedLanes > 0) {
      edgeLaneSpans.clear();
      movementSpans.clear();
      activeMovementsByNode.clear();
      edgeHeadOccupants.clear();
      this.populateOccupancyTables(
        edgeLaneSpans,
        movementSpans,
        activeMovementsByNode,
        edgeHeadOccupants,
      );
    }

    // 5. Advance vehicles inside intersections FIRST
    const arrivedIds = new Set<number>();
    const justExitedMovementIds = new Set<number>();
    if (movementSpans.size > 0) {
      this.stepMovementVehicles(
        movementSpans,
        edgeLaneSpans,
        activeMovementsByNode,
        justExitedMovementIds,
      );

      edgeLaneSpans.clear();
      movementSpans.clear();
      activeMovementsByNode.clear();
      edgeHeadOccupants.clear();
      this.populateOccupancyTables(
        edgeLaneSpans,
        movementSpans,
        activeMovementsByNode,
        edgeHeadOccupants,
      );
    }

    // 6. Advance vehicles on road edges (with motorcycle side-filtering, jeepney stops, curb passing)
    this.stepEdgeVehicles(
      edgeLaneSpans,
      movementSpans,
      activeMovementsByNode,
      justExitedMovementIds,
      arrivedIds,
    );

    // 7. Remove vehicles at the end of their route & update conservation counters
    if (arrivedIds.size > 0) {
      const remaining: VehicleInternal[] = [];
      for (let i = 0; i < this.vehicles.length; i++) {
        const v = this.vehicles[i];
        if (!v) continue;
        if (arrivedIds.has(v.id)) {
          this.removeVehicleFromGrid(v.id);
          const finalEdge = this.edges[v.routeEdgeIndices[v.routeEdgeIndices.length - 1] ?? -1];
          if (finalEdge?.toNodeIdx === v.destNodeIdx) {
            this.totalArrived += 1;
            this.totalTravelTimeSec += (this.tick - v.spawnTick) * this.dtSec;
          } else {
            this.totalAbandoned += 1;
          }
        } else {
          remaining.push(v);
        }
      }
      this.vehicles = remaining;
    }

    this.towWedgedVehicles();

    const control = this.signalControl;
    const chooses = control === "longest_queue" || control === "ai";
    if ((chooses || this.signals.hasSmart()) && this.tick % SIGNAL_DECISION_TICKS === 0) {
      for (const obs of this.getSignalObservations()) {
        if (!chooses && !this.signals.isSmart(obs.nodeIndex)) continue;
        const phase =
          control === "ai" ? policyPhase(TRAINED_SIGNAL_POLICY, obs) : longestQueuePhase(obs);
        this.requestSignalPhase(obs.nodeIndex, phase);
      }
    }
  }

  /** Removes vehicles stuck in a junction, or with their tail still in one, for 60 s. */
  private towWedgedVehicles(): void {
    if (this.tick % 50 !== 0) return;
    const kept = this.vehicles.filter((v) => {
      const wedged =
        v.location === "movement"
          ? v.boxStuckTicks > TOW_AFTER_TICKS
          : v.trail.length > 0 && v.speed === 0 && v.stuckTicks > TOW_AFTER_TICKS;
      if (wedged) this.removeVehicleFromGrid(v.id);
      return !wedged;
    });
    this.totalTowed += this.vehicles.length - kept.length;
    this.vehicles = kept;
  }

  private populateOccupancyTables(
    edgeLaneSpans: Map<number, SegmentSpan[]>,
    movementSpans: Map<number, SegmentSpan[]>,
    activeMovementsByNode: Map<number, Set<number>>,
    edgeHeadOccupants: Map<number, VehicleInternal[]>,
  ): void {
    const pushEdgeSpan = (edgeIdx: number, lane: number, span: SegmentSpan): void => {
      const key = (edgeIdx << 4) | lane;
      const list = edgeLaneSpans.get(key);
      if (list) list.push(span);
      else edgeLaneSpans.set(key, [span]);
    };

    const pushMovSpan = (movIdx: number, nodeIdx: number, span: SegmentSpan): void => {
      const list = movementSpans.get(movIdx);
      if (list) list.push(span);
      else movementSpans.set(movIdx, [span]);

      let activeSet = activeMovementsByNode.get(nodeIdx);
      if (!activeSet) {
        activeSet = new Set<number>();
        activeMovementsByNode.set(nodeIdx, activeSet);
      }
      activeSet.add(movIdx);
    };

    this.keepClearReservations.clear();
    for (const v of this.vehicles) this.reserveBeyondKeepClear(v);

    // Register stationary curbside parked cars & station standby queues on lane 0
    for (let i = 0; i < this.curbObstacles.length; i++) {
      const obs = this.curbObstacles[i];
      if (!obs) continue;
      const halfW = obs.widthM * 0.5;
      pushEdgeSpan(obs.edgeIdx, obs.lane, {
        vehicle: null,
        obstacleId: obs.id,
        speed: 0,
        backS: obs.s - obs.lengthM,
        frontS: obs.s,
        latMin: obs.lateralOffsetM - halfW,
        latMax: obs.lateralOffsetM + halfW,
        isTrailing: false,
        isObstacle: true,
      });
    }

    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i];
      if (!v) continue;

      const halfW = v.profile.widthM * 0.5;
      const latMin = v.lateralOffsetM - halfW;
      const latMax = v.lateralOffsetM + halfW;
      let remBody: number;

      if (v.location === "edge") {
        const edge = this.edges[v.edgeIdx];
        if (!edge) continue;
        const headInSeg =
          v.trail.length > 0 ? Math.max(0, v.s - edge.entryOffsetS) : v.profile.lengthM;
        const backOnHead =
          v.trail.length > 0
            ? Math.max(edge.entryOffsetS, v.s - v.profile.lengthM)
            : v.s - v.profile.lengthM;

        pushEdgeSpan(v.edgeIdx, v.lane, {
          vehicle: v,
          obstacleId: 0,
          speed: v.speed,
          backS: backOnHead,
          frontS: v.s,
          latMin,
          latMax,
          isTrailing: false,
          isObstacle: false,
        });

        const hKey = (v.edgeIdx << 4) | v.lane;
        const hList = edgeHeadOccupants.get(hKey);
        if (hList) hList.push(v);
        else edgeHeadOccupants.set(hKey, [v]);

        remBody = v.profile.lengthM - headInSeg;
      } else {
        const cm = this.movements[v.movementIdx];
        if (!cm) continue;
        const headInSeg = Math.max(0, v.s);
        const backOnHead = Math.max(0, v.s - v.profile.lengthM);

        pushMovSpan(cm.index, cm.nodeIdx, {
          vehicle: v,
          obstacleId: 0,
          speed: v.speed,
          backS: backOnHead,
          frontS: v.s,
          latMin: -halfW,
          latMax: halfW,
          isTrailing: false,
          isObstacle: false,
        });

        remBody = v.profile.lengthM - headInSeg;
      }

      for (let ti = 0; ti < v.trail.length && remBody > 1e-6; ti++) {
        const seg = v.trail[ti];
        if (!seg) break;
        if (seg.kind === "edge") {
          const spanLen = Math.max(0, seg.exitS - seg.entryS);
          const segBack = Math.max(seg.entryS, seg.exitS - remBody);
          const segLatMin = seg.lateralOffsetM - halfW;
          const segLatMax = seg.lateralOffsetM + halfW;
          pushEdgeSpan(seg.edgeIdx, seg.lane, {
            vehicle: v,
            obstacleId: 0,
            speed: v.speed,
            backS: segBack,
            frontS: seg.exitS,
            latMin: segLatMin,
            latMax: segLatMax,
            isTrailing: true,
            isObstacle: false,
          });
          remBody -= spanLen;
        } else {
          const segBack = Math.max(0, seg.lengthM - remBody);
          pushMovSpan(seg.movementIdx, seg.nodeIdx, {
            vehicle: v,
            obstacleId: 0,
            speed: v.speed,
            backS: segBack,
            frontS: seg.lengthM,
            latMin: -halfW,
            latMax: halfW,
            isTrailing: true,
            isObstacle: false,
          });
          remBody -= seg.lengthM;
        }
      }
    }

    const sortSpans = (list: SegmentSpan[]): void => {
      if (list.length > 1) {
        list.sort((a, b) =>
          b.frontS !== a.frontS
            ? b.frontS - a.frontS
            : b.backS !== a.backS
              ? b.backS - a.backS
              : (a.vehicle?.id ?? -a.obstacleId) - (b.vehicle?.id ?? -b.obstacleId),
        );
      }
    };

    for (const list of edgeLaneSpans.values()) sortSpans(list);
    for (const list of movementSpans.values()) sortSpans(list);
    for (const list of edgeHeadOccupants.values()) {
      if (list.length > 1) {
        list.sort((a, b) => (b.s !== a.s ? b.s - a.s : a.id - b.id));
      }
    }
  }

  private pruneVehicleTrail(v: VehicleInternal): void {
    if (v.trail.length === 0) return;

    let remBody: number;
    if (v.location === "edge") {
      const edge = this.edges[v.edgeIdx];
      if (!edge) return;
      remBody = v.profile.lengthM - Math.max(0, v.s - edge.entryOffsetS);
    } else {
      remBody = v.profile.lengthM - Math.max(0, v.s);
    }

    let keepCount = 0;
    while (keepCount < v.trail.length && remBody > 1e-6) {
      const seg = v.trail[keepCount];
      if (!seg) break;
      const segLen = seg.kind === "edge" ? Math.max(0, seg.exitS - seg.entryS) : seg.lengthM;
      remBody -= segLen;
      keepCount += 1;
    }

    if (keepCount < v.trail.length) {
      v.trail.length = keepCount;
    }
  }

  private getMaxActiveBuses(): number {
    return Math.max(3, Math.min(10, Math.round(this.maxVehicles * 0.01)));
  }

  private getMaxActiveJeepneys(): number {
    return Math.min(55, Math.max(10, Math.round(this.maxVehicles * 0.055)));
  }

  /**
   * Manually spawn a specific vehicle class on an origin -> destination node pair.
   * Buses use arterial-preferred routing so 11.2 m coaches stay on Naga's main avenues.
   * Shared fleet admission limits (<= 10 buses, <= 55 jeepneys on local Naga runs) are enforced here.
   */
  spawnTrip(
    originNodeIdx: number,
    destNodeIdx: number,
    type: VehicleTypeCode = VehicleTypeCode.Car,
    preferredLane?: number,
  ): number | null {
    if (this.vehicles.length >= this.maxVehicles) return null;
    if (this.enableLocalBehaviors) {
      if (
        type === VehicleTypeCode.Bus &&
        this.countActiveByType(VehicleTypeCode.Bus) >= this.getMaxActiveBuses()
      ) {
        return null;
      }
      if (
        type === VehicleTypeCode.Jeepney &&
        this.countActiveByType(VehicleTypeCode.Jeepney) >= this.getMaxActiveJeepneys()
      ) {
        return null;
      }
    }
    const vid = this.nextVehicleId;
    const routeEdges = type === VehicleTypeCode.Bus ? this.arterialEdges : this.edges;
    const route = findRoute(
      this.nodes.length,
      this.outgoingByNode,
      routeEdges,
      originNodeIdx,
      destNodeIdx,
      null,
      this.seed,
      vid,
    );
    if (!route || route.length === 0) return null;

    const firstEdgeIdx = route[0];
    if (firstEdgeIdx === undefined) return null;
    const edge = this.edges[firstEdgeIdx];
    if (!edge) return null;

    const profile = VEHICLE_PROFILES[type];
    const startS = Math.min(edge.stopLineS - 0.6, edge.entryOffsetS + profile.lengthM);
    if (startS <= edge.entryOffsetS * 0.5 || startS >= edge.stopLineS - 0.1) return null;

    const nextEdgeIdx = route[1];
    const candidateLanes: number[] = [];

    if (preferredLane !== undefined) {
      candidateLanes.push(Math.min(edge.data.lanes - 1, Math.max(0, preferredLane)));
    } else if (nextEdgeIdx !== undefined) {
      const movs = this.movementsByEdgePair.get(`${firstEdgeIdx}:${nextEdgeIdx}`);
      if (movs && movs.length > 0) {
        for (let i = 0; i < movs.length; i++) {
          const fl = movs[i]?.data.fromLane;
          if (fl !== undefined && fl >= 0 && fl < edge.data.lanes && !candidateLanes.includes(fl)) {
            candidateLanes.push(fl);
          }
        }
      }
      if (edge.stopLineS - startS >= 50) {
        for (let l = 0; l < edge.data.lanes; l++) {
          if (!candidateLanes.includes(l)) candidateLanes.push(l);
        }
      }
    } else {
      for (let l = 0; l < edge.data.lanes; l++) candidateLanes.push(l);
    }

    let chosenLane = -1;
    const halfLen = profile.lengthM * 0.5;
    const halfW = profile.widthM * 0.5;
    const centerS = Math.max(0, startS - halfLen);
    for (let i = 0; i < candidateLanes.length; i++) {
      const lane = candidateLanes[i];
      if (lane === undefined) continue;
      if (!this.isSpotClearOfVehicles(firstEdgeIdx, lane, startS, profile.lengthM + profile.s0)) {
        continue;
      }
      const rightOff = laneRightOffset(
        lane,
        edge.data.lanes,
        edge.data.laneWidthM,
        edge.data.oneway,
      );
      samplePolylinePose(
        edge.data.points,
        edge.data.segLengths,
        edge.data.segUnits,
        centerS,
        rightOff,
        this.checkPose,
      );
      if (
        this.isPhysicalPoseClear(
          vid,
          this.checkPose.x,
          this.checkPose.y,
          this.checkPose.ux,
          this.checkPose.uy,
          halfLen,
          halfW,
          0.08,
        )
      ) {
        chosenLane = lane;
        break;
      }
    }
    if (chosenLane < 0) return null;
    if (this.people?.anyoneWithin(this.checkPose.x, this.checkPose.y, 14, true)) return null;

    this.nextVehicleId += 1;
    const initialSpeed = Math.min(edge.data.maxSpeedMps * 0.5, profile.maxSpeedMps * 0.5);
    const vehicle: VehicleInternal = {
      id: vid,
      type,
      profile,
      spawnTick: this.tick,
      destNodeIdx,
      routeEdgeIndices: route,
      routePos: 0,
      location: "edge",
      edgeIdx: firstEdgeIdx,
      lane: chosenLane,
      movementIdx: -1,
      s: startS,
      speed: initialSpeed,
      accel: 0,
      lateralOffsetM: 0,
      targetLateralOffsetM: 0,
      plannedStopS: -1,
      stopDwellTicks: 0,
      stopCompletedOnEdge: false,
      trail: [],
      x: 0,
      y: 0,
      ux: 1,
      uy: 0,
      stateFlags: VehicleStateFlags.None,
      laneChangeCooldown: 10,
      edgeWaitTicks: 0,
      stuckTicks: 0,
      boxStuckTicks: 0,
      wrongLaneWaitTicks: 0,
      totalWaitTicks: 0,
      rerouteCount: 0,
      knownPenalties: new Map(),
      passengers: this.initialPassengers(type),
      boarding: 0,
    };
    this.assignEdgeStopPlan(vehicle, edge);
    this.updateVehiclePose(vehicle);
    this.upsertVehicleInGrid(vehicle);
    this.vehicles.push(vehicle);
    this.totalSpawned += 1;
    return vid;
  }

  /**
   * Plans deterministic curbside passenger stops for Jeepneys ("para po!" anywhere along long curb lanes)
   * and station pickups for Tricycles / E-Trikes passing one of the 18 user-marked Naga standby stations.
   */
  private initialPassengers(type: VehicleTypeCode): number {
    if (!this.people || type === VehicleTypeCode.Car) return 0;
    const seats = SEATS[type];
    return seats === undefined ? 0 : this.passengerRng.nextInt(seats);
  }

  /**
   * With people in the run, a vehicle pulls over for a rider waiting at the curb, and jeepneys and
   * tricycles sometimes stop to let a passenger off.
   */
  private planRiderStop(
    v: VehicleInternal,
    edge: CompiledEdge,
    people: PedestrianModel,
    entering: boolean,
  ): void {
    const seats = SEATS[v.type];
    if (seats === undefined || v.lane !== 0) return;
    const minS = v.s + 12;
    const maxS = edge.stopLineS - 6;
    if (maxS < minS) return;
    const isCar = v.type === VehicleTypeCode.Car;
    if (isCar && v.id % 3 !== 0) return;
    if (entering && !isCar) people.noteRide(edge.index);
    const bayS = this.trikeStationStopSByEdge.get(edge.index);
    const onlyBays = this.jeepneyStopPolicy === "marked_stops_only";
    if (v.passengers < seats) {
      // Stop so that the rider is beside the middle of the vehicle
      const half = v.profile.lengthM * 0.5;
      const riderS = people.findRider(edge.index, v.type, minS - half, maxS - half);
      if (riderS < Infinity) {
        v.plannedStopS = Math.max(minS, riderS + half);
        v.stopDwellTicks = 45;
        return;
      }
    }
    if (!entering || isCar || v.passengers === 0 || this.passengerRng.nextFloat() > 0.09) return;
    if (onlyBays && bayS === undefined) return;
    const stopS =
      onlyBays && bayS !== undefined
        ? bayS + v.profile.lengthM * 0.5
        : minS + this.passengerRng.nextFloat() * (maxS - minS);
    if (stopS < minS || stopS > maxS) return;
    v.plannedStopS = stopS;
    v.stopDwellTicks = 35;
  }

  /** Curb-side point (m) beside the middle of a stopped vehicle. */
  private curbSideOf(v: VehicleInternal): { x: number; y: number } {
    const out = v.profile.widthM * 0.5 + 0.45;
    return { x: v.x + v.uy * out, y: v.y - v.ux * out };
  }

  /** Runs once when a planned stop begins: riders step up, or a passenger gets off. */
  private beginCurbStop(v: VehicleInternal, people: PedestrianModel): void {
    const side = this.curbSideOf(v);
    const free = (SEATS[v.type] ?? 0) - v.passengers;
    const n = people.startBoarding(v, v.s - v.profile.lengthM, v.s, free, side.x, side.y);
    v.boarding = n;
    if (n > 0) {
      v.stopDwellTicks = boardingTicks(n);
    } else if (v.passengers > 0 && v.type !== VehicleTypeCode.Car) {
      // Without a safe place to step out, the passenger stays aboard until a later stop
      if (people.alight(v.edgeIdx, v.s - v.profile.lengthM * 0.5, side.x, side.y)) {
        v.passengers -= 1;
        this.updatePersonEntries();
      }
    }
  }

  private assignEdgeStopPlan(v: VehicleInternal, edge: CompiledEdge): void {
    v.plannedStopS = -1;
    v.stopDwellTicks = 0;
    v.stopCompletedOnEdge = false;
    v.boarding = -1;
    if (this.people) {
      this.planRiderStop(v, edge, this.people, true);
      return;
    }
    if (!this.enableLocalBehaviors) return;

    const span = edge.stopLineS - edge.entryOffsetS;
    if (v.type === VehicleTypeCode.Jeepney && v.lane === 0) {
      if (this.jeepneyStopPolicy === "marked_stops_only") {
        // Marked-stops-only policy: jeepneys only load/unload at resolved Naga station bays
        if (this.trikeStationEdgeIndices.has(edge.index) && span >= 24) {
          const resolvedBayS = this.trikeStationStopSByEdge.get(edge.index);
          if (resolvedBayS !== undefined && this.rng.nextFloat() < 0.48) {
            const stopS = Math.min(
              edge.stopLineS - 5.5,
              Math.max(edge.entryOffsetS + 4.5, resolvedBayS),
            );
            if (stopS > v.s + 6 && stopS < edge.stopLineS - 4.5) {
              v.plannedStopS = stopS;
              v.stopDwellTicks = 45 + this.rng.nextInt(40); // 4.5 - 8.5 s marked-stop boarding dwell
            }
          }
        }
      } else if (span >= 55) {
        // Default "anywhere" policy: ~28% chance a jeepney pulls over mid-block along a long Naga corridor
        if (this.rng.nextFloat() < 0.28) {
          const stopS = edge.entryOffsetS + 20 + this.rng.nextFloat() * Math.max(6, span - 38);
          if (stopS > v.s + 14 && stopS < edge.stopLineS - 14) {
            v.plannedStopS = stopS;
            v.stopDwellTicks = 45 + this.rng.nextInt(45); // 4.5 - 9.0 s boarding dwell
          }
        }
      }
    } else if (
      (v.type === VehicleTypeCode.Tricycle || v.type === VehicleTypeCode.ETrike) &&
      v.lane === 0 &&
      this.trikeStationEdgeIndices.has(edge.index) &&
      span >= 24
    ) {
      // Tricycles / e-trikes pause right at the resolved bay distance (`sOnEdge`) for that standby station
      const resolvedBayS = this.trikeStationStopSByEdge.get(edge.index);
      if (resolvedBayS !== undefined && this.rng.nextFloat() < 0.45) {
        const stopS = Math.min(
          edge.stopLineS - 5.5,
          Math.max(edge.entryOffsetS + 4.5, resolvedBayS),
        );
        if (stopS > v.s + 6 && stopS < edge.stopLineS - 4.5) {
          v.plannedStopS = stopS;
          v.stopDwellTicks = 40 + this.rng.nextInt(50); // 4.0 - 9.0 s passenger pickup
        }
      }
    }
  }

  private isSpotClearOfVehicles(
    edgeIdx: number,
    lane: number,
    spawnS: number,
    neededBackM: number,
  ): boolean {
    const minBack = spawnS - neededBackM;
    const maxFront = spawnS + HARD_MIN_GAP_M + 2.5;
    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i];
      if (!v) continue;
      if (v.location === "edge" && v.edgeIdx === edgeIdx && v.lane === lane) {
        const vBack = v.s - v.profile.lengthM;
        if (v.s >= minBack && vBack <= maxFront) {
          return false;
        }
      }
      for (let ti = 0; ti < v.trail.length; ti++) {
        const seg = v.trail[ti];
        if (seg && seg.kind === "edge" && seg.edgeIdx === edgeIdx && seg.lane === lane) {
          const segBack = Math.max(seg.entryS, seg.exitS - v.profile.lengthM);
          if (seg.exitS >= minBack && segBack <= maxFront) {
            return false;
          }
        }
      }
    }
    // Also don't spawn a vehicle right on top of a curbside obstacle on lane 0
    if (lane === 0) {
      for (let i = 0; i < this.curbObstacles.length; i++) {
        const obs = this.curbObstacles[i];
        if (!obs || obs.edgeIdx !== edgeIdx) continue;
        const obsBack = obs.s - obs.lengthM;
        if (obs.s >= minBack && obsBack <= maxFront) {
          return false;
        }
      }
    }
    return true;
  }

  private pickVehicleType(): VehicleTypeCode {
    if (!this.enableLocalBehaviors) return VehicleTypeCode.Car;
    const r = this.rng.nextFloat();
    let acc = this.fleetMix.car;
    if (r < acc) return VehicleTypeCode.Car;
    acc += this.fleetMix.motorcycle;
    if (r < acc) return VehicleTypeCode.Motorcycle;
    acc += this.fleetMix.jeepney;
    if (r < acc) return VehicleTypeCode.Jeepney;
    acc += this.fleetMix.tricycle;
    if (r < acc) return VehicleTypeCode.Tricycle;
    acc += this.fleetMix.etrike;
    if (r < acc) return VehicleTypeCode.ETrike;
    return VehicleTypeCode.Bus;
  }

  private spawnVehicles(): void {
    if (this.odNodeIndices.length < 2 || this.spawnRatePerMin <= 0) return;

    this.spawnBudget += (this.spawnRatePerMin / 60) * this.dtSec;
    const toSpawn = Math.floor(this.spawnBudget);
    if (toSpawn <= 0) return;
    this.spawnBudget -= toSpawn;

    for (let k = 0; k < toSpawn; k++) {
      if (this.vehicles.length >= this.maxVehicles) {
        this.queuedDemand += 1;
        continue;
      }
      this.trySpawnOneLocalTrip();
    }

    let drainAttempts = 0;
    while (this.queuedDemand > 0 && this.vehicles.length < this.maxVehicles && drainAttempts < 3) {
      drainAttempts += 1;
      if (this.trySpawnOneLocalTrip()) {
        this.queuedDemand -= 1;
      } else {
        break;
      }
    }
  }

  private countActiveByType(type: VehicleTypeCode): number {
    let n = 0;
    for (let i = 0; i < this.vehicles.length; i++) {
      if (this.vehicles[i]?.type === type) n += 1;
    }
    return n;
  }

  private trySpawnOneLocalTrip(): boolean {
    let vType = this.pickVehicleType();

    // Keep simultaneous CBD buses and jeepneys at realistic Naga counts (matching spawnTrip limits)
    if (vType === VehicleTypeCode.Bus) {
      if (this.countActiveByType(VehicleTypeCode.Bus) >= this.getMaxActiveBuses()) {
        vType = VehicleTypeCode.Car;
      }
    } else if (vType === VehicleTypeCode.Jeepney) {
      if (this.countActiveByType(VehicleTypeCode.Jeepney) >= this.getMaxActiveJeepneys()) {
        vType = VehicleTypeCode.Motorcycle;
      }
    }

    // CBD Buses strictly run on the designated arterial bus corridor (never spill into narrow residential streets)
    if (vType === VehicleTypeCode.Bus) {
      if (this.busTerminalNodeIdx >= 0 && this.busCorridorNodeIndices.length > 0) {
        for (let attempt = 0; attempt < 3; attempt++) {
          const corridorNode =
            this.busCorridorNodeIndices[this.rng.nextInt(this.busCorridorNodeIndices.length)];
          if (corridorNode === undefined) continue;
          const outbound = this.rng.nextFloat() < 0.52;
          const o = outbound ? this.busTerminalNodeIdx : corridorNode;
          const d = outbound ? corridorNode : this.busTerminalNodeIdx;
          if (this.spawnTrip(o, d, VehicleTypeCode.Bus) !== null) return true;
        }
      }
      // If terminal or corridor entry is momentarily busy, never fall back to spawning a bus on residential alleys
      return false;
    }

    // Tricycles & E-Trikes heavily originate from or serve the 18 user-marked standby stations
    if (
      (vType === VehicleTypeCode.Tricycle || vType === VehicleTypeCode.ETrike) &&
      this.trikeStationNodeIndices.length > 0 &&
      this.rng.nextFloat() < 0.72
    ) {
      const stNode =
        this.trikeStationNodeIndices[this.rng.nextInt(this.trikeStationNodeIndices.length)];
      if (stNode !== undefined) {
        const fromStation = this.rng.nextFloat() < 0.55;
        const otherIdx = this.rng.pickWeightedIndex(
          fromStation ? this.destWeights : this.originWeights,
          fromStation ? this.destTotalWeight : this.originTotalWeight,
        );
        const otherNode = otherIdx >= 0 ? this.odNodeIndices[otherIdx] : undefined;
        if (otherNode !== undefined && otherNode !== stNode) {
          const o = fromStation ? stNode : otherNode;
          const d = fromStation ? otherNode : stNode;
          if (this.spawnTrip(o, d, vType) !== null) return true;
        }
      }
    }

    for (let attempt = 0; attempt < 4; attempt++) {
      const oi = this.rng.pickWeightedIndex(this.originWeights, this.originTotalWeight);
      const di = this.rng.pickWeightedIndex(this.destWeights, this.destTotalWeight);
      if (oi < 0 || di < 0 || oi === di) continue;
      const originNode = this.odNodeIndices[oi];
      const destNode = this.odNodeIndices[di];
      if (originNode === undefined || destNode === undefined) continue;
      const spawned = this.spawnTrip(originNode, destNode, vType);
      if (spawned !== null) return true;
    }
    return false;
  }

  private idmParamsFor(v: VehicleInternal, edge: CompiledEdge): IdmParams {
    const v0 = Math.min(
      edge.data.maxSpeedMps * v.profile.desiredSpeedFactor,
      v.profile.maxSpeedMps,
    );
    return {
      v0: v0 > 1.0 ? v0 : 1.0,
      aMax: v.profile.aMax,
      bComf: v.profile.bComf,
      s0: v.profile.s0,
      T: v.profile.T,
      bEmergency: v.profile.bEmergency,
    };
  }

  private findTargetLaneForTurn(v: VehicleInternal, edge: CompiledEdge): number | null {
    const nextEdgeIdx = v.routeEdgeIndices[v.routePos + 1];
    if (nextEdgeIdx === undefined) return null;

    const candidates = this.movementsByEdgePair.get(`${edge.index}:${nextEdgeIdx}`);
    if (!candidates || candidates.length === 0) return null;

    // Multi-edge lookahead: walk forward across consecutive short edges (< 65 m, up to 4 hops / 150 m)
    // so buses & cars enter the required turn lane well before tiny 15 m approach stubs like Elias Angeles -> Panganiban.
    let lookDepth = 1;
    let lookDist = 0;
    while (lookDepth < 5) {
      const futureEdgeIdx = v.routeEdgeIndices[v.routePos + lookDepth];
      const afterEdgeIdx = v.routeEdgeIndices[v.routePos + lookDepth + 1];
      if (futureEdgeIdx === undefined || afterEdgeIdx === undefined) break;
      const fe = this.edges[futureEdgeIdx];
      if (!fe) break;
      lookDist += fe.data.lengthM;
      if (fe.data.lengthM >= 65 || lookDist > 160) break;
      lookDepth += 1;
    }

    if (lookDepth > 1) {
      let bestLookaheadLane: number | null = null;
      let bestLookaheadDiff = 999;

      const laneChainReachesDepth = (edgeI: number, lane: number, stepOffset: number): boolean => {
        if (stepOffset >= lookDepth) return true;
        const nEdge = v.routeEdgeIndices[v.routePos + stepOffset + 1];
        if (nEdge === undefined) return true;
        const m = this.movementByExactLane.get(`${edgeI}:${lane}:${nEdge}`);
        if (!m) return false;
        return laneChainReachesDepth(nEdge, m.data.toLane, stepOffset + 1);
      };

      for (let i = 0; i < candidates.length; i++) {
        const c = candidates[i];
        if (!c) continue;
        if (laneChainReachesDepth(nextEdgeIdx, c.data.toLane, 1)) {
          const diff = Math.abs(c.data.fromLane - v.lane);
          if (diff < bestLookaheadDiff) {
            bestLookaheadDiff = diff;
            bestLookaheadLane = c.data.fromLane;
          }
        }
      }
      if (bestLookaheadLane !== null) {
        return Math.min(edge.data.lanes - 1, Math.max(0, bestLookaheadLane));
      }
    }

    if (this.movementByExactLane.has(`${edge.index}:${v.lane}:${nextEdgeIdx}`)) {
      return v.lane;
    }

    let bestLane = candidates[0]?.data.fromLane ?? 0;
    let bestDiff = Math.abs(bestLane - v.lane);
    for (let i = 1; i < candidates.length; i++) {
      const c = candidates[i];
      if (!c) continue;
      const diff = Math.abs(c.data.fromLane - v.lane);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestLane = c.data.fromLane;
      }
    }
    return Math.min(edge.data.lanes - 1, Math.max(0, bestLane));
  }

  private stepLaneChanges(
    edgeLaneSpans: Map<number, SegmentSpan[]>,
    edgeHeadOccupants: Map<number, VehicleInternal[]>,
  ): number {
    let changedCount = 0;
    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i];
      if (!v || v.location !== "edge") continue;
      if (v.trail.length > 0) continue;
      // Don't lane-change while stopped loading passengers or actively offset side-filtering
      if (v.stopDwellTicks > 0 && v.plannedStopS > 0 && Math.abs(v.s - v.plannedStopS) < 3)
        continue;
      if (Math.abs(v.lateralOffsetM) > 0.25) continue;

      if (v.laneChangeCooldown > 0) {
        v.laneChangeCooldown -= 1;
        continue;
      }

      const edge = this.edges[v.edgeIdx];
      if (!edge || edge.data.lanes < 2) continue;

      const distToStop = edge.stopLineS - v.s;
      const requiredLane =
        distToStop <= MANDATORY_LC_DIST_M || edge.data.lengthM <= MANDATORY_LC_DIST_M
          ? this.findTargetLaneForTurn(v, edge)
          : null;
      const isMandatory = requiredLane !== null && requiredLane !== v.lane;

      if (!isMandatory && distToStop < 6.0) continue;
      // Allow a stopped/slow vehicle trapped in the wrong turn lane to shift into an empty adjacent lane even at stopLineS
      if (isMandatory && distToStop < 0.4 && v.speed >= 1.2) continue;

      const candidateLanes: number[] = [];
      if (isMandatory) {
        const stepDir = requiredLane > v.lane ? 1 : -1;
        candidateLanes.push(v.lane + stepDir);
      } else if (requiredLane === null) {
        if (v.lane + 1 < edge.data.lanes) candidateLanes.push(v.lane + 1);
        if (v.lane - 1 >= 0) candidateLanes.push(v.lane - 1);
      }
      if (candidateLanes.length === 0) continue;

      const oldKey = (v.edgeIdx << 4) | v.lane;
      const oldHeadList = edgeHeadOccupants.get(oldKey);
      if (!oldHeadList) continue;
      const myIdxInOld = oldHeadList.indexOf(v);
      if (myIdxInOld < 0) continue;

      const oldSpans = edgeLaneSpans.get(oldKey) ?? [];
      const myHalfW = v.profile.widthM * 0.5;
      const myLatMin = v.lateralOffsetM - myHalfW;
      const myLatMax = v.lateralOffsetM + myHalfW;

      // Find nearest overlapping leader ahead on old lane (including parked cars & stopped jeepneys!)
      let oldLeaderSpan: SegmentSpan | null = null;
      for (let si = 0; si < oldSpans.length; si++) {
        const sp = oldSpans[si];
        if (!sp || sp.vehicle === v) continue;
        if (sp.backS > v.s && lateralBandsOverlap(myLatMin, myLatMax, sp.latMin, sp.latMax)) {
          if (!oldLeaderSpan || sp.backS < oldLeaderSpan.backS) {
            oldLeaderSpan = sp;
          }
        }
      }

      const oldFollower =
        myIdxInOld + 1 < oldHeadList.length ? (oldHeadList[myIdxInOld + 1] ?? null) : null;

      const meParams = this.idmParamsFor(v, edge);
      const oldGapAhead = oldLeaderSpan ? oldLeaderSpan.backS - v.s : null;
      const aMeBefore = computeIdmAcceleration(
        v.speed,
        meParams,
        oldGapAhead,
        oldLeaderSpan ? oldLeaderSpan.speed : 0,
      );

      let aOldFollowerBefore = 0;
      let aOldFollowerAfter = 0;
      if (oldFollower) {
        const fParams = this.idmParamsFor(oldFollower, edge);
        const fGapBefore = v.s - v.profile.lengthM - oldFollower.s;
        const fGapAfter = oldLeaderSpan ? oldLeaderSpan.backS - oldFollower.s : null;
        aOldFollowerBefore = computeIdmAcceleration(
          oldFollower.speed,
          fParams,
          fGapBefore,
          v.speed,
        );
        aOldFollowerAfter = computeIdmAcceleration(
          oldFollower.speed,
          fParams,
          fGapAfter,
          oldLeaderSpan ? oldLeaderSpan.speed : 0,
        );
      }

      // Extra urgency to pull left around a stationary curbside parked car or stopped jeepney
      const blockedByCurbObstacle =
        oldLeaderSpan !== null &&
        (oldLeaderSpan.isObstacle || oldLeaderSpan.speed < 0.3) &&
        (oldGapAhead ?? 999) < 28;
      const mandatoryBonus = isMandatory ? 6.0 : blockedByCurbObstacle ? 1.8 : 0;
      const minSafeGap = isMandatory
        ? v.wrongLaneWaitTicks >= 40
          ? HARD_MIN_GAP_M + 0.15
          : HARD_MIN_GAP_M + 0.55
        : v.profile.s0 * 0.75 + 0.6;
      const myBack = v.s - v.profile.lengthM;

      for (let ci = 0; ci < candidateLanes.length; ci++) {
        const targetLane = candidateLanes[ci];
        if (targetLane === undefined || targetLane < 0 || targetLane >= edge.data.lanes) continue;

        const newKey = (v.edgeIdx << 4) | targetLane;
        let newSpans = edgeLaneSpans.get(newKey);
        if (!newSpans) {
          newSpans = [];
          edgeLaneSpans.set(newKey, newSpans);
        }

        let newLeaderSpan: SegmentSpan | null = null;
        let newFollowerSpan: SegmentSpan | null = null;
        let overlapsTarget = false;

        for (let si = 0; si < newSpans.length; si++) {
          const sp = newSpans[si];
          if (!sp) continue;
          if (!lateralBandsOverlap(-myHalfW, myHalfW, sp.latMin, sp.latMax)) continue;
          if (sp.backS <= v.s + HARD_MIN_GAP_M && sp.frontS >= myBack - HARD_MIN_GAP_M) {
            overlapsTarget = true;
            break;
          }
          if (sp.backS > v.s) {
            if (!newLeaderSpan || sp.backS < newLeaderSpan.backS) {
              newLeaderSpan = sp;
            }
          } else if (sp.frontS < myBack) {
            if (!newFollowerSpan || sp.frontS > newFollowerSpan.frontS) {
              newFollowerSpan = sp;
            }
          }
        }
        if (overlapsTarget) continue;

        const newGapAhead = newLeaderSpan ? newLeaderSpan.backS - v.s : Infinity;
        const newGapBehind = newFollowerSpan ? myBack - newFollowerSpan.frontS : Infinity;

        const aMeAfter = computeIdmAcceleration(
          v.speed,
          meParams,
          newLeaderSpan ? newGapAhead : null,
          newLeaderSpan ? newLeaderSpan.speed : 0,
        );

        let aNewFollowerBefore = 0;
        let aNewFollowerAfter = 0;
        if (newFollowerSpan && newFollowerSpan.vehicle && !newFollowerSpan.isTrailing) {
          const nf = newFollowerSpan.vehicle;
          const nfParams = this.idmParamsFor(nf, edge);
          const nfGapBefore = newLeaderSpan ? newLeaderSpan.backS - nf.s : null;
          aNewFollowerBefore = computeIdmAcceleration(
            nf.speed,
            nfParams,
            nfGapBefore,
            newLeaderSpan ? newLeaderSpan.speed : 0,
          );
          aNewFollowerAfter = computeIdmAcceleration(nf.speed, nfParams, newGapBehind, v.speed);
        }

        const accept = evaluateMobilLaneChange({
          aMeBefore,
          aMeAfter,
          aOldFollowerBefore,
          aOldFollowerAfter,
          aNewFollowerBefore,
          aNewFollowerAfter,
          newGapAhead,
          newGapBehind,
          minSafeGap,
          politeness: v.profile.politeness,
          bSafe: v.profile.bSafe,
          deltaAThreshold: v.profile.deltaAThreshold,
          mandatoryBonus,
        });

        if (accept) {
          // Verify true 2D physical OBB clearance on targetLane before committing lane change
          const prevLane = v.lane;
          const prevLat = v.lateralOffsetM;
          v.lane = targetLane;
          v.lateralOffsetM = 0;
          this.sampleVehiclePose(v, this.checkPose);
          const poseClear = this.isPhysicalPoseClear(
            v.id,
            this.checkPose.x,
            this.checkPose.y,
            this.checkPose.ux,
            this.checkPose.uy,
            v.profile.lengthM * 0.5,
            myHalfW,
            0.02,
          );
          if (!poseClear) {
            v.lane = prevLane;
            v.lateralOffsetM = prevLat;
            continue;
          }

          const mySpanIdx = oldSpans.findIndex((sp) => !sp.isTrailing && sp.vehicle === v);
          if (mySpanIdx >= 0) oldSpans.splice(mySpanIdx, 1);
          oldHeadList.splice(myIdxInOld, 1);
          newSpans.push({
            vehicle: v,
            obstacleId: 0,
            speed: v.speed,
            backS: myBack,
            frontS: v.s,
            latMin: -myHalfW,
            latMax: myHalfW,
            isTrailing: false,
            isObstacle: false,
          });
          newSpans.sort((a, b) => b.frontS - a.frontS);
          let newHeads = edgeHeadOccupants.get(newKey);
          if (!newHeads) {
            newHeads = [];
            edgeHeadOccupants.set(newKey, newHeads);
          }
          newHeads.push(v);
          newHeads.sort((a, b) => b.s - a.s);

          v.targetLateralOffsetM = 0;
          // Cancel any pending lane-0 curbside stop whenever the vehicle leaves its lane
          v.plannedStopS = -1;
          v.stopDwellTicks = 0;
          v.laneChangeCooldown = LANE_CHANGE_COOLDOWN_TICKS;
          v.wrongLaneWaitTicks = 0;
          v.x = this.checkPose.x;
          v.y = this.checkPose.y;
          v.ux = this.checkPose.ux;
          v.uy = this.checkPose.uy;
          this.upsertVehicleInGrid(v);
          changedCount += 1;
          break;
        }
      }
    }
    return changedCount;
  }

  private stepMovementVehicles(
    movementSpans: Map<number, SegmentSpan[]>,
    edgeLaneSpans: Map<number, SegmentSpan[]>,
    activeMovementsByNode: Map<number, Set<number>>,
    justExitedMovementIds: Set<number>,
  ): void {
    const movIds = Array.from(movementSpans.keys()).sort((a, b) => a - b);

    for (let mi = 0; mi < movIds.length; mi++) {
      const mIdx = movIds[mi];
      if (mIdx === undefined) continue;
      const spans = movementSpans.get(mIdx);
      const cm = this.movements[mIdx];
      if (!spans || !cm) continue;

      const toEdge = this.edges[cm.toEdgeIdx];
      if (!toEdge) continue;
      const toLane = Math.min(toEdge.data.lanes - 1, cm.data.toLane);
      const exitKey = (cm.toEdgeIdx << 4) | toLane;
      let exitSpans = edgeLaneSpans.get(exitKey);
      if (!exitSpans) {
        exitSpans = [];
        edgeLaneSpans.set(exitKey, exitSpans);
      }

      let aheadBackS: number | null = null;
      let aheadSpeed = 0;
      let stillOccupied = false;

      for (let i = 0; i < spans.length; i++) {
        const sp = spans[i];
        if (!sp) continue;

        if (sp.isTrailing || !sp.vehicle) {
          stillOccupied = true;
          aheadBackS = sp.backS;
          aheadSpeed = sp.speed;
          continue;
        }

        const v = sp.vehicle;
        const turnCap =
          cm.data.turnType === "straight"
            ? toEdge.data.maxSpeedMps
            : Math.min(toEdge.data.maxSpeedMps, v.type === VehicleTypeCode.Bus ? 5.2 : 6.5);
        const params: IdmParams = {
          v0: Math.min(turnCap * v.profile.desiredSpeedFactor, v.profile.maxSpeedMps),
          aMax: v.profile.aMax,
          bComf: v.profile.bComf,
          s0: v.profile.s0,
          T: v.profile.T,
          bEmergency: v.profile.bEmergency,
        };

        const myHalfL = v.profile.lengthM * 0.5;
        const myHalfW = v.profile.widthM * 0.5;
        let gap: number | null = null;
        let leaderSpeed = 0;
        let maxS = Infinity;

        if (aheadBackS !== null) {
          gap = aheadBackS - v.s;
          leaderSpeed = aheadSpeed;
          maxS = Math.max(v.s, aheadBackS - HARD_MIN_GAP_M);
        } else if (exitSpans.length > 0) {
          const tail = this.findLowestBackSpanOverlappingLat(exitSpans, -myHalfW, myHalfW);
          if (tail) {
            const distRemaining = cm.data.lengthM - v.s;
            const exitGap = distRemaining + (tail.backS - toEdge.entryOffsetS);
            gap = exitGap;
            leaderSpeed = tail.speed;
            const maxAhead = cm.data.lengthM + (tail.backS - toEdge.entryOffsetS) - HARD_MIN_GAP_M;
            maxS = Math.max(v.s, maxAhead);
          }
        }

        let acc = computeIdmAcceleration(v.speed, params, gap, leaderSpeed);
        const peopleStopM = this.stopForPeople(v);
        if (peopleStopM < Infinity) {
          acc = Math.min(acc, computeIdmAcceleration(v.speed, params, peopleStopM + 1, 0));
          maxS = Math.min(maxS, v.s + peopleStopM);
        }
        let vNext = v.speed + acc * this.dtSec;
        if (vNext < 0) vNext = 0;
        const ds = Math.max(0, 0.5 * (v.speed + vNext) * this.dtSec);
        let sNext = v.s + ds;
        if (sNext > maxS) {
          sNext = maxS;
          vNext = Math.max(0, (sNext - v.s) / this.dtSec);
        }

        const prevS = v.s;
        v.accel = acc;
        v.lateralOffsetM = 0;
        v.targetLateralOffsetM = 0;
        v.stateFlags =
          VehicleStateFlags.InIntersection |
          (acc < -0.8 ? VehicleStateFlags.Braking : 0) |
          (peopleStopM < Infinity ? VehicleStateFlags.YieldingToPeople : 0);

        if (sNext >= cm.data.lengthM) {
          const excess = sNext - cm.data.lengthM;
          let exitS = toEdge.entryOffsetS + excess;
          if (exitS > toEdge.stopLineS) {
            exitS = toEdge.stopLineS;
          }

          const tail = this.findLowestBackSpanOverlappingLat(exitSpans, -myHalfW, myHalfW);
          const maxSafeExitS = tail !== null ? Math.min(exitS, tail.backS - HARD_MIN_GAP_M) : exitS;

          let exitedCleanly = false;
          if (maxSafeExitS >= toEdge.entryOffsetS) {
            // Test candidate post-exit 2D OBB clearance before committing exit onto toEdge
            const trailSeg: TrailSegment = {
              kind: "movement",
              movementIdx: cm.index,
              nodeIdx: cm.nodeIdx,
              lengthM: cm.data.lengthM,
            };
            const prevEdgeIdx = v.edgeIdx;
            const prevLane = v.lane;
            const prevMovIdx = v.movementIdx;
            v.trail.unshift(trailSeg);
            v.location = "edge";
            v.edgeIdx = cm.toEdgeIdx;
            v.lane = toLane;
            v.movementIdx = -1;
            v.s = maxSafeExitS;
            this.sampleVehiclePose(v, this.checkPose);
            if (
              this.isPhysicalPoseClear(
                v.id,
                this.checkPose.x,
                this.checkPose.y,
                this.checkPose.ux,
                this.checkPose.uy,
                myHalfL,
                myHalfW,
                0.005,
              )
            ) {
              exitedCleanly = true;
              v.speed = vNext;
              v.routePos += 1;
              v.edgeWaitTicks = 0;
              v.stuckTicks = 0;
              v.boxStuckTicks = 0;
              v.wrongLaneWaitTicks = 0;
              v.stateFlags &= ~VehicleStateFlags.InIntersection;
              this.assignEdgeStopPlan(v, toEdge);
              this.pruneVehicleTrail(v);
              v.x = this.checkPose.x;
              v.y = this.checkPose.y;
              v.ux = this.checkPose.ux;
              v.uy = this.checkPose.uy;
              this.upsertVehicleInGrid(v);

              const backOnExit = Math.max(toEdge.entryOffsetS, v.s - v.profile.lengthM);
              exitSpans.push({
                vehicle: v,
                obstacleId: 0,
                speed: v.speed,
                backS: backOnExit,
                frontS: v.s,
                latMin: -myHalfW,
                latMax: myHalfW,
                isTrailing: false,
                isObstacle: false,
              });
              justExitedMovementIds.add(v.id);

              const headInsideExit = v.s - toEdge.entryOffsetS;
              if (headInsideExit < v.profile.lengthM) {
                stillOccupied = true;
                aheadBackS = Math.max(0, cm.data.lengthM - (v.profile.lengthM - headInsideExit));
                aheadSpeed = v.speed;
              }
            } else {
              // Revert exit attempt cleanly and yield inside movement
              v.trail.shift();
              v.location = "movement";
              v.edgeIdx = prevEdgeIdx;
              v.lane = prevLane;
              v.movementIdx = prevMovIdx;
              v.s = prevS;
            }
          }

          if (!exitedCleanly) {
            v.boxStuckTicks += 1;
            // Hold safely inside movement at prevS (or edge of movement if physically clear)
            const holdS = Math.max(prevS, Math.min(cm.data.lengthM - 0.01, sNext));
            v.s = holdS;
            this.sampleVehiclePose(v, this.checkPose);
            if (
              !this.isPhysicalPoseClear(
                v.id,
                this.checkPose.x,
                this.checkPose.y,
                this.checkPose.ux,
                this.checkPose.uy,
                myHalfL,
                myHalfW,
                0.005,
              )
            ) {
              v.s = prevS;
              this.sampleVehiclePose(v, this.checkPose);
            }
            v.speed = 0;
            v.x = this.checkPose.x;
            v.y = this.checkPose.y;
            v.ux = this.checkPose.ux;
            v.uy = this.checkPose.uy;
            this.upsertVehicleInGrid(v);
            stillOccupied = true;
            aheadBackS = Math.max(0, v.s - v.profile.lengthM);
            aheadSpeed = 0;
          }
        } else {
          // Advancing inside the movement: verify 2D physical OBB clearance before committing sNext
          v.s = sNext;
          this.sampleVehiclePose(v, this.checkPose);
          if (
            this.isPhysicalPoseClear(
              v.id,
              this.checkPose.x,
              this.checkPose.y,
              this.checkPose.ux,
              this.checkPose.uy,
              myHalfL,
              myHalfW,
              0.005,
            )
          ) {
            v.speed = vNext;
          } else {
            const midS = prevS + (sNext - prevS) * 0.5;
            v.s = midS;
            this.sampleVehiclePose(v, this.checkPose);
            if (
              midS > prevS + 0.01 &&
              this.isPhysicalPoseClear(
                v.id,
                this.checkPose.x,
                this.checkPose.y,
                this.checkPose.ux,
                this.checkPose.uy,
                myHalfL,
                myHalfW,
                0.005,
              )
            ) {
              v.speed = (midS - prevS) / this.dtSec;
            } else {
              v.s = prevS;
              v.speed = 0;
              this.sampleVehiclePose(v, this.checkPose);
            }
          }
          this.pruneVehicleTrail(v);
          v.x = this.checkPose.x;
          v.y = this.checkPose.y;
          v.ux = this.checkPose.ux;
          v.uy = this.checkPose.uy;
          this.upsertVehicleInGrid(v);

          if (v.speed < 0.2) {
            v.boxStuckTicks += 1;
          } else {
            v.boxStuckTicks = 0;
          }
          stillOccupied = true;
          aheadBackS = Math.max(0, v.s - v.profile.lengthM);
          aheadSpeed = v.speed;
        }
      }

      if (!stillOccupied) {
        activeMovementsByNode.get(cm.nodeIdx)?.delete(cm.index);
      }
    }
  }

  private findLowestBackSpanOverlappingLat(
    spans: readonly SegmentSpan[],
    latMin: number,
    latMax: number,
  ): SegmentSpan | null {
    let lowest: SegmentSpan | null = null;
    for (let i = 0; i < spans.length; i++) {
      const sp = spans[i];
      if (!sp) continue;
      if (!lateralBandsOverlap(latMin, latMax, sp.latMin, sp.latMax)) continue;
      if (!lowest || sp.backS < lowest.backS) {
        lowest = sp;
      }
    }
    return lowest;
  }

  /**
   * Checks whether shifting `v` to `candidateLat` is strictly clear of every overlapping span
   * on the current lane (used for motorcycle side-filtering and squeezing past curb-parked cars).
   */
  private isLateralOffsetClear(
    v: VehicleInternal,
    candidateLat: number,
    settledSpans: readonly SegmentSpan[],
    remainingSpans: readonly SegmentSpan[],
    startIdx: number,
  ): boolean {
    const halfW = v.profile.widthM * 0.5;
    const cMin = candidateLat - halfW;
    const cMax = candidateLat + halfW;
    const myBackExact = v.s - v.profile.lengthM;
    const myBackPadded = myBackExact - HARD_MIN_GAP_M * 0.5;
    const myFrontPadded = v.s + HARD_MIN_GAP_M * 0.5;

    for (let i = 0; i < settledSpans.length; i++) {
      const sp = settledSpans[i];
      if (!sp || sp.vehicle === v) continue;
      // Stationary curb obstacles strictly ahead of `v.s` must NOT block `v` from starting its leftward pass slew;
      // longitudinal clamping already stops `v` before `sp.backS` until `v`'s lateral band clears `sp.latMin`.
      const overlapLong = sp.isObstacle
        ? sp.backS < v.s - 0.02 && sp.frontS > myBackExact + 0.02
        : sp.backS <= myFrontPadded && sp.frontS >= myBackPadded;
      if (overlapLong && lateralBandsOverlap(cMin, cMax, sp.latMin, sp.latMax)) {
        return false;
      }
    }
    for (let i = startIdx; i < remainingSpans.length; i++) {
      const sp = remainingSpans[i];
      if (!sp || sp.vehicle === v) continue;
      const overlapLong = sp.isObstacle
        ? sp.backS < v.s - 0.02 && sp.frontS > myBackExact + 0.02
        : sp.backS <= myFrontPadded && sp.frontS >= myBackPadded;
      if (overlapLong && lateralBandsOverlap(cMin, cMax, sp.latMin, sp.latMax)) {
        return false;
      }
    }
    return true;
  }

  private stepEdgeVehicles(
    edgeLaneSpans: Map<number, SegmentSpan[]>,
    movementSpans: Map<number, SegmentSpan[]>,
    activeMovementsByNode: Map<number, Set<number>>,
    justExitedMovementIds: ReadonlySet<number>,
    arrivedIds: Set<number>,
  ): void {
    const laneKeys = Array.from(edgeLaneSpans.keys()).sort((a, b) => a - b);

    for (let lk = 0; lk < laneKeys.length; lk++) {
      const key = laneKeys[lk];
      if (key === undefined) continue;
      const spans = edgeLaneSpans.get(key);
      if (!spans || spans.length === 0) continue;

      const edgeIdx = key >> 4;
      const edge = this.edges[edgeIdx];
      if (!edge) continue;

      // Exact post-update spans already settled ahead on this lane (handles multi-sublane passing cleanly!)
      const settledAhead: SegmentSpan[] = [];

      for (let i = 0; i < spans.length; i++) {
        const sp = spans[i];
        if (!sp) continue;

        if (sp.isTrailing || sp.isObstacle || !sp.vehicle) {
          settledAhead.push(sp);
          continue;
        }

        const v = sp.vehicle;
        const isFinalEdge = v.routePos >= v.routeEdgeIndices.length - 1;
        const finalArrivalS = Math.max(edge.entryOffsetS + 0.25, edge.stopLineS - 0.5);
        const halfW = v.profile.widthM * 0.5;

        if (justExitedMovementIds.has(v.id)) {
          if (isFinalEdge && v.s >= finalArrivalS) {
            arrivedIds.add(v.id);
            continue;
          }
          settledAhead.push({
            vehicle: v,
            obstacleId: 0,
            speed: v.speed,
            backS: v.s - v.profile.lengthM,
            frontS: v.s,
            latMin: v.lateralOffsetM - halfW,
            latMax: v.lateralOffsetM + halfW,
            isTrailing: false,
            isObstacle: false,
          });
          continue;
        }

        // 0. Decide deterministic lateral offset target:
        //    - Motorcycles side-filter along curb/shoulder edge past slow/stopped cars
        //    - Any vehicle blocked by a curb-parked car shifts smoothly left (capped within own lane on multi-lane roads)
        //    - Passing an active tricycle standby bay applies realistic curbside speed friction without blocking
        let filteringActive = false;
        let squeezingPastCurb = false;
        let passingStandbyBay = false;
        const distToStop = edge.stopLineS - v.s;
        const halfL = v.profile.lengthM * 0.5;

        if (this.enableLocalBehaviors && v.trail.length === 0) {
          // Scan settledAhead AND remaining spans behind v.s so rear-overhang clearance is retained past obstacles/cars
          let centeredAhead: SegmentSpan | null = null;
          let blockingCurbObstacle: SegmentSpan | null = null;
          let alreadyFilteringBeside = false;
          const myBackExact = v.s - v.profile.lengthM;

          for (let pass = 0; pass < 2; pass++) {
            const list = pass === 0 ? settledAhead : spans;
            const startK = pass === 0 ? 0 : i + 1;
            for (let k = startK; k < list.length; k++) {
              const asp = list[k];
              if (!asp || asp.vehicle === v) continue;
              if (asp.backS >= v.s - 0.5 && asp.backS - v.s < 22) {
                if (!centeredAhead || asp.backS < centeredAhead.backS) {
                  centeredAhead = asp;
                }
              }
              if (asp.isObstacle && asp.backS <= v.s + 24 && asp.frontS >= myBackExact - 2.2) {
                if (asp.latMin < halfW + 0.06) {
                  if (!blockingCurbObstacle || asp.backS < blockingCurbObstacle.backS) {
                    blockingCurbObstacle = asp;
                  }
                } else {
                  passingStandbyBay = true;
                }
              } else if (
                v.lateralOffsetM > 0.25 &&
                !asp.isObstacle &&
                asp.backS <= v.s + 1.2 &&
                asp.frontS >= myBackExact - 0.6 &&
                lateralBandsOverlap(-halfW - 0.15, halfW + 0.15, asp.latMin, asp.latMax)
              ) {
                alreadyFilteringBeside = true;
              }
            }
          }

          if (blockingCurbObstacle !== null && distToStop > 2.5) {
            // Compute minimal safe leftward squeeze offset, capped inside own lane on multi-lane roads
            const neededLat = blockingCurbObstacle.latMin - halfW - 0.14;
            const laneSafeLeft =
              edge.data.lanes > 1
                ? Math.min(0, -(edge.data.laneWidthM * 0.5 - halfW - 0.06))
                : -0.92;
            if (neededLat >= laneSafeLeft - 0.02) {
              v.targetLateralOffsetM = Math.max(laneSafeLeft, Math.min(-0.35, neededLat));
              squeezingPastCurb = true;
            } else {
              // Too wide to squeeze past inside a multi-lane curb lane without encroaching lane 1; let MOBIL change lanes
              v.targetLateralOffsetM = 0;
            }
          } else if (v.profile.canSideFilter && edge.data.laneWidthM >= 2.8) {
            const leadLeavesFilterRoom =
              centeredAhead !== null && centeredAhead.latMax < SIDE_FILTER_LAT_M - halfW - 0.1;
            // Side by side, two vehicles touch on a bend and wedge, so filter only on straight road
            const nearBend = edge.bendS.some((b) => b > v.s - 9 && b < v.s + 25);
            const slowAhead =
              !nearBend &&
              distToStop > 11.0 &&
              centeredAhead !== null &&
              !centeredAhead.isObstacle &&
              centeredAhead.speed < 4.0 &&
              leadLeavesFilterRoom &&
              lateralBandsOverlap(-halfW, halfW, centeredAhead.latMin, centeredAhead.latMax);

            if (slowAhead || alreadyFilteringBeside) {
              // Stay completely outside the centered car's lateral band while beside it (never slew halfway in front of it!)
              v.targetLateralOffsetM = SIDE_FILTER_LAT_M;
              filteringActive = true;
            } else {
              v.targetLateralOffsetM = 0;
            }
          } else {
            v.targetLateralOffsetM = 0;
          }

          // Slew lateral offset smoothly ONLY when BOTH lane spans AND true 2D physical OBB are strictly clear.
          // If a filtering motorcycle started merging toward 0 and a centered vehicle crept beside it,
          // step back out to SIDE_FILTER_LAT_M instead of freezing halfway (lat ~0.96 m) in the car's lane!
          const returningFromFilter =
            v.profile.canSideFilter && v.lateralOffsetM > 0.12 && v.targetLateralOffsetM === 0;
          if (returningFromFilter && !this.isLateralOffsetClear(v, 0, settledAhead, spans, i + 1)) {
            v.targetLateralOffsetM = SIDE_FILTER_LAT_M;
          }
          const latDelta = v.targetLateralOffsetM - v.lateralOffsetM;
          if (Math.abs(latDelta) > 0.01) {
            const stepLat =
              Math.sign(latDelta) * Math.min(Math.abs(latDelta), LATERAL_SLEW_MPS * this.dtSec);
            const nextLat = v.lateralOffsetM + stepLat;
            if (this.isLateralOffsetClear(v, nextLat, settledAhead, spans, i + 1)) {
              const prevLat = v.lateralOffsetM;
              v.lateralOffsetM = nextLat;
              this.sampleVehiclePose(v, this.checkPose);
              if (
                this.isPhysicalPoseClear(
                  v.id,
                  this.checkPose.x,
                  this.checkPose.y,
                  this.checkPose.ux,
                  this.checkPose.uy,
                  halfL,
                  halfW,
                  0.005,
                )
              ) {
                v.x = this.checkPose.x;
                v.y = this.checkPose.y;
                v.ux = this.checkPose.ux;
                v.uy = this.checkPose.uy;
                this.upsertVehicleInGrid(v);
              } else {
                v.lateralOffsetM = prevLat;
              }
            }
          }
        } else {
          v.targetLateralOffsetM = 0;
          if (Math.abs(v.lateralOffsetM) > 0.01) {
            const stepLat =
              -Math.sign(v.lateralOffsetM) *
              Math.min(Math.abs(v.lateralOffsetM), LATERAL_SLEW_MPS * this.dtSec);
            const prevLat = v.lateralOffsetM;
            const nextLat = Math.abs(prevLat + stepLat) < 0.01 ? 0 : prevLat + stepLat;
            if (this.isLateralOffsetClear(v, nextLat, settledAhead, spans, i + 1)) {
              v.lateralOffsetM = nextLat;
              this.sampleVehiclePose(v, this.checkPose);
              if (
                this.isPhysicalPoseClear(
                  v.id,
                  this.checkPose.x,
                  this.checkPose.y,
                  this.checkPose.ux,
                  this.checkPose.uy,
                  halfL,
                  halfW,
                  0.005,
                )
              ) {
                v.x = this.checkPose.x;
                v.y = this.checkPose.y;
                v.ux = this.checkPose.ux;
                v.uy = this.checkPose.uy;
                this.upsertVehicleInGrid(v);
              } else {
                v.lateralOffsetM = prevLat;
              }
            }
          }
        }

        const curLatMin = v.lateralOffsetM - halfW;
        const curLatMax = v.lateralOffsetM + halfW;

        const baseParams = this.idmParamsFor(v, edge);
        // Cap speed cautiously while side-filtering, squeezing past a parked vehicle, or passing a standby bay
        const params: IdmParams =
          filteringActive || squeezingPastCurb || passingStandbyBay
            ? {
                ...baseParams,
                v0: Math.min(baseParams.v0, squeezingPastCurb ? 5.2 : filteringActive ? 6.2 : 6.8),
              }
            : baseParams;

        // 1. Find nearest physical leader ahead in overlapping 2D lateral band!
        let bestAcc = computeIdmAcceleration(v.speed, params, null, 0);
        let hardMaxS = edge.stopLineS;
        // Keep side-filtering motorcycles behind the stop-line merge pocket so centered vehicles
        // at the stop line always discharge cleanly and open the merge lane back to center.
        if (v.lateralOffsetM > 0.12 && !isFinalEdge) {
          let holdS = edge.stopLineS - 3.5;
          for (const b of edge.bendS) if (b > v.s && b - 5 < holdS) holdS = b - 5;
          const filterStopS = Math.max(v.s, holdS);
          if (filterStopS < hardMaxS) {
            hardMaxS = filterStopS;
            const gapToMerge = filterStopS - v.s;
            const accMerge = computeIdmAcceleration(v.speed, params, gapToMerge, 0);
            if (accMerge < bestAcc) bestAcc = accMerge;
          }
        }
        let nearestLeader: SegmentSpan | null = null;
        let hasAnyTrailingOnApproach = false;

        for (let ai = 0; ai < settledAhead.length; ai++) {
          const asp = settledAhead[ai];
          if (!asp) continue;
          if (asp.isTrailing && lateralBandsOverlap(curLatMin, curLatMax, asp.latMin, asp.latMax)) {
            hasAnyTrailingOnApproach = true;
          }
          if (!lateralBandsOverlap(curLatMin, curLatMax, asp.latMin, asp.latMax)) continue;
          if (asp.frontS >= v.s - 0.05) {
            if (!nearestLeader || asp.backS < nearestLeader.backS) {
              nearestLeader = asp;
            }
          }
        }

        if (nearestLeader !== null) {
          const gap = nearestLeader.backS - v.s;
          const accFollow = computeIdmAcceleration(v.speed, params, gap, nearestLeader.speed);
          if (accFollow < bestAcc) bestAcc = accFollow;
          const maxBehindLeader = nearestLeader.backS - HARD_MIN_GAP_M;
          if (maxBehindLeader < hardMaxS) hardMaxS = maxBehindLeader;
        }

        // 1a. Stop before a crossing place that someone is using or about to use
        const peopleStopM = this.stopForPeople(v);
        const stopsBeforeLine = v.s + peopleStopM <= edge.stopLineS;
        if (peopleStopM < Infinity) {
          const accPeople = computeIdmAcceleration(v.speed, params, peopleStopM + 1, 0);
          if (stopsBeforeLine && accPeople < bestAcc) bestAcc = accPeople;
          if (stopsBeforeLine) hardMaxS = Math.min(hardMaxS, v.s + peopleStopM);
        }

        // 1b. Planned curbside passenger boarding/alighting stop (strictly lane 0 and curb-aligned)
        let loadingPassengers = false;
        if (
          this.people &&
          v.plannedStopS < 0 &&
          !v.stopCompletedOnEdge &&
          v.id % 10 === this.tick % 10
        )
          this.planRiderStop(v, edge, this.people, false);
        if (v.plannedStopS > 0 && v.lane !== 0) {
          v.plannedStopS = -1;
          v.stopDwellTicks = 0;
        }
        if (
          v.lane === 0 &&
          v.plannedStopS > 0 &&
          !v.stopCompletedOnEdge &&
          Math.abs(v.lateralOffsetM) <= 0.35
        ) {
          const distToCurbStop = v.plannedStopS - v.s;
          if (distToCurbStop <= 2.5 && v.speed < 0.8) {
            loadingPassengers = true;
            if (this.people && v.boarding < 0) this.beginCurbStop(v, this.people);
            bestAcc = -v.profile.bComf;
            hardMaxS = Math.min(hardMaxS, Math.max(v.s, v.plannedStopS));
            v.stopDwellTicks -= 1;
            if (v.stopDwellTicks <= 0) {
              v.stopCompletedOnEdge = true;
              v.plannedStopS = -1;
              if (this.people && v.boarding > 0) {
                this.people.finishBoarding(v.id);
                v.passengers += v.boarding;
                v.boarding = 0;
              }
              loadingPassengers = false;
            }
          } else if (distToCurbStop > 0 && distToCurbStop < 32) {
            const accStop = computeIdmAcceleration(v.speed, params, distToCurbStop, 0);
            if (accStop < bestAcc) bestAcc = accStop;
            if (v.plannedStopS < hardMaxS) hardMaxS = v.plannedStopS;
          }
        }

        // 2. Intersection entry check (only on non-final edges, requiring legal lane & centered alignment)
        let chosenMovement: CompiledMovement | null = null;
        let canEnterJunction = false;
        let waitingAtSignal = false;
        let wrongLaneBlocked = false;
        let signalAllowed = false;

        if (!isFinalEdge) {
          const nextEdgeIdx = v.routeEdgeIndices[v.routePos + 1];
          const nextEdgeClosed =
            nextEdgeIdx !== undefined && (this.edges[nextEdgeIdx]?.closed ?? false);
          if (nextEdgeIdx !== undefined && !nextEdgeClosed) {
            chosenMovement = this.pickLegalMovement(edgeIdx, v.lane, nextEdgeIdx);
            if (!chosenMovement) {
              wrongLaneBlocked = true;
            }
          } else if (nextEdgeClosed) {
            wrongLaneBlocked = true;
          }

          let boxBlocked = true;
          let tailInMov: SegmentSpan | null = null;

          if (chosenMovement) {
            const node = this.nodes[edge.toNodeIdx];
            const peopleAhead = peopleStopM < Infinity;
            signalAllowed =
              node?.control === "signal"
                ? this.signals.isMovementGreen(edge.toNodeIdx, chosenMovement.data.id)
                : true;

            if (!signalAllowed) {
              waitingAtSignal = true;
            } else {
              boxBlocked =
                peopleAhead ||
                !this.isJunctionBoxClear(
                  chosenMovement,
                  v,
                  halfW,
                  edgeLaneSpans,
                  activeMovementsByNode,
                  0,
                );
              const sameMovSpans = movementSpans.get(chosenMovement.index);
              tailInMov =
                sameMovSpans && sameMovSpans.length > 0
                  ? this.findLowestBackSpanOverlappingLat(sameMovSpans, -halfW, halfW)
                  : null;
              const movClear = tailInMov === null || tailInMov.backS >= HARD_MIN_GAP_M;
              const approachClear = nearestLeader === null && !hasAnyTrailingOnApproach;
              const centeredForEntry = Math.abs(v.lateralOffsetM) <= 0.12;
              canEnterJunction =
                !boxBlocked && movClear && approachClear && centeredForEntry && !loadingPassengers;
            }
          }

          if (
            !boxBlocked &&
            chosenMovement &&
            nearestLeader === null &&
            !hasAnyTrailingOnApproach &&
            Math.abs(v.lateralOffsetM) <= 0.12 &&
            !loadingPassengers
          ) {
            if (tailInMov !== null) {
              const gapToMovTail = edge.stopLineS - v.s + tailInMov.backS;
              const accMovFollow = computeIdmAcceleration(
                v.speed,
                params,
                gapToMovTail,
                tailInMov.speed,
              );
              if (accMovFollow < bestAcc) bestAcc = accMovFollow;
              const maxBehindMovTail = canEnterJunction
                ? edge.stopLineS + tailInMov.backS - HARD_MIN_GAP_M
                : Math.min(edge.stopLineS, edge.stopLineS + tailInMov.backS - HARD_MIN_GAP_M);
              hardMaxS = Math.max(
                v.s,
                Math.min(edge.stopLineS + chosenMovement.data.lengthM - 0.05, maxBehindMovTail),
              );
            } else {
              hardMaxS = edge.stopLineS + chosenMovement.data.lengthM - 0.05;
              const toEdge = this.edges[chosenMovement.toEdgeIdx];
              if (toEdge) {
                const toLane = Math.min(toEdge.data.lanes - 1, chosenMovement.data.toLane);
                const exitSpans = edgeLaneSpans.get((chosenMovement.toEdgeIdx << 4) | toLane);
                const tailOnExit =
                  exitSpans && exitSpans.length > 0
                    ? this.findLowestBackSpanOverlappingLat(exitSpans, -halfW, halfW)
                    : null;
                if (tailOnExit) {
                  const gapToExit =
                    edge.stopLineS -
                    v.s +
                    chosenMovement.data.lengthM +
                    (tailOnExit.backS - toEdge.entryOffsetS);
                  const accExitFollow = computeIdmAcceleration(
                    v.speed,
                    params,
                    gapToExit,
                    tailOnExit.speed,
                  );
                  if (accExitFollow < bestAcc) bestAcc = accExitFollow;
                }
              }
            }
          } else {
            const gapToStop = edge.stopLineS - v.s;
            const accStop = computeIdmAcceleration(v.speed, params, gapToStop, 0);
            if (accStop < bestAcc) bestAcc = accStop;
            if (edge.stopLineS < hardMaxS) hardMaxS = edge.stopLineS;
          }
        }

        // 3. Integrate speed & position
        const prevS = v.s;
        let vNext = v.speed + bestAcc * this.dtSec;
        if (vNext < 0) vNext = 0;
        const ds = Math.max(0, 0.5 * (v.speed + vNext) * this.dtSec);
        let sNext = prevS + ds;

        if (sNext > hardMaxS) {
          sNext = Math.max(prevS, hardMaxS);
          vNext = Math.max(0, (sNext - prevS) / this.dtSec);
        }

        v.accel = bestAcc;
        v.speed = vNext;
        v.s = sNext;

        if (v.speed < 0.6 && !loadingPassengers) {
          v.totalWaitTicks += 1;
          if (!waitingAtSignal) {
            v.edgeWaitTicks += 1;
            if (v.speed < 0.25) {
              v.stuckTicks += 1;
            }
          } else {
            v.edgeWaitTicks = 0;
          }
          if (wrongLaneBlocked && edge.stopLineS - v.s < 14) {
            v.wrongLaneWaitTicks += 1;
          } else {
            v.wrongLaneWaitTicks = 0;
          }

          if (!isFinalEdge) {
            // Wrong-lane escape reroute is always allowed so trapped vehicles keep flowing without deletion
            if (wrongLaneBlocked && v.wrongLaneWaitTicks >= WRONG_LANE_REROUTE_TICKS) {
              this.tryLocalReroute(v, edge, true);
              v.wrongLaneWaitTicks = 0;
            } else if (
              !waitingAtSignal &&
              v.rerouteCount < MAX_REROUTES_PER_TRIP &&
              v.edgeWaitTicks >= REROUTE_WAIT_THRESHOLD_TICKS
            ) {
              this.tryLocalReroute(v, edge, false);
            }
          }
        } else {
          v.edgeWaitTicks = 0;
          v.wrongLaneWaitTicks = 0;
          if (v.speed >= 0.8) {
            v.stuckTicks = 0;
          }
        }

        let flags = VehicleStateFlags.None;
        if (bestAcc < -0.8) flags |= VehicleStateFlags.Braking;
        if (waitingAtSignal && edge.stopLineS - v.s < 18)
          flags |= VehicleStateFlags.WaitingAtSignal;
        if (peopleStopM < Infinity) flags |= VehicleStateFlags.YieldingToPeople;
        if (v.rerouteCount > 0) flags |= VehicleStateFlags.Rerouted;
        if (loadingPassengers) {
          flags |=
            v.type === VehicleTypeCode.Jeepney
              ? VehicleStateFlags.LoadingPassengers
              : VehicleStateFlags.StandbyAtStation;
        }
        if (filteringActive && v.lateralOffsetM > 0.45) flags |= VehicleStateFlags.SideFiltering;
        v.stateFlags = flags;

        // 4. Genuine destination arrival BEFORE stopLineS (or the end of a route cut short by closures)
        if (isFinalEdge && v.s >= finalArrivalS) {
          arrivedIds.add(v.id);
          continue;
        }

        // 5. Junction box entry across stopLineS
        if (!isFinalEdge && v.s > edge.stopLineS) {
          if (!canEnterJunction || !chosenMovement || !signalAllowed) {
            this.redLightViolations += 1;
            v.s = Math.min(prevS, edge.stopLineS);
            v.speed = 0;
            this.updateVehiclePose(v);
            this.upsertVehicleInGrid(v);
            settledAhead.push({
              vehicle: v,
              obstacleId: 0,
              speed: 0,
              backS: v.s - v.profile.lengthM,
              frontS: v.s,
              latMin: curLatMin,
              latMax: curLatMax,
              isTrailing: false,
              isObstacle: false,
            });
            continue;
          }

          const excess = Math.min(chosenMovement.data.lengthM - 0.05, v.s - edge.stopLineS);
          const enteredS = excess > 0.01 ? excess : 0.01;
          const entryLateral = v.lateralOffsetM;
          const entryTrailSeg: TrailSegment = {
            kind: "edge",
            edgeIdx: v.edgeIdx,
            lane: v.lane,
            entryS: edge.entryOffsetS,
            exitS: edge.stopLineS,
            lateralOffsetM: entryLateral,
          };

          // Verify true 2D physical OBB clearance at entry AND across the full movement polyline
          // before committing stop-line crossing so vehicles never lock mid-box against a protruding queue
          v.trail.unshift(entryTrailSeg);
          v.location = "movement";
          v.movementIdx = chosenMovement.index;
          v.s = enteredS;
          v.lateralOffsetM = 0;
          this.sampleVehiclePose(v, this.checkPose);
          let entryClear = this.isPhysicalPoseClear(
            v.id,
            this.checkPose.x,
            this.checkPose.y,
            this.checkPose.ux,
            this.checkPose.uy,
            halfL,
            halfW,
            0.005,
          );
          // Lookahead across the box only rejects STOPPED/crawling blockers (< 1.5 m/s) so moving platoons
          // maintain full green-phase saturation flow (1,500-2,000 veh/hr/lane) without mid-box lockups.
          if (entryClear) {
            const probes = Math.max(2, Math.ceil(chosenMovement.data.lengthM / 2));
            for (let cp = 1; cp <= probes && entryClear; cp++) {
              const probeS = (chosenMovement.data.lengthM * cp) / probes;
              samplePolylinePose(
                chosenMovement.data.points,
                chosenMovement.data.segLengths,
                chosenMovement.data.segUnits,
                probeS,
                0,
                this.scratchPose,
              );
              if (
                !this.isPhysicalPoseClear(
                  v.id,
                  this.scratchPose.x,
                  this.scratchPose.y,
                  this.scratchPose.ux,
                  this.scratchPose.uy,
                  halfL,
                  halfW,
                  0.005,
                  1.5,
                )
              ) {
                entryClear = false;
              }
            }
          }

          if (!entryClear) {
            // Yield cleanly behind stopLineS until physical intersection clearance opens (NOT a red-light run)
            v.trail.shift();
            v.location = "edge";
            v.movementIdx = -1;
            v.lateralOffsetM = entryLateral;
            v.s = Math.min(prevS, edge.stopLineS);
            v.speed = 0;
            this.updateVehiclePose(v);
            this.upsertVehicleInGrid(v);
            settledAhead.push({
              vehicle: v,
              obstacleId: 0,
              speed: 0,
              backS: v.s - v.profile.lengthM,
              frontS: v.s,
              latMin: curLatMin,
              latMax: curLatMax,
              isTrailing: false,
              isObstacle: false,
            });
            continue;
          }

          this.lastTickCrossings.push({
            vehicleId: v.id,
            nodeIdx: chosenMovement.nodeIdx,
            movementId: chosenMovement.data.id,
            vehicleLane: v.lane,
            movementFromLane: chosenMovement.data.fromLane,
            signalWasGreen: signalAllowed,
          });

          v.targetLateralOffsetM = 0;
          v.plannedStopS = -1;
          v.stopDwellTicks = 0;
          v.stateFlags = VehicleStateFlags.InIntersection;
          this.pruneVehicleTrail(v);
          v.x = this.checkPose.x;
          v.y = this.checkPose.y;
          v.ux = this.checkPose.ux;
          v.uy = this.checkPose.uy;
          this.upsertVehicleInGrid(v);

          let mSpans = movementSpans.get(chosenMovement.index);
          if (!mSpans) {
            mSpans = [];
            movementSpans.set(chosenMovement.index, mSpans);
          }
          mSpans.push({
            vehicle: v,
            obstacleId: 0,
            speed: v.speed,
            backS: Math.max(0, v.s - v.profile.lengthM),
            frontS: v.s,
            latMin: -halfW,
            latMax: halfW,
            isTrailing: false,
            isObstacle: false,
          });

          let activeSet = activeMovementsByNode.get(chosenMovement.nodeIdx);
          if (!activeSet) {
            activeSet = new Set<number>();
            activeMovementsByNode.set(chosenMovement.nodeIdx, activeSet);
          }
          activeSet.add(chosenMovement.index);
          this.reserveBeyondKeepClear(v);

          // Retain trailing rear overhang in settledAhead at its exact approach lateral band
          const rearOverhangOnEdge = edge.stopLineS - (v.profile.lengthM - enteredS);
          if (rearOverhangOnEdge < edge.stopLineS) {
            settledAhead.push({
              vehicle: v,
              obstacleId: 0,
              speed: v.speed,
              backS: Math.max(edge.entryOffsetS, rearOverhangOnEdge),
              frontS: edge.stopLineS,
              latMin: entryLateral - halfW,
              latMax: entryLateral + halfW,
              isTrailing: true,
              isObstacle: false,
            });
          }
          continue;
        }

        // 6. Normal forward advance along edge: enforce true 2D physical OBB separation (curved bends, adjacent lanes)
        if (v.s > prevS + 1e-6) {
          this.sampleVehiclePose(v, this.checkPose);
          if (
            !this.isPhysicalPoseClear(
              v.id,
              this.checkPose.x,
              this.checkPose.y,
              this.checkPose.ux,
              this.checkPose.uy,
              halfL,
              halfW,
              0.005,
            )
          ) {
            const midS = prevS + (v.s - prevS) * 0.5;
            v.s = midS;
            this.sampleVehiclePose(v, this.checkPose);
            if (
              midS > prevS + 0.01 &&
              this.isPhysicalPoseClear(
                v.id,
                this.checkPose.x,
                this.checkPose.y,
                this.checkPose.ux,
                this.checkPose.uy,
                halfL,
                halfW,
                0.005,
              )
            ) {
              v.speed = (midS - prevS) / this.dtSec;
            } else {
              // On tight two-way bends, try hugging slightly right (+0.35 / +0.65 m toward curb, OBB-verified)
              // so opposing vehicles glide past each other instead of locking nose-to-nose.
              let resolvedByHug = false;
              if (nearestLeader === null && v.lane === 0) {
                const origLat = v.lateralOffsetM;
                const candLats = [origLat + 0.35, origLat + 0.68];
                for (let cl = 0; cl < candLats.length; cl++) {
                  const tryLat = candLats[cl];
                  if (tryLat === undefined || tryLat > 0.95) continue;
                  if (!this.isLateralOffsetClear(v, tryLat, settledAhead, spans, i + 1)) continue;
                  v.lateralOffsetM = tryLat;
                  v.s = midS > prevS + 0.01 ? midS : Math.min(edge.stopLineS, prevS + 0.08);
                  this.sampleVehiclePose(v, this.checkPose);
                  if (
                    this.isPhysicalPoseClear(
                      v.id,
                      this.checkPose.x,
                      this.checkPose.y,
                      this.checkPose.ux,
                      this.checkPose.uy,
                      halfL,
                      halfW,
                      0.005,
                    )
                  ) {
                    v.speed = Math.max(0.5, (v.s - prevS) / this.dtSec);
                    resolvedByHug = true;
                    break;
                  }
                }
                if (!resolvedByHug) {
                  v.lateralOffsetM = origLat;
                }
              }
              if (!resolvedByHug) {
                v.s = prevS;
                v.speed = 0;
                this.sampleVehiclePose(v, this.checkPose);
              }
            }
          }
          this.pruneVehicleTrail(v);
          v.x = this.checkPose.x;
          v.y = this.checkPose.y;
          v.ux = this.checkPose.ux;
          v.uy = this.checkPose.uy;
          this.upsertVehicleInGrid(v);
        }

        const finalLatMin = v.lateralOffsetM - halfW;
        const finalLatMax = v.lateralOffsetM + halfW;
        settledAhead.push({
          vehicle: v,
          obstacleId: 0,
          speed: v.speed,
          backS: v.s - v.profile.lengthM,
          frontS: v.s,
          latMin: finalLatMin,
          latMax: finalLatMax,
          isTrailing: false,
          isObstacle: false,
        });
      }
    }
  }

  private pickLegalMovement(
    edgeIdx: number,
    lane: number,
    nextEdgeIdx: number,
  ): CompiledMovement | null {
    return this.movementByExactLane.get(`${edgeIdx}:${lane}:${nextEdgeIdx}`) ?? null;
  }

  /** Reserves the junction after a keep-clear link for a vehicle on that link or heading onto it. */
  private reserveBeyondKeepClear(v: VehicleInternal): void {
    const cm = v.location === "movement" ? this.movements[v.movementIdx] : undefined;
    const link = this.edges[cm ? cm.toEdgeIdx : v.edgeIdx];
    if (!link?.keepClear) return;
    const nextEdgeIdx = v.routeEdgeIndices[v.routePos + (cm ? 2 : 1)];
    if (nextEdgeIdx === undefined) return;
    const lane = cm ? Math.min(link.data.lanes - 1, cm.data.toLane) : v.lane;
    const next = this.pickLegalMovement(link.index, lane, nextEdgeIdx);
    if (!next) return;
    const entry = { vehicleId: v.id, movIdx: next.index };
    const list = this.keepClearReservations.get(next.nodeIdx);
    if (list) list.push(entry);
    else this.keepClearReservations.set(next.nodeIdx, [entry]);
  }

  private isJunctionBoxClear(
    cm: CompiledMovement,
    v: VehicleInternal,
    vehicleHalfW: number,
    edgeLaneSpans: Map<number, SegmentSpan[]>,
    activeMovementsByNode: Map<number, Set<number>>,
    depth = 0,
  ): boolean {
    const activeSet = activeMovementsByNode.get(cm.nodeIdx);
    if (activeSet) {
      for (const otherIdx of activeSet) {
        if (otherIdx === cm.index) continue;
        if (cm.conflictsWithIdx.has(otherIdx)) {
          return false;
        }
      }
    }

    const reservations = this.keepClearReservations.get(cm.nodeIdx);
    if (reservations) {
      const own = reservations.some((res) => res.vehicleId === v.id);
      for (const res of reservations) {
        if (res.vehicleId === v.id || !cm.conflictsWithIdx.has(res.movIdx)) continue;
        // Two holders (e.g. after a reroute on the link) yield by age, so they cannot block each other
        if (!own || res.vehicleId < v.id) return false;
      }
    }

    const toEdge = this.edges[cm.toEdgeIdx];
    if (!toEdge) return false;
    const toLane = Math.min(toEdge.data.lanes - 1, cm.data.toLane);
    const exitSpans = edgeLaneSpans.get((cm.toEdgeIdx << 4) | toLane);
    const vehicleLengthM = v.profile.lengthM;
    const usableExitM = toEdge.stopLineS - toEdge.entryOffsetS;

    if (exitSpans && exitSpans.length > 0) {
      const tailOnExit = this.findLowestBackSpanOverlappingLat(
        exitSpans,
        -vehicleHalfW,
        vehicleHalfW,
      );
      if (tailOnExit && tailOnExit.speed < 3.0) {
        const rawUsable = Math.max(HARD_MIN_GAP_M + 1.2, usableExitM - 0.5);
        // Include IDM standstill gap `v.profile.s0` so a vehicle stopping behind a queue clears
        // `toEdge.entryOffsetS` completely instead of dangling its rear bumper inside the box.
        const idmBodyRoom = vehicleLengthM + v.profile.s0 + HARD_MIN_GAP_M;
        const neededClearance =
          rawUsable < 20
            ? Math.min(rawUsable - 0.15, idmBodyRoom)
            : Math.min(rawUsable * 0.85, idmBodyRoom + 0.4);
        const crosswalkM = this.exitCrosswalkM[toEdge.index] ?? 0;
        const keepFree = rawUsable - crosswalkM > 20 ? crosswalkM : 0;
        if (tailOnExit.backS - toEdge.entryOffsetS - keepFree < neededClearance) {
          return false;
        }
      }
    }

    // Yellow-Box Short-Stub Spillback Guard ("Keep Intersection Open"):
    // When `toEdge` is an ultra-short dual-node median/offset stub too short to hold the vehicle's
    // body without dangling its tail inside `cm`, verify the downstream junction past `toEdge` is
    // also open before pulling onto the stub.
    if (depth < 2 && (toEdge.keepClear || usableExitM < vehicleLengthM + v.profile.s0 + 0.5)) {
      const nextRouteEdgeIdx = v.routeEdgeIndices[v.routePos + 2 + depth];
      if (nextRouteEdgeIdx !== undefined) {
        // If someone stopped is already sitting on this short stub, don't pile behind them inside the box
        if (exitSpans && exitSpans.length > 0) {
          const tailOnExit = this.findLowestBackSpanOverlappingLat(
            exitSpans,
            -vehicleHalfW,
            vehicleHalfW,
          );
          if (tailOnExit && tailOnExit.speed < 2.0) {
            return false;
          }
        }
        const nextMov = this.pickLegalMovement(cm.toEdgeIdx, toLane, nextRouteEdgeIdx);
        if (nextMov) {
          const curNode = this.nodes[cm.nodeIdx];
          const nextNode = this.nodes[toEdge.toNodeIdx];
          if (
            nextNode?.control === "signal" &&
            (toEdge.keepClear ||
              curNode?.control !== "signal" ||
              usableExitM < vehicleLengthM * 0.85) &&
            !this.signals.isMovementGreen(toEdge.toNodeIdx, nextMov.data.id)
          ) {
            return false;
          }
          if (
            !this.isJunctionBoxClear(
              nextMov,
              v,
              vehicleHalfW,
              edgeLaneSpans,
              activeMovementsByNode,
              depth + 1,
            )
          ) {
            return false;
          }
        }
      }
    }

    return true;
  }

  private tryLocalReroute(
    v: VehicleInternal,
    currentEdge: CompiledEdge,
    strictCurrentLaneOnly: boolean,
  ): void {
    const blockedNextEdge = v.routeEdgeIndices[v.routePos + 1];
    if (blockedNextEdge === undefined) return;

    const prevPenalty = v.knownPenalties.get(blockedNextEdge) ?? 1.0;
    v.knownPenalties.set(blockedNextEdge, prevPenalty * 4.0);
    v.edgeWaitTicks = 0;

    const reroutePenalties = new Map(v.knownPenalties);
    const outEdges = this.outgoingByNode[currentEdge.toNodeIdx] ?? [];
    for (let i = 0; i < outEdges.length; i++) {
      const outIdx = outEdges[i];
      if (outIdx === undefined) continue;
      const hasLegal = strictCurrentLaneOnly
        ? this.movementByExactLane.has(`${currentEdge.index}:${v.lane}:${outIdx}`)
        : this.movementsByEdgePair.has(`${currentEdge.index}:${outIdx}`);
      if (!hasLegal) {
        reroutePenalties.set(outIdx, 1e9);
      }
    }

    const routeEdges = v.type === VehicleTypeCode.Bus ? this.arterialEdges : this.edges;
    const newTail = findRoute(
      this.nodes.length,
      this.outgoingByNode,
      routeEdges,
      currentEdge.toNodeIdx,
      v.destNodeIdx,
      reroutePenalties,
      this.seed,
      v.id,
    );

    if (
      newTail &&
      newTail.length > 0 &&
      newTail[0] !== undefined &&
      newTail[0] !== blockedNextEdge
    ) {
      const firstLegOk = strictCurrentLaneOnly
        ? this.movementByExactLane.has(`${currentEdge.index}:${v.lane}:${newTail[0]}`)
        : this.movementsByEdgePair.has(`${currentEdge.index}:${newTail[0]}`);
      if (firstLegOk) {
        const prefix = v.routeEdgeIndices.slice(0, v.routePos + 1);
        v.routeEdgeIndices = prefix.concat(newTail);
        v.rerouteCount += 1;
        this.totalReroutes += 1;
        return;
      }
    }
    // Count failed reroute attempts too so a vehicle with no alternate legal exit stops spinning
    v.rerouteCount += 1;
  }

  private sampleVehiclePose(v: VehicleInternal, pose: SampledPose): void {
    const halfLen = v.profile.lengthM * 0.5;

    if (v.location === "edge") {
      const edge = this.edges[v.edgeIdx];
      if (!edge) return;
      const headInSeg = v.trail.length > 0 ? v.s - edge.entryOffsetS : v.s;
      if (headInSeg >= halfLen || v.trail.length === 0) {
        const rightOff =
          laneRightOffset(v.lane, edge.data.lanes, edge.data.laneWidthM, edge.data.oneway) +
          v.lateralOffsetM;
        const centerS = Math.max(0, v.s - halfLen);
        samplePolylinePose(
          edge.data.points,
          edge.data.segLengths,
          edge.data.segUnits,
          centerS,
          rightOff,
          pose,
        );
      } else {
        this.sampleAlongTrail(v.trail, halfLen - Math.max(0, headInSeg), pose, v.lateralOffsetM);
      }
    } else {
      const cm = this.movements[v.movementIdx];
      if (!cm) return;
      if (v.s >= halfLen || v.trail.length === 0) {
        const centerS = Math.max(0, v.s - halfLen);
        samplePolylinePose(cm.data.points, cm.data.segLengths, cm.data.segUnits, centerS, 0, pose);
      } else {
        this.sampleAlongTrail(v.trail, halfLen - Math.max(0, v.s), pose, 0);
      }
    }
  }

  private updateVehiclePose(v: VehicleInternal): void {
    this.sampleVehiclePose(v, this.scratchPose);
    v.x = this.scratchPose.x;
    v.y = this.scratchPose.y;
    v.ux = this.scratchPose.ux;
    v.uy = this.scratchPose.uy;
  }

  private sampleAlongTrail(
    trail: readonly TrailSegment[],
    backDistM: number,
    out: SampledPose,
    movementRightOff = 0,
  ): void {
    let rem = backDistM;
    for (let i = 0; i < trail.length; i++) {
      const seg = trail[i];
      if (!seg) break;
      if (seg.kind === "edge") {
        const edge = this.edges[seg.edgeIdx];
        if (!edge) continue;
        const spanLen = Math.max(0, seg.exitS - seg.entryS);
        if (rem <= spanLen || i === trail.length - 1) {
          const sampleS = Math.max(0, seg.exitS - rem);
          const rightOff =
            laneRightOffset(seg.lane, edge.data.lanes, edge.data.laneWidthM, edge.data.oneway) +
            seg.lateralOffsetM;
          samplePolylinePose(
            edge.data.points,
            edge.data.segLengths,
            edge.data.segUnits,
            sampleS,
            rightOff,
            out,
          );
          return;
        }
        rem -= spanLen;
      } else {
        const cm = this.movements[seg.movementIdx];
        if (!cm) continue;
        if (rem <= seg.lengthM || i === trail.length - 1) {
          const sampleS = Math.max(0, seg.lengthM - rem);
          samplePolylinePose(
            cm.data.points,
            cm.data.segLengths,
            cm.data.segUnits,
            sampleS,
            movementRightOff,
            out,
          );
          return;
        }
        rem -= seg.lengthM;
      }
    }
  }

  /** Crosswalks and stop lines exactly where this run uses them. */
  getStreetPaint(): StreetPaint {
    const crosswalks = this.walkSites.filter((s) => s.marked);
    const stops = new Set<number>();
    for (const s of crosswalks) {
      if (s.nodeIdx < 0) continue;
      for (const i of [s.edgeIdx, s.reverseEdgeIdx]) {
        if (this.edges[i]?.toNodeIdx === s.nodeIdx) stops.add(i);
      }
    }
    for (const e of this.edges) {
      if (this.nodes[e.toNodeIdx]?.control === "signal") stops.add(e.index);
    }
    const pose: SampledPose = { x: 0, y: 0, ux: 1, uy: 0 };
    return {
      crosswalks: crosswalks.map(({ ax, ay, bx, by, halfDepthM, markedSource }) => ({
        ax,
        ay,
        bx,
        by,
        halfDepthM,
        source: markedSource ?? "estimated",
      })),
      crossingPlaces: this.walkSites
        .filter((s) => s.blockM >= MIN_MARKED_BLOCK_M)
        .map((s) => ({
          id: s.id,
          edgeId: this.edges[s.edgeIdx]?.data.id ?? "",
          reverseEdgeId: this.edges[s.reverseEdgeIdx]?.data.id ?? null,
          s: s.s,
          x: (s.ax + s.bx) / 2,
          y: (s.ay + s.by) / 2,
          marked: s.marked,
        })),
      stopLines: [...stops].flatMap((i) => {
        const edge = this.edges[i];
        if (!edge) return [];
        const d = edge.data;
        const widthM = d.lanes * d.laneWidthM;
        samplePolylinePose(
          d.points,
          d.segLengths,
          d.segUnits,
          edge.stopLineS + 0.2,
          d.oneway ? 0 : widthM / 2,
          pose,
        );
        return [{ x: pose.x, y: pose.y, ux: pose.ux, uy: pose.uy, widthM }];
      }),
    };
  }

  /** Seven values per person, laid out as in `PEDESTRIAN_BUFFER_STRIDE`. */
  packPedestrianBuffer(): Float32Array {
    return this.people?.pack() ?? new Float32Array(0);
  }

  packVehicleBuffer(): Float32Array {
    const count = this.vehicles.length;
    const buf = new Float32Array(count * VEHICLE_BUFFER_STRIDE);
    for (let i = 0; i < count; i++) {
      const v = this.vehicles[i];
      if (!v) continue;
      const base = i * VEHICLE_BUFFER_STRIDE;
      buf[base] = v.id;
      buf[base + 1] = v.x;
      buf[base + 2] = v.y;
      buf[base + 3] = v.ux;
      buf[base + 4] = v.uy;
      buf[base + 5] = v.speed;
      buf[base + 6] = v.type;
      buf[base + 7] = v.stateFlags;
    }
    return buf;
  }

  /**
   * Computes a compact 1-byte-per-edge live traffic congestion level (`0` = empty road,
   * `1..255` = free-flow through heavy queue/jam) using clipped head AND trailing body occupancy.
   */
  computeEdgeCongestion(): Uint8Array {
    const n = this.edges.length;
    const weightedCounts = new Float64Array(n);
    const speedSum = new Float64Array(n);
    const occupiedLen = new Float64Array(n);
    const stoppedWeight = new Float64Array(n);

    const addEdgePresence = (eIdx: number, bodyOnEdgeM: number, v: VehicleInternal): void => {
      if (eIdx < 0 || eIdx >= n || bodyOnEdgeM <= 0.05) return;
      const frac = Math.min(1, bodyOnEdgeM / v.profile.lengthM);
      weightedCounts[eIdx] = (weightedCounts[eIdx] ?? 0) + frac;
      speedSum[eIdx] = (speedSum[eIdx] ?? 0) + v.speed * frac;
      occupiedLen[eIdx] = (occupiedLen[eIdx] ?? 0) + bodyOnEdgeM + v.profile.s0 * frac;
      if (v.speed < 1.2) {
        stoppedWeight[eIdx] = (stoppedWeight[eIdx] ?? 0) + frac;
      }
    };

    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i];
      if (!v) continue;
      let remBody: number;

      if (v.location === "edge") {
        const edge = this.edges[v.edgeIdx];
        if (!edge) continue;
        const headInSeg =
          v.trail.length > 0
            ? Math.min(v.profile.lengthM, Math.max(0, v.s - edge.entryOffsetS))
            : v.profile.lengthM;
        addEdgePresence(v.edgeIdx, headInSeg, v);
        remBody = v.profile.lengthM - headInSeg;
      } else {
        remBody = v.profile.lengthM - Math.max(0, v.s);
      }

      for (let ti = 0; ti < v.trail.length && remBody > 0.05; ti++) {
        const seg = v.trail[ti];
        if (!seg) break;
        if (seg.kind === "edge") {
          const spanLen = Math.max(0, seg.exitS - seg.entryS);
          const clipped = Math.min(spanLen, remBody);
          addEdgePresence(seg.edgeIdx, clipped, v);
          remBody -= spanLen;
        } else {
          remBody -= seg.lengthM;
        }
      }
    }

    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const c = weightedCounts[i] ?? 0;
      if (c <= 0) continue;
      const edge = this.edges[i];
      if (!edge) continue;

      const avgSpeed = (speedSum[i] ?? 0) / c;
      const freeSpeed = Math.min(edge.data.maxSpeedMps, 11.5);
      const speedDrop = freeSpeed > 0.5 ? Math.max(0, Math.min(1, 1 - avgSpeed / freeSpeed)) : 0;
      const laneCapLen = Math.max(12, edge.data.lengthM * edge.data.lanes);
      const density = Math.min(1, (occupiedLen[i] ?? 0) / laneCapLen);
      const stoppedFrac = (stoppedWeight[i] ?? 0) / c;

      // Single moving vehicle cruising freely stays green/teal; queued slow/stopped lines climb amber -> orange -> crimson
      let score = speedDrop * 0.52 + density * 0.34 + stoppedFrac * 0.14;
      if (c <= 1.05 && stoppedFrac < 0.05 && speedDrop < 0.45) {
        score *= 0.6;
      } else if (c >= 2.8 && stoppedFrac >= 0.65) {
        score = Math.max(score, 0.82);
      }
      const byteVal = Math.max(1, Math.min(255, Math.round(score * 255)));
      out[i] = byteVal;
    }
    return out;
  }

  computeStateHash(): number {
    let h = 0x811c9dc5;
    const todCode =
      this.timeOfDay === "morning_rush"
        ? 1
        : this.timeOfDay === "midday"
          ? 2
          : this.timeOfDay === "evening_rush"
            ? 3
            : 4;
    h = fnvMixInt(h, this.tick);
    h = fnvMixInt(h, this.rng.getState());
    h = fnvMixInt(h, this.parkingRng.getState());
    h = fnvMixInt(h, todCode);
    h = fnvMixInt(h, this.maxVehicles);
    h = fnvMixFloat64(h, this.spawnRatePerMin);
    h = fnvMixInt(h, this.enableCurbParking ? 1 : 0);
    h = fnvMixInt(h, this.enableLocalBehaviors ? 1 : 0);
    h = fnvMixInt(h, this.jeepneyStopPolicy === "marked_stops_only" ? 2 : 1);
    h = fnvMixInt(h, this.activeClosedEdgeIndices.size);
    if (this.activeClosedEdgeIndices.size > 0) {
      const closedSorted = Array.from(this.activeClosedEdgeIndices).sort((a, b) => a - b);
      for (let i = 0; i < closedSorted.length; i++) {
        h = fnvMixInt(h, closedSorted[i] ?? -1);
      }
    }
    h = fnvMixInt(h, this.activeOnewayEdgeIndices.size);
    if (this.activeOnewayEdgeIndices.size > 0) {
      const owSorted = Array.from(this.activeOnewayEdgeIndices).sort((a, b) => a - b);
      for (let i = 0; i < owSorted.length; i++) {
        h = fnvMixInt(h, owSorted[i] ?? -1);
      }
    }
    const sigCfg = this.signals.getConfigHashEntries();
    h = fnvMixInt(h, sigCfg.length);
    for (let i = 0; i < sigCfg.length; i++) {
      h = fnvMixInt(h, sigCfg[i] ?? 0);
    }
    h = fnvMixFloat64(h, this.fleetMix.car);
    h = fnvMixFloat64(h, this.fleetMix.motorcycle);
    h = fnvMixFloat64(h, this.fleetMix.jeepney);
    h = fnvMixFloat64(h, this.fleetMix.tricycle);
    h = fnvMixFloat64(h, this.fleetMix.etrike);
    h = fnvMixFloat64(h, this.fleetMix.bus);
    h = fnvMixInt(h, this.nextVehicleId);
    h = fnvMixInt(h, this.totalSpawned);
    h = fnvMixInt(h, this.totalArrived);
    h = fnvMixInt(h, this.totalAbandoned);
    h = fnvMixInt(h, this.totalTowed);
    h = fnvMixInt(h, SIGNAL_CONTROL_CODES[this.signalControl]);
    h = fnvMixInt(h, this.queuedDemand);
    h = fnvMixInt(h, this.totalReroutes);
    h = fnvMixInt(h, this.vehicles.length);
    h = fnvMixInt(h, this.curbObstacles.length);
    h = fnvMixFloat64(h, this.spawnBudget);
    h = fnvMixFloat64(h, this.totalTravelTimeSec);

    const sigs = this.signals.getAllSignalStates();
    for (let i = 0; i < sigs.length; i++) {
      const s = sigs[i];
      if (!s) continue;
      const lightCode = s.light === "green" ? 1 : s.light === "yellow" ? 2 : 3;
      h = fnvMixInt(h, s.nodeIndex);
      h = fnvMixInt(h, s.phaseIndex);
      h = fnvMixInt(h, lightCode);
      h = fnvMixInt(h, s.elapsedTicks);
    }

    for (let i = 0; i < this.curbObstacles.length; i++) {
      const obs = this.curbObstacles[i];
      if (!obs) continue;
      h = fnvMixInt(h, obs.id);
      h = fnvMixInt(h, obs.edgeIdx);
      h = fnvMixInt(h, obs.remainingTicks);
      h = fnvMixFloat64(h, obs.s);
      h = fnvMixFloat64(h, obs.lateralOffsetM);
    }
    if (this.people) {
      h = fnvMixInt(h, this.passengerRng.getState());
      for (const x of this.people.hashValues()) h = fnvMixFloat64(h, x);
    }

    const sorted = [...this.vehicles].sort((a, b) => a.id - b.id);
    for (let i = 0; i < sorted.length; i++) {
      const v = sorted[i];
      if (!v) continue;
      h = fnvMixInt(h, v.id);
      h = fnvMixInt(h, v.type);
      h = fnvMixInt(h, v.location === "edge" ? 1 : 2);
      h = fnvMixInt(h, v.edgeIdx);
      h = fnvMixInt(h, v.lane);
      h = fnvMixInt(h, v.movementIdx);
      h = fnvMixInt(h, v.routePos);
      h = fnvMixInt(h, v.routeEdgeIndices.length);
      for (let r = 0; r < v.routeEdgeIndices.length; r++) {
        h = fnvMixInt(h, v.routeEdgeIndices[r] ?? -1);
      }
      h = fnvMixFloat64(h, v.s);
      h = fnvMixFloat64(h, v.speed);
      h = fnvMixFloat64(h, v.lateralOffsetM);
      h = fnvMixFloat64(h, v.targetLateralOffsetM);
      h = fnvMixFloat64(h, v.plannedStopS);
      h = fnvMixInt(h, v.stopDwellTicks);
      h = fnvMixInt(h, v.stopCompletedOnEdge ? 1 : 0);
      h = fnvMixFloat64(h, v.x);
      h = fnvMixFloat64(h, v.y);
      h = fnvMixInt(h, v.laneChangeCooldown);
      h = fnvMixInt(h, v.edgeWaitTicks);
      h = fnvMixInt(h, v.stuckTicks);
      h = fnvMixInt(h, v.boxStuckTicks);
      h = fnvMixInt(h, v.wrongLaneWaitTicks);
      h = fnvMixInt(h, v.totalWaitTicks);
      h = fnvMixInt(h, v.rerouteCount);
      h = fnvMixInt(h, v.passengers);
      h = fnvMixInt(h, v.boarding);
      h = fnvMixInt(h, v.trail.length);
      for (let ti = 0; ti < v.trail.length; ti++) {
        const seg = v.trail[ti];
        if (!seg) continue;
        h = fnvMixInt(h, seg.kind === "edge" ? 1 : 2);
        h = fnvMixInt(h, seg.kind === "edge" ? seg.edgeIdx : seg.movementIdx);
        h = fnvMixInt(h, seg.kind === "edge" ? seg.lane : seg.nodeIdx);
        if (seg.kind === "edge") {
          h = fnvMixFloat64(h, seg.entryS);
          h = fnvMixFloat64(h, seg.exitS);
          h = fnvMixFloat64(h, seg.lateralOffsetM);
        } else {
          h = fnvMixFloat64(h, seg.lengthM);
        }
      }
      if (v.knownPenalties.size > 0) {
        const pKeys = Array.from(v.knownPenalties.keys()).sort((a, b) => a - b);
        for (let pi = 0; pi < pKeys.length; pi++) {
          const pk = pKeys[pi];
          if (pk === undefined) continue;
          h = fnvMixInt(h, pk);
          h = fnvMixFloat64(h, v.knownPenalties.get(pk) ?? 1.0);
        }
      }
    }

    return h >>> 0;
  }

  getMetrics(includeHash = false): SimMetrics {
    let speedSum = 0;
    let stoppedCount = 0;
    let loadingCount = 0;
    let filteringCount = 0;
    let car = 0;
    let motorcycle = 0;
    let jeepney = 0;
    let tricycle = 0;
    let etrike = 0;
    let bus = 0;

    const count = this.vehicles.length;
    for (let i = 0; i < count; i++) {
      const v = this.vehicles[i];
      if (!v) continue;
      speedSum += v.speed;
      if (v.speed < 0.5) stoppedCount += 1;
      if (
        (v.stateFlags &
          (VehicleStateFlags.LoadingPassengers | VehicleStateFlags.StandbyAtStation)) !==
        0
      ) {
        loadingCount += 1;
      }
      if ((v.stateFlags & VehicleStateFlags.SideFiltering) !== 0) {
        filteringCount += 1;
      }
      switch (v.type) {
        case VehicleTypeCode.Car:
          car += 1;
          break;
        case VehicleTypeCode.Motorcycle:
          motorcycle += 1;
          break;
        case VehicleTypeCode.Jeepney:
          jeepney += 1;
          break;
        case VehicleTypeCode.Tricycle:
          tricycle += 1;
          break;
        case VehicleTypeCode.ETrike:
          etrike += 1;
          break;
        case VehicleTypeCode.Bus:
          bus += 1;
          break;
      }
    }

    const fleetCounts: FleetCounts = { car, motorcycle, jeepney, tricycle, etrike, bus };

    return {
      tick: this.tick,
      simTimeSec: Math.round(this.tick * this.dtSec * 10) / 10,
      activeCount: count,
      totalSpawned: this.totalSpawned,
      totalArrived: this.totalArrived,
      totalAbandoned: this.totalAbandoned,
      totalTowed: this.totalTowed,
      queuedDemand: this.queuedDemand,
      stoppedCount,
      avgSpeedMps: count > 0 ? speedSum / count : 0,
      avgTravelTimeSec: this.totalArrived > 0 ? this.totalTravelTimeSec / this.totalArrived : 0,
      avgTimeOnRoadSec:
        this.totalSpawned > 0 ? (this.vehicleTicks * this.dtSec) / this.totalSpawned : 0,
      totalReroutes: this.totalReroutes,
      stateHash: includeHash ? this.computeStateHash() : 0,
      fleetCounts,
      parkedObstacleCount: this.curbObstacles.length,
      loadingCount,
      filteringCount,
      pedestrians: this.people?.getMetrics() ?? null,
    };
  }

  getSignalStates(): SignalRuntimeState[] {
    return this.signals.getAllSignalStates();
  }

  getVehicleInspectInfo(vehicleId: number): VehicleInspectInfo | null {
    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i];
      if (!v || v.id !== vehicleId) continue;
      const edge = this.edges[v.edgeIdx];
      let statusLabel = "Driving";
      if ((v.stateFlags & VehicleStateFlags.LoadingPassengers) !== 0) {
        statusLabel = "Curbside boarding";
      } else if ((v.stateFlags & VehicleStateFlags.StandbyAtStation) !== 0) {
        statusLabel = "Station pickup";
      } else if ((v.stateFlags & VehicleStateFlags.SideFiltering) !== 0) {
        statusLabel = "Side-filtering";
      } else if ((v.stateFlags & VehicleStateFlags.WaitingAtSignal) !== 0) {
        statusLabel = "Waiting at signal";
      } else if ((v.stateFlags & VehicleStateFlags.YieldingToPeople) !== 0) {
        statusLabel = "Letting people cross";
      } else if (v.location === "movement") {
        statusLabel = "Crossing junction";
      } else if (v.speed < 0.5) {
        statusLabel = "Stopped in queue";
      }

      return {
        id: v.id,
        type: v.type,
        typeLabel: v.profile.label,
        edgeId: edge?.data.id ?? "unknown",
        roadName: edge?.data.name ?? null,
        lane: v.lane,
        speedMps: v.speed,
        x: v.x,
        y: v.y,
        tripElapsedSec: Math.round((this.tick - v.spawnTick) * this.dtSec * 10) / 10,
        waitSec: Math.round(v.totalWaitTicks * this.dtSec * 10) / 10,
        rerouteCount: v.rerouteCount,
        inIntersection: v.location === "movement",
        remainingEdges: Math.max(0, v.routeEdgeIndices.length - 1 - v.routePos),
        statusLabel,
      };
    }
    return null;
  }

  /**
   * Independent invariant verification:
   * - Exact conservation (spawned === active + arrived + abandoned)
   * - Zero red-light runs (no edge vehicle past stopLineS; every last-tick crossing green + legal lane)
   * - Nobody on foot touched by any vehicle
   * - Zero 2D (longitudinal AND lateral band) overlaps across all vehicles & curb obstacles
   * - Zero simultaneous conflicting junction movements (head or trail)
   */
  checkInvariants(): InvariantViolation[] {
    const violations: InvariantViolation[] = [];

    if (
      this.totalSpawned !==
      this.vehicles.length + this.totalArrived + this.totalAbandoned + this.totalTowed
    ) {
      violations.push({
        kind: "conservation",
        detail: `spawned(${this.totalSpawned}) !== active(${this.vehicles.length}) + arrived(${this.totalArrived}) + abandoned(${this.totalAbandoned}) + towed(${this.totalTowed})`,
      });
    }

    if (this.redLightViolations > 0) {
      violations.push({
        kind: "red_light",
        detail: `${this.redLightViolations} stop-line crossing attempts without green/reservation`,
      });
    }

    for (let i = 0; i < this.lastTickCrossings.length; i++) {
      const c = this.lastTickCrossings[i];
      if (!c) continue;
      if (!c.signalWasGreen) {
        violations.push({
          kind: "red_light",
          detail: `Vehicle ${c.vehicleId} entered movement ${c.movementId} while signal was not green`,
        });
      }
      if (c.vehicleLane !== c.movementFromLane) {
        violations.push({
          kind: "overlap",
          detail: `Vehicle ${c.vehicleId} entered movement ${c.movementId} from wrong lane ${c.vehicleLane} (expected ${c.movementFromLane})`,
        });
      }
    }

    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i];
      if (!v) continue;
      if (
        !Number.isFinite(v.s) ||
        !Number.isFinite(v.speed) ||
        !Number.isFinite(v.x) ||
        !Number.isFinite(v.y)
      ) {
        violations.push({
          kind: "nan_state",
          detail: `Vehicle ${v.id} has non-finite state`,
        });
        continue;
      }
      if (v.location === "edge") {
        const edge = this.edges[v.edgeIdx];
        if (edge && v.s > edge.stopLineS + 0.005) {
          violations.push({
            kind: "red_light",
            detail: `Vehicle ${v.id} on edge ${edge.data.id} exceeded stopLineS (${v.s.toFixed(3)} > ${edge.stopLineS.toFixed(3)})`,
          });
        }
      }
    }

    const edgeLaneSpans = new Map<number, SegmentSpan[]>();
    const movementSpans = new Map<number, SegmentSpan[]>();
    const activeMovementsByNode = new Map<number, Set<number>>();
    const edgeHeadDummy = new Map<number, VehicleInternal[]>();
    this.populateOccupancyTables(
      edgeLaneSpans,
      movementSpans,
      activeMovementsByNode,
      edgeHeadDummy,
    );

    const check2DSpans = (label: string, spans: SegmentSpan[]): void => {
      if (spans.length < 2) return;
      for (let i = 0; i < spans.length; i++) {
        const a = spans[i];
        if (!a) continue;
        for (let j = i + 1; j < spans.length; j++) {
          const b = spans[j];
          if (!b) continue;
          // Spans are sorted descending by frontS, so once b.frontS < a.backS no later span can overlap a
          if (b.frontS <= a.backS + 0.0005) break;
          if (a.vehicle && a.vehicle === b.vehicle) continue;
          if (a.isObstacle && b.isObstacle) continue;
          if (!lateralBandsOverlap(a.latMin, a.latMax, b.latMin, b.latMax)) continue;

          const longGap = Math.min(a.backS - b.frontS, b.backS - a.frontS);
          if (longGap < -0.0005) {
            const idA = a.vehicle ? `veh ${a.vehicle.id}` : `obs ${a.obstacleId}`;
            const idB = b.vehicle ? `veh ${b.vehicle.id}` : `obs ${b.obstacleId}`;
            violations.push({
              kind: "overlap",
              detail: `2D overlap on ${label}: ${idB} [${b.backS.toFixed(2)},${b.frontS.toFixed(2)} lat ${b.latMin.toFixed(2)}..${b.latMax.toFixed(2)}] overlaps ${idA} [${a.backS.toFixed(2)},${a.frontS.toFixed(2)} lat ${a.latMin.toFixed(2)}..${a.latMax.toFixed(2)}]`,
            });
          }
        }
      }
    };

    for (const [k, spans] of edgeLaneSpans.entries()) {
      check2DSpans(`edgeLane ${k}`, spans);
    }
    for (const [mIdx, spans] of movementSpans.entries()) {
      check2DSpans(`movement ${mIdx}`, spans);
    }

    // Independent world-space 2D OBB (SAT) footprint check across ALL active vehicles & curb obstacles
    // (catches cross-lane, movement-seam, and curved-bend physical penetrations regardless of lane partitioning)
    const verifyCells = new Map<number, SpatialEntry[]>();
    const verifyEntries: SpatialEntry[] = [];
    const addVerifyEntry = (e: SpatialEntry): void => {
      verifyEntries.push(e);
      const reach = e.halfL + e.halfW + 0.2;
      const minX = Math.floor((e.x - reach) / SPATIAL_CELL_M);
      const maxX = Math.floor((e.x + reach) / SPATIAL_CELL_M);
      const minY = Math.floor((e.y - reach) / SPATIAL_CELL_M);
      const maxY = Math.floor((e.y + reach) / SPATIAL_CELL_M);
      e.cellMinX = minX;
      e.cellMaxX = maxX;
      e.cellMinY = minY;
      e.cellMaxY = maxY;
      for (let cx = minX; cx <= maxX; cx++) {
        for (let cy = minY; cy <= maxY; cy++) {
          const key = spatialCellKey(cx, cy);
          const bucket = verifyCells.get(key);
          if (bucket) bucket.push(e);
          else verifyCells.set(key, [e]);
        }
      }
    };

    for (let i = 0; i < this.curbObstacles.length; i++) {
      const obs = this.curbObstacles[i];
      if (!obs) continue;
      addVerifyEntry({
        vehicleId: 0,
        obstacleId: obs.id,
        x: obs.x,
        y: obs.y,
        ux: obs.ux,
        uy: obs.uy,
        speed: 0,
        halfL: obs.lengthM * 0.5,
        halfW: obs.widthM * 0.5,
        cellMinX: 0,
        cellMaxX: -1,
        cellMinY: 0,
        cellMaxY: -1,
      });
    }
    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i];
      if (!v) continue;
      addVerifyEntry({
        vehicleId: v.id,
        obstacleId: 0,
        x: v.x,
        y: v.y,
        ux: v.ux,
        uy: v.uy,
        speed: v.speed,
        halfL: v.profile.lengthM * 0.5,
        halfW: v.profile.widthM * 0.5,
        cellMinX: 0,
        cellMaxX: -1,
        cellMinY: 0,
        cellMaxY: -1,
      });
    }

    for (const p of this.people?.people ?? []) {
      const near = verifyCells.get(
        spatialCellKey(Math.floor(p.x / SPATIAL_CELL_M), Math.floor(p.y / SPATIAL_CELL_M)),
      );
      for (const e of near ?? []) {
        const dx = p.x - e.x;
        const dy = p.y - e.y;
        const along = Math.max(0, Math.abs(dx * e.ux + dy * e.uy) - e.halfL);
        const across = Math.max(0, Math.abs(dy * e.ux - dx * e.uy) - e.halfW);
        const gap = Math.sqrt(along * along + across * across);
        if (gap >= PERSON_BODY_M) continue;
        violations.push({
          kind: "pedestrian_hit",
          detail: `Person ${p.id} (state ${p.state}) is ${gap.toFixed(2)} m from ${e.vehicleId > 0 ? `vehicle ${e.vehicleId}` : `parked vehicle ${e.obstacleId}`} at ${p.x.toFixed(1)}, ${p.y.toFixed(1)}`,
        });
      }
    }
    if (this.people && !this.people.isConserved()) {
      violations.push({ kind: "conservation", detail: "Someone on foot appeared or vanished" });
    }

    const reportedPairs = new Set<string>();
    for (let i = 0; i < verifyEntries.length; i++) {
      const a = verifyEntries[i];
      if (!a || a.vehicleId === 0) continue; // Only check vehicle-vs-vehicle and vehicle-vs-obstacle
      for (let cx = a.cellMinX; cx <= a.cellMaxX; cx++) {
        for (let cy = a.cellMinY; cy <= a.cellMaxY; cy++) {
          const bucket = verifyCells.get(spatialCellKey(cx, cy));
          if (!bucket) continue;
          for (let bi = 0; bi < bucket.length; bi++) {
            const b = bucket[bi];
            if (!b || b === a) continue;
            if (b.vehicleId > 0 && b.vehicleId < a.vehicleId) continue;
            const pen = obbPenetrationM(
              a.x,
              a.y,
              a.ux,
              a.uy,
              a.halfL,
              a.halfW,
              b.x,
              b.y,
              b.ux,
              b.uy,
              b.halfL,
              b.halfW,
            );
            if (pen > 0.001) {
              const pairKey =
                b.vehicleId > 0
                  ? `v${a.vehicleId}:v${b.vehicleId}`
                  : `v${a.vehicleId}:o${b.obstacleId}`;
              if (!reportedPairs.has(pairKey)) {
                reportedPairs.add(pairKey);
                const labelB = b.vehicleId > 0 ? `veh ${b.vehicleId}` : `obs ${b.obstacleId}`;
                violations.push({
                  kind: "overlap",
                  detail: `2D OBB physical overlap (${pen.toFixed(3)} m): veh ${a.vehicleId} overlaps ${labelB}`,
                });
              }
            }
          }
        }
      }
    }

    for (const [nodeIdx, activeSet] of activeMovementsByNode.entries()) {
      if (activeSet.size < 2) continue;
      const arr = Array.from(activeSet);
      for (let i = 0; i < arr.length; i++) {
        const mAIdx = arr[i];
        if (mAIdx === undefined) continue;
        const mA = this.movements[mAIdx];
        if (!mA) continue;
        for (let j = i + 1; j < arr.length; j++) {
          const mBIdx = arr[j];
          if (mBIdx === undefined) continue;
          if (mA.conflictsWithIdx.has(mBIdx)) {
            violations.push({
              kind: "overlap",
              detail: `Conflicting movements ${mA.data.id} and ${this.movements[mBIdx]?.data.id ?? mBIdx} simultaneously occupied at node ${nodeIdx}`,
            });
          }
        }
      }
    }

    return violations;
  }
}
