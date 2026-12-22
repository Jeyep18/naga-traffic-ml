import { isBusCorridorEdge, laneRightOffset, samplePolylinePose } from "@naga/sim-core";
import * as THREE from "three";

import type { BuildingData, ContextRoad, EdgeData, Point2D, WaterPolygon } from "@/data/schemas";

/** Map local projected meters (x East, y North) to Three.js world coordinates (x, yUp, -y). */
export function mapToWorld(x: number, y: number, elevation = 0): [number, number, number] {
  return [x, elevation, -y];
}

function appendRibbonQuad(
  positions: number[],
  normals: number[],
  ax: number,
  ay: number,
  bx: number,
  by: number,
  halfWidth: number,
  rightShift: number,
  elevation: number,
): boolean {
  const dx = bx - ax;
  const dy = by - ay;
  const len = Math.hypot(dx, dy);
  if (len < 1e-4) return false;

  // Unit right normal in local map coords (+x East, +y North)
  const rx = dy / len;
  const ry = -dx / len;

  const leftOff = rightShift - halfWidth;
  const rightOff = rightShift + halfWidth;

  const aLx = ax + rx * leftOff;
  const aLy = ay + ry * leftOff;
  const aRx = ax + rx * rightOff;
  const aRy = ay + ry * rightOff;

  const bLx = bx + rx * leftOff;
  const bLy = by + ry * leftOff;
  const bRx = bx + rx * rightOff;
  const bRy = by + ry * rightOff;

  // Two counter-clockwise triangles facing +Y in Three.js (z = -y)
  positions.push(
    aLx,
    elevation,
    -aLy,
    aRx,
    elevation,
    -aRy,
    bRx,
    elevation,
    -bRy,

    aLx,
    elevation,
    -aLy,
    bRx,
    elevation,
    -bRy,
    bLx,
    elevation,
    -bLy,
  );

  for (let i = 0; i < 6; i++) {
    normals.push(0, 1, 0);
  }
  return true;
}

export interface EdgeVertexRange {
  readonly startVertex: number;
  readonly vertexCount: number;
}

/**
 * Merge all directed simulation road strips into one BufferGeometry for a single draw call,
 * returning both `triangleToEdgeId` (exact click picking) and `edgeVertexRanges` + a dynamic
 * `color` buffer for zero-draw-call live congestion coloring.
 */
export function buildMergedRoadsGeometry(
  edges: readonly EdgeData[],
  elevation = 0.14,
): {
  geometry: THREE.BufferGeometry;
  triangleToEdgeId: string[];
  edgeVertexRanges: EdgeVertexRange[];
} {
  const positions: number[] = [];
  const normals: number[] = [];
  const triangleToEdgeId: string[] = [];
  const edgeVertexRanges: EdgeVertexRange[] = [];

  for (const edge of edges) {
    const startVertex = positions.length / 3;
    const halfWidth = edge.lanes * edge.laneWidthM * 0.5;
    // Two-way streets sit strictly right of centerline; one-way streets center on centerline.
    const rightShift = edge.oneway ? 0 : halfWidth;
    const pts = edge.points;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      if (!a || !b) continue;
      if (
        appendRibbonQuad(
          positions,
          normals,
          a[0],
          a[1],
          b[0],
          b[1],
          halfWidth,
          rightShift,
          elevation,
        )
      ) {
        triangleToEdgeId.push(edge.id, edge.id);
      }
    }
    const endVertex = positions.length / 3;
    edgeVertexRanges.push({ startVertex, vertexCount: endVertex - startVertex });
  }

  const totalVerts = positions.length / 3;
  const colors = new Float32Array(totalVerts * 3);
  colors.fill(1);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  geo.computeBoundingSphere();
  return { geometry: geo, triangleToEdgeId, edgeVertexRanges };
}

