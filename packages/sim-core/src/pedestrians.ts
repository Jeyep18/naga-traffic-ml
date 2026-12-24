/**
 * People on foot: they walk along sidewalks, wait for the light or for a gap, cross (some without a
 * crosswalk or against the light), wait at the curb for a ride, and gather at busy places.
 *
 * Safety works from both sides. A person steps in front of a vehicle only if it can still stop, and
 * a vehicle stops for anyone in or about to enter its path. All numbers here are estimates; Naga has
 * no published pedestrian counts.
 */

import { samplePolylinePose, type SampledPose } from "./kinematics";
import { SeededRng } from "./prng";
import {
  type PedestrianMetrics,
  type SimEdge,
  type SimNetwork,
  type TimeOfDayId,
  VehicleTypeCode,
} from "./types";
import type { WalkNetwork, WalkSite } from "./walkNetwork";

/** Fixed transferable buffer layout: 7 float32 values per person. */
export const PEDESTRIAN_BUFFER_STRIDE = 7;

/** What a person is doing; slot 6 of the pedestrian buffer. */
export const enum PedestrianState {
  Walking = 0,
  WaitingToCross = 1,
  Crossing = 2,
  Gathering = 3,
  WaitingForRide = 4,
  Boarding = 5,
  Alighting = 6,
}

/** Whether people may cross: no working light, light says wait, or light says walk. */
export const enum WalkSignal {
  None = 0,
  Wait = 1,
  Walk = 2,
}

/** A vehicle heading for, or standing on, a crossing place that someone is using. */
export interface VehicleApproach {
  readonly vehicleId: number;
  /** Position (m) of the vehicle's center line across the road, from the site's `a` point. */
  readonly u: number;
  readonly halfW: number;
  readonly lengthM: number;
  readonly speed: number;
  /** Front bumper to the center of the crossing place (m); negative once past it. */
  readonly distM: number;
  readonly halfDepthM: number;
}

export interface StreetView {
  approaches(siteIdx: number): readonly VehicleApproach[];
  walkSignal(siteIdx: number): WalkSignal;
  /** Distance (m, at most 1) from a point to the nearest vehicle body; 0 inside one. */
  bodyDistance(x: number, y: number): number;
}

type RideKind = "public" | "car";

interface Goal {
  readonly kind: "leave" | "ride" | "gather";
  readonly placeIdx: number;
}

export interface Person {
  readonly id: number;
  state: PedestrianState;
  /** Remaining route: link index * 2, plus 1 when walked from its end to its start. */
  steps: number[];
  stepPos: number;
  /** Distance (m) walked along the current link. */
  d: number;
  endD: number;
  goal: Goal;
  readonly speed: number;
  readonly jaywalker: boolean;
  /** Fixed sideways offset (m) so people do not walk in one line. */
  readonly jitter: number;
  avoid: number;
  avoidTarget: number;
  /** Crossing: distance (m) from the start curb, and offset (m) along the road. */
  u: number;
  siteIdx: number;
  /** +1 when crossing from the site's `a` to `b`. */
  siteDir: 1 | -1;
  waitTicks: number;
  blockedTicks: number;
  timer: number;
  ride: RideKind;
  edgeIdx: number;
  edgeS: number;
  vehicleId: number;
  /** Standing spot in a gathering. */
  spot: number;
  targetX: number;
  targetY: number;
  x: number;
  y: number;
  ux: number;
  uy: number;
  moving: number;
}

interface GatherPlace {
  readonly linkIdx: number;
  readonly d: number;
  readonly category: string;
  count: number;
  /** Which standing spots are taken. */
  readonly taken: boolean[];
}

const DT = 0.1;
/** Body radius (m) of a person, and the gap (m) a person wants to a vehicle's path. */
export const PERSON_RADIUS_M = 0.25;
const PATH_MARGIN_M = 0.3;
const BODY_CLEARANCE_M = 0.4;
const MIN_CLEARANCE_M = 0.27;
/** Braking (m/s²) people count on from a driver, always milder than what drivers will do. */
const EXPECTED_BRAKING = 2.8;
const EXPECTED_COURTESY_BRAKING = 1.8;
const COURTESY_BRAKING = 2.3;
const FIRM_BRAKING = 6;
const JAYWALKER_SHARE = 0.3;
const MAX_TRIP_M = 520;
const RIDE_PATIENCE_TICKS = 3600;
/** How long a vehicle stands at the curb while this many people step in. */
export const boardingTicks = (riders: number): number => 30 + riders * 12;
const PEDESTRIAN_SEED_SALT = 0x2f6b1d93;

const TIME_INDEX: Readonly<Record<TimeOfDayId, number>> = {
  morning_rush: 0,
  midday: 1,
  evening_rush: 2,
  late_night: 3,
};

/** Estimated people on the move at once: morning rush, midday, evening rush, late night. */
const WALKERS = [240, 210, 260, 45] as const;

/** Estimated size of the group outside each kind of place, in the same order. */
const CROWDS: Readonly<Record<string, readonly [number, number, number, number]>> = {
  school: [5, 4, 6, 0],
  university: [9, 8, 10, 1],
  college: [6, 5, 7, 0],
  mall: [6, 12, 16, 2],
  marketplace: [12, 10, 9, 1],
  supermarket: [2, 4, 5, 0],
  place_of_worship: [2, 1, 3, 0],
  bus_station: [8, 6, 10, 4],
  hospital: [3, 3, 2, 1],
  townhall: [2, 3, 1, 0],
  plaza: [6, 8, 14, 4],
};

/** Plazas mapped in OSM as landmarks or stops: Plaza Rizal and Plaza Quince Martires. */
const NAGA_PLAZAS: readonly (readonly [number, number])[] = [
  [-318, -14],
  [-235, 105],
];

/** Places in a standing group of three, facing each other. */
const GROUP_SPOTS: readonly (readonly [number, number])[] = [
  [0, 0.45],
  [0.4, -0.25],
  [-0.4, -0.25],
];

