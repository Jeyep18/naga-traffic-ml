import * as THREE from "three";

import asphaltNormalUrl from "@/assets/textures/asphalt-normal.webp";
import asphaltUrl from "@/assets/textures/asphalt.webp";
import type { EdgeData, NodeData, Point2D } from "@/data/schemas";
import { loadTiled, patchShader } from "@/scene/sceneUniforms";
import { TRAFFIC_RAMP, TRAFFIC_TEXTURE_WIDTH, trafficRampGlsl } from "@/scene/trafficColors";

export const ROAD_Y = 0.14;
const JUNCTION_Y = 0.15;
const CROSSWALK_M = 2.4;

/** Shift a polyline sideways (positive = right of travel), mitring joints so strips have no gaps. */
export function offsetPolyline(points: readonly Point2D[], right: number): Point2D[] {
  const out: Point2D[] = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (!p) continue;
    const prev = points[i - 1];
    const next = points[i + 1];
    let nx = 0;
    let ny = 0;
    let first: Point2D | null = null;
    for (const [a, b] of [
      [prev, p],
      [p, next],
    ] as const) {
      if (!a || !b) continue;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 1e-4) continue;
      const n: Point2D = [(b[1] - a[1]) / len, -(b[0] - a[0]) / len];
      first ??= n;
      nx += n[0];
      ny += n[1];
    }
    const len = Math.hypot(nx, ny);
    if (!first || len < 1e-4) {
      out.push(p);
      continue;
    }
    nx /= len;
    ny /= len;
    // Longer than the plain offset at a bend, capped so hairpins do not spike.
    const scale = right / Math.max(0.5, nx * first[0] + ny * first[1]);
    out.push([p[0] + nx * scale, p[1] + ny * scale]);
  }
  return out;
}

function convexHull(points: readonly Point2D[]): Point2D[] {
  const pts = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (list: readonly Point2D[]) => {
    const h: Point2D[] = [];
    for (const p of list) {
      for (;;) {
        const a = h[h.length - 2];
        const b = h[h.length - 1];
        if (!a || !b) break;
        if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 0) break;
        h.pop();
      }
      h.push(p);
    }
    h.pop();
    return h;
  };
  return [...half(pts), ...half(pts.reverse())];
}

export interface RoadSurface {
  geometry: THREE.BufferGeometry;
  /** Road under each triangle. Junction triangles hold an empty string. */
  triangleToEdgeId: string[];
  /** Roads whose colors a junction averages, by junction slot (slot 0 follows the last road). */
  junctionEdges: number[][];
}

/**
 * All simulated roads in one mesh. Markings are drawn by the material from distances stored on each
 * vertex, so paint never sits on a separate layer that can flicker against the asphalt.
 */
