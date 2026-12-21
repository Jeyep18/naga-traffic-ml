/**
 * Pure TypeScript, deterministic 2D traffic microsimulation engine.
 *
 * Guarantees enforced on every fixed 0.1 s tick:
 * - Zero Math.random, zero transcendental Math.* calls, zero **, zero DOM globals.
 * - Fixed dtSec = 0.1 s enforced at construction.
 * - Continuous finite-body tracking across approach -> turn movement -> exit seams:
 *   vehicles retain trailing occupancy & conflict reservations until their rear bumper clears.
 * - Zero vehicle overlaps (cross-bucket span & conflict checks + hard clearance clamps).
 * - Zero red-light runs (final edges terminate before stopLineS; non-final crossings require green).
 * - Strict legal entry lane for every turn movement (no cross-lane fallback jumps).
 * - Strict vehicle conservation: totalSpawned === activeVehicles.length + totalArrived.
 */

import { computeIdmAcceleration, evaluateMobilLaneChange, type IdmParams } from "./idm";
import { laneRightOffset, samplePolylinePose, type SampledPose } from "./kinematics";
import { SeededRng } from "./prng";
import { findRoute, type RoutableEdge } from "./router";
import { SignalController } from "./signals";
import {
  type InvariantViolation,
  type SignalRuntimeState,
  type SimEdge,
  type SimMetrics,
  type SimNetwork,
  type SimNode,
  type SimOptions,
  type SimTurnMovement,
  VEHICLE_BUFFER_STRIDE,
  VEHICLE_PROFILES,
  type VehicleInspectInfo,
  type VehicleProfile,
  VehicleStateFlags,
  VehicleTypeCode,
} from "./types";

const FIXED_DT_SEC = 0.1;
const HARD_MIN_GAP_M = 0.35;
const MANDATORY_LC_DIST_M = 120.0;
const LANE_CHANGE_COOLDOWN_TICKS = 20;
const REROUTE_WAIT_THRESHOLD_TICKS = 250; // 25 s stopped before trial-and-error congestion reroute
const WRONG_LANE_REROUTE_TICKS = 80; // 8 s blocked in wrong turn lane before taking a legal turn
const MAX_REROUTES_PER_TRIP = 4;

interface CompiledMovement {
  readonly index: number;
  readonly data: SimTurnMovement;
  readonly nodeIdx: number;
  readonly fromEdgeIdx: number;
  readonly toEdgeIdx: number;
  readonly conflictsWithIdx: ReadonlySet<number>;
}

interface CompiledEdge extends RoutableEdge {
  readonly data: SimEdge;
  readonly stopLineS: number;
  readonly entryOffsetS: number;
}

/**
 * Segment previously traversed by a vehicle's front bumper that its rear body (`[s - L, s]`)
 * still physically overlaps. Ordered newest-first (index 0 directly precedes the current segment).
 */
type TrailSegment =
  | {
      readonly kind: "edge";
      readonly edgeIdx: number;
      readonly lane: number;
      readonly entryS: number;
      readonly exitS: number;
    }
  | {
      readonly kind: "movement";
      readonly movementIdx: number;
      readonly nodeIdx: number;
      readonly lengthM: number;
    };

/** Physical span of a vehicle (head or trailing body) along a single lane or movement. */
interface SegmentSpan {
  readonly vehicle: VehicleInternal;
  readonly backS: number;
  readonly frontS: number;
  readonly isTrailing: boolean;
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

  /** Trailing segments still overlapped by the rear of this vehicle's body (`[s - L, s]`). */
  trail: TrailSegment[];

  x: number;
  y: number;
  ux: number;
  uy: number;
  stateFlags: number;

  laneChangeCooldown: number;
  edgeWaitTicks: number;
  wrongLaneWaitTicks: number;
  totalWaitTicks: number;
  rerouteCount: number;
  /** Driver's personal discovered edge penalties (local knowledge, no bird's-eye traffic view). */
  knownPenalties: Map<number, number>;
}

/** Deterministic FNV-1a 32-bit hash helpers (including exact IEEE-754 float64 bit mixing). */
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
  // Normalize -0 to +0 for canonical bit representation
  HASH_F64_VIEW.setFloat64(0, val === 0 ? 0 : val, true);
  let h = fnvMixInt(hash, HASH_F64_VIEW.getInt32(0, true));
  h = fnvMixInt(h, HASH_F64_VIEW.getInt32(4, true));
  return h;
}

export class TrafficSimulation {
  readonly dtSec: number;
  readonly seed: number;
  private maxVehicles: number;
  private spawnRatePerMin: number;

  private readonly rng: SeededRng;
  readonly signals: SignalController;

  private readonly nodes: readonly SimNode[];
  private readonly edges: CompiledEdge[];
  private readonly edgeIndexById: Map<string, number>;
  private readonly nodeIndexById: Map<string, number>;
  private readonly outgoingByNode: number[][];

  private readonly movements: CompiledMovement[];
  private readonly movementsByEdgePair: Map<string, CompiledMovement[]>;
  private readonly movementByExactLane: Map<string, CompiledMovement>;

  // POI-biased origin/destination node weights
  private readonly odNodeIndices: number[];
  private readonly odWeights: number[];
  private readonly odTotalWeight: number;

  private vehicles: VehicleInternal[] = [];
  private nextVehicleId = 1;
  private tick = 0;
  private spawnBudget = 0;
  private queuedDemand = 0;
  private totalSpawned = 0;
  private totalArrived = 0;
  private totalTravelTimeSec = 0;
  private totalReroutes = 0;
  private redLightViolations = 0;
  private lastTickCrossings: CrossingRecord[] = [];