export class PedestrianModel {
  readonly people: Person[] = [];
  private readonly rng: SeededRng;
  private readonly net: WalkNetwork;
  private readonly edges: readonly SimEdge[];
  private readonly rideable: readonly boolean[];
  private readonly sidewalks: number[] = [];
  private readonly places: GatherPlace[] = [];
  private readonly linkByEdge: Map<number, number[]> = new Map();
  private timeIndex: number;
  private bays: readonly { edgeIdx: number; s: number }[];
  private onlyBays = false;
  private nextId = 1;

  /** Sites where someone is waiting or crossing. */
  readonly activeSites: Uint8Array;
  /** People crossing at each site, rebuilt every tick. */
  private readonly crossers: Map<number, Person[]> = new Map();
  /** 0 = nobody asks to cross, 1 = polite drivers stop, 2 = every driver stops. */
  private readonly claims: Uint8Array;
  private readonly busyTicks: Uint16Array;
  private readonly restUntil: Int32Array;
  private readonly ridersByEdge: Map<number, Person[]> = new Map();

  /** Jeepneys and tricycles that have driven onto each edge so far. */
  private readonly ridesByEdge: Uint32Array;
  private tick = 0;
  private view: StreetView | null = null;
  private started = 0;
  private finished = 0;
  private crossings = 0;
  private crossingWaitTicks = 0;
  private pickedUp = 0;
  private droppedOff = 0;
  private gaveUp = 0;

  // Route search scratch space, valid where `stamp` matches the current search
  private readonly cost: Float64Array;
  private readonly via: Int32Array;
  private readonly stamp: Int32Array;
  private search = 0;
  private readonly pose: SampledPose = { x: 0, y: 0, ux: 1, uy: 0 };

  constructor(
    net: WalkNetwork,
    network: SimNetwork,
    seed: number,
    timeOfDay: TimeOfDayId,
    rideable: readonly boolean[],
    bays: readonly { edgeIdx: number; s: number }[],
  ) {
    this.net = net;
    this.edges = network.edges;
    this.rideable = rideable;
    this.bays = bays;
    this.ridesByEdge = new Uint32Array(network.edges.length);
    this.timeIndex = TIME_INDEX[timeOfDay];
    this.rng = new SeededRng(seed ^ PEDESTRIAN_SEED_SALT);
    this.activeSites = new Uint8Array(net.sites.length);
    this.claims = new Uint8Array(net.sites.length);
    this.busyTicks = new Uint16Array(net.sites.length);
    this.restUntil = new Int32Array(net.sites.length);
    this.cost = new Float64Array(net.nodes.length);
    this.via = new Int32Array(net.nodes.length);
    this.stamp = new Int32Array(net.nodes.length);

    net.links.forEach((l, i) => {
      if (l.kind !== "sidewalk" || l.lengthM < 2) return;
      this.sidewalks.push(i);
      if (l.edgeIdx < 0) return;
      const list = this.linkByEdge.get(l.edgeIdx);
      if (list) list.push(i);
      else this.linkByEdge.set(l.edgeIdx, [i]);
    });
    const spots = network.pois
      .filter((p) => CROWDS[p.category])
      .map((p) => ({ category: p.category, x: p.x, y: p.y }));
    if (network.districtId.includes("naga")) {
      for (const [x, y] of NAGA_PLAZAS) spots.push({ category: "plaza", x, y });
    }
    for (const p of spots) {
      const near = this.nearestSidewalk(p.x, p.y);
      if (near) this.places.push({ ...near, category: p.category, count: 0, taken: [] });
    }
    if (this.sidewalks.length > 0) this.populate();
  }

  setTimeOfDay(timeOfDay: TimeOfDayId): void {
    this.timeIndex = TIME_INDEX[timeOfDay];
    for (const p of this.people) {
      if (p.state !== PedestrianState.Gathering) continue;
      const place = this.places[p.goal.placeIdx];
      if (place && place.count > this.crowdTarget(place)) {
        p.timer = Math.min(p.timer, this.rng.nextInt(600));
      }
    }
  }

  /** With marked stops only, people walk to a station bay instead of waiting anywhere. */
  setOnlyBays(onlyBays: boolean): void {
    if (this.onlyBays === onlyBays) return;
    this.onlyBays = onlyBays;
    if (!onlyBays) return;
    for (const p of this.people) {
      if (p.state === PedestrianState.WaitingForRide && !this.atBay(p)) this.startTrip(p, "ride");
    }
  }

  private atBay(p: Person): boolean {
    return this.bays.some((b) => b.edgeIdx === p.edgeIdx && Math.abs(b.s - p.edgeS) < 14);
  }

  private crowdTarget(place: GatherPlace): number {
    return CROWDS[place.category]?.[this.timeIndex] ?? 0;
  }

  private nearestSidewalk(x: number, y: number): { linkIdx: number; d: number } | null {
    let best: { linkIdx: number; d: number } | null = null;
    let bestD2 = Infinity;
    for (const linkIdx of this.sidewalks) {
      const link = this.net.links[linkIdx];
      if (!link) continue;
      let acc = 0;
      for (let i = 0; i < link.segLengths.length; i++) {
        const p = link.points[i];
        const unit = link.segUnits[i];
        const len = link.segLengths[i] ?? 0;
        if (!p || !unit) continue;
        const dx = x - p[0];
        const dy = y - p[1];
        const along = Math.max(0, Math.min(len, dx * unit[0] + dy * unit[1]));
        const ex = dx - unit[0] * along;
        const ey = dy - unit[1] * along;
        const d2 = ex * ex + ey * ey;
        if (d2 < bestD2) {
          bestD2 = d2;
          best = { linkIdx, d: acc + along };
        }
        acc += len;
      }
    }
    return best;
  }

  // ---------------------------------------------------------------- arrivals and trips

