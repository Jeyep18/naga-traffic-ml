import { laneRightOffset, samplePolylinePose } from "@naga/sim-core";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";

import type { EdgeData, NodeData } from "@/data/schemas";

export interface RoadSignPlacement {
  readonly x: number;
  readonly y: number;
  /** Unit forward direction the front of the sign faces in 2D map coords. */
  readonly ux: number;
  readonly uy: number;
}

export interface RoadRuleSignsResult {
  readonly noEntry: RoadSignPlacement[];
  readonly yieldSigns: RoadSignPlacement[];
}

const NO_RAYCAST = () => null;

/**
 * Computes roadside placements for:
 * - "No Entry" signs at the exit end of every one-way street (facing wrong-way approaches).
 * - "Yield / Give Way" signs at major unsignalized yield intersections (facing minor approaches).
 */
export function computeRoadRuleSigns(
  nodes: readonly NodeData[],
  edges: readonly EdgeData[],
): RoadRuleSignsResult {
  const nodeById = new Map<string, NodeData>();
  const incidentCount = new Map<string, number>();
  const hasMajorIncident = new Map<string, boolean>();
  for (const n of nodes) nodeById.set(n.id, n);
  for (const e of edges) {
    incidentCount.set(e.fromNode, (incidentCount.get(e.fromNode) ?? 0) + 1);
    incidentCount.set(e.toNode, (incidentCount.get(e.toNode) ?? 0) + 1);
    if (e.highway === "primary" || e.highway === "secondary" || e.highway === "tertiary") {
      hasMajorIncident.set(e.fromNode, true);
      hasMajorIncident.set(e.toNode, true);
    }
  }

  const noEntry: RoadSignPlacement[] = [];
  const yieldSigns: RoadSignPlacement[] = [];
  const pose = { x: 0, y: 0, ux: 1, uy: 0 };

  const isFarEnough = (
    list: readonly RoadSignPlacement[],
    x: number,
    y: number,
    minDist: number,
  ) => {
    const minSq = minDist * minDist;
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      if (!p) continue;
      const dx = p.x - x;
      const dy = p.y - y;
      if (dx * dx + dy * dy < minSq) return false;
    }
    return true;
  };

  // 1. No-Entry signs at exit end of one-way streets (where a cross-street driver might try entering wrong-way)
  for (const e of edges) {
    if (!e.oneway || e.lengthM < 10) continue;
    // Skip tiny roundabout chord segments where circular flow is already obvious
    if (e.name?.toLowerCase().includes("rotonda")) continue;
    if ((incidentCount.get(e.toNode) ?? 0) < 3) continue;

    const sSign = Math.max(2, e.lengthM - Math.max(e.stopLineOffsetM + 1.5, 4.0));
    // Place on the left curb of the one-way road (= right curb for a wrong-way driver entering from toNode!)
    const curbOff =
      laneRightOffset(e.lanes - 1, e.lanes, e.laneWidthM, true) - e.laneWidthM * 0.65 - 0.5;
    samplePolylinePose(e.points, e.segLengths, e.segUnits, sSign, curbOff, pose);
    if (!isFarEnough(noEntry, pose.x, pose.y, 8.5)) continue;

    // Front of sign faces along `+u` (towards `toNode`, i.e., facing a wrong-way driver looking into the street)
    noEntry.push({ x: pose.x, y: pose.y, ux: pose.ux, uy: pose.uy });
  }

  // 2. Yield signs on minor approaches entering major unsignalized `yield` junctions
  for (const e of edges) {
    if (e.lengthM < 18) continue;
    const toNode = nodeById.get(e.toNode);
    if (!toNode || toNode.control !== "yield") continue;
    if (!hasMajorIncident.get(e.toNode)) continue;
    if ((incidentCount.get(e.toNode) ?? 0) < 3) continue;
    // Place yield sign on residential / unclassified / tertiary minor approaches
    if (e.highway === "primary" || e.highway === "secondary" || e.highway === "trunk") continue;

    const sSign = Math.max(4, e.lengthM - Math.max(e.stopLineOffsetM + 1.8, 4.5));
    const curbOff =
      laneRightOffset(0, e.lanes, e.laneWidthM, e.oneway) + e.laneWidthM * 0.68 + 0.45;
    samplePolylinePose(e.points, e.segLengths, e.segUnits, sSign, curbOff, pose);
    if (!isFarEnough(yieldSigns, pose.x, pose.y, 10.0)) continue;

    // Front of sign faces `-u` (facing oncoming drivers approaching the yield stop line)
    yieldSigns.push({ x: pose.x, y: pose.y, ux: -pose.ux, uy: -pose.uy });
  }

  return { noEntry, yieldSigns };
}

