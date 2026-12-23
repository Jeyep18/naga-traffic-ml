/**
 * Where people can walk: sidewalks along every road, the corners that join them, and the places
 * where they cross. Built once from `SimNetwork`; only basic arithmetic and `Math.sqrt`.
 *
 * Every junction arm and every long block has a crossing place. Some are marked crosswalks (mapped
 * in OSM, or estimated at traffic lights); at the others people cross without one.
 */

import { laneRightOffset, samplePolylinePose, type SampledPose } from "./kinematics";
import type { Point2D, Provenance, SimEdge, SimNetwork } from "./types";

/** Distance (m) from the curb to the middle of the walking path. */
const PATH_FROM_CURB_M = 1.05;

const pathFromLanesM = (e: SimEdge): number => (e.shoulderM ?? 0) + PATH_FROM_CURB_M;
/** Half the depth (m), along the road, of a marked crosswalk and of an unmarked crossing place. */
export const CROSSWALK_HALF_DEPTH_M = 1.5;
const UNMARKED_HALF_DEPTH_M = 0.55;
/** Gap (m) between a stop line and the crosswalk after it. */
const STOP_LINE_GAP_M = 0.8;
/** Room (m) an arm needs between its crossing places before one can be a marked crosswalk. */
export const MIN_MARKED_BLOCK_M = 10;
const MIN_CROSSING_BLOCK_M = 6;
const UNMARKED_SPACING_M = 45;
/** OSM crossings are matched to a road or junction arm within this distance (m). */
const SNAP_ROAD_M = 9;
const SNAP_ARM_M = 13;
const SNAP_SITE_M = 16;

export interface WalkSite {
  readonly index: number;
  /** Stays the same between runs on the same map. */
  readonly id: string;
  /** Curb points: `a` is on the right of `edgeIdx`'s direction of travel. */
  readonly ax: number;
  readonly ay: number;
  readonly bx: number;
  readonly by: number;
  readonly lengthM: number;
  readonly marked: boolean;
  readonly markedSource: Provenance | null;
  /** Junction this crossing place belongs to, or -1 in the middle of a block. */
  readonly nodeIdx: number;
  readonly edgeIdx: number;
  readonly reverseEdgeIdx: number;
  /** Distance (m) along `edgeIdx`. */
  readonly s: number;
  readonly halfDepthM: number;
  /** Room (m) between the crossing places at both ends of the block. */
  readonly blockM: number;
}

export interface WalkLink {
  readonly kind: "sidewalk" | "corner" | "crossing";
  readonly from: number;
  readonly to: number;
  readonly points: readonly Point2D[];
  readonly segLengths: readonly number[];
  readonly segUnits: readonly Point2D[];
  readonly lengthM: number;
  readonly siteIdx: number;
  /** Edge whose curb lane runs beside this sidewalk, or -1 when there is none. */
  readonly edgeIdx: number;
  /** Edge distance (m) at the start of the link, and whether it grows (+1) or falls (-1) along it. */
  readonly edgeS: number;
  readonly edgeDir: 1 | -1;
  /** +1 when the road is on the left of the link's direction, -1 when it is on the right. */
  readonly awayFromRoad: 1 | -1;
}

/** A place where a vehicle path passes through a crossing place. */
export interface SiteConflict {
  readonly siteIdx: number;
  readonly lane: number;
  /** Distance (m) along the edge or movement. */
  readonly s: number;
  /** Distance (m) from the site's `a` point to the lane center. */
  readonly u: number;
  /** Change of `u` per meter of lateral offset to the vehicle's right. */
  readonly uPerRight: 1 | -1;
}

export interface WalkNetwork {
  readonly sites: readonly WalkSite[];
  readonly links: readonly WalkLink[];
  readonly nodes: readonly Point2D[];
  /** Links touching each walk node. */
  readonly linksAt: readonly (readonly number[])[];
}

interface Break {
  readonly t: number;
  readonly nodeIdx: number;
  readonly crossable: boolean;
}

interface Road {
  readonly edgeIdx: number;
  readonly reverseIdx: number;
  readonly edge: SimEdge;
  readonly rightM: number;
  readonly leftM: number;
  readonly breaks: Break[];
}