  private newPerson(x: number, y: number): Person {
    this.started += 1;
    const r = this.rng;
    return {
      id: this.nextId++,
      state: PedestrianState.Walking,
      steps: [],
      stepPos: 0,
      d: 0,
      endD: 0,
      goal: { kind: "leave", placeIdx: -1 },
      speed: 1.1 + r.nextFloat() * 0.45,
      jaywalker: r.nextFloat() < JAYWALKER_SHARE,
      jitter: r.nextFloat() * 2 - 1,
      avoid: 0,
      avoidTarget: 0,
      u: 0,
      siteIdx: -1,
      siteDir: 1,
      waitTicks: 0,
      blockedTicks: 0,
      timer: 0,
      ride: r.nextFloat() < 0.18 ? "car" : "public",
      edgeIdx: -1,
      edgeS: 0,
      vehicleId: 0,
      spot: 0,
      targetX: x,
      targetY: y,
      x,
      y,
      ux: 1,
      uy: 0,
      moving: 0,
    };
  }

  private randomSpot(): { linkIdx: number; d: number } {
    const linkIdx = this.sidewalks[this.rng.nextInt(this.sidewalks.length)] ?? 0;
    return { linkIdx, d: this.rng.nextFloat() * (this.net.links[linkIdx]?.lengthM ?? 0) };
  }

  private spawnAt(linkIdx: number, d: number): Person {
    const p = this.newPerson(0, 0);
    p.steps = [linkIdx * 2];
    p.d = d;
    this.aimAlongLink(p);
    p.x = p.targetX;
    p.y = p.targetY;
    if (this.view) this.standClear(p, this.view);
    this.people.push(p);
    return p;
  }

  /** Moves people who start out beside a parked vehicle away from it. */
  settle(view: StreetView): void {
    for (const p of this.people) this.standClear(p, view);
  }

  private standClear(p: Person, view: StreetView): void {
    while (view.bodyDistance(p.targetX, p.targetY) < BODY_CLEARANCE_M && p.avoid < 1.4) {
      p.avoid += 0.2;
      if (p.state === PedestrianState.Walking) this.aimAlongLink(p);
      else this.aimStanding(p);
    }
    p.avoidTarget = p.avoid;
    p.x = p.targetX;
    p.y = p.targetY;
  }

  private populate(): void {
    this.places.forEach((place, i) => {
      const n = this.crowdTarget(place);
      for (let k = 0; k < n; k++) {
        const p = this.spawnAt(place.linkIdx, place.d);
        p.goal = { kind: "gather", placeIdx: i };
        this.gather(p);
        p.x = p.targetX;
        p.y = p.targetY;
      }
    });
    const walkers = WALKERS[this.timeIndex] ?? 0;
    for (let i = 0; i < walkers; i++) this.addWalker();
  }

  private addWalker(): void {
    // Most people set out from a busy place, the rest from anywhere
    const place = this.places[this.rng.nextInt(this.places.length)];
    const busy = place && this.crowdTarget(place) > 0 && this.rng.nextFloat() < 0.45;
    const spot = busy ? place : this.randomSpot();
    this.startTrip(this.spawnAt(spot.linkIdx, spot.d));
  }

  /** Gives a person somewhere to walk; drops the trip if no place is in reach. */
  private startTrip(p: Person, want?: "ride"): void {
    const from = this.stepLink(p);
    const fromLink = from.link;
    if (!fromLink) {
      this.leave(p);
      return;
    }
    const fromD = from.reversed ? fromLink.lengthM - p.d : p.d;
    const here = from.linkIdx;
    const roll = this.rng.nextFloat();
    let target: { linkIdx: number; d: number } | null = null;
    let goal: Goal = { kind: "leave", placeIdx: -1 };

    if (want === "ride" || roll < 0.24) {
      goal = { kind: "ride", placeIdx: -1 };
      target = this.findRideSpot(p, here, fromD);
    } else if (roll < 0.62) {
      const placeIdx = this.findOpenPlace(p);
      const place = this.places[placeIdx];
      if (place) {
        goal = { kind: "gather", placeIdx };
        target = place;
      }
    }
    if (!target) {
      goal = { kind: "leave", placeIdx: -1 };
      for (let k = 0; k < 14 && !target; k++) {
        const spot = this.randomSpot();
        const q = this.net.links[spot.linkIdx]?.points[0];
        if (!q || spot.linkIdx === here) continue;
        const dist = this.distance(p.x, p.y, q[0], q[1]);
        if (dist > 40 && dist < MAX_TRIP_M * 0.7) target = spot;
      }
    }
    const steps = target && this.findRoute(p, here, fromD, target.linkIdx, target.d);
    if (!target || !steps) {
      this.leave(p);
      return;
    }
    const first = steps[0] ?? 0;
    const last = steps[steps.length - 1] ?? 0;
    const lastLen = this.net.links[last >> 1]?.lengthM ?? 0;
    p.goal = goal;
    p.steps = steps;
    p.stepPos = 0;
    p.d = first & 1 ? fromLink.lengthM - fromD : fromD;
    p.endD = last & 1 ? lastLen - target.d : target.d;
    p.state = PedestrianState.Walking;
    p.timer = 0;
    p.edgeIdx = -1;
  }

  private findOpenPlace(p: Person): number {
    for (let k = 0; k < 30; k++) {
      const i = this.rng.nextInt(this.places.length);
      const place = this.places[i];
      if (!place || i === p.goal.placeIdx || place.count >= this.crowdTarget(place)) continue;
      const q = this.net.links[place.linkIdx]?.points[0];
      if (q && this.distance(p.x, p.y, q[0], q[1]) < MAX_TRIP_M) return i;
    }
    return -1;
  }