function mergeGeosWithColors(
  parts: readonly { geo: THREE.BufferGeometry; color: string }[],
): THREE.BufferGeometry {
  const nonIndexed = parts.map((p) => {
    const g = p.geo.index ? p.geo.toNonIndexed() : p.geo;
    if (g !== p.geo) p.geo.dispose();
    return { g, c: new THREE.Color(p.color) };
  });
  const totalVerts = nonIndexed.reduce(
    (acc, item) => acc + item.g.getAttribute("position").count,
    0,
  );
  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const colors = new Float32Array(totalVerts * 3);

  let offset = 0;
  for (const { g, c } of nonIndexed) {
    const pos = g.getAttribute("position") as THREE.BufferAttribute;
    const norm = g.getAttribute("normal") as THREE.BufferAttribute;
    positions.set(pos.array, offset * 3);
    normals.set(norm.array, offset * 3);
    for (let i = 0; i < pos.count; i++) {
      const idx = (offset + i) * 3;
      colors[idx] = c.r;
      colors[idx + 1] = c.g;
      colors[idx + 2] = c.b;
    }
    offset += pos.count;
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  merged.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  merged.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  merged.computeBoundingSphere();
  return merged;
}

/**
 * 3D No-Entry (Do Not Enter) sign facing +X:
 * Slender dark pole + crimson circular face (+X) with white horizontal prohibition bar,
 * and a neutral dark backing plate on -X so legal outbound traffic does not see prohibition.
 */
export function buildNoEntrySignGeometry(): THREE.BufferGeometry {
  const post = new THREE.CylinderGeometry(0.035, 0.035, 2.85, 8);
  post.translate(0, 1.42, 0);

  // Neutral slate backing plate on -X (rear of sign facing legal outbound traffic)
  const backDisc = new THREE.CylinderGeometry(0.38, 0.38, 0.025, 28);
  backDisc.rotateZ(Math.PI * 0.5);
  backDisc.translate(0.035, 2.5, 0);

  // Red circular sign face strictly on +X (facing wrong-way approaches)
  const frontDisc = new THREE.CylinderGeometry(0.38, 0.38, 0.025, 28);
  frontDisc.rotateZ(Math.PI * 0.5);
  frontDisc.translate(0.06, 2.5, 0);

  // White prohibition bar strictly on the front (+X) face
  const barFront = new THREE.BoxGeometry(0.012, 0.11, 0.56);
  barFront.translate(0.078, 2.5, 0);

  return mergeGeosWithColors([
    { geo: post, color: "#8c9296" },
    { geo: backDisc, color: "#7d8387" },
    { geo: frontDisc, color: "#c2241f" },
    { geo: barFront, color: "#f8fafc" },
  ]);
}

/**
 * 3D Yield / Give-Way sign facing +X:
 * Slender dark pole + downward-pointing red-bordered white triangle (+X) + neutral slate backing (-X).
 */
export function buildYieldSignGeometry(): THREE.BufferGeometry {
  const post = new THREE.CylinderGeometry(0.035, 0.035, 2.7, 8);
  post.translate(0, 1.35, 0);

  // Neutral dark backing plate on -X (apex pointing strictly DOWN: rotateZ(+PI/2) then rotateX(-PI/6))
  const backTri = new THREE.CylinderGeometry(0.5, 0.5, 0.02, 3);
  backTri.rotateZ(Math.PI * 0.5);
  backTri.rotateX(-Math.PI / 6);
  backTri.translate(0.035, 2.35, 0);

  // Red downward-pointing triangle face on +X
  const outerTri = new THREE.CylinderGeometry(0.5, 0.5, 0.025, 3);
  outerTri.rotateZ(Math.PI * 0.5);
  outerTri.rotateX(-Math.PI / 6);
  outerTri.translate(0.058, 2.35, 0);

  const innerTri = new THREE.CylinderGeometry(0.32, 0.32, 0.012, 3);
  innerTri.rotateZ(Math.PI * 0.5);
  innerTri.rotateX(-Math.PI / 6);
  innerTri.translate(0.075, 2.35, 0);

  return mergeGeosWithColors([
    { geo: post, color: "#8c9296" },
    { geo: backTri, color: "#7d8387" },
    { geo: outerTri, color: "#c2241f" },
    { geo: innerTri, color: "#f8fafc" },
  ]);
}

interface RoadRulesLayerProps {
  nodes: readonly NodeData[];
  edges: readonly EdgeData[];
}

function applySignMatrices(
  mesh: THREE.InstancedMesh | null,
  list: readonly RoadSignPlacement[],
): void {
  if (!mesh) return;
  const mat = new THREE.Matrix4();
  const fwd = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  const right = new THREE.Vector3();
  const pos = new THREE.Vector3();

  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (!s) continue;
    fwd.set(s.ux, 0, -s.uy);
    right.set(s.uy, 0, s.ux);
    pos.set(s.x, 0.14, -s.y);
    mat.makeBasis(fwd, up, right);
    mat.setPosition(pos);
    mesh.setMatrixAt(i, mat);
  }
  mesh.count = list.length;
  mesh.instanceMatrix.needsUpdate = true;
}