  // Scratch pose reused inside hot loop to avoid GC churn
  private readonly scratchPose: SampledPose = { x: 0, y: 0, ux: 1, uy: 0 };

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
    this.rng = new SeededRng(this.seed);
    this.nodes = network.nodes;
    this.signals = new SignalController(network.nodes, this.dtSec);

    this.nodeIndexById = new Map();
    this.outgoingByNode = [];
    for (let i = 0; i < network.nodes.length; i++) {
      const n = network.nodes[i];
      if (!n) continue;
      this.nodeIndexById.set(n.id, i);
      this.outgoingByNode.push([]);
    }

    this.edges = [];
    this.edgeIndexById = new Map();
    for (let i = 0; i < network.edges.length; i++) {
      const e = network.edges[i];
      if (!e) continue;
      const fromIdx = this.nodeIndexById.get(e.fromNode) ?? -1;
      const toIdx = this.nodeIndexById.get(e.toNode) ?? -1;

      // Match pipeline movement endpoints exactly (clamping only degenerate synthetic edges)
      let entryOffsetS = Math.max(0, e.startOffsetM);
      let stopLineS = e.lengthM - Math.max(0, e.stopLineOffsetM);
      if (stopLineS <= entryOffsetS + 0.5) {
        entryOffsetS = e.lengthM * 0.2;
        stopLineS = e.lengthM * 0.8;
      }

      const ce: CompiledEdge = {
        index: i,
        data: e,
        fromNodeIdx: fromIdx,
        toNodeIdx: toIdx,
        baseTravelTimeSec: e.lengthM / (e.maxSpeedMps > 0.5 ? e.maxSpeedMps : 0.5),
        closed: false,
        stopLineS,
        entryOffsetS,
      };
      this.edges.push(ce);
      this.edgeIndexById.set(e.id, i);
      if (fromIdx >= 0) {
        this.outgoingByNode[fromIdx]?.push(i);
      }
    }

    // Compile all explicit turn movements & integer conflict lookup sets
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

    // Populate symmetric integer conflict sets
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

    // Build POI-biased origin/destination weights across all nodes with outgoing edges
    const weightByNode = new Float64Array(network.nodes.length);
    for (let i = 0; i < network.nodes.length; i++) {
      const outs = this.outgoingByNode[i];
      if (!outs || outs.length === 0) continue;
      let baseW = 0.35;
      for (let j = 0; j < outs.length; j++) {
        const e = this.edges[outs[j] ?? -1];
        if (e && (e.data.highway === "primary" || e.data.highway === "secondary")) {
          baseW += 0.45;
        }
      }
      weightByNode[i] = baseW;
    }
    for (let i = 0; i < network.pois.length; i++) {
      const poi = network.pois[i];
      if (!poi) continue;
      const nIdx = this.nodeIndexById.get(poi.nearestNodeId);
      if (nIdx !== undefined && (this.outgoingByNode[nIdx]?.length ?? 0) > 0) {
        weightByNode[nIdx] = (weightByNode[nIdx] ?? 0) + poi.weight * 1.5;
      }
    }