  /** A curb where vehicles can pull up: a station bay under marked stops, else a nearby road. */
  private findRideSpot(p: Person, here: number, d: number): { linkIdx: number; d: number } | null {
    if (this.onlyBays) {
      let best: { linkIdx: number; d: number } | null = null;
      let bestDist = MAX_TRIP_M * 1.6;
      for (const bay of this.bays) {
        const spot = this.spotOnEdge(bay.edgeIdx, bay.s);
        const q = spot && this.net.links[spot.linkIdx]?.points[0];
        if (!spot || !q) continue;
        const dist = this.distance(p.x, p.y, q[0], q[1]);
        if (dist < bestDist) {
          bestDist = dist;
          best = spot;
        }
      }
      return best;
    }
    // People tend to wait where others already do
    if (p.ride === "public" && this.rng.nextFloat() < 0.7) {
      const other = this.people.find(
        (q) =>
          q.state === PedestrianState.WaitingForRide &&
          q.ride === "public" &&
          q.timer > RIDE_PATIENCE_TICKS / 2 &&
          this.distance(p.x, p.y, q.x, q.y) < 260,
      );
      if (other) return { linkIdx: this.stepLink(other).linkIdx, d: other.d };
    }
    let best = this.canWaitOn(here, d) ? { linkIdx: here, d } : null;
    let bestSeen = best ? this.ridesSeen(here) : -1;
    for (let k = 0; k < 60; k++) {
      const spot = this.randomSpot();
      const q = this.net.links[spot.linkIdx]?.points[0];
      if (!q || this.distance(p.x, p.y, q[0], q[1]) > 260) continue;
      if (!this.canWaitOn(spot.linkIdx, spot.d) || this.ridesSeen(spot.linkIdx) <= bestSeen)
        continue;
      best = spot;
      bestSeen = this.ridesSeen(spot.linkIdx);
    }
    return best;
  }

  /** People know which roads the jeepneys and tricycles use. */
  private ridesSeen(linkIdx: number): number {
    return this.ridesByEdge[this.net.links[linkIdx]?.edgeIdx ?? -1] ?? 0;
  }

  noteRide(edgeIdx: number): void {
    this.ridesByEdge[edgeIdx] = (this.ridesByEdge[edgeIdx] ?? 0) + 1;
  }

  private spotOnEdge(edgeIdx: number, s: number): { linkIdx: number; d: number } | null {
    for (const linkIdx of this.linkByEdge.get(edgeIdx) ?? []) {
      const link = this.net.links[linkIdx];
      if (!link) continue;
      const d = (s - link.edgeS) * link.edgeDir;
      if (d >= 0 && d <= link.lengthM) return { linkIdx, d };
    }
    return null;
  }

  private canWaitOn(linkIdx: number, d: number): boolean {
    const link = this.net.links[linkIdx];
    if (!link || link.edgeIdx < 0 || !this.rideable[link.edgeIdx]) return false;
    const e = this.edges[link.edgeIdx];
    const s = link.edgeS + d * link.edgeDir;
    return e !== undefined && s > e.startOffsetM + 20 && s < e.lengthM - e.stopLineOffsetM - 18;
  }

  private distance(ax: number, ay: number, bx: number, by: number): number {
    return Math.sqrt((ax - bx) * (ax - bx) + (ay - by) * (ay - by));
  }

  /** Shortest walk in meters, counting time spent at crossings; steps as in `Person.steps`. */
  private findRoute(
    p: Person,
    fromLink: number,
    fromD: number,
    toLink: number,
    toD: number,
  ): number[] | null {
    if (fromLink === toLink) return [fromLink * 2 + (toD < fromD ? 1 : 0)];
    const { links, nodes, linksAt, sites } = this.net;
    const a = links[fromLink];
    const b = links[toLink];
    const goalPt = b?.points[0];
    if (!a || !b || !goalPt) return null;
    this.search += 1;
    const { cost, via, stamp, search } = this;
    // Binary heap of (estimate, node)
    const keys: number[] = [];
    const vals: number[] = [];
    const push = (node: number, c: number, link: number): void => {
      if (stamp[node] === search && (cost[node] ?? 0) <= c) return;
      stamp[node] = search;
      cost[node] = c;
      via[node] = link;
      const pt = nodes[node];
      const h = pt ? this.distance(pt[0], pt[1], goalPt[0], goalPt[1]) - b.lengthM : 0;
      const key = c + Math.max(0, h);
      let i = keys.length;
      keys.push(key);
      vals.push(node);
      while (i > 0) {
        const up = (i - 1) >> 1;
        if ((keys[up] ?? 0) <= key) break;
        keys[i] = keys[up] ?? 0;
        vals[i] = vals[up] ?? 0;
        i = up;
      }
      keys[i] = key;
      vals[i] = node;
    };
    const pop = (): number => {
      const top = vals[0] ?? -1;
      const key = keys.pop() ?? 0;
      const val = vals.pop() ?? 0;
      const n = keys.length;
      if (n > 0) {
        let i = 0;
        for (;;) {
          let c = i * 2 + 1;
          if (c >= n) break;
          if (c + 1 < n && (keys[c + 1] ?? 0) < (keys[c] ?? 0)) c += 1;
          if ((keys[c] ?? 0) >= key) break;
          keys[i] = keys[c] ?? 0;
          vals[i] = vals[c] ?? 0;
          i = c;
        }
        keys[i] = key;
        vals[i] = val;
      }
      return top;
    };

    push(a.from, fromD, fromLink * 2 + 1);
    push(a.to, a.lengthM - fromD, fromLink * 2);
    let bestEnd = Infinity;
    let endNode = -1;
    let settled = 0;
    while (keys.length > 0 && settled < 3000) {
      if ((keys[0] ?? 0) >= bestEnd) break;
      const node = pop();
      settled += 1;
      const c = cost[node] ?? 0;
      if (node === b.from && c + toD < bestEnd) {
        bestEnd = c + toD;
        endNode = node;
      }
      if (node === b.to && c + b.lengthM - toD < bestEnd) {
        bestEnd = c + b.lengthM - toD;
        endNode = node;
      }
      for (const li of linksAt[node] ?? []) {
        const link = links[li];
        if (!link || li === fromLink || li === toLink) continue;
        const forward = link.from === node;
        let w = link.lengthM;
        const site = sites[link.siteIdx];
        if (site) w += this.crossingCost(site, p.jaywalker);
        push(forward ? link.to : link.from, c + w, li * 2 + (forward ? 0 : 1));
      }
    }
    if (endNode < 0) return null;
    const steps = [toLink * 2 + (endNode === b.from ? 0 : 1)];
    for (let node = endNode, guard = 0; guard < 400; guard++) {
      const step = via[node] ?? 0;
      steps.push(step);
      if (step >> 1 === fromLink) return steps.reverse();
      const link = links[step >> 1];
      if (!link) return null;
      node = step & 1 ? link.to : link.from;
    }
    return null;
  }