function polyline(points: readonly Point2D[]) {
  const segLengths: number[] = [];
  const segUnits: Point2D[] = [];
  let lengthM = 0;
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i];
    const b = points[i + 1];
    if (!a || !b) continue;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.sqrt(dx * dx + dy * dy);
    segLengths.push(len);
    segUnits.push(len > 1e-6 ? [dx / len, dy / len] : [1, 0]);
    lengthM += len;
  }
  return { points, segLengths, segUnits, lengthM };
}

/** Grows with the angle of (x, y) through a full turn, without trigonometry. */
function turnOrder(x: number, y: number): number {
  const p = x / (Math.abs(x) + Math.abs(y) || 1);
  return y >= 0 ? 1 - p : 3 + p;
}

function collectRoads(network: SimNetwork, nodeIndexById: ReadonlyMap<string, number>): Road[] {
  const byKey = new Map<string, number[]>();
  network.edges.forEach((e, i) => {
    if (e.oneway) return;
    const key = `${e.fromNode}|${e.toNode}`;
    const list = byKey.get(key);
    if (list) list.push(i);
    else byKey.set(key, [i]);
  });
  const paired = new Set<number>();
  const roads: Road[] = [];
  network.edges.forEach((e, i) => {
    if (paired.has(i)) return;
    let reverseIdx = -1;
    if (!e.oneway) {
      for (const j of byKey.get(`${e.toNode}|${e.fromNode}`) ?? []) {
        const r = network.edges[j];
        if (j === i || paired.has(j) || !r || Math.abs(r.lengthM - e.lengthM) > 0.5) continue;
        reverseIdx = j;
        break;
      }
    }
    paired.add(i);
    if (reverseIdx >= 0) paired.add(reverseIdx);
    const reverse = network.edges[reverseIdx];
    const width = e.lanes * e.laneWidthM;
    const road: Road = {
      edgeIdx: i,
      reverseIdx,
      edge: e,
      rightM: (e.oneway ? width * 0.5 : width) + pathFromLanesM(e),
      leftM:
        (e.oneway ? width * 0.5 : reverse ? reverse.lanes * reverse.laneWidthM : 0) +
        pathFromLanesM(reverse ?? e),
      breaks: [],
    };
    const from = nodeIndexById.get(e.fromNode) ?? -1;
    const to = nodeIndexById.get(e.toNode) ?? -1;
    let t0 = Math.max(e.startOffsetM, reverse?.stopLineOffsetM ?? 0) + CROSSWALK_HALF_DEPTH_M + 0.3;
    let t1 =
      e.lengthM -
      Math.max(e.stopLineOffsetM, reverse?.startOffsetM ?? 0) -
      CROSSWALK_HALF_DEPTH_M -
      0.3;
    const crossable = t1 - t0 >= MIN_CROSSING_BLOCK_M;
    if (!crossable) {
      t0 = e.lengthM * 0.35;
      t1 = e.lengthM * 0.65;
    }
    road.breaks.push({ t: t0, nodeIdx: from, crossable }, { t: t1, nodeIdx: to, crossable });
    roads.push(road);
  });
  return roads;
}

/** Adds a crossing place wherever OSM maps one in the middle of a block. */
function addMappedCrossings(network: SimNetwork, roads: readonly Road[]): void {
  for (const c of network.crossings ?? []) {
    let best: { road: Road; t: number; d2: number } | null = null;
    for (const road of roads) {
      let acc = 0;
      road.edge.points.forEach((p, i) => {
        const len = road.edge.segLengths[i];
        const unit = road.edge.segUnits[i];
        if (len === undefined || !unit) return;
        const dx = c.x - p[0];
        const dy = c.y - p[1];
        const along = Math.max(0, Math.min(len, dx * unit[0] + dy * unit[1]));
        const ex = dx - unit[0] * along;
        const ey = dy - unit[1] * along;
        const d2 = ex * ex + ey * ey;
        if (!best || d2 < best.d2) best = { road, t: acc + along, d2 };
        acc += len;
      });
    }
    const hit = best as { road: Road; t: number; d2: number } | null;
    if (!hit || hit.d2 > SNAP_ROAD_M * SNAP_ROAD_M) continue;
    const { breaks } = hit.road;
    if (breaks.some((b) => Math.abs(b.t - hit.t) < SNAP_ARM_M)) continue;
    const [start, end] = breaks;
    if (!start || !end || hit.t < start.t || hit.t > end.t) continue;
    breaks.push({ t: hit.t, nodeIdx: -1, crossable: true });
  }
}

