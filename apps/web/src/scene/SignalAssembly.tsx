import { type ThreeEvent, useFrame } from "@react-three/fiber";
import { type RefObject, useEffect, useMemo, useRef } from "react";
import * as THREE from "three";

import type { EdgeData, NodeData } from "@/data/schemas";
import { SCENE_UNIFORMS } from "@/scene/sceneUniforms";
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

const HEAD_X = 3.9;
const HEAD_Y = 5.3;
/** Red, yellow, green lens heights (m). */
const LENS_YS = [HEAD_Y + 0.36, HEAD_Y, HEAD_Y - 0.36] as const;
const CAP_Y = 6.6;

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

  // Tapered steel pole with a base plate
  const pole = new THREE.CylinderGeometry(0.09, 0.14, 6.2, 12);
  pole.translate(0, 3.1, 0);
  parts.push(pole);
  const plate = new THREE.CylinderGeometry(0.3, 0.32, 0.12, 12);
  plate.translate(0, 0.06, 0);
  parts.push(plate);

  // Mast arm over the road, thinner toward the tip, with one brace
  const arm = new THREE.CylinderGeometry(0.05, 0.08, 4.1, 10);
  arm.rotateZ(-Math.PI / 2);
  arm.translate(2.0, 6.12, 0);
  parts.push(arm);
  const brace = new THREE.CylinderGeometry(0.03, 0.03, 1.15, 6);
  brace.rotateZ(-0.85);
  brace.translate(0.45, 5.76, 0);
  parts.push(brace);

  // Three 300 mm lenses in a slim head on a backing board
  const head = new THREE.BoxGeometry(0.38, 1.16, 0.24);
  head.translate(HEAD_X, HEAD_Y, 0);
  parts.push(head);
  const board = new THREE.BoxGeometry(0.66, 1.44, 0.03);
  board.translate(HEAD_X, HEAD_Y, 0);
  parts.push(board);
  const bracket = new THREE.BoxGeometry(0.07, 0.24, 0.07);
  bracket.translate(HEAD_X, 6.0, 0);
  parts.push(bracket);

  // Curved hoods on both faces
  for (const ly of LENS_YS) {
    for (const side of [-1, 1]) {
      const hood = new THREE.CylinderGeometry(0.17, 0.17, 0.22, 12, 1, true, 0, Math.PI);
      hood.rotateY(-Math.PI / 2);
      hood.rotateX(Math.PI / 2);
      hood.translate(HEAD_X, ly, side * 0.23);
      parts.push(hood);
    }
  }

  return mergeNonIndexedGeometries(parts);
}

/** Builds a double-sided circular signal lens protruding cleanly on both -Z and +Z faces. */
function buildLensGeometry(yCenter: number): THREE.BufferGeometry {
  const cyl = new THREE.CylinderGeometry(0.14, 0.14, 0.27, 20);
  cyl.rotateX(Math.PI / 2);
  cyl.translate(HEAD_X, yCenter, 0);
  return cyl;
}

/** Overview marker above the head: absent at street level, growing as the camera climbs. */
function createCapMaterial(): THREE.MeshBasicMaterial {
  const mat = new THREE.MeshBasicMaterial();
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uFar = SCENE_UNIFORMS.uFar;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nuniform float uFar;")
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
vec3 capCenter = vec3(${HEAD_X.toFixed(1)}, ${CAP_Y.toFixed(1)}, 0.0);
transformed = capCenter + (transformed - capCenter) * smoothstep(0.03, 0.3, uFar) * mix(1.0, 5.0, uFar);`,
      );
  };
  mat.customProgramCacheKey = () => "signal-cap";
  return mat;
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
 * Renders all signalized Naga intersections as mast-arm traffic lights:
 * - Band on the pole tinted by OSM vs Estimated provenance (or blue when selected)
 * - Steel pole, mast arm and 3-light head at real size (300 mm lenses)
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
    const g = new THREE.CylinderGeometry(0.15, 0.155, 0.4, 12);
    g.translate(0, 1.5, 0);
    return g;
  }, []);
  const redLensGeo = useMemo(() => buildLensGeometry(LENS_YS[0]), []);
  const yellowLensGeo = useMemo(() => buildLensGeometry(LENS_YS[1]), []);
  const greenLensGeo = useMemo(() => buildLensGeometry(LENS_YS[2]), []);
  const crownGeo = useMemo(() => {
    const g = new THREE.CylinderGeometry(0.7, 0.7, 0.24, 20);
    g.translate(HEAD_X, CAP_Y, 0);
    return g;
  }, []);

  useEffect(() => () => hardwareGeo.dispose(), [hardwareGeo]);
  useEffect(() => () => baseGeo.dispose(), [baseGeo]);
  useEffect(() => () => redLensGeo.dispose(), [redLensGeo]);
  useEffect(() => () => yellowLensGeo.dispose(), [yellowLensGeo]);
  useEffect(() => () => greenLensGeo.dispose(), [greenLensGeo]);
  useEffect(() => () => crownGeo.dispose(), [crownGeo]);
  const capMaterial = useMemo(() => createCapMaterial(), []);
  useEffect(() => () => capMaterial.dispose(), [capMaterial]);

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

    const poleNormalColor = theme === "light" ? "#4a4f52" : "#5a6168";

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
      grn.setColorAt(i, isGreen ? LENS_COLORS.greenP1On : LENS_COLORS.greenOff);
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
      {/* Provenance band (OSM teal vs Estimated amber) */}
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
        args={[crownGeo, capMaterial, count]}
        onPointerDown={handlePointerDown}
        onClick={handleClick}
      />
    </>
  );
}