  private crossingCost(site: WalkSite, jaywalker: boolean): number {
    if (site.marked) return 8;
    const quiet = this.edges[site.edgeIdx]?.highway === "residential";
    return quiet ? 10 : jaywalker ? 14 : 70;
  }

  private leave(p: Person): void {
    p.timer = -1;
    p.state = PedestrianState.Walking;
  }

  // ---------------------------------------------------------------- moving

  private stepLink(p: Person) {
    const step = p.steps[p.stepPos] ?? 0;
    return { linkIdx: step >> 1, link: this.net.links[step >> 1], reversed: (step & 1) === 1 };
  }

  /** Sets the point a person walks toward from their place along the current link. */
  private aimAlongLink(p: Person): void {
    const { link, reversed } = this.stepLink(p);
    if (!link) return;
    const along = reversed ? link.lengthM - p.d : p.d;
    const side =
      link.kind === "sidewalk" ? link.awayFromRoad * (p.jitter * 0.18 + 0.05 + p.avoid) : 0;
    samplePolylinePose(link.points, link.segLengths, link.segUnits, along, side, this.pose);
    p.targetX = this.pose.x;
    p.targetY = this.pose.y;
    if (p.state === PedestrianState.Walking) {
      p.ux = reversed ? -this.pose.ux : this.pose.ux;
      p.uy = reversed ? -this.pose.uy : this.pose.uy;
    }
  }

  /** Walks straight toward the target point without coming near a vehicle. */
  private walkToTarget(p: Person, view: StreetView, pace = 1.35): boolean {
    const dx = p.targetX - p.x;
    const dy = p.targetY - p.y;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (dist < 0.01) {
      p.moving = 0;
      return true;
    }
    const stepM = Math.min(dist, p.speed * pace * DT);
    const nx = p.x + (dx / dist) * stepM;
    const ny = p.y + (dy / dist) * stepM;
    if (!this.mayStand(p, nx, ny, view)) {
      p.moving = 0;
      p.avoidTarget = Math.min(1.1, p.avoid + 0.3);
      return false;
    }
    p.x = nx;
    p.y = ny;
    p.moving = stepM / DT;
    if (dist > 0.3) {
      p.ux = dx / dist;
      p.uy = dy / dist;
    }
    return true;
  }

  private mayStand(p: Person, x: number, y: number, view: StreetView): boolean {
    const next = view.bodyDistance(x, y);
    if (next >= BODY_CLEARANCE_M) return true;
    const min = p.blockedTicks > 60 ? MIN_CLEARANCE_M : BODY_CLEARANCE_M - 0.02;
    return next >= min || next >= view.bodyDistance(p.x, p.y) - 1e-6;
  }

  /** Steps aside for parked vehicles that stick out over the curb. */
  private keepClearOfVehicles(p: Person, view: StreetView): void {
    if ((this.tick + p.id) % 4 === 0) {
      const ahead = p.state === PedestrianState.Walking ? 1.2 : 0;
      const near = Math.min(
        view.bodyDistance(p.x, p.y),
        ahead > 0 ? view.bodyDistance(p.x + p.ux * ahead, p.y + p.uy * ahead) : 1,
      );
      if (near < 0.5) p.avoidTarget = Math.min(1.1, p.avoid + 0.35);
      else if (near > 0.95) p.avoidTarget = Math.max(0, p.avoid - 0.2);
    }
    const delta = p.avoidTarget - p.avoid;
    p.avoid += Math.max(-0.05, Math.min(0.09, delta));
  }

  step(view: StreetView): void {
    this.tick += 1;
    this.view = view;
    this.crossers.clear();
    this.claims.fill(0);
    this.ridersByEdge.clear();
    for (const p of this.people) {
      if (p.state === PedestrianState.Crossing) this.addCrosser(p);
    }

    const walkers = WALKERS[this.timeIndex] ?? 0;
    let walking = 0;
    for (const p of this.people) if (p.state !== PedestrianState.Gathering) walking += 1;
    if (this.tick % 3 === 0 && walking < walkers && this.sidewalks.length > 0) this.addWalker();

    for (let i = 0; i < this.people.length; i++) {
      const p = this.people[i];
      if (p) this.stepPerson(p, view);
    }

    let kept = 0;
    for (const p of this.people) {
      if (p.timer === -1) this.finished += 1;
      else this.people[kept++] = p;
    }
    this.people.length = kept;

    this.activeSites.fill(0);
    for (const p of this.people) {
      if (p.siteIdx >= 0) this.activeSites[p.siteIdx] = 1;
    }
    for (let i = 0; i < this.busyTicks.length; i++) {
      const busy = this.busyTicks[i] ?? 0;
      if ((this.claims[i] ?? 0) > 0 || this.crossers.has(i)) {
        this.busyTicks[i] = Math.min(60000, busy + 1);
      } else if (busy > 0) this.busyTicks[i] = 0;
      // After 18 s without a break, let the vehicles go for a while
      if (busy > 180 && this.tick >= (this.restUntil[i] ?? 0)) {
        this.restUntil[i] = this.tick + 80;
        this.busyTicks[i] = 0;
      }
    }
  }

  private addCrosser(p: Person): void {
    const list = this.crossers.get(p.siteIdx);
    if (list) list.push(p);
    else this.crossers.set(p.siteIdx, [p]);
  }