/** Marks the crossing places at traffic lights, and the one nearest to each mapped crossing. */
function markCrosswalks(network: SimNetwork, sites: WalkSite[]): void {
  const mark = (site: WalkSite, source: Provenance): void => {
    sites[site.index] = {
      ...site,
      marked: true,
      markedSource: source,
      halfDepthM: CROSSWALK_HALF_DEPTH_M,
    };
  };
  const roomy = sites.filter((s) => s.blockM >= MIN_MARKED_BLOCK_M);
  for (const site of roomy) {
    if (network.nodes[site.nodeIdx]?.control === "signal") mark(site, "estimated");
  }
  for (const c of network.crossings ?? []) {
    let best: WalkSite | null = null;
    let bestD2 = SNAP_SITE_M * SNAP_SITE_M;
    for (const s of roomy) {
      const dx = (s.ax + s.bx) / 2 - c.x;
      const dy = (s.ay + s.by) / 2 - c.y;
      const d2 = dx * dx + dy * dy;
      if (d2 >= bestD2) continue;
      best = s;
      bestD2 = d2;
    }
    if (best) mark(best, "osm");
  }
  for (const site of roomy) {
    const marked = network.crosswalkOverrides?.[site.id];
    if (marked === true && !sites[site.index]?.marked) mark(site, "estimated");
    else if (marked === false) sites[site.index] = site;
  }
}