/**
 * Renders 3D roadside "No Entry" and "Yield" traffic rule signs across Naga in 2 GPU draw calls.
 */
export function RoadRulesLayer({ nodes, edges }: RoadRulesLayerProps) {
  const noEntryRef = useRef<THREE.InstancedMesh>(null);
  const yieldRef = useRef<THREE.InstancedMesh>(null);

  const signs = useMemo(() => computeRoadRuleSigns(nodes, edges), [nodes, edges]);
  const noEntryGeo = useMemo(() => buildNoEntrySignGeometry(), []);
  const yieldGeo = useMemo(() => buildYieldSignGeometry(), []);

  useEffect(() => () => noEntryGeo.dispose(), [noEntryGeo]);
  useEffect(() => () => yieldGeo.dispose(), [yieldGeo]);

  useEffect(() => {
    applySignMatrices(noEntryRef.current, signs.noEntry);
    applySignMatrices(yieldRef.current, signs.yieldSigns);
  }, [signs]);

  return (
    <>
      {signs.noEntry.length > 0 && (
        <instancedMesh
          ref={noEntryRef}
          args={[noEntryGeo, undefined, signs.noEntry.length]}
          frustumCulled={false}
          castShadow
          raycast={NO_RAYCAST}
        >
          <meshStandardMaterial vertexColors roughness={0.55} metalness={0.08} />
        </instancedMesh>
      )}
      {signs.yieldSigns.length > 0 && (
        <instancedMesh
          ref={yieldRef}
          args={[yieldGeo, undefined, signs.yieldSigns.length]}
          frustumCulled={false}
          castShadow
          raycast={NO_RAYCAST}
        >
          <meshStandardMaterial vertexColors roughness={0.55} metalness={0.08} />
        </instancedMesh>
      )}
    </>
  );
}