  private stepPerson(p: Person, view: StreetView): void {
    if (p.timer === -1) return;
    switch (p.state) {
      case PedestrianState.Walking: {
        this.stepWalking(p, view);
        return;
      }
      case PedestrianState.WaitingToCross: {
        this.stepWaitingToCross(p, view);
        return;
      }
      case PedestrianState.Crossing: {
        this.stepCrossing(p, view);
        return;
      }
      case PedestrianState.Gathering:
      case PedestrianState.WaitingForRide: {
        this.stepStanding(p, view);
        return;
      }
      case PedestrianState.Boarding:
        this.walkToTarget(p, view, 1);
        p.timer -= 1;
        // The vehicle left without them, for example because it was towed
        if (p.timer <= 0) this.waitForRide(p);
        return;
      case PedestrianState.Alighting:
        this.keepClearOfVehicles(p, view);
        this.aimAlongLink(p);
        p.blockedTicks = this.walkToTarget(p, view, 1) ? 0 : p.blockedTicks + 1;
        if (p.blockedTicks > 300) this.leave(p);
        else if (this.distance(p.x, p.y, p.targetX, p.targetY) < 0.25) this.startTrip(p);
        return;
    }
  }

  private stepWalking(p: Person, view: StreetView): void {
    const { link } = this.stepLink(p);
    if (!link) {
      this.leave(p);
      return;
    }
    this.keepClearOfVehicles(p, view);
    // Do not run ahead of a body that has to step around something
    const lag = this.distance(p.x, p.y, p.targetX, p.targetY);
    if (lag < 0.5) p.d += p.speed * DT;
    const isLast = p.stepPos >= p.steps.length - 1;
    const end = isLast ? p.endD : link.lengthM;
    if (p.d >= end) {
      p.d = end;
      if (isLast) {
        this.arrive(p);
        return;
      }
      this.beginNextStep(p);
      if (p.siteIdx >= 0) return;
    }
    this.aimAlongLink(p);
    const keepX = p.ux;
    const keepY = p.uy;
    if (!this.walkToTarget(p, view)) p.blockedTicks += 1;
    else p.blockedTicks = 0;
    if (lag < 0.4) {
      p.ux = keepX;
      p.uy = keepY;
    }
    // Hopelessly boxed in by parked vehicles: go indoors
    if (p.blockedTicks > 300) this.leave(p);
  }

  /** Moves on to the next link, waiting first when it is a crossing. */
  private beginNextStep(p: Person): void {
    p.stepPos += 1;
    p.d = 0;
    const { link, reversed } = this.stepLink(p);
    const site = link && this.net.sites[link.siteIdx];
    if (!site) return;
    p.state = PedestrianState.WaitingToCross;
    p.siteIdx = site.index;
    p.siteDir = reversed ? -1 : 1;
    p.waitTicks = 0;
    p.avoid = 0;
    p.avoidTarget = 0;
    this.placeAtSite(p, site, -0.1 - (p.id % 4) * 0.18);
  }

  private placeAtSite(p: Person, site: WalkSite, u: number): void {
    const ex = (site.bx - site.ax) / site.lengthM;
    const ey = (site.by - site.ay) / site.lengthM;
    const fromA = p.siteDir === 1 ? u : site.lengthM - u;
    const w = p.jitter * (site.halfDepthM - PERSON_RADIUS_M - 0.05);
    p.u = u;
    p.targetX = site.ax + ex * fromA - ey * w;
    p.targetY = site.ay + ey * fromA + ex * w;
  }

  /** Whether stepping (or walking on) into this vehicle's path is safe. */
  private pathClear(p: Person, site: WalkSite, a: VehicleApproach, onRoad: boolean, claim: number) {
    const center = p.siteDir === 1 ? a.u : site.lengthM - a.u;
    const rel = center - p.u;
    const need = a.halfW + PERSON_RADIUS_M + PATH_MARGIN_M;
    if (rel < -need || (onRoad && rel <= need)) return true;
    const reachSec = Math.max(0, rel - need) / p.speed;
    const leaveSec = (rel + need) / p.speed;
    // Farther lanes are judged on the way
    if (onRoad && reachSec > 1) return true;
    const stopM = a.distM - a.halfDepthM - 0.5;
    if (stopM >= -0.3) {
      if (a.speed < 0.3) return true;
      const yields = onRoad || claim === 2 || (claim === 1 && isPolite(a.vehicleId, site.index));
      const braking = onRoad ? EXPECTED_BRAKING : EXPECTED_COURTESY_BRAKING;
      if (yields && stopM > (a.speed * a.speed) / (2 * braking) + 0.3) return true;
      return stopM / (a.speed + 0.8) > leaveSec + 0.8;
    }
    const clearM = a.distM + a.lengthM + a.halfDepthM + 0.4;
    if (clearM < 0) return true;
    if (a.speed > 0.8) return clearM / a.speed < reachSec - 0.2;
    // Standing vehicle on the crossing: after a while, walk up to it and wait there
    return !onRoad && p.waitTicks > 250 && rel - need > 1.2;
  }

  private stepWaitingToCross(p: Person, view: StreetView): void {
    const site = this.net.sites[p.siteIdx];
    if (!site) {
      this.leave(p);
      return;
    }
    this.walkToTarget(p, view);
    p.ux = ((site.bx - site.ax) / site.lengthM) * p.siteDir;
    p.uy = ((site.by - site.ay) / site.lengthM) * p.siteDir;
    p.waitTicks += 1;
    if (this.distance(p.x, p.y, p.targetX, p.targetY) > 0.15) return;

    const signal = view.walkSignal(p.siteIdx);
    let claim = 0;
    if (signal === WalkSignal.Walk || p.waitTicks > 900) claim = 2;
    else if (signal === WalkSignal.Wait) {
      if (!p.jaywalker || p.waitTicks < 40) return;
    } else if (this.tick >= (this.restUntil[p.siteIdx] ?? 0)) {
      const firm = site.marked ? 100 : 180;
      const ask = site.marked ? 8 : 70;
      claim = p.waitTicks > firm ? 2 : p.waitTicks > ask ? 1 : 0;
    }
    if (claim > (this.claims[p.siteIdx] ?? 0)) this.claims[p.siteIdx] = claim;

    for (const a of view.approaches(p.siteIdx)) {
      if (!this.pathClear(p, site, a, false, claim)) return;
    }
    this.crossings += 1;
    this.crossingWaitTicks += p.waitTicks;
    p.state = PedestrianState.Crossing;
    p.blockedTicks = 0;
    this.addCrosser(p);
  }

