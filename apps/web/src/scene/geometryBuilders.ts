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

/**
 * Merge all directed simulation road strips into one BufferGeometry for a single draw call,
 * returning a triangle-index -> edgeId table for exact directional click picking.
 */
export function buildMergedRoadsGeometry(
  edges: readonly EdgeData[],
  elevation = 0.14,
): { geometry: THREE.BufferGeometry; triangleToEdgeId: string[] } {
  const positions: number[] = [];
  const normals: number[] = [];
  const triangleToEdgeId: string[] = [];

  for (const edge of edges) {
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
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geo.computeBoundingSphere();
  return { geometry: geo, triangleToEdgeId };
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