    this.odNodeIndices = [];
    this.odWeights = [];
    let sumW = 0;
    for (let i = 0; i < network.nodes.length; i++) {
      const w = weightByNode[i] ?? 0;
      if (w > 0) {
        this.odNodeIndices.push(i);
        this.odWeights.push(w);
        sumW += w;
      }
    }
    this.odTotalWeight = sumW;
  }

  setMaxVehicles(maxVehicles: number): void {
    this.maxVehicles = Math.max(1, Math.floor(maxVehicles));
  }

  setSpawnRatePerMin(ratePerMin: number): void {
    this.spawnRatePerMin = Math.max(0, ratePerMin);
  }

  /** Advance simulation by exactly one fixed timestep (`dtSec = 0.1 s`). */
  step(): void {
    this.tick += 1;
    this.lastTickCrossings = [];

    // 1. Step fixed-time traffic signals
    this.signals.step(this.dtSec);

    // 2. Spawn new trips up to active vehicle cap (tracking queuedDemand honestly when capped)
    this.spawnVehicles();

    // 3. Build deterministic occupancy tables covering BOTH vehicle heads AND trailing bodies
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

    // 4. Evaluate MOBIL lane changes on multi-lane edges (only rebuild tables if a lane change occurred)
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

    // 5. Advance vehicles inside intersections FIRST so they clear space and update trailing spans
    const arrivedIds = new Set<number>();
    const justExitedMovementIds = new Set<number>();
    if (movementSpans.size > 0) {
      this.stepMovementVehicles(
        movementSpans,
        edgeLaneSpans,
        activeMovementsByNode,
        justExitedMovementIds,
      );

      // Refresh spans after movement updates so approach vehicles see exact updated rear overhangs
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

    // 6. Advance vehicles on road edges (front-to-back per lane, honoring trailing overhangs from ALL turns)
    this.stepEdgeVehicles(
      edgeLaneSpans,
      movementSpans,
      activeMovementsByNode,
      justExitedMovementIds,
      arrivedIds,
    );

    // 7. Remove arrived vehicles & update conservation counters
    if (arrivedIds.size > 0) {
      const remaining: VehicleInternal[] = [];
      for (let i = 0; i < this.vehicles.length; i++) {
        const v = this.vehicles[i];
        if (!v) continue;
        if (arrivedIds.has(v.id)) {
          this.totalArrived += 1;
          this.totalTravelTimeSec += (this.tick - v.spawnTick) * this.dtSec;
        } else {
          remaining.push(v);
        }
      }
      this.vehicles = remaining;
    }

    // 8. Prune cleared trailing segments & refresh continuous world coordinates (zero trig!)
    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i];
      if (!v) continue;
      this.pruneVehicleTrail(v);
      this.updateVehiclePose(v);
    }
  }

  /**
   * Computes how much of vehicle `v`'s body (`[s - L, s]`) sits inside its current segment
   * vs each trailing segment, and populates sorted front-to-back span tables.
   */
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

    for (let i = 0; i < this.vehicles.length; i++) {
      const v = this.vehicles[i];
      if (!v) continue;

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
          backS: backOnHead,
          frontS: v.s,
          isTrailing: false,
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
          backS: backOnHead,
          frontS: v.s,
          isTrailing: false,
        });

        remBody = v.profile.lengthM - headInSeg;
      }

      // Register every trailing segment still touched by the vehicle's rear overhang
      for (let ti = 0; ti < v.trail.length && remBody > 1e-6; ti++) {
        const seg = v.trail[ti];
        if (!seg) break;
        if (seg.kind === "edge") {
          const spanLen = Math.max(0, seg.exitS - seg.entryS);
          const segBack = Math.max(seg.entryS, seg.exitS - remBody);
          pushEdgeSpan(seg.edgeIdx, seg.lane, {
            vehicle: v,
            backS: segBack,
            frontS: seg.exitS,
            isTrailing: true,
          });
          remBody -= spanLen;
        } else {
          const segBack = Math.max(0, seg.lengthM - remBody);
          pushMovSpan(seg.movementIdx, seg.nodeIdx, {
            vehicle: v,
            backS: segBack,
            frontS: seg.lengthM,
            isTrailing: true,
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
              : a.vehicle.id - b.vehicle.id,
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

  /**
   * Manually spawn a specific car on a given origin -> destination node pair.
   * Always picks a lane compatible with the first turn on short origin edges.
   */
  spawnTrip(
    originNodeIdx: number,
    destNodeIdx: number,
    type: VehicleTypeCode = VehicleTypeCode.Car,
    preferredLane?: number,
  ): number | null {
    if (this.vehicles.length >= this.maxVehicles) return null;
    const vid = this.nextVehicleId;
    const route = findRoute(
      this.nodes.length,
      this.outgoingByNode,
      this.edges,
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

    // Collect candidate lanes; prefer lanes that legally serve route[0] -> route[1]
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
      // Only allow spawning into a non-turn lane if the edge is long enough (>= 50 m) to merge
      if (edge.stopLineS - startS >= 50) {
        for (let l = 0; l < edge.data.lanes; l++) {
          if (!candidateLanes.includes(l)) candidateLanes.push(l);
        }
      }
    } else {
      for (let l = 0; l < edge.data.lanes; l++) candidateLanes.push(l);
    }

    let chosenLane = -1;
    for (let i = 0; i < candidateLanes.length; i++) {
      const lane = candidateLanes[i];
      if (lane === undefined) continue;
      if (this.isSpawnSpotClear(firstEdgeIdx, lane, startS, profile.lengthM + profile.s0)) {
        chosenLane = lane;
        break;
      }
    }
    if (chosenLane < 0) return null;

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
      trail: [],
      x: 0,
      y: 0,
      ux: 1,
      uy: 0,
      stateFlags: VehicleStateFlags.None,
      laneChangeCooldown: 10,
      edgeWaitTicks: 0,
      wrongLaneWaitTicks: 0,
      totalWaitTicks: 0,
      rerouteCount: 0,
      knownPenalties: new Map(),
    };
    this.updateVehiclePose(vehicle);
    this.vehicles.push(vehicle);
    this.totalSpawned += 1;
    return vid;
  }

  private isSpawnSpotClear(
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
      // Also guard against any vehicle whose trailing rear overhang is still on this spawn lane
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
    return true;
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
      this.trySpawnOnePoiTrip();
    }

    // Drain previously queued demand gradually when capacity opens up
    let drainAttempts = 0;
    while (this.queuedDemand > 0 && this.vehicles.length < this.maxVehicles && drainAttempts < 3) {
      drainAttempts += 1;
      if (this.trySpawnOnePoiTrip()) {
        this.queuedDemand -= 1;
      } else {
        break;
      }
    }
  }

  private trySpawnOnePoiTrip(): boolean {
    for (let attempt = 0; attempt < 4; attempt++) {
      const oi = this.rng.pickWeightedIndex(this.odWeights, this.odTotalWeight);
      const di = this.rng.pickWeightedIndex(this.odWeights, this.odTotalWeight);
      if (oi < 0 || di < 0 || oi === di) continue;
      const originNode = this.odNodeIndices[oi];
      const destNode = this.odNodeIndices[di];
      if (originNode === undefined || destNode === undefined) continue;
      const spawned = this.spawnTrip(originNode, destNode, VehicleTypeCode.Car);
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

    // 2-edge lookahead: if the next edge is short (< 55 m), prefer a movement whose toLane
    // already aligns with the turn needed at route[routePos + 2]
    const nextNextEdgeIdx = v.routeEdgeIndices[v.routePos + 2];
    const nextEdge = this.edges[nextEdgeIdx];
    if (nextEdge && nextNextEdgeIdx !== undefined && nextEdge.data.lengthM < 55) {
      let bestLookaheadLane: number | null = null;
      let bestLookaheadDiff = 999;
      for (let i = 0; i < candidates.length; i++) {
        const c = candidates[i];
        if (!c) continue;
        if (this.movementByExactLane.has(`${nextEdgeIdx}:${c.data.toLane}:${nextNextEdgeIdx}`)) {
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
      return v.lane; // Current lane already allows the required turn
    }

    // Pick nearest legal lane to current lane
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
      // Never change lanes while the vehicle's rear body is still spanning a previous movement
      if (v.trail.length > 0) continue;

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

      // Allow low-speed mandatory merge close to stop line, block discretionary changes near stop line
      if (!isMandatory && distToStop < 6.0) continue;
      if (isMandatory && distToStop < 0.4) continue;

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
      const mySpanIdx = oldSpans.findIndex((sp) => !sp.isTrailing && sp.vehicle === v);
      const oldLeaderSpan = mySpanIdx > 0 ? (oldSpans[mySpanIdx - 1] ?? null) : null;
      const oldFollower =
        myIdxInOld + 1 < oldHeadList.length ? (oldHeadList[myIdxInOld + 1] ?? null) : null;

      const meParams = this.idmParamsFor(v, edge);
      const oldGapAhead = oldLeaderSpan ? oldLeaderSpan.backS - v.s : null;
      const aMeBefore = computeIdmAcceleration(
        v.speed,
        meParams,
        oldGapAhead,
        oldLeaderSpan ? oldLeaderSpan.vehicle.speed : 0,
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
          oldLeaderSpan ? oldLeaderSpan.vehicle.speed : 0,
        );
      }

      const mandatoryBonus = isMandatory ? 6.0 : 0;
      const minSafeGap = isMandatory ? HARD_MIN_GAP_M + 0.55 : v.profile.s0 * 0.75 + 0.6;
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

        // Check against EVERY span (both heads AND trailing overhangs) on targetLane
        let newLeaderSpan: SegmentSpan | null = null;
        let newFollowerSpan: SegmentSpan | null = null;
        let overlapsTarget = false;

        for (let si = 0; si < newSpans.length; si++) {
          const sp = newSpans[si];
          if (!sp) continue;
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
          newLeaderSpan ? newLeaderSpan.vehicle.speed : 0,
        );

        let aNewFollowerBefore = 0;
        let aNewFollowerAfter = 0;
        if (newFollowerSpan && !newFollowerSpan.isTrailing) {
          const nf = newFollowerSpan.vehicle;
          const nfParams = this.idmParamsFor(nf, edge);
          const nfGapBefore = newLeaderSpan ? newLeaderSpan.backS - nf.s : null;
          aNewFollowerBefore = computeIdmAcceleration(
            nf.speed,
            nfParams,
            nfGapBefore,
            newLeaderSpan ? newLeaderSpan.vehicle.speed : 0,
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
          // Update spans immediately so subsequent lane changes this tick see `v` in its new lane
          if (mySpanIdx >= 0) oldSpans.splice(mySpanIdx, 1);
          oldHeadList.splice(myIdxInOld, 1);
          newSpans.push({ vehicle: v, backS: myBack, frontS: v.s, isTrailing: false });
          newSpans.sort((a, b) => b.frontS - a.frontS);
          let newHeads = edgeHeadOccupants.get(newKey);
          if (!newHeads) {
            newHeads = [];
            edgeHeadOccupants.set(newKey, newHeads);
          }
          newHeads.push(v);
          newHeads.sort((a, b) => b.s - a.s);

          v.lane = targetLane;
          v.laneChangeCooldown = LANE_CHANGE_COOLDOWN_TICKS;
          v.wrongLaneWaitTicks = 0;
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

      // Track the rear bumper of the last span ahead in this movement (includes trailing bodies!)
      let aheadBackS: number | null = null;
      let aheadSpeed = 0;

      let stillOccupied = false;
      for (let i = 0; i < spans.length; i++) {
        const sp = spans[i];
        if (!sp) continue;

        if (sp.isTrailing) {
          // A vehicle that already exited this movement still has its rear body occupying [backS, frontS]
          stillOccupied = true;
          aheadBackS = sp.backS;
          aheadSpeed = sp.vehicle.speed;
          continue;
        }

        const v = sp.vehicle;
        const turnCap =
          cm.data.turnType === "straight"
            ? toEdge.data.maxSpeedMps
            : Math.min(toEdge.data.maxSpeedMps, 6.5);
        const params: IdmParams = {
          v0: Math.min(turnCap * v.profile.desiredSpeedFactor, v.profile.maxSpeedMps),
          aMax: v.profile.aMax,
          bComf: v.profile.bComf,
          s0: v.profile.s0,
          T: v.profile.T,
          bEmergency: v.profile.bEmergency,
        };

        let gap: number | null = null;
        let leaderSpeed = 0;
        let maxS = Infinity;

        if (aheadBackS !== null) {
          gap = aheadBackS - v.s;
          leaderSpeed = aheadSpeed;
          maxS = Math.max(v.s, aheadBackS - HARD_MIN_GAP_M);
        } else if (exitSpans.length > 0) {
          // Find lowest-backS span on the destination lane (closest to entryOffsetS)
          const tail = this.findLowestBackSpan(exitSpans);
          if (tail) {
            const distRemaining = cm.data.lengthM - v.s;
            const exitGap = distRemaining + (tail.backS - toEdge.entryOffsetS);
            gap = exitGap;
            leaderSpeed = tail.vehicle.speed;
            const maxAhead = cm.data.lengthM + (tail.backS - toEdge.entryOffsetS) - HARD_MIN_GAP_M;
            maxS = Math.max(v.s, maxAhead);
          }
        }

        const acc = computeIdmAcceleration(v.speed, params, gap, leaderSpeed);
        let vNext = v.speed + acc * this.dtSec;
        if (vNext < 0) vNext = 0;
        const ds = Math.max(0, 0.5 * (v.speed + vNext) * this.dtSec);
        let sNext = v.s + ds;
        if (sNext > maxS) {
          sNext = maxS;
          vNext = Math.max(0, (sNext - v.s) / this.dtSec);
        }

        v.accel = acc;
        v.speed = vNext;
        v.s = sNext;
        v.stateFlags =
          VehicleStateFlags.InIntersection | (acc < -0.8 ? VehicleStateFlags.Braking : 0);

        if (v.s >= cm.data.lengthM) {
          // Continuous physical exit onto destination lane (NO +lengthM jump!)
          const excess = v.s - cm.data.lengthM;
          let exitS = toEdge.entryOffsetS + excess;
          if (exitS > toEdge.stopLineS) {
            exitS = toEdge.stopLineS;
          }

          const tail = this.findLowestBackSpan(exitSpans);
          const maxSafeExitS = tail !== null ? Math.min(exitS, tail.backS - HARD_MIN_GAP_M) : exitS;

          if (maxSafeExitS >= toEdge.entryOffsetS) {
            // Push this movement onto v.trail so its rear overhang keeps reserving the movement & node box!
            v.trail.unshift({
              kind: "movement",
              movementIdx: cm.index,
              nodeIdx: cm.nodeIdx,
              lengthM: cm.data.lengthM,
            });
            v.location = "edge";
            v.edgeIdx = cm.toEdgeIdx;
            v.lane = toLane;
            v.movementIdx = -1;
            v.routePos += 1;
            v.s = maxSafeExitS;
            v.edgeWaitTicks = 0;
            v.wrongLaneWaitTicks = 0;
            v.stateFlags &= ~VehicleStateFlags.InIntersection;
            this.pruneVehicleTrail(v);

            // Register newly entered head span on exitSpans so trailing vehicles see it immediately
            const backOnExit = Math.max(toEdge.entryOffsetS, v.s - v.profile.lengthM);
            exitSpans.push({
              vehicle: v,
              backS: backOnExit,
              frontS: v.s,
              isTrailing: false,
            });
            justExitedMovementIds.add(v.id);

            // Keep this vehicle's rear overhang as leader for any trailing car inside the SAME movement
            const headInsideExit = v.s - toEdge.entryOffsetS;
            if (headInsideExit < v.profile.lengthM) {
              stillOccupied = true;
              aheadBackS = Math.max(0, cm.data.lengthM - (v.profile.lengthM - headInsideExit));
              aheadSpeed = v.speed;
            }
          } else {
            // Destination lane jammed right up to entryOffsetS; hold cleanly at end of movement
            stillOccupied = true;
            v.s = cm.data.lengthM - 0.01;
            v.speed = 0;
            aheadBackS = Math.max(0, v.s - v.profile.lengthM);
            aheadSpeed = 0;
          }
        } else {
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

  private findLowestBackSpan(spans: readonly SegmentSpan[]): SegmentSpan | null {
    let lowest: SegmentSpan | null = null;
    for (let i = 0; i < spans.length; i++) {
      const sp = spans[i];
      if (!sp) continue;
      if (!lowest || sp.backS < lowest.backS) {
        lowest = sp;
      }
    }
    return lowest;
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

      // Track physical rear bumper of the vehicle immediately ahead on this lane
      // (includes BOTH cars still on the edge AND cars whose rear overhang still spans stopLineS
      // after turning onto ANY movement from this lane!).
      let leaderBackS: number | null = null;
      let leaderSpeed = 0;

      for (let i = 0; i < spans.length; i++) {
        const sp = spans[i];
        if (!sp) continue;

        if (sp.isTrailing) {
          // Trailing rear overhang of a vehicle that entered ANY turn movement from this lane
          leaderBackS = sp.backS;
          leaderSpeed = sp.vehicle.speed;
          continue;
        }

        const v = sp.vehicle;
        const isFinalEdge = v.routePos >= v.routeEdgeIndices.length - 1;
        const finalArrivalS = Math.max(edge.entryOffsetS + 0.25, edge.stopLineS - 0.5);

        // Already integrated this tick inside stepMovementVehicles; still acts as leader for cars behind
        if (justExitedMovementIds.has(v.id)) {
          if (isFinalEdge && v.s >= finalArrivalS) {
            arrivedIds.add(v.id);
            continue;
          }
          leaderBackS = v.s - v.profile.lengthM;
          leaderSpeed = v.speed;
          continue;
        }

        const params = this.idmParamsFor(v, edge);

        // 1. Real physical leader in same lane (including rear overhang of cars turning onto ANY movement)
        let bestAcc = computeIdmAcceleration(v.speed, params, null, 0);
        // Final edges NEVER cross past stopLineS (prevents red-light crossings at signalized destinations)
        let hardMaxS = edge.stopLineS;

        if (leaderBackS !== null) {
          const gap = leaderBackS - v.s;
          const accFollow = computeIdmAcceleration(v.speed, params, gap, leaderSpeed);
          if (accFollow < bestAcc) bestAcc = accFollow;
          const maxBehindLeader = leaderBackS - HARD_MIN_GAP_M;
          if (maxBehindLeader < hardMaxS) hardMaxS = maxBehindLeader;
        }

        // 2. Intersection entry check (only on non-final edges, strictly requiring legal entry lane)
        let chosenMovement: CompiledMovement | null = null;
        let canEnterJunction = false;
        let waitingAtSignal = false;
        let wrongLaneBlocked = false;
        let signalAllowed = false;

        if (!isFinalEdge) {
          const nextEdgeIdx = v.routeEdgeIndices[v.routePos + 1];
          if (nextEdgeIdx !== undefined) {
            chosenMovement = this.pickLegalMovement(edgeIdx, v.lane, nextEdgeIdx);
            if (!chosenMovement) {
              wrongLaneBlocked = true;
            }
          }

          let boxBlocked = true;
          let tailInMov: SegmentSpan | null = null;

          if (chosenMovement) {
            const node = this.nodes[edge.toNodeIdx];
            signalAllowed =
              node?.control === "signal"
                ? this.signals.isMovementGreen(edge.toNodeIdx, chosenMovement.data.id)
                : true;

            if (!signalAllowed) {
              waitingAtSignal = true;
            } else {
              boxBlocked = !this.isJunctionBoxClear(
                chosenMovement,
                edgeLaneSpans,
                activeMovementsByNode,
              );
              const sameMovSpans = movementSpans.get(chosenMovement.index);
              tailInMov =
                sameMovSpans && sameMovSpans.length > 0
                  ? this.findLowestBackSpan(sameMovSpans)
                  : null;
              const movClear = tailInMov === null || tailInMov.backS >= HARD_MIN_GAP_M;
              // Also never cross stopLineS if another car's rear still overhangs this approach lane
              const approachClear = leaderBackS === null;
              canEnterJunction = !boxBlocked && movClear && approachClear;
            }
          }

          if (!boxBlocked && chosenMovement && leaderBackS === null) {
            if (tailInMov !== null) {
              const gapToMovTail = edge.stopLineS - v.s + tailInMov.backS;
              const accMovFollow = computeIdmAcceleration(
                v.speed,
                params,
                gapToMovTail,
                tailInMov.vehicle.speed,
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
                  exitSpans && exitSpans.length > 0 ? this.findLowestBackSpan(exitSpans) : null;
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
                    tailOnExit.vehicle.speed,
                  );
                  if (accExitFollow < bestAcc) bestAcc = accExitFollow;
                }
              }
            }
          } else {
            // Virtual stationary stop line (red light, wrong lane, cross conflict, or spillback)
            const gapToStop = edge.stopLineS - v.s;
            const accStop = computeIdmAcceleration(v.speed, params, gapToStop, 0);
            if (accStop < bestAcc) bestAcc = accStop;
            if (edge.stopLineS < hardMaxS) hardMaxS = edge.stopLineS;
          }
        }

        // 3. Integrate speed & position (ballistic trapezoid, non-negative velocity)
        let vNext = v.speed + bestAcc * this.dtSec;
        if (vNext < 0) vNext = 0;
        const ds = Math.max(0, 0.5 * (v.speed + vNext) * this.dtSec);
        let sNext = v.s + ds;

        if (sNext > hardMaxS) {
          sNext = Math.max(v.s, hardMaxS);
          vNext = Math.max(0, (sNext - v.s) / this.dtSec);
        }

        v.accel = bestAcc;
        v.speed = vNext;
        v.s = sNext;

        // Track wait counters & local-knowledge trial-and-error rerouting
        if (v.speed < 0.6) {
          v.edgeWaitTicks += 1;
          v.totalWaitTicks += 1;
          if (wrongLaneBlocked && edge.stopLineS - v.s < 14) {
            v.wrongLaneWaitTicks += 1;
          } else {
            v.wrongLaneWaitTicks = 0;
          }

          if (!isFinalEdge && v.rerouteCount < MAX_REROUTES_PER_TRIP) {
            if (wrongLaneBlocked && v.wrongLaneWaitTicks >= WRONG_LANE_REROUTE_TICKS) {
              this.tryLocalReroute(v, edge, true);
              v.wrongLaneWaitTicks = 0;
            } else if (v.edgeWaitTicks >= REROUTE_WAIT_THRESHOLD_TICKS) {
              this.tryLocalReroute(v, edge, false);
            }
          }
        } else {
          v.edgeWaitTicks = 0;
          v.wrongLaneWaitTicks = 0;
        }

        let flags = VehicleStateFlags.None;
        if (bestAcc < -0.8) flags |= VehicleStateFlags.Braking;
        if (waitingAtSignal && edge.stopLineS - v.s < 18)
          flags |= VehicleStateFlags.WaitingAtSignal;
        if (v.rerouteCount > 0) flags |= VehicleStateFlags.Rerouted;
        v.stateFlags = flags;

        // 4. Handle trip completion BEFORE stopLineS (never crosses red at destination node)
        if (isFinalEdge && v.s >= finalArrivalS) {
          arrivedIds.add(v.id);
          continue;
        }

        // 5. Handle junction box entry across stopLineS
        if (!isFinalEdge && v.s > edge.stopLineS) {
          if (!canEnterJunction || !chosenMovement || !signalAllowed) {
            this.redLightViolations += 1;
            v.s = edge.stopLineS;
            v.speed = 0;
            leaderBackS = v.s - v.profile.lengthM;
            leaderSpeed = 0;
            continue;
          }

          const excess = Math.min(chosenMovement.data.lengthM - 0.05, v.s - edge.stopLineS);
          const enteredS = excess > 0.01 ? excess : 0.01;

          // Record independent crossing audit entry for checkInvariants()
          this.lastTickCrossings.push({
            vehicleId: v.id,
            nodeIdx: chosenMovement.nodeIdx,
            movementId: chosenMovement.data.id,
            vehicleLane: v.lane,
            movementFromLane: chosenMovement.data.fromLane,
            signalWasGreen: signalAllowed,
          });

          // Retain approach edge in v.trail so followers taking ANY turn respect this car's rear overhang!
          v.trail.unshift({
            kind: "edge",
            edgeIdx: v.edgeIdx,
            lane: v.lane,
            entryS: edge.entryOffsetS,
            exitS: edge.stopLineS,
          });
          v.location = "movement";
          v.movementIdx = chosenMovement.index;
          v.s = enteredS;
          v.stateFlags = VehicleStateFlags.InIntersection;
          this.pruneVehicleTrail(v);

          let mSpans = movementSpans.get(chosenMovement.index);
          if (!mSpans) {
            mSpans = [];
            movementSpans.set(chosenMovement.index, mSpans);
          }
          mSpans.push({
            vehicle: v,
            backS: Math.max(0, v.s - v.profile.lengthM),
            frontS: v.s,
            isTrailing: false,
          });

          let activeSet = activeMovementsByNode.get(chosenMovement.nodeIdx);
          if (!activeSet) {
            activeSet = new Set<number>();
            activeMovementsByNode.set(chosenMovement.nodeIdx, activeSet);
          }
          activeSet.add(chosenMovement.index);

          // CRITICAL (High #1 fix): keep this vehicle's rear overhang as leader for trailing cars
          // on the SAME approach lane during this tick!
          const rearOverhangOnEdge = edge.stopLineS - (v.profile.lengthM - enteredS);
          if (rearOverhangOnEdge < edge.stopLineS) {
            leaderBackS = rearOverhangOnEdge;
            leaderSpeed = v.speed;
          }
          continue;
        }

        leaderBackS = v.s - v.profile.lengthM;
        leaderSpeed = v.speed;
      }
    }
  }

  /** Strict legal lane-to-movement lookup: never jumps from another lane's movement. */
  private pickLegalMovement(
    edgeIdx: number,
    lane: number,
    nextEdgeIdx: number,
  ): CompiledMovement | null {
    return this.movementByExactLane.get(`${edgeIdx}:${lane}:${nextEdgeIdx}`) ?? null;
  }

  private isJunctionBoxClear(
    cm: CompiledMovement,
    edgeLaneSpans: Map<number, SegmentSpan[]>,
    activeMovementsByNode: Map<number, Set<number>>,
  ): boolean {
    // 1. Conflict reservation check against all movements currently occupied (head OR trailing body!)
    const activeSet = activeMovementsByNode.get(cm.nodeIdx);
    if (activeSet) {
      for (const otherIdx of activeSet) {
        if (otherIdx === cm.index) continue;
        if (cm.conflictsWithIdx.has(otherIdx)) {
          return false;
        }
      }
    }

    // 2. Downstream exit lane spillback check: block entry when exit lane has a slow/stopped
    // occupant near entryOffsetS so we don't jam the intersection box.
    const toEdge = this.edges[cm.toEdgeIdx];
    if (!toEdge) return false;
    const toLane = Math.min(toEdge.data.lanes - 1, cm.data.toLane);
    const exitSpans = edgeLaneSpans.get((cm.toEdgeIdx << 4) | toLane);
    if (exitSpans && exitSpans.length > 0) {
      const tailOnExit = this.findLowestBackSpan(exitSpans);
      if (tailOnExit && tailOnExit.vehicle.speed < 2.5) {
        if (tailOnExit.backS - toEdge.entryOffsetS < HARD_MIN_GAP_M + 1.2) {
          return false;
        }
      }
    }

    return true;
  }

  /**
   * Local-knowledge trial-and-error rerouting (ADR 0001):
   * When stuck behind a slow leg or trapped in a wrong turn lane, penalize the blocked leg locally
   * and replan from the upcoming node restricting the first turn to movements legal from `v.lane`.
   */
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

    // Exclude any outgoing leg at toNodeIdx that lacks a legal turn movement from currentEdge/lane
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

    const newTail = findRoute(
      this.nodes.length,
      this.outgoingByNode,
      this.edges,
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
      }
    }
  }

  /**
   * Samples the continuous center-of-body pose (`L * 0.5` behind front bumper `v.s`),
   * seamlessly walking backwards into `v.trail` across segment boundaries without clamping or freezing.
   */
  private updateVehiclePose(v: VehicleInternal): void {
    const pose = this.scratchPose;
    const halfLen = v.profile.lengthM * 0.5;

    if (v.location === "edge") {
      const edge = this.edges[v.edgeIdx];
      if (!edge) return;
      const headInSeg = v.trail.length > 0 ? v.s - edge.entryOffsetS : v.s;
      if (headInSeg >= halfLen || v.trail.length === 0) {
        const rightOff = laneRightOffset(
          v.lane,
          edge.data.lanes,
          edge.data.laneWidthM,
          edge.data.oneway,
        );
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
        this.sampleAlongTrail(v.trail, halfLen - Math.max(0, headInSeg), pose);
      }
    } else {
      const cm = this.movements[v.movementIdx];
      if (!cm) return;
      if (v.s >= halfLen || v.trail.length === 0) {
        const centerS = Math.max(0, v.s - halfLen);
        samplePolylinePose(cm.data.points, cm.data.segLengths, cm.data.segUnits, centerS, 0, pose);
      } else {
        this.sampleAlongTrail(v.trail, halfLen - Math.max(0, v.s), pose);
      }
    }

    v.x = pose.x;
    v.y = pose.y;
    v.ux = pose.ux;
    v.uy = pose.uy;
  }

  private sampleAlongTrail(
    trail: readonly TrailSegment[],
    backDistM: number,
    out: SampledPose,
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
          const rightOff = laneRightOffset(
            seg.lane,
            edge.data.lanes,
            edge.data.laneWidthM,
            edge.data.oneway,
          );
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
          samplePolylinePose(cm.data.points, cm.data.segLengths, cm.data.segUnits, sampleS, 0, out);
          return;
        }
        rem -= seg.lengthM;
      }
    }
  }

  /** Pack active vehicles into a zero-copy transferable Float32Array (stride 8). */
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
   * Canonical unrounded FNV-1a 32-bit state hash mixing exact IEEE-754 float64 bits
   * and all mutable simulation state (PRNG, signals, demand, routes, penalties, trails, kinematics).
   */
  computeStateHash(): number {
    let h = 0x811c9dc5;
    h = fnvMixInt(h, this.tick);
    h = fnvMixInt(h, this.rng.getState());
    h = fnvMixInt(h, this.nextVehicleId);
    h = fnvMixInt(h, this.totalSpawned);
    h = fnvMixInt(h, this.totalArrived);
    h = fnvMixInt(h, this.queuedDemand);
    h = fnvMixInt(h, this.totalReroutes);
    h = fnvMixInt(h, this.vehicles.length);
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

    // Sort vehicle references by ID so hash is strictly order-independent
    const sorted = [...this.vehicles].sort((a, b) => a.id - b.id);
    for (let i = 0; i < sorted.length; i++) {
      const v = sorted[i];
      if (!v) continue;
      h = fnvMixInt(h, v.id);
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
      h = fnvMixFloat64(h, v.x);
      h = fnvMixFloat64(h, v.y);
      h = fnvMixInt(h, v.laneChangeCooldown);
      h = fnvMixInt(h, v.edgeWaitTicks);
      h = fnvMixInt(h, v.wrongLaneWaitTicks);
      h = fnvMixInt(h, v.totalWaitTicks);
      h = fnvMixInt(h, v.rerouteCount);
      h = fnvMixInt(h, v.trail.length);
      for (let ti = 0; ti < v.trail.length; ti++) {
        const seg = v.trail[ti];
        if (!seg) continue;
        h = fnvMixInt(h, seg.kind === "edge" ? 1 : 2);
        h = fnvMixInt(h, seg.kind === "edge" ? seg.edgeIdx : seg.movementIdx);
        h = fnvMixInt(h, seg.kind === "edge" ? seg.lane : seg.nodeIdx);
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
    const count = this.vehicles.length;
    for (let i = 0; i < count; i++) {
      const v = this.vehicles[i];
      if (!v) continue;
      speedSum += v.speed;
      if (v.speed < 0.5) stoppedCount += 1;
    }

    return {
      tick: this.tick,
      simTimeSec: Math.round(this.tick * this.dtSec * 10) / 10,
      activeCount: count,
      totalSpawned: this.totalSpawned,
      totalArrived: this.totalArrived,
      queuedDemand: this.queuedDemand,
      stoppedCount,
      avgSpeedMps: count > 0 ? speedSum / count : 0,
      avgTravelTimeSec: this.totalArrived > 0 ? this.totalTravelTimeSec / this.totalArrived : 0,
      totalReroutes: this.totalReroutes,
      stateHash: includeHash ? this.computeStateHash() : 0,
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
      return {
        id: v.id,
        type: v.type,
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
      };
    }
    return null;
  }

  /**
   * Checks all hard M2 invariants independently of internal counters:
   * - Vehicle conservation (spawned === active + arrived)
   * - Zero red-light runs (no edge vehicle past stopLineS; every last-tick crossing had green & legal lane)
   * - Zero NaN/Infinity states
   * - Zero longitudinal span overlaps across BOTH head and trailing segments on every lane and movement
   * - Zero simultaneous conflicting movements occupied (including trailing overhangs)
   */
  checkInvariants(): InvariantViolation[] {
    const violations: InvariantViolation[] = [];

    if (this.totalSpawned !== this.vehicles.length + this.totalArrived) {
      violations.push({
        kind: "conservation",
        detail: `spawned(${this.totalSpawned}) !== active(${this.vehicles.length}) + arrived(${this.totalArrived})`,
      });
    }

    if (this.redLightViolations > 0) {
      violations.push({
        kind: "red_light",
        detail: `${this.redLightViolations} stop-line crossing attempts without green/reservation`,
      });
    }

    // Independent check of every junction entry that occurred during the last tick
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

    // Independent stop-line and finite-state check across all vehicles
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

    // Full cross-bucket span table (includes head AND trailing body segments!)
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

    const checkSpanList = (label: string, spans: SegmentSpan[]): void => {
      if (spans.length < 2) return;
      for (let i = 0; i < spans.length - 1; i++) {
        const lead = spans[i];
        const fol = spans[i + 1];
        if (!lead || !fol || lead.vehicle === fol.vehicle) continue;
        const gap = lead.backS - fol.frontS;
        if (gap < -0.01) {
          violations.push({
            kind: "overlap",
            detail: `Overlap on ${label}: veh ${fol.vehicle.id} [${fol.backS.toFixed(2)}, ${fol.frontS.toFixed(2)}] overlaps veh ${lead.vehicle.id} [${lead.backS.toFixed(2)}, ${lead.frontS.toFixed(2)}]`,
          });
        }
      }
    };

    for (const [k, spans] of edgeLaneSpans.entries()) {
      checkSpanList(`edgeLane ${k}`, spans);
    }
    for (const [mIdx, spans] of movementSpans.entries()) {
      checkSpanList(`movement ${mIdx}`, spans);
    }

    // Verify no two conflicting movements at any junction are simultaneously occupied (head or trail)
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