  private stepCrossing(p: Person, view: StreetView): void {
    const site = this.net.sites[p.siteIdx];
    if (!site) {
      this.leave(p);
      return;
    }
    let clear = true;
    for (const a of view.approaches(p.siteIdx)) {
      if (!this.pathClear(p, site, a, true, 2)) {
        clear = false;
        break;
      }
    }
    const from = p.u;
    if (clear) {
      this.placeAtSite(p, site, from + p.speed * 1.08 * DT);
      if (this.mayStand(p, p.targetX, p.targetY, view)) {
        p.x = p.targetX;
        p.y = p.targetY;
        p.moving = p.speed * 1.08;
      } else clear = false;
    }
    if (!clear) {
      p.u = from;
      p.moving = 0;
      p.blockedTicks += 1;
      // After letting traffic through for 4 s, try again
      if (p.blockedTicks > 110) p.blockedTicks = 1;
      return;
    }
    p.blockedTicks = 0;
    if (p.u < site.lengthM) return;
    p.siteIdx = -1;
    p.state = PedestrianState.Walking;
    if (p.stepPos + 1 >= p.steps.length) {
      this.leave(p);
      return;
    }
    this.beginNextStep(p);
  }

  private arrive(p: Person): void {
    if (p.goal.kind === "gather") {
      this.gather(p);
      return;
    }
    if (p.goal.kind === "ride") {
      this.waitForRide(p);
      return;
    }
    this.leave(p);
  }

  private gather(p: Person): void {
    const place = this.places[p.goal.placeIdx];
    const link = place && this.net.links[place.linkIdx];
    if (!place || !link) {
      this.leave(p);
      return;
    }
    let n = 0;
    while (place.taken[n]) n += 1;
    place.taken[n] = true;
    place.count += 1;
    p.spot = n;
    const group = Math.floor(n / 3);
    const spot = GROUP_SPOTS[n % 3] ?? [0, 0];
    const spread = Math.floor((group + 1) / 2) * 3.1 * (group % 2 === 0 ? 1 : -1);
    const d = Math.max(0.5, Math.min(link.lengthM - 0.5, place.d + spread + spot[0]));
    p.steps = [place.linkIdx * 2];
    p.stepPos = 0;
    p.d = d;
    p.state = PedestrianState.Gathering;
    p.timer = 900 + this.rng.nextInt(3000);
    p.edgeS = spot[1] + 0.35;
    this.aimStanding(p);
    p.ux = -spot[0];
    p.uy = 0.2 - spot[1];
    const len = Math.sqrt(p.ux * p.ux + p.uy * p.uy) || 1;
    const fx = p.ux / len;
    const fy = p.uy / len;
    // Turn from (along, away from road) into map directions
    const side = link.awayFromRoad;
    p.ux = this.pose.ux * fx + this.pose.uy * side * fy;
    p.uy = this.pose.uy * fx - this.pose.ux * side * fy;
  }

  /** Aims at a standing place beside the walking path; `edgeS` holds its distance from the path. */
  private aimStanding(p: Person): void {
    const { link } = this.stepLink(p);
    if (!link) return;
    const away = p.state === PedestrianState.Gathering ? p.edgeS : -0.15 + p.jitter * 0.1;
    samplePolylinePose(
      link.points,
      link.segLengths,
      link.segUnits,
      p.d,
      link.awayFromRoad * (away + p.avoid),
      this.pose,
    );
    p.targetX = this.pose.x;
    p.targetY = this.pose.y;
  }

  private waitForRide(p: Person): void {
    const { link, linkIdx, reversed } = this.stepLink(p);
    if (!link || link.edgeIdx < 0) {
      this.leave(p);
      return;
    }
    if (reversed) {
      p.d = link.lengthM - p.d;
      p.steps = [linkIdx * 2];
      p.stepPos = 0;
    }
    p.d = Math.max(0.3, Math.min(link.lengthM - 0.3, p.d + p.jitter * 2));
    p.state = PedestrianState.WaitingForRide;
    p.edgeIdx = link.edgeIdx;
    p.edgeS = link.edgeS + p.d * link.edgeDir;
    if (this.onlyBays && !this.atBay(p)) {
      this.startTrip(p, "ride");
      return;
    }
    p.vehicleId = 0;
    p.timer = RIDE_PATIENCE_TICKS;
  }

  private stepStanding(p: Person, view: StreetView): void {
    this.keepClearOfVehicles(p, view);
    this.aimStanding(p);
    const { ux, uy } = p;
    this.walkToTarget(p, view, 1);
    p.ux = ux;
    p.uy = uy;
    p.timer -= 1;
    if (p.state === PedestrianState.WaitingForRide) {
      const { link } = this.stepLink(p);
      if (link) {
        // Watch the road for the next ride
        const away = link.awayFromRoad;
        p.ux = -this.pose.uy * away * 0.8 - this.pose.ux * link.edgeDir * 0.6;
        p.uy = this.pose.ux * away * 0.8 - this.pose.uy * link.edgeDir * 0.6;
      }
      if (p.timer > 0) {
        const list = this.ridersByEdge.get(p.edgeIdx);
        if (list) list.push(p);
        else this.ridersByEdge.set(p.edgeIdx, [p]);
        return;
      }
      this.gaveUp += 1;
      this.startTrip(p);
      return;
    }
    if (p.timer > 0) return;
    const place = this.places[p.goal.placeIdx];
    if (place) {
      if (place.count <= this.crowdTarget(place) && this.rng.nextFloat() < 0.8) {
        p.timer = 900 + this.rng.nextInt(1200);
        return;
      }
      place.count -= 1;
      place.taken[p.spot] = false;
    }
    this.startTrip(p);
  }

  // ---------------------------------------------------------------- vehicles

