import { type ThreeEvent, useFrame } from "@react-three/fiber";
import { type RefObject, useEffect, useMemo, useRef } from "react";
import * as THREE from "three";

import type { EdgeData, NodeData } from "@/data/schemas";
import type { LiveSimFrameRef } from "@/worker/useSimulationWorker";

export interface SignalPlacement {
  readonly node: NodeData;
  readonly poleX: number;
  readonly poleY: number;
  /** Unit direction of approach flow into the intersection `(ux, uy)` in 2D map space. */
  readonly ux: number;
  readonly uy: number;
  /** Horizontal cantilever reach over the road (m). */
  readonly armReachM: number;
}

export const SIGNAL_BASE_RADIUS_M = 0.7;

function pointToSegmentDist2D(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-8) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}

/**
 * Computes minimum signed clearance (m) from a candidate pole center `(px, py)` (radius 0.7 m)
 * to all nearby road lane ribbons and turn movement centerlines. Positive means completely clear.
 */
export function computePoleRoadClearanceM(
  px: number,
  py: number,
  nearbyEdges: readonly EdgeData[],
  node: NodeData,
): number {
  let minClearance = Infinity;

  for (let i = 0; i < nearbyEdges.length; i++) {
    const e = nearbyEdges[i];
    if (!e) continue;
    const pts = e.points;
    for (let s = 0; s < pts.length - 1; s++) {
      const a = pts[s];
      const b = pts[s + 1];
      if (!a || !b) continue;
      const u = e.segUnits[s];
      const rx = u ? u[1] : 0;
      const ry = u ? -u[0] : -1;

      // Test every individual lane centerline of this directed edge (accounting for one-way vs two-way offset)
      for (let lane = 0; lane < e.lanes; lane++) {
        const rightOff = e.oneway
          ? ((e.lanes - 1) * 0.5 - lane) * e.laneWidthM
          : (e.lanes - 1 - lane + 0.5) * e.laneWidthM;
        const d = pointToSegmentDist2D(
          px,
          py,
          a[0] + rx * rightOff,
          a[1] + ry * rightOff,
          b[0] + rx * rightOff,
          b[1] + ry * rightOff,
        );
        const clearance = d - e.laneWidthM * 0.5 - SIGNAL_BASE_RADIUS_M;
        if (clearance < minClearance) minClearance = clearance;
      }
    }
  }

  for (let i = 0; i < node.movements.length; i++) {
    const m = node.movements[i];
    if (!m) continue;
    const pts = m.points;
    for (let s = 0; s < pts.length - 1; s++) {
      const a = pts[s];
      const b = pts[s + 1];
      if (!a || !b) continue;
      const d = pointToSegmentDist2D(px, py, a[0], a[1], b[0], b[1]);
      // Vehicles inside turn movements have half-width 0.9 m
      const clearance = d - 0.95 - SIGNAL_BASE_RADIUS_M;
      if (clearance < minClearance) minClearance = clearance;
    }
  }

  return minClearance;
}

/**
 * Places each traffic light pole on a clear sidewalk corner outside ALL nearby lanes and turn paths
 * (Medium #7), pointing its 5.8 m cantilever mast arm back toward the intersection center.
 */