export function buildWalkNetwork(network: SimNetwork): WalkNetwork {
  const nodeIndexById = new Map(network.nodes.map((n, i) => [n.id, i]));
  const roads = collectRoads(network, nodeIndexById);
  addMappedCrossings(network, roads);

  const sites: WalkSite[] = [];
  const links: WalkLink[] = [];
  const nodes: Point2D[] = [];
  const pose: SampledPose = { x: 0, y: 0, ux: 1, uy: 0 };
  const at = (e: SimEdge, t: number, right: number): Point2D => {
    samplePolylinePose(e.points, e.segLengths, e.segUnits, t, right, pose);
    return [pose.x, pose.y];
  };
  const addNode = (p: Point2D): number => nodes.push(p) - 1;

  /** A road end seen from its junction; `left` and `right` are walk nodes looking outward. */
  interface Arm {
    readonly order: number;
    readonly left: number;
    readonly right: number;
    readonly dir: Point2D;
  }
  const armsByNode = new Map<number, Arm[]>();

  for (const road of roads) {
    const { edge, breaks } = road;
    breaks.sort((p, q) => p.t - q.t);
    // People also cross in the middle of long blocks
    for (let i = breaks.length - 1; i > 0; i--) {
      const lo = breaks[i - 1];
      const hi = breaks[i];
      if (!lo || !hi) continue;
      const parts = Math.floor((hi.t - lo.t) / UNMARKED_SPACING_M);
      for (let k = parts - 1; k > 0; k--) {
        const t = lo.t + ((hi.t - lo.t) * k) / parts;
        breaks.splice(i, 0, { t, nodeIdx: -1, crossable: true });
      }
    }

    const right: number[] = [];
    const left: number[] = [];
    for (const b of breaks) {
      const pa = at(edge, b.t, road.rightM);
      const pb = at(edge, b.t, -road.leftM);
      const ia = addNode(pa);
      const ib = addNode(pb);
      right.push(ia);
      left.push(ib);
      if (!b.crossable) continue;
      const line = polyline([pa, pb]);
      const siteIdx = sites.length;
      sites.push({
        index: siteIdx,
        id: `${edge.id}@${Math.round(b.t)}`,
        ax: pa[0],
        ay: pa[1],
        bx: pb[0],
        by: pb[1],
        lengthM: line.lengthM,
        marked: false,
        markedSource: null,
        nodeIdx: b.nodeIdx,
        edgeIdx: road.edgeIdx,
        reverseEdgeIdx: road.reverseIdx,
        s: b.t,
        halfDepthM: UNMARKED_HALF_DEPTH_M,
        blockM: (breaks[breaks.length - 1]?.t ?? 0) - (breaks[0]?.t ?? 0),
      });
      links.push({
        ...line,
        kind: "crossing",
        from: ia,
        to: ib,
        siteIdx,
        edgeIdx: -1,
        edgeS: 0,
        edgeDir: 1,
        awayFromRoad: 1,
      });
    }

    for (let i = 0; i + 1 < breaks.length; i++) {
      const lo = breaks[i];
      const hi = breaks[i + 1];
      if (!lo || !hi) continue;
      const cuts = [lo.t];
      let acc = 0;
      for (const len of edge.segLengths) {
        acc += len;
        if (acc > lo.t + 0.5 && acc < hi.t - 0.5) cuts.push(acc);
      }
      cuts.push(hi.t);
      const base = { kind: "sidewalk" as const, siteIdx: -1 };
      links.push({
        ...base,
        ...polyline(cuts.map((t) => at(edge, t, road.rightM))),
        from: right[i] ?? 0,
        to: right[i + 1] ?? 0,
        edgeIdx: road.edgeIdx,
        edgeS: lo.t,
        edgeDir: 1,
        awayFromRoad: 1,
      });
      links.push({
        ...base,
        ...polyline(cuts.map((t) => at(edge, t, -road.leftM))),
        from: left[i] ?? 0,
        to: left[i + 1] ?? 0,
        edgeIdx: road.reverseIdx,
        edgeS: edge.lengthM - lo.t,
        edgeDir: -1,
        awayFromRoad: -1,
      });
    }

    const addArm = (b: Break | undefined, k: number, outward: 1 | -1): void => {
      if (!b || b.nodeIdx < 0) return;
      const node = network.nodes[b.nodeIdx];
      const a = right[k];
      const c = left[k];
      if (!node || a === undefined || c === undefined) return;
      at(edge, b.t, 0);
      const dir: Point2D = [pose.ux * outward, pose.uy * outward];
      const arm: Arm = {
        order: turnOrder(pose.x - node.x, pose.y - node.y),
        left: outward === 1 ? c : a,
        right: outward === 1 ? a : c,
        dir,
      };
      const list = armsByNode.get(b.nodeIdx);
      if (list) list.push(arm);
      else armsByNode.set(b.nodeIdx, [arm]);
    };
    addArm(breaks[0], 0, 1);
    addArm(breaks[breaks.length - 1], breaks.length - 1, -1);
  }

  // Walk around each corner from one arm to the next, counterclockwise
  for (const arms of armsByNode.values()) {
    arms.sort((p, q) => p.order - q.order);
    for (let i = 0; i < arms.length; i++) {
      const arm = arms[i];
      const next = arms[(i + 1) % arms.length];
      const p = arm && nodes[arm.left];
      const q = next && nodes[next.right];
      if (!arm || !next || !p || !q) continue;
      const points: Point2D[] = [p];
      // Go through the corner where the two sidewalks meet, when they do
      const cross = arm.dir[0] * next.dir[1] - arm.dir[1] * next.dir[0];
      if (Math.abs(cross) > 0.2) {
        const wx = q[0] - p[0];
        const wy = q[1] - p[1];
        const alongP = (wx * next.dir[1] - wy * next.dir[0]) / cross;
        const alongQ = (wx * arm.dir[1] - wy * arm.dir[0]) / cross;
        if (alongP < -0.3 && alongP > -14 && alongQ < -0.3 && alongQ > -14) {
          points.push([p[0] + arm.dir[0] * alongP, p[1] + arm.dir[1] * alongP]);
        }
      }
      points.push(q);
      links.push({
        ...polyline(points),
        kind: "corner",
        from: arm.left,
        to: next.right,
        siteIdx: -1,
        edgeIdx: -1,
        edgeS: 0,
        edgeDir: 1,
        awayFromRoad: 1,
      });
    }
  }

  return dropUnsafeLinks(network, nodeIndexById, sites, links, nodes);
}

const PATH_CELL_M = 4;
/** Nobody walks closer than this (m) to the middle of a lane or turn path. */
const MIN_PATH_DISTANCE_M = 1.55;
const MIN_FOREIGN_LANE_M = 1.8;