const CONGESTION_PALETTE = {
  light: {
    free: new THREE.Color("#0f766e"), // Teal
    moderate: new THREE.Color("#d97706"), // Amber
    heavy: new THREE.Color("#ea580c"), // Orange-red
    jam: new THREE.Color("#be123c"), // Crimson-magenta
  },
  dark: {
    free: new THREE.Color("#14b8a6"), // Bright teal
    moderate: new THREE.Color("#f59e0b"), // Warm amber
    heavy: new THREE.Color("#fb923c"), // Vivid orange
    jam: new THREE.Color("#f43f5e"), // Bright crimson-rose
  },
} as const;

const BASE_ROAD_SCRATCH = new THREE.Color();

/**
 * Updates per-edge vertex colors on the single merged road geometry in-place (`< 0.2 ms`, 0 extra draw calls).
 * Color-blind-safe progression: neutral asphalt (empty) -> Teal (free) -> Amber (moderate) -> Orange (heavy) -> Crimson (jam).
 */
export function paintRoadCongestionColors(
  geometry: THREE.BufferGeometry,
  edgeVertexRanges: readonly EdgeVertexRange[],
  congestion: Uint8Array | null,
  baseRoadHex: string,
  theme: "light" | "dark",
  enabled: boolean,
): void {
  const attr = geometry.getAttribute("color") as THREE.BufferAttribute | undefined;
  if (!attr) return;
  const arr = attr.array as Float32Array;
  BASE_ROAD_SCRATCH.set(baseRoadHex);
  const ramp = CONGESTION_PALETTE[theme];

  for (let ei = 0; ei < edgeVertexRanges.length; ei++) {
    const range = edgeVertexRanges[ei];
    if (!range || range.vertexCount === 0) continue;

    let col = BASE_ROAD_SCRATCH;
    if (enabled && congestion && ei < congestion.length) {
      const level = congestion[ei] ?? 0;
      if (level > 0) {
        if (level <= 85) col = ramp.free;
        else if (level <= 150) col = ramp.moderate;
        else if (level <= 205) col = ramp.heavy;
        else col = ramp.jam;
      }
    }

    const r = col.r;
    const g = col.g;
    const b = col.b;
    const start = range.startVertex * 3;
    const end = (range.startVertex + range.vertexCount) * 3;
    for (let k = start; k < end; k += 3) {
      arr[k] = r;
      arr[k + 1] = g;
      arr[k + 2] = b;
    }
  }
  attr.needsUpdate = true;
}

/** Merge road centerlines/lane dividers as thin raised strips for readability. */
export function buildRoadMarkingsGeometry(
  edges: readonly EdgeData[],
  elevation = 0.17,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];

  for (const edge of edges) {
    const shifts: number[] = [];
    if (!edge.oneway) {
      shifts.push(0);
    }
    if (edge.lanes > 1) {
      for (let laneSep = 1; laneSep < edge.lanes; laneSep++) {
        const shift = edge.oneway
          ? (laneSep - edge.lanes * 0.5) * edge.laneWidthM
          : laneSep * edge.laneWidthM;
        shifts.push(shift);
      }
    }
    if (shifts.length === 0) continue;

    const pts = edge.points;
    for (const shift of shifts) {
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        if (!a || !b) continue;
        appendRibbonQuad(positions, normals, a[0], a[1], b[0], b[1], 0.12, shift, elevation);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geo.computeBoundingSphere();
  return geo;
}

/** Merge outer subdivision backdrop roads into one BufferGeometry. */
export function buildMergedContextRoadsGeometry(
  roads: readonly ContextRoad[],
  elevation = 0.08,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];

  for (const road of roads) {
    const halfWidth = road.widthM * 0.5;
    const pts = road.points;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      if (!a || !b) continue;
      appendRibbonQuad(positions, normals, a[0], a[1], b[0], b[1], halfWidth, 0, elevation);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geo.computeBoundingSphere();
  return geo;
}

function signedRingArea(ring: readonly Point2D[]): number {
  let area = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    if (!a || !b) continue;
    area += a[0] * b[1] - b[0] * a[1];
  }
  return area * 0.5;
}

/**
 * Extrude and merge all building footprints directly into one flat-shaded BufferGeometry.
 * Roof caps emit triangles in CCW 2D order so mapping (x, y) -> (x, h, -y) faces +Y upward.
 */