export function computeSignalPlacements(
  signalNodes: readonly NodeData[],
  edges: readonly EdgeData[],
): SignalPlacement[] {
  const incomingByNode = new Map<string, EdgeData[]>();
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    if (!e) continue;
    const list = incomingByNode.get(e.toNode);
    if (list) list.push(e);
    else incomingByNode.set(e.toNode, [e]);
  }

  return signalNodes.map((node) => {
    // Gather all edges passing within 35 m of this junction so pole clearance checks every nearby lane
    const nearbyEdges: EdgeData[] = [];
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i];
      if (!e) continue;
      const p0 = e.points[0];
      const p1 = e.points[e.points.length - 1];
      if (
        e.fromNode === node.id ||
        e.toNode === node.id ||
        (p0 && Math.hypot(p0[0] - node.x, p0[1] - node.y) < 35) ||
        (p1 && Math.hypot(p1[0] - node.x, p1[1] - node.y) < 35)
      ) {
        nearbyEdges.push(e);
      }
    }

    const incoming = incomingByNode.get(node.id) ?? [];
    const candidates: Array<{ x: number; y: number; ux: number; uy: number }> = [];

    // 1. Near-right sidewalk corners of every incoming approach at multiple curb setbacks
    for (let i = 0; i < incoming.length; i++) {
      const e = incoming[i];
      if (!e || e.segUnits.length === 0) continue;
      const lastUnit = e.segUnits[e.segUnits.length - 1] ?? [1, 0];
      const ux = lastUnit[0];
      const uy = lastUnit[1];
      const rx = uy;
      const ry = -ux;
      const roadHalfW = (e.oneway ? 0.5 * e.lanes : e.lanes) * e.laneWidthM;
      const baseBack = Math.min(Math.max(e.stopLineOffsetM, 4.0), Math.max(2.5, e.lengthM * 0.45));

      for (const extraSide of [1.4, 2.8, 4.4]) {
        const side = Math.max(3.6, roadHalfW + extraSide);
        candidates.push({
          x: node.x - ux * baseBack + rx * side,
          y: node.y - uy * baseBack + ry * side,
          ux,
          uy,
        });
      }
    }

    // 2. Fallback radial corner ring (16 directions x 3 radii) in case tight acute Y-junctions crowd approaches
    for (let rIdx = 0; rIdx < 3; rIdx++) {
      const r = 6.5 + rIdx * 2.5;
      for (let k = 0; k < 16; k++) {
        const ang = (k / 16) * Math.PI * 2;
        const cx = node.x + Math.cos(ang) * r;
        const cy = node.y + Math.sin(ang) * r;
        // Aim arm inward toward node center: armDir = (-uy, ux) => uy = -toCenterX, ux = toCenterY
        const toCenterX = -Math.cos(ang);
        const toCenterY = -Math.sin(ang);
        candidates.push({ x: cx, y: cy, ux: toCenterY, uy: -toCenterX });
      }
    }

    let best = candidates[0] ?? { x: node.x + 6, y: node.y - 6, ux: 1, uy: 0 };
    let bestScore = -Infinity;

    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      if (!c) continue;
      const clearance = computePoleRoadClearanceM(c.x, c.y, nearbyEdges, node);
      const dist = Math.hypot(c.x - node.x, c.y - node.y);
      // Strongly prefer positive roadway clearance >= 0.45 m, then closer compact corner placement
      const score =
        clearance >= 0.45
          ? 100 + Math.min(2.5, clearance) - dist * 0.35
          : clearance * 10 - dist * 0.05;
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }

    return {
      node,
      poleX: best.x,
      poleY: best.y,
      ux: best.ux,
      uy: best.uy,
      armReachM: 4.0,
    };
  });
}