export function buildRoadSurface(
  edges: readonly EdgeData[],
  nodes: readonly NodeData[],
): RoadSurface {
  const pos: number[] = [];
  /** across (m from the left edge), along (m), length (m), color slot */
  const roadA: number[] = [];
  /** width (m), lanes, clear distance at start, clear distance at end */
  const roadB: number[] = [];
  /** class (0 residential, 1 tertiary, 2 main), one-way, crosswalk at start, end code */
  const roadC: number[] = [];
  const triangleToEdgeId: string[] = [];

  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const touching = new Map<string, number[]>();
  edges.forEach((e, i) => {
    for (const id of [e.fromNode, e.toNode]) {
      const list = touching.get(id);
      if (list) list.push(i);
      else touching.set(id, [i]);
    }
  });

  /** Room for a crosswalk between the stop line and the roads being crossed. */
  const hasCrosswalk = (e: EdgeData, atEnd: boolean): boolean => {
    const id = atEnd ? e.toNode : e.fromNode;
    if (nodeById.get(id)?.control !== "signal") return false;
    const u = atEnd ? e.segUnits[e.segUnits.length - 1] : e.segUnits[0];
    if (!u) return false;
    let crossing = 0;
    for (const i of touching.get(id) ?? []) {
      const o = edges[i];
      if (!o) continue;
      const v = o.fromNode === id ? o.segUnits[0] : o.segUnits[o.segUnits.length - 1];
      if (!v || Math.abs(u[0] * v[0] + u[1] * v[1]) > 0.8) continue;
      crossing = Math.max(crossing, o.lanes * o.laneWidthM * (o.oneway ? 0.5 : 1));
    }
    return (atEnd ? e.stopLineOffsetM : e.startOffsetM) - crossing > CROSSWALK_M * 0.55;
  };

  edges.forEach((e, slot) => {
    const width = e.lanes * e.laneWidthM;
    const left = e.oneway ? -width / 2 : 0;
    const L = offsetPolyline(e.points, left);
    const R = offsetPolyline(e.points, left + width);
    const base = e.highway.split("_")[0];
    const cls = base === "primary" || base === "secondary" ? 2 : base === "tertiary" ? 1 : 0;
    const signal = nodeById.get(e.toNode)?.control === "signal";
    const endCode = (signal ? 1 : 0) + (hasCrosswalk(e, true) ? 2 : 0);
    const startCross = hasCrosswalk(e, false) ? 1 : 0;
    let along = 0;
    for (let i = 0; i < e.points.length - 1; i++) {
      const [a, b, c, d] = [L[i], R[i], R[i + 1], L[i + 1]];
      const len = e.segLengths[i] ?? 0;
      if (!a || !b || !c || !d) continue;
      const corner = (p: Point2D, across: number, s: number) => {
        pos.push(p[0], ROAD_Y, -p[1]);
        roadA.push(across, s, e.lengthM, slot);
        roadB.push(width, e.lanes, e.startOffsetM, e.stopLineOffsetM);
        roadC.push(cls, e.oneway ? 1 : 0, startCross, endCode);
      };
      corner(a, 0, along);
      corner(b, width, along);
      corner(c, width, along + len);
      corner(a, 0, along);
      corner(c, width, along + len);
      corner(d, 0, along + len);
      along += len;
      triangleToEdgeId.push(e.id, e.id);
    }
  });

  // Plain asphalt over each junction hides the lane paint of the roads that meet there.
  const junctionEdges: number[][] = [];
  for (const n of nodes) {
    const slots = touching.get(n.id) ?? [];
    const corners: Point2D[] = [];
    const arms = new Set<string>();
    for (const i of slots) {
      const e = edges[i];
      if (!e) continue;
      const out = e.fromNode === n.id;
      arms.add(out ? e.toNode : e.fromNode);
      const u = out ? e.segUnits[0] : e.segUnits[e.segUnits.length - 1];
      if (!u) continue;
      const dist = out ? e.startOffsetM : -e.stopLineOffsetM;
      // Leave the crosswalk and stop line visible.
      const reach = dist * (hasCrosswalk(e, !out) ? 0.42 : 0.92);
      const w = e.lanes * e.laneWidthM;
      const l = e.oneway ? -w / 2 : 0;
      for (const side of [l, l + w]) {
        corners.push([n.x + u[0] * reach + u[1] * side, n.y + u[1] * reach - u[0] * side]);
      }
    }
    if (arms.size < 3) continue;
    const hull = convexHull(corners);
    const slot = edges.length + junctionEdges.length;
    junctionEdges.push(slots);
    for (let i = 1; i < hull.length - 1; i++) {
      for (const p of [hull[0], hull[i], hull[i + 1]]) {
        if (!p) continue;
        pos.push(p[0], JUNCTION_Y, -p[1]);
        roadA.push(5, 0, 0, slot);
        roadB.push(10, 0, 0, 0);
        roadC.push(0, 0, 0, 0);
      }
      triangleToEdgeId.push("");
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  const normals = new Float32Array(pos.length);
  for (let i = 1; i < normals.length; i += 3) normals[i] = 1;
  geometry.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  geometry.setAttribute("aRoadA", new THREE.Float32BufferAttribute(roadA, 4));
  geometry.setAttribute("aRoadB", new THREE.Float32BufferAttribute(roadB, 4));
  geometry.setAttribute("aRoadC", new THREE.Float32BufferAttribute(roadC, 4));
  geometry.computeBoundingSphere();
  return { geometry, triangleToEdgeId, junctionEdges };
}

const ASPHALT_GLSL = /* glsl */ `
uniform sampler2D uAsphalt;
uniform sampler2D uAsphaltNormal;
varying vec3 vWp;
vec3 asphaltColor(vec2 p) {
  // Two scales break up the visible tiling.
  vec3 a = texture2D(uAsphalt, p * 0.21).rgb;
  vec3 b = texture2D(uAsphalt, p.yx * 0.047 + 0.37).rgb;
  vec3 c = mix(a, b, 0.45) * vec3(0.50, 0.51, 0.53);
  c *= 0.84 + 0.34 * fbm(p * 0.09);
  float patchNoise = smoothstep(0.66, 0.69, vnoise(p * 0.055 + 11.0));
  return c * mix(1.0, 0.8, patchNoise);
}
`;

let asphaltTex: THREE.Texture | null = null;
let asphaltNormalTex: THREE.Texture | null = null;

function asphaltUniforms(): Record<string, THREE.IUniform> {
  asphaltTex ??= loadTiled(asphaltUrl, true);
  asphaltNormalTex ??= loadTiled(asphaltNormalUrl, false);
  return { uAsphalt: { value: asphaltTex }, uAsphaltNormal: { value: asphaltNormalTex } };
}

const ASPHALT_NORMAL = /* glsl */ `{
  vec2 nm = texture2D(uAsphaltNormal, vWp.xz * 0.21).xy * 2.0 - 1.0;
  normal = normalize(mat3(viewMatrix) * vec3(nm.x * 0.5, 1.0, nm.y * 0.5));
}`;

/** Unmarked asphalt for back streets, road shoulders and driveways. */
export function createPlainAsphaltMaterial(brightness = 1): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.94 });
  mat.onBeforeCompile = (shader) =>
    patchShader(
      shader,
      asphaltUniforms(),
      { head: "varying vec3 vWp;", body: "vWp = (modelMatrix * vec4(transformed, 1.0)).xyz;" },
      {
        head: ASPHALT_GLSL,
        chunks: {
          color_fragment: `diffuseColor.rgb = asphaltColor(vWp.xz) * ${brightness.toFixed(2)};`,
          normal_fragment_maps: ASPHALT_NORMAL,
        },
      },
    );
  mat.customProgramCacheKey = () => `plain-asphalt-${brightness}`;
  return mat;
}