export function buildMergedBuildingsGeometry(
  buildings: readonly BuildingData[],
  minAreaM2 = 0,
): { geometry: THREE.BufferGeometry; renderedCount: number } {
  const positions: number[] = [];
  const normals: number[] = [];
  const shades: number[] = [];
  let renderedCount = 0;

  for (const b of buildings) {
    if (b.areaM2 < minAreaM2 || b.footprint.length < 3) continue;

    // Normalize ring to CCW in 2D map coords (x East, y North)
    const ring: Point2D[] =
      signedRingArea(b.footprint) < 0 ? [...b.footprint].reverse() : [...b.footprint];
    const h = b.heightM;

    const roofShade = Math.min(1.06, 0.92 + Math.min(h, 24) * 0.006);
    const wallShade = roofShade * 0.9;

    const contour = ring.map(([x, y]) => new THREE.Vector2(x, y));
    const faces = THREE.ShapeUtils.triangulateShape(contour, []);
    if (faces.length === 0) continue;

    renderedCount++;

    // Keep triangulator order (p0, p1, p2): for CCW (x, y) mapped to (x, h, -y),
    // (v1 - v0) x (v2 - v0) points strictly +Y upward (front-facing from above).
    for (const face of faces) {
      const [i0, i1, i2] = face;
      if (i0 === undefined || i1 === undefined || i2 === undefined) continue;
      const p0 = ring[i0];
      const p1 = ring[i1];
      const p2 = ring[i2];
      if (!p0 || !p1 || !p2) continue;

      positions.push(p0[0], h, -p0[1], p1[0], h, -p1[1], p2[0], h, -p2[1]);
      normals.push(0, 1, 0, 0, 1, 0, 0, 1, 0);
      shades.push(
        roofShade,
        roofShade,
        roofShade,
        roofShade,
        roofShade,
        roofShade,
        roofShade,
        roofShade,
        roofShade,
      );
    }

    // Side walls (outward normal in 3D for CCW ring in (x, y) is (dy, 0, dx))
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const bPt = ring[(i + 1) % ring.length];
      if (!a || !bPt) continue;
      const dx = bPt[0] - a[0];
      const dy = bPt[1] - a[1];
      const len = Math.hypot(dx, dy);
      if (len < 1e-4) continue;

      const nx = dy / len;
      const nz = dx / len;

      positions.push(
        a[0],
        0,
        -a[1],
        bPt[0],
        0,
        -bPt[1],
        bPt[0],
        h,
        -bPt[1],

        a[0],
        0,
        -a[1],
        bPt[0],
        h,
        -bPt[1],
        a[0],
        h,
        -a[1],
      );
      for (let k = 0; k < 6; k++) {
        normals.push(nx, 0, nz);
        shades.push(wallShade, wallShade, wallShade);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geo.setAttribute("color", new THREE.Float32BufferAttribute(shades, 3));
  geo.computeBoundingSphere();
  return { geometry: geo, renderedCount };
}

/** Merge Naga River landmark polygons into one flat upward-facing BufferGeometry. */
export function buildMergedWaterGeometry(
  polygons: readonly WaterPolygon[],
  elevation = 0.04,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];

  for (const poly of polygons) {
    if (poly.ring.length < 3) continue;
    const ring: Point2D[] =
      signedRingArea(poly.ring) < 0 ? [...poly.ring].reverse() : [...poly.ring];
    const contour = ring.map(([x, y]) => new THREE.Vector2(x, y));
    const faces = THREE.ShapeUtils.triangulateShape(contour, []);
    for (const face of faces) {
      const [i0, i1, i2] = face;
      if (i0 === undefined || i1 === undefined || i2 === undefined) continue;
      const p0 = ring[i0];
      const p1 = ring[i1];
      const p2 = ring[i2];
      if (!p0 || !p1 || !p2) continue;
      // Keep triangulator order so (x, elevation, -y) triangles face +Y upward.
      positions.push(p0[0], elevation, -p0[1], p1[0], elevation, -p1[1], p2[0], elevation, -p2[1]);
      normals.push(0, 1, 0, 0, 1, 0, 0, 1, 0);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Builds crisp painted directional arrows on the asphalt of every `edge.oneway === true` street
 * in a single merged BufferGeometry (1 draw call for all one-way roads across Naga).
 */
export function buildOneWayArrowsGeometry(
  edges: readonly EdgeData[],
  elevation = 0.19,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  const pose = { x: 0, y: 0, ux: 1, uy: 0 };

  const pushArrow = (cx: number, cy: number, ux: number, uy: number) => {
    // Unit right vector in 2D map coords (+x East, +y North)
    const rx = uy;
    const ry = -ux;

    // Tail shaft from -1.9 m to +0.2 m, half-width 0.24 m
    const tailAx = cx - ux * 1.9;
    const tailAy = cy - uy * 1.9;
    const tailBx = cx + ux * 0.2;
    const tailBy = cy + uy * 0.2;
    appendRibbonQuad(positions, normals, tailAx, tailAy, tailBx, tailBy, 0.24, 0, elevation);

    // Wide arrowhead triangle from +0.05 m (half-width 0.85 m) to tip at +2.05 m
    const baseL_x = cx + ux * 0.05 - rx * 0.85;
    const baseL_y = cy + uy * 0.05 - ry * 0.85;
    const baseR_x = cx + ux * 0.05 + rx * 0.85;
    const baseR_y = cy + uy * 0.05 + ry * 0.85;
    const tip_x = cx + ux * 2.05;
    const tip_y = cy + uy * 2.05;

    // CCW in 2D -> +Y normal in Three.js (x, elevation, -y)
    positions.push(
      baseL_x,
      elevation,
      -baseL_y,
      baseR_x,
      elevation,
      -baseR_y,
      tip_x,
      elevation,
      -tip_y,
    );
    normals.push(0, 1, 0, 0, 1, 0, 0, 1, 0);
  };

  for (const edge of edges) {
    if (!edge.oneway || edge.lengthM < 3) continue;
    const usableStart = Math.max(edge.startOffsetM + 3.5, 4.5);
    const usableEnd = edge.lengthM - Math.max(edge.stopLineOffsetM + 4.5, 5.5);
    const span = usableEnd - usableStart;
    const sampleDistances: number[] = [];
    if (span < 12) {
      sampleDistances.push(edge.lengthM * 0.5);
    } else {
      const count = Math.max(1, Math.min(8, Math.floor(span / 34) + 1));
      for (let k = 0; k < count; k++) {
        sampleDistances.push(usableStart + ((k + 0.5) / count) * span);
      }
    }

    for (let lane = 0; lane < edge.lanes; lane++) {
      const rightOff = laneRightOffset(lane, edge.lanes, edge.laneWidthM, true);
      for (let di = 0; di < sampleDistances.length; di++) {
        const s = sampleDistances[di];
        if (s === undefined) continue;
        samplePolylinePose(edge.points, edge.segLengths, edge.segUnits, s, rightOff, pose);
        pushArrow(pose.x, pose.y, pose.ux, pose.uy);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Builds a single-draw-call amber edge accent along Naga's designated arterial bus corridor
 * (`isBusCorridorEdge`) so visitors can toggle and inspect the exact passable CBD bus network.
 */
export function buildBusCorridorOverlayGeometry(
  edges: readonly EdgeData[],
  elevation = 0.165,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];

  for (const edge of edges) {
    if (!isBusCorridorEdge(edge)) continue;
    const halfWidth = edge.lanes * edge.laneWidthM * 0.5;
    const outerRight = edge.oneway ? halfWidth - 0.18 : halfWidth * 2 - 0.18;
    const pts = edge.points;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      if (!a || !b) continue;
      appendRibbonQuad(positions, normals, a[0], a[1], b[0], b[1], 0.34, outerRight, elevation);
      if (edge.oneway) {
        appendRibbonQuad(
          positions,
          normals,
          a[0],
          a[1],
          b[0],
          b[1],
          0.34,
          -(halfWidth - 0.18),
          elevation,
        );
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Builds a single-draw-call crimson closure overlay + end barricade stripes over every
 * closed directed edge (explicit `close_edge` edits AND the closed reverse side of `set_oneway` edits).
 */
export function buildClosedRoadsOverlayGeometry(
  edges: readonly EdgeData[],
  closedEdgeIds: readonly string[],
  elevation = 0.25,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const normals: number[] = [];
  if (closedEdgeIds.length === 0) {
    const empty = new THREE.BufferGeometry();
    empty.setAttribute("position", new THREE.Float32BufferAttribute([], 3));
    empty.setAttribute("normal", new THREE.Float32BufferAttribute([], 3));
    return empty;
  }

  const closedSet = new Set(closedEdgeIds);
  const pose = { x: 0, y: 0, ux: 1, uy: 0 };

  for (const edge of edges) {
    if (!closedSet.has(edge.id)) continue;
    const halfWidth = Math.max(0.8, edge.lanes * edge.laneWidthM * 0.5 - 0.12);
    const rightShift = edge.oneway ? 0 : edge.lanes * edge.laneWidthM * 0.5;
    const pts = edge.points;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      if (!a || !b) continue;
      appendRibbonQuad(
        positions,
        normals,
        a[0],
        a[1],
        b[0],
        b[1],
        halfWidth,
        rightShift,
        elevation,
      );
    }

    // Crisp cross-barricade X markers near start and stop-line ends of the closed carriageway
    const barSpots =
      edge.lengthM >= 22
        ? [
            Math.max(2, edge.startOffsetM + 2.5),
            Math.max(3, edge.lengthM - edge.stopLineOffsetM - 2.5),
          ]
        : [edge.lengthM * 0.5];
    const barHalf = Math.min(halfWidth * 0.9, 2.2);
    for (let bi = 0; bi < barSpots.length; bi++) {
      const s = barSpots[bi];
      if (s === undefined) continue;
      samplePolylinePose(edge.points, edge.segLengths, edge.segUnits, s, rightShift, pose);
      const rx = pose.uy;
      const ry = -pose.ux;
      appendRibbonQuad(
        positions,
        normals,
        pose.x - pose.ux * barHalf - rx * barHalf,
        pose.y - pose.uy * barHalf - ry * barHalf,
        pose.x + pose.ux * barHalf + rx * barHalf,
        pose.y + pose.uy * barHalf + ry * barHalf,
        0.38,
        0,
        elevation + 0.03,
      );
      appendRibbonQuad(
        positions,
        normals,
        pose.x - pose.ux * barHalf + rx * barHalf,
        pose.y - pose.uy * barHalf + ry * barHalf,
        pose.x + pose.ux * barHalf - rx * barHalf,
        pose.y + pose.uy * barHalf - ry * barHalf,
        0.38,
        0,
        elevation + 0.03,
      );
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Find nearest directed simulation edge within `maxDistM` of a clicked map coordinate (x, y),
 * measuring distance to each edge's right-shifted carriageway center so two-way halves pick accurately.
 */
export function pickNearestEdge(
  edges: readonly EdgeData[],
  clickX: number,
  clickY: number,
  maxDistM = 18,
): EdgeData | null {
  let bestEdge: EdgeData | null = null;
  let bestDistSq = maxDistM * maxDistM;

  for (const edge of edges) {
    const halfWidth = edge.lanes * edge.laneWidthM * 0.5;
    const rightShift = edge.oneway ? 0 : halfWidth;
    const pts = edge.points;

    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      if (!a || !b) continue;
      const abx = b[0] - a[0];
      const aby = b[1] - a[1];
      const abLenSq = abx * abx + aby * aby;
      if (abLenSq < 1e-6) continue;

      const abLen = Math.sqrt(abLenSq);
      const rx = (aby / abLen) * rightShift;
      const ry = (-abx / abLen) * rightShift;

      const ax = a[0] + rx;
      const ay = a[1] + ry;

      const t = Math.max(0, Math.min(1, ((clickX - ax) * abx + (clickY - ay) * aby) / abLenSq));
      const px = ax + t * abx;
      const py = ay + t * aby;
      const dSq = (clickX - px) * (clickX - px) + (clickY - py) * (clickY - py);
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestEdge = edge;
      }
    }
  }
  return bestEdge;
}