/** Calls back every half meter along a polyline until the callback returns true. */
function walkAlong(points: readonly Point2D[], visit: (x: number, y: number) => boolean): boolean {
  for (let i = 0; i + 1 < points.length; i++) {
    const p = points[i];
    const q = points[i + 1];
    if (!p || !q) continue;
    const dx = q[0] - p[0];
    const dy = q[1] - p[1];
    const n = Math.max(1, Math.ceil(Math.sqrt(dx * dx + dy * dy) * 2));
    for (let k = 0; k <= n; k++) {
      if (visit(p[0] + (dx * k) / n, p[1] + (dy * k) / n)) return true;
    }
  }
  return false;
}

/**
 * Removes walking paths that a vehicle path runs through, as happens where roads meet at a sharp
 * angle or overlap, then keeps the largest connected part.
 */
function dropUnsafeLinks(
  network: SimNetwork,
  nodeIndexById: ReadonlyMap<string, number>,
  sites: WalkSite[],
  links: WalkLink[],
  nodes: Point2D[],
): WalkNetwork {
  interface Sample {
    readonly x: number;
    readonly y: number;
    readonly edgeIdx: number;
    readonly nodeIdx: number;
  }
  const cells = new Map<number, Sample[]>();
  const keyOf = (cx: number, cy: number): number => (cx + 32768) * 65536 + cy + 32768;
  const add = (x: number, y: number, edgeIdx: number, nodeIdx: number): void => {
    const key = keyOf(Math.floor(x / PATH_CELL_M), Math.floor(y / PATH_CELL_M));
    const list = cells.get(key);
    const sample = { x, y, edgeIdx, nodeIdx };
    if (list) list.push(sample);
    else cells.set(key, [sample]);
  };
  const pose: SampledPose = { x: 0, y: 0, ux: 1, uy: 0 };
  network.edges.forEach((e, i) => {
    for (let lane = 0; lane < e.lanes; lane++) {
      const off = laneRightOffset(lane, e.lanes, e.laneWidthM, e.oneway);
      for (let s = e.startOffsetM; s <= e.lengthM - e.stopLineOffsetM; s += 0.5) {
        samplePolylinePose(e.points, e.segLengths, e.segUnits, s, off, pose);
        add(pose.x, pose.y, i, -1);
      }
    }
  });
  for (const n of network.nodes) {
    const nodeIdx = nodeIndexById.get(n.id) ?? -1;
    for (const m of n.movements) {
      walkAlong(m.points, (x, y) => {
        add(x, y, -1, nodeIdx);
        return false;
      });
    }
  }
  const isNear = (
    x: number,
    y: number,
    reachM: number,
    counts: (s: Sample) => boolean = () => true,
  ): boolean => {
    const cx = Math.floor(x / PATH_CELL_M);
    const cy = Math.floor(y / PATH_CELL_M);
    for (let i = cx - 1; i <= cx + 1; i++) {
      for (let j = cy - 1; j <= cy + 1; j++) {
        for (const s of cells.get(keyOf(i, j)) ?? []) {
          const dx = s.x - x;
          const dy = s.y - y;
          if (dx * dx + dy * dy < reachM * reachM && counts(s)) return true;
        }
      }
    }
    return false;
  };

  const isSafe = (l: WalkLink): boolean => {
    const site = sites[l.siteIdx];
    if (!site) return !walkAlong(l.points, (x, y) => isNear(x, y, MIN_PATH_DISTANCE_M));
    if (
      isNear(site.ax, site.ay, MIN_PATH_DISTANCE_M) ||
      isNear(site.bx, site.by, MIN_PATH_DISTANCE_M)
    ) {
      return false;
    }
    // A vehicle from some other road could come through unseen
    const isForeign = (s: Sample): boolean =>
      s.edgeIdx >= 0
        ? s.edgeIdx !== site.edgeIdx && s.edgeIdx !== site.reverseEdgeIdx
        : s.nodeIdx !== site.nodeIdx;
    return !walkAlong(l.points, (x, y) => isNear(x, y, MIN_FOREIGN_LANE_M, isForeign));
  };
  const safe = links.filter(isSafe);

  const touching = (list: readonly WalkLink[]): number[][] => {
    const at: number[][] = nodes.map(() => []);
    list.forEach((l, i) => {
      at[l.from]?.push(i);
      if (l.to !== l.from) at[l.to]?.push(i);
    });
    return at;
  };
  const at = touching(safe);
  const part = new Int32Array(nodes.length);
  let largest = 0;
  let largestSize = 0;
  for (let start = 0, id = 0; start < nodes.length; start++) {
    if (part[start] !== 0) continue;
    id += 1;
    part[start] = id;
    const queue = [start];
    for (const node of queue) {
      for (const li of at[node] ?? []) {
        const l = safe[li];
        const next = l && (l.from === node ? l.to : l.from);
        if (next === undefined || part[next] !== 0) continue;
        part[next] = id;
        queue.push(next);
      }
    }
    if (queue.length > largestSize) {
      largestSize = queue.length;
      largest = id;
    }
  }
  const kept = safe.filter((l) => part[l.from] === largest);
  const keptSites: WalkSite[] = [];
  const keptLinks = kept.map((l) => {
    const site = sites[l.siteIdx];
    if (!site) return l;
    const index = keptSites.length;
    keptSites.push({ ...site, index });
    return { ...l, siteIdx: index };
  });
  markCrosswalks(network, keptSites);
  return { sites: keptSites, links: keptLinks, nodes, linksAt: touching(keptLinks) };
}