  /** Whether a driver has to stop before the crossing place, `stopM` ahead of the bumper. */
  mustStop(siteIdx: number, a: VehicleApproach): boolean {
    const site = this.net.sites[siteIdx];
    const stopM = a.distM - a.halfDepthM - 0.5;
    if (!site || stopM < (a.speed < 1 ? -0.3 : 0)) return false;
    const brakingM = (a.speed * a.speed) / 2;
    if (stopM + 0.05 < brakingM / FIRM_BRAKING) return false;
    const clearSec = (stopM + a.halfDepthM * 2 + a.lengthM + 1) / Math.max(a.speed, 2);
    const need = a.halfW + PERSON_RADIUS_M + PATH_MARGIN_M;
    for (const p of this.crossers.get(siteIdx) ?? []) {
      const rel = (p.siteDir === 1 ? a.u : site.lengthM - a.u) - p.u;
      if (rel < -need) continue;
      if (rel > need && p.blockedTicks > 70) continue;
      if (Math.max(0, rel - need) / p.speed > clearSec + 1) continue;
      return true;
    }
    const claim = this.claims[siteIdx] ?? 0;
    if (claim === 0 || (claim === 1 && !isPolite(a.vehicleId, siteIdx))) return false;
    return stopM > brakingM / COURTESY_BRAKING;
  }

  /** Nearest rider ahead on an edge that this kind of vehicle would pick up. */
  findRider(edgeIdx: number, type: VehicleTypeCode, minS: number, maxS: number): number {
    let best = Infinity;
    for (const p of this.ridersByEdge.get(edgeIdx) ?? []) {
      if (!wantsRide(p, type) || p.edgeS < minS || p.edgeS > maxS) continue;
      if (p.edgeS < best) best = p.edgeS;
    }
    return best;
  }

  /** Starts boarding for riders beside a stopped vehicle; returns how many come aboard. */
  startBoarding(
    v: { id: number; type: VehicleTypeCode; edgeIdx: number },
    backS: number,
    frontS: number,
    seats: number,
    sideX: number,
    sideY: number,
  ): number {
    const boarding: Person[] = [];
    for (const p of this.ridersByEdge.get(v.edgeIdx) ?? []) {
      if (boarding.length >= seats || p.state !== PedestrianState.WaitingForRide) continue;
      if (!wantsRide(p, v.type) || p.edgeS < backS - 6 || p.edgeS > frontS + 6) continue;
      p.state = PedestrianState.Boarding;
      p.vehicleId = v.id;
      p.targetX = sideX;
      p.targetY = sideY;
      boarding.push(p);
    }
    // Nobody may give up while the vehicle is still loading
    const patience = Math.max(200, boardingTicks(boarding.length) + 20);
    for (const p of boarding) p.timer = patience;
    return boarding.length;
  }

  finishBoarding(vehicleId: number): void {
    for (const p of this.people) {
      if (p.state !== PedestrianState.Boarding || p.vehicleId !== vehicleId) continue;
      p.timer = -1;
      this.pickedUp += 1;
    }
  }

  /** A passenger gets off beside the vehicle and walks on. False when there is no safe place to. */
  alight(edgeIdx: number, s: number, x: number, y: number): boolean {
    const spot = this.spotOnEdge(edgeIdx, s);
    if (!spot || (this.view?.bodyDistance(x, y) ?? 1) < BODY_CLEARANCE_M) return false;
    const p = this.spawnAt(spot.linkIdx, spot.d);
    p.x = x;
    p.y = y;
    p.state = PedestrianState.Alighting;
    this.droppedOff += 1;
    return true;
  }

  /** People standing or walking on the road surface, whom vehicles must not touch. */
  isOnRoad(p: Person): boolean {
    return (
      p.state === PedestrianState.Crossing ||
      p.state === PedestrianState.Boarding ||
      p.state === PedestrianState.Alighting
    );
  }

  anyoneWithin(x: number, y: number, radiusM: number, onRoadOnly = false): boolean {
    return this.people.some(
      (p) => (!onRoadOnly || this.isOnRoad(p)) && this.distance(p.x, p.y, x, y) < radiusM,
    );
  }

  pack(): Float32Array {
    const buf = new Float32Array(this.people.length * PEDESTRIAN_BUFFER_STRIDE);
    this.people.forEach((p, i) => {
      buf.set([p.id, p.x, p.y, p.ux, p.uy, p.moving, p.state], i * PEDESTRIAN_BUFFER_STRIDE);
    });
    return buf;
  }

  /** Numbers that change whenever anything about the people changes, for the state hash. */
  hashValues(): number[] {
    const out = [this.rng.getState(), this.started, this.finished, this.people.length];
    for (const p of this.people) out.push(p.id, p.state, p.x, p.y, p.timer, p.waitTicks);
    return out;
  }

  getMetrics(): PedestrianMetrics {
    let crossing = 0;
    let waitingToCross = 0;
    let waitingForRide = 0;
    let gathered = 0;
    for (const p of this.people) {
      if (p.state === PedestrianState.Crossing) crossing += 1;
      else if (p.state === PedestrianState.WaitingToCross) waitingToCross += 1;
      else if (p.state === PedestrianState.WaitingForRide) waitingForRide += 1;
      else if (p.state === PedestrianState.Gathering) gathered += 1;
    }
    return {
      people: this.people.length,
      crossing,
      waitingToCross,
      waitingForRide,
      gathered,
      totalCrossings: this.crossings,
      avgCrossingWaitSec: this.crossings > 0 ? (this.crossingWaitTicks * DT) / this.crossings : 0,
      totalPickedUp: this.pickedUp,
      totalDroppedOff: this.droppedOff,
      totalGaveUp: this.gaveUp,
    };
  }

  /** Everyone who appeared is either still here or finished. */
  isConserved(): boolean {
    return this.started === this.people.length + this.finished;
  }
}

/** About six in ten drivers stop for someone waiting at the curb. */
function isPolite(vehicleId: number, siteIdx: number): boolean {
  return (vehicleId * 7 + siteIdx * 3) % 10 < 6;
}

function wantsRide(p: Person, type: VehicleTypeCode): boolean {
  if (p.ride === "car") return type === VehicleTypeCode.Car;
  return (
    type === VehicleTypeCode.Jeepney ||
    type === VehicleTypeCode.Tricycle ||
    type === VehicleTypeCode.ETrike
  );
}