/** Asphalt, lane paint and the live traffic tint for simulated roads. */
export function createRoadMaterial(traffic: THREE.DataTexture): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.9 });
  mat.onBeforeCompile = (shader) =>
    patchShader(
      shader,
      { ...asphaltUniforms(), uTraffic: { value: traffic } },
      {
        head: `attribute vec4 aRoadA; attribute vec4 aRoadB; attribute vec4 aRoadC;
varying vec3 vWp; varying vec4 vA; flat varying vec4 vB; flat varying vec4 vC;`,
        body: `vWp = (modelMatrix * vec4(transformed, 1.0)).xyz; vA = aRoadA; vB = aRoadB; vC = aRoadC;`,
      },
      {
        head: `${ASPHALT_GLSL}
uniform highp sampler2D uTraffic;
varying vec4 vA; flat varying vec4 vB; flat varying vec4 vC;
${trafficRampGlsl()}
vec3 roadTint; float roadTintAmount;`,
        chunks: {
          color_fragment: /* glsl */ `{
  float across = vA.x, along = vA.y, len = vA.z;
  float width = vB.x, lanes = vB.y;
  vec3 col = asphaltColor(vWp.xz);
  if (lanes > 0.5) {
    float laneW = width / lanes;
    float inLane = mod(across, laneW) - laneW * 0.5;
    // Tires polish two darker tracks in every lane; the curb side collects dust.
    float tracks = exp(-pow((abs(inLane) - 0.78) / 0.32, 2.0));
    col *= 1.0 - 0.13 * tracks;
    col = mix(col, vec3(0.30, 0.27, 0.23), 0.35 * smoothstep(width - 0.7, width, across));

    float paint = 0.0, yellow = 0.0;
    float open = span(along, vB.z + 0.4, len - vB.w - 0.4);
    // Dashes are measured from the middle so both directions line up.
    float mid = abs(along - len * 0.5);
    float dash = span(mod(mid + 1.5, 7.5), 0.0, 3.0);
    if (vC.y < 0.5) {
      if (vC.x > 1.5) yellow = stripe(across - 0.16, 0.06) * open;
      else if (vC.x > 0.5) paint = stripe(across - 0.04, 0.06) * dash * open;
    }
    if (lanes > 1.5) {
      float nearest = floor(across / laneW + 0.5);
      if (nearest > 0.5 && nearest < lanes - 0.5)
        paint = max(paint, stripe(across - nearest * laneW, 0.065) * dash * open);
    }
    if (vC.x > 1.5) paint = max(paint, stripe(across - width + 0.22, 0.06) * open);

    float toEnd = len - along;
    float endCross = step(1.5, vC.w), signal = mod(vC.w, 2.0);
    paint = max(paint, signal * span(toEnd, vB.w - 0.05, vB.w + 0.4) * span(across, 0.15, width - 0.15));
    float bars = span(mod(across, 0.95), 0.2, 0.72);
    paint = max(paint, endCross * bars * span(toEnd, vB.w - 3.0, vB.w - 0.6));
    paint = max(paint, vC.z * bars * span(along, vB.z - 3.0, vB.z - 0.6));

    float wear = 0.6 + 0.4 * smoothstep(0.25, 0.6, fbm(vWp.xz * 1.7));
    col = mix(col, vec3(0.74, 0.73, 0.70), paint * wear);
    col = mix(col, vec3(0.78, 0.50, 0.08), yellow * wear);
  }

  int slot = int(vA.w + 0.5);
  vec2 state = texelFetch(uTraffic, ivec2(slot % ${TRAFFIC_TEXTURE_WIDTH}, slot / ${TRAFFIC_TEXTURE_WIDTH}), 0).xy;
  roadTint = trafficRamp(state.x);
  // Up close the asphalt stays visible; from above the color carries the road.
  // Free roads keep a faint tint up close; the tint strengthens as traffic slows.
  float body = lanes > 0.5 ? mix(span(across, 0.45, width - 0.45), 1.0, uFar) : smoothstep(0.05, 0.6, uFar);
  float closeUp = mix(0.13, 0.5, smoothstep(${TRAFFIC_RAMP[0].at}, ${TRAFFIC_RAMP[2].at}, state.x));
  roadTintAmount = state.y * uOverlay * body * mix(closeUp, 0.92, uFar);
  diffuseColor.rgb = mix(col, roadTint, roadTintAmount);
}`,
          emissivemap_fragment: `totalEmissiveRadiance += roadTint * roadTintAmount * mix(0.05 + 0.1 * uNight, 0.22 + 0.4 * uNight, uFar);`,
          normal_fragment_maps: ASPHALT_NORMAL,
        },
      },
    );
  mat.customProgramCacheKey = () => "road-surface";
  return mat;
}