/** Stop-line distance (m) along `edgeIdx` that leaves its marked crosswalk clear, or null. */
export function stopLineBeforeCrosswalk(site: WalkSite, edge: SimEdge, edgeIdx: number) {
  if (!site.marked || site.nodeIdx < 0) return null;
  const s = edgeIdx === site.edgeIdx ? site.s : edge.lengthM - site.s;
  // Only the arm this edge drives toward has its stop line here
  return s > edge.lengthM * 0.5 ? s - site.halfDepthM - STOP_LINE_GAP_M : null;
}

/** Where a polyline passes through a site, or null. */
export function crossSite(
  site: WalkSite,
  points: readonly Point2D[],
  segLengths: readonly number[],
): { s: number; u: number } | null {
  const ex = (site.bx - site.ax) / site.lengthM;
  const ey = (site.by - site.ay) / site.lengthM;
  let acc = 0;
  for (let i = 0; i + 1 < points.length; i++) {
    const p = points[i];
    const q = points[i + 1];
    const len = segLengths[i] ?? 0;
    if (!p || !q) continue;
    // Signed distance of both ends from the site's line
    const dp = (p[0] - site.ax) * ey - (p[1] - site.ay) * ex;
    const dq = (q[0] - site.ax) * ey - (q[1] - site.ay) * ex;
    if (dp !== dq && ((dp <= 0 && dq > 0) || (dp >= 0 && dq < 0))) {
      const f = dp / (dp - dq);
      const x = p[0] + (q[0] - p[0]) * f;
      const y = p[1] + (q[1] - p[1]) * f;
      const u = (x - site.ax) * ex + (y - site.ay) * ey;
      if (u > 0 && u < site.lengthM) return { s: acc + len * f, u };
    }
    acc += len;
  }
  return null;
}

/** Lane-center conflicts of one edge with a site on it. */
export function edgeSiteConflicts(
  site: WalkSite,
  edges: readonly SimEdge[],
  edgeIdx: number,
): SiteConflict[] {
  const e = edges[edgeIdx];
  const main = edges[site.edgeIdx];
  if (!e || !main) return [];
  const forward = edgeIdx === site.edgeIdx;
  const width = main.lanes * main.laneWidthM;
  const rightM = (main.oneway ? width * 0.5 : width) + pathFromLanesM(main);
  const out: SiteConflict[] = [];
  for (let lane = 0; lane < e.lanes; lane++) {
    const off = laneRightOffset(lane, e.lanes, e.laneWidthM, e.oneway);
    out.push({
      siteIdx: site.index,
      lane,
      s: forward ? site.s : e.lengthM - site.s,
      u: forward ? rightM - off : rightM + off,
      uPerRight: forward ? -1 : 1,
    });
  }
  return out;
}