function mergeNonIndexedGeometries(parts: readonly THREE.BufferGeometry[]): THREE.BufferGeometry {
  const nonIndexed = parts.map((g) => {
    if (!g.index) return g;
    const out = g.toNonIndexed();
    g.dispose();
    return out;
  });

  let totalVerts = 0;
  for (const g of nonIndexed) {
    totalVerts += (g.getAttribute("position") as THREE.BufferAttribute).count;
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  let offset = 0;

  for (const g of nonIndexed) {
    const pos = g.getAttribute("position") as THREE.BufferAttribute;
    const norm = g.getAttribute("normal") as THREE.BufferAttribute;
    positions.set(pos.array, offset * 3);
    normals.set(norm.array, offset * 3);
    offset += pos.count;
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  merged.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Builds the dark pole + overhead cantilever mast arm + 3-lens signal head housing + visors.
 * Local +X reaches horizontally over the road, +Y is up, +Z aligns with traffic flow.
 */
export function buildTrafficLightHardwareGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];

  // 1. Vertical octagonal pole (y = 0.8..6.3 m)
  const pole = new THREE.CylinderGeometry(0.16, 0.22, 5.6, 8);
  pole.translate(0, 3.6, 0);
  parts.push(pole);

  // 2. Cantilever mast arm reaching +X (x = 0..4.2 m, y = 6.15 m)
  const arm = new THREE.BoxGeometry(4.3, 0.22, 0.22);
  arm.translate(2.05, 6.15, 0);
  parts.push(arm);

  // 3. Diagonal corner gusset brace connecting pole to arm
  const brace = new THREE.BoxGeometry(1.1, 0.14, 0.14);
  brace.rotateZ(0.72);
  brace.translate(0.45, 5.68, 0);
  parts.push(brace);

  // 4. Signal head vertical dark box suspended at arm tip (x = 4.0 m, y = 4.6..6.7 m)
  const head = new THREE.BoxGeometry(0.86, 2.2, 0.72);
  head.translate(4.0, 5.62, 0);
  parts.push(head);

  // 5. Three visor hoods on both -Z (facing oncoming traffic) and +Z (back visibility)
  const lensYs = [6.28, 5.62, 4.96];
  for (const ly of lensYs) {
    const visorFront = new THREE.BoxGeometry(0.68, 0.1, 0.34);
    visorFront.translate(4.0, ly + 0.3, -0.48);
    parts.push(visorFront);

    const visorBack = new THREE.BoxGeometry(0.68, 0.1, 0.34);
    visorBack.translate(4.0, ly + 0.3, 0.48);
    parts.push(visorBack);
  }

  return mergeNonIndexedGeometries(parts);
}

/** Builds a double-sided circular signal lens protruding cleanly on both -Z and +Z faces. */
function buildLensGeometry(yCenter: number): THREE.BufferGeometry {
  const cyl = new THREE.CylinderGeometry(0.26, 0.26, 0.84, 12);
  cyl.rotateX(Math.PI / 2);
  cyl.translate(4.0, yCenter, 0);
  return cyl;
}

const LENS_COLORS = {
  redOn: new THREE.Color("#ef4444"),
  redOff: new THREE.Color("#2b1619"),
  yellowOn: new THREE.Color("#fbbf24"),
  yellowOff: new THREE.Color("#2c2313"),
  greenP1On: new THREE.Color("#10b981"),
  greenP2On: new THREE.Color("#06b6d4"),
  greenOff: new THREE.Color("#132922"),
  disabledCrown: new THREE.Color("#64748b"),
} as const;

export interface SignalAssemblyProps {
  signalNodes: readonly NodeData[];
  edges: readonly EdgeData[];
  selectedNodeId: string | null;
  theme: "light" | "dark";
  osmColor: string;
  estColor: string;
  selectedColor: string;
  simFrameRef: RefObject<LiveSimFrameRef>;
  onSelectNode: (id: string) => void;
}

/**
 * Renders all signalized Naga intersections as realistic maquette cantilever traffic lights:
 * - Pole base plinth tinted by OSM vs Estimated provenance (or blue when selected)
 * - Dark matte pole, cantilever arm, and 3-light signal box with visors
 * - Separate Red (top), Yellow (middle), and Green (bottom) glowing lenses updated at 10 Hz
 */
export function SignalAssembly({
  signalNodes,
  edges,
  selectedNodeId,
  theme,
  osmColor,
  estColor,
  selectedColor,
  simFrameRef,
  onSelectNode,
}: SignalAssemblyProps) {
  const baseRef = useRef<THREE.InstancedMesh>(null);
  const hardwareRef = useRef<THREE.InstancedMesh>(null);
  const redRef = useRef<THREE.InstancedMesh>(null);
  const yellowRef = useRef<THREE.InstancedMesh>(null);
  const greenRef = useRef<THREE.InstancedMesh>(null);
  const crownRef = useRef<THREE.InstancedMesh>(null);

  const lastSignalVersionRef = useRef(-1);
  const pointerDownPos = useRef<{ x: number; y: number } | null>(null);

  const placements = useMemo(
    () => computeSignalPlacements(signalNodes, edges),
    [signalNodes, edges],
  );

  const hardwareGeo = useMemo(() => buildTrafficLightHardwareGeometry(), []);
  const baseGeo = useMemo(() => {
    const g = new THREE.CylinderGeometry(0.55, 0.7, 0.95, 8);
    g.translate(0, 0.475, 0);
    return g;
  }, []);
  const redLensGeo = useMemo(() => buildLensGeometry(6.28), []);
  const yellowLensGeo = useMemo(() => buildLensGeometry(5.62), []);
  const greenLensGeo = useMemo(() => buildLensGeometry(4.96), []);
  // Sleek top status cap on the signal head so phases stay crisp even from 740 m Overview
  const crownGeo = useMemo(() => {
    const g = new THREE.CylinderGeometry(0.68, 0.68, 0.24, 12);
    g.translate(4.0, 6.84, 0);
    return g;
  }, []);

  useEffect(() => () => hardwareGeo.dispose(), [hardwareGeo]);
  useEffect(() => () => baseGeo.dispose(), [baseGeo]);
  useEffect(() => () => redLensGeo.dispose(), [redLensGeo]);
  useEffect(() => () => yellowLensGeo.dispose(), [yellowLensGeo]);
  useEffect(() => () => greenLensGeo.dispose(), [greenLensGeo]);
  useEffect(() => () => crownGeo.dispose(), [crownGeo]);

  useEffect(() => {
    const base = baseRef.current;
    const hw = hardwareRef.current;
    const red = redRef.current;
    const yel = yellowRef.current;
    const grn = greenRef.current;
    const crown = crownRef.current;
    if (!base || !hw || !red || !yel || !grn || !crown || placements.length === 0) return;

    const mat = new THREE.Matrix4();
    const scaleMat = new THREE.Matrix4();
    const armVec = new THREE.Vector3();
    const upVec = new THREE.Vector3(0, 1, 0);
    const fwdVec = new THREE.Vector3();
    const posVec = new THREE.Vector3();
    const color = new THREE.Color();

    const poleNormalColor = theme === "light" ? "#2b3340" : "#3a4556";

    for (let i = 0; i < placements.length; i++) {
      const p = placements[i];
      if (!p) continue;
      const isSelected = p.node.id === selectedNodeId;
      const scale = isSelected ? 1.25 : 1.0;

      // Right-handed basis [arm3D, up3D, forward3D]:
      // Local +X = arm reaching left across road (-uy, 0, -ux)
      // Local +Y = up (0, 1, 0)
      // Local +Z = traffic approach direction (ux, 0, -uy)
      armVec.set(-p.uy, 0, -p.ux);
      fwdVec.set(p.ux, 0, -p.uy);
      posVec.set(p.poleX, 0, -p.poleY);

      mat.makeBasis(armVec, upVec, fwdVec);
      if (scale !== 1.0) {
        scaleMat.makeScale(scale, scale, scale);
        mat.multiply(scaleMat);
      }
      mat.setPosition(posVec);

      base.setMatrixAt(i, mat);
      hw.setMatrixAt(i, mat);
      red.setMatrixAt(i, mat);
      yel.setMatrixAt(i, mat);
      grn.setMatrixAt(i, mat);
      crown.setMatrixAt(i, mat);

      color.set(isSelected ? selectedColor : p.node.controlSource === "osm" ? osmColor : estColor);
      base.setColorAt(i, color);

      color.set(isSelected ? selectedColor : poleNormalColor);
      hw.setColorAt(i, color);

      // Pre-allocate lens instanceColor buffers before shader compile
      red.setColorAt(i, LENS_COLORS.redOff);
      yel.setColorAt(i, LENS_COLORS.yellowOff);
      grn.setColorAt(i, LENS_COLORS.greenOff);
      crown.setColorAt(i, LENS_COLORS.redOn);
    }

    for (const m of [base, hw, red, yel, grn, crown]) {
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
    lastSignalVersionRef.current = -1;
  }, [placements, selectedNodeId, theme, osmColor, estColor, selectedColor]);

  // Update active Red / Yellow / Green lenses only when worker emits a new signal snapshot
  useFrame(() => {
    const red = redRef.current;
    const yel = yellowRef.current;
    const grn = greenRef.current;
    const crown = crownRef.current;
    if (!red || !yel || !grn || !crown || placements.length === 0) return;

    const { signalVersion, signalLightByNodeId, disabledSignalNodeIds } = simFrameRef.current;
    if (signalVersion === lastSignalVersionRef.current) return;
    lastSignalVersionRef.current = signalVersion;

    for (let i = 0; i < placements.length; i++) {
      const p = placements[i];
      if (!p) continue;
      if (disabledSignalNodeIds.has(p.node.id)) {
        red.setColorAt(i, LENS_COLORS.redOff);
        yel.setColorAt(i, LENS_COLORS.yellowOff);
        grn.setColorAt(i, LENS_COLORS.greenOff);
        crown.setColorAt(i, LENS_COLORS.disabledCrown);
        continue;
      }
      const st = signalLightByNodeId.get(p.node.id);
      const isGreen = st?.light === "green";
      const isYellow = st?.light === "yellow";
      const isRed = !st || st.light === "all_red";
      const activeGreen = st && st.phaseIndex === 0 ? LENS_COLORS.greenP1On : LENS_COLORS.greenP2On;

      red.setColorAt(i, isRed ? LENS_COLORS.redOn : LENS_COLORS.redOff);
      yel.setColorAt(i, isYellow ? LENS_COLORS.yellowOn : LENS_COLORS.yellowOff);
      grn.setColorAt(i, isGreen ? activeGreen : LENS_COLORS.greenOff);
      crown.setColorAt(
        i,
        isGreen ? activeGreen : isYellow ? LENS_COLORS.yellowOn : LENS_COLORS.redOn,
      );
    }

    if (red.instanceColor) red.instanceColor.needsUpdate = true;
    if (yel.instanceColor) yel.instanceColor.needsUpdate = true;
    if (grn.instanceColor) grn.instanceColor.needsUpdate = true;
    if (crown.instanceColor) crown.instanceColor.needsUpdate = true;
  });

  if (placements.length === 0) return null;

  const handlePointerDown = (e: ThreeEvent<PointerEvent>) => {
    pointerDownPos.current = { x: e.clientX, y: e.clientY };
  };

  const handleClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    const down = pointerDownPos.current;
    if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) return;
    if (e.instanceId === undefined) return;
    const p = placements[e.instanceId];
    if (p) onSelectNode(p.node.id);
  };

  const count = placements.length;

  return (
    <>
      {/* Provenance base collar (OSM teal vs Estimated amber) */}
      <instancedMesh
        ref={baseRef}
        args={[baseGeo, undefined, count]}
        onPointerDown={handlePointerDown}
        onClick={handleClick}
      >
        <meshStandardMaterial color="#ffffff" roughness={0.65} metalness={0.05} />
      </instancedMesh>

      {/* Dark matte mast pole, cantilever arm, signal box, and sun visors */}
      <instancedMesh
        ref={hardwareRef}
        args={[hardwareGeo, undefined, count]}
        onPointerDown={handlePointerDown}
        onClick={handleClick}
      >
        <meshStandardMaterial color="#ffffff" roughness={0.6} metalness={0.22} />
      </instancedMesh>

      {/* Three glowing signal lenses (Red top, Yellow middle, Green bottom) */}
      <instancedMesh
        ref={redRef}
        args={[redLensGeo, undefined, count]}
        onPointerDown={handlePointerDown}
        onClick={handleClick}
      >
        <meshBasicMaterial color="#ffffff" />
      </instancedMesh>

      <instancedMesh
        ref={yellowRef}
        args={[yellowLensGeo, undefined, count]}
        onPointerDown={handlePointerDown}
        onClick={handleClick}
      >
        <meshBasicMaterial color="#ffffff" />
      </instancedMesh>

      <instancedMesh
        ref={greenRef}
        args={[greenLensGeo, undefined, count]}
        onPointerDown={handlePointerDown}
        onClick={handleClick}
      >
        <meshBasicMaterial color="#ffffff" />
      </instancedMesh>

      {/* Top status cap so signal phases remain legible from high overview altitudes */}
      <instancedMesh
        ref={crownRef}
        args={[crownGeo, undefined, count]}
        onPointerDown={handlePointerDown}
        onClick={handleClick}
      >
        <meshBasicMaterial color="#ffffff" />
      </instancedMesh>
    </>
  );
}
