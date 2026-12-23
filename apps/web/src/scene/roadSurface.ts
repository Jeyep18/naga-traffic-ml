import * as THREE from "three";

import asphaltNormalUrl from "@/assets/textures/asphalt-normal.webp";
import asphaltUrl from "@/assets/textures/asphalt.webp";
import type { EdgeData, NodeData, Point2D } from "@/data/schemas";
import { loadTiled, patchShader } from "@/scene/sceneUniforms";
import { TRAFFIC_RAMP, TRAFFIC_TEXTURE_WIDTH, trafficRampGlsl } from "@/scene/trafficColors";

export const ROAD_Y = 0.14;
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

interface Ribbon {
  left: Point2D[];
  right: Point2D[];
  /** Distance along the road at each point. */
  at: number[];
  width: number;
}

const inTriangle = (x: number, y: number, a: Point2D, b: Point2D, c: Point2D): boolean => {
  const s1 = (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]);
  const s2 = (c[0] - b[0]) * (y - b[1]) - (c[1] - b[1]) * (x - b[0]);
  const s3 = (a[0] - c[0]) * (y - c[1]) - (a[1] - c[1]) * (x - c[0]);
  return (s1 >= 0 && s2 >= 0 && s3 >= 0) || (s1 <= 0 && s2 <= 0 && s3 <= 0);
};

function onRibbon(r: Ribbon, x: number, y: number): boolean {
  for (let i = 0; i < r.at.length - 1; i++) {
    const [a, b, c, d] = [r.left[i], r.right[i], r.right[i + 1], r.left[i + 1]];
    if (!a || !b || !c || !d) continue;
    if (inTriangle(x, y, a, b, c) || inTriangle(x, y, a, c, d)) return true;
  }
  return false;
}

const lerp2 = (a: Point2D, b: Point2D, t: number): Point2D => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
];

/** Left and right edge of the road at distance `s`. */
function crossSection(r: Ribbon, s: number): [Point2D, Point2D] | null {
  let i = 0;
  while (i < r.at.length - 2 && s > (r.at[i + 1] ?? 0)) i++;
  const [a, b, c, d] = [r.left[i], r.right[i], r.right[i + 1], r.left[i + 1]];
  if (!a || !b || !c || !d) return null;
  const s0 = r.at[i] ?? 0;
  const t = Math.min(1, Math.max(0, (s - s0) / Math.max(1e-6, (r.at[i + 1] ?? 0) - s0)));
  return [lerp2(a, d, t), lerp2(b, c, t)];
}

function inHull(hull: readonly Point2D[], x: number, y: number): boolean {
  return hull.some((p, i) => {
    const [a, q] = [hull[0], hull[i + 1]];
    return i > 0 && a !== undefined && q !== undefined && inTriangle(x, y, a, p, q);
  });
}

const SCAN_M = 0.5;

/** Part of a road that lies on some other surface. */
function overlapSpan(
  r: Ribbon,
  length: number,
  covers: (x: number, y: number) => boolean,
): { s0: number; s1: number } | null {
  let s0 = Infinity;
  let s1 = -Infinity;
  for (let d = 0; d <= length; d += SCAN_M) {
    const cross = crossSection(r, d);
    if (!cross) continue;
    for (let n = 0; n <= 6; n++) {
      const [x, y] = lerp2(cross[0], cross[1], 0.02 + 0.16 * n);
      if (!covers(x, y)) continue;
      s0 = Math.min(s0, d - SCAN_M);
      s1 = Math.max(s1, d + SCAN_M);
    }
  }
  return s1 < s0 ? null : { s0, s1 };
}

/** Overlaps end for good once the road has been clear for this long. */
const CLEAR_M = 6;

/** How far from its start or end a road still overlaps the others at that junction. */
function overlapReach(
  r: Ribbon,
  atEnd: boolean,
  others: readonly Ribbon[],
  hull: readonly Point2D[],
): number {
  const length = r.at[r.at.length - 1] ?? 0;
  const samples = Math.max(3, Math.ceil(r.width / 0.8));
  let reach = 0;
  for (let d = 0; d <= length && d - reach <= CLEAR_M; d += SCAN_M) {
    const cross = crossSection(r, atEnd ? length - d : d);
    if (!cross) continue;
    for (let k = 0; k <= samples; k++) {
      // Stay just inside the edges, so roads that only touch do not count.
      const [x, y] = lerp2(cross[0], cross[1], 0.02 + (0.96 * k) / samples);
      if (inHull(hull, x, y) || others.some((o) => onRibbon(o, x, y))) {
        reach = d + SCAN_M;
        break;
      }
    }
  }
  return Math.min(reach, length);
}

/**
 * All simulated roads in one mesh. Markings are drawn by the material from distances stored on each
 * vertex, so paint never sits on a separate layer that can flicker against the asphalt.
 *
 * Where roads meet they share the same ground. Those stretches are drawn as plain junction asphalt
 * with the junction's own color slot, so overlapping pieces look identical and cannot flicker.
 */
export function buildRoadSurface(
  edges: readonly EdgeData[],
  nodes: readonly NodeData[],
): RoadSurface {
  const pos: number[] = [];
  /** across (m from the left edge), along (m), length (m), color slot */
  const roadA: number[] = [];
  /** width (m), lanes (0 on junctions), clear distance at start, clear distance at end */
  const roadB: number[] = [];
  /** class (0 residential, 1 tertiary, 2 main), one-way, crosswalk at start, end code */
  const roadC: number[] = [];
  const triangleToEdgeId: string[] = [];

  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const touching = new Map<string, number[]>();
  // Two roads can join the same two junctions, so the length is part of the key.
  const byEnds = new Map<string, number>();
  edges.forEach((e, i) => {
    byEnds.set(`${e.fromNode}>${e.toNode}:${Math.round(e.lengthM)}`, i);
    for (const id of [e.fromNode, e.toNode]) {
      const list = touching.get(id);
      if (list) list.push(i);
      else touching.set(id, [i]);
    }
  });

  const ribbons = edges.map((e): Ribbon => {
    const width = e.lanes * e.laneWidthM;
    const left = e.oneway ? -width / 2 : 0;
    const at = [0];
    for (const len of e.segLengths) at.push((at[at.length - 1] ?? 0) + len);
    return {
      left: offsetPolyline(e.points, left),
      right: offsetPolyline(e.points, left + width),
      at,
      width,
    };
  });

  /** Signal arms get a crosswalk between the stop line and the junction. */
  const wantsCrosswalk = (e: EdgeData, atEnd: boolean): boolean =>
    nodeById.get(atEnd ? e.toNode : e.fromNode)?.control === "signal" &&
    (atEnd ? e.stopLineOffsetM : e.startOffsetM) > CROSSWALK_M + 1;

  /** Length of plain junction asphalt at the start and end of each road. */
  const cuts = edges.map(() => [0, 0] as [number, number]);
  const slots = edges.map((_, i) => [i, i] as [number, number]);
  const junctionEdges: number[][] = [];
  const hulls: { hull: Point2D[]; slot: number }[] = [];
  for (const n of nodes) {
    const here = touching.get(n.id) ?? [];
    const corners: Point2D[] = [];
    const arms = new Set<string>();
    for (const i of here) {
      const e = edges[i];
      if (!e) continue;
      const out = e.fromNode === n.id;
      arms.add(out ? e.toNode : e.fromNode);
      const u = out ? e.segUnits[0] : e.segUnits[e.segUnits.length - 1];
      if (!u) continue;
      const setback = out ? e.startOffsetM : e.stopLineOffsetM;
      const reach =
        (wantsCrosswalk(e, !out) ? Math.min(setback * 0.42, setback - 3) : setback * 0.92) *
        (out ? 1 : -1);
      const w = e.lanes * e.laneWidthM;
      const l = e.oneway ? -w / 2 : 0;
      for (const side of [l, l + w]) {
        corners.push([n.x + u[0] * reach + u[1] * side, n.y + u[1] * reach - u[0] * side]);
      }
    }
    if (arms.size < 2) continue;
    const hull = arms.size > 2 ? convexHull(corners) : [];
    const slot = edges.length + junctionEdges.length;
    junctionEdges.push(here);
    if (hull.length > 0) hulls.push({ hull, slot });
    for (const i of here) {
      const e = edges[i];
      const r = ribbons[i];
      const cut = cuts[i];
      const own = slots[i];
      if (!e || !r || !cut || !own) continue;
      const end = e.toNode === n.id ? 1 : 0;
      const twin = byEnds.get(`${e.toNode}>${e.fromNode}:${Math.round(e.lengthM)}`);
      const others = here.flatMap((k) => (k === i || k === twin ? [] : (ribbons[k] ?? [])));
      const reach = overlapReach(r, end === 1, others, hull);
      own[end] = slot;
      cut[end] = Math.max(cut[end], reach);
      // Both directions of a street change over at the same place.
      const twinCut = twin === undefined ? undefined : cuts[twin];
      if (twinCut) twinCut[1 - end] = Math.max(twinCut[1 - end] ?? 0, reach);
    }
  }

  // Junctions so close that no plain road is left between them share one color slot.
  const sameAs = new Map<number, number>();
  const root = (slot: number): number => {
    const next = sameAs.get(slot);
    return next === undefined ? slot : root(next);
  };
  edges.forEach((e, i) => {
    const [a, b] = slots[i] ?? [i, i];
    const [c0, c1] = cuts[i] ?? [0, 0];
    if (a === i || b === i || c0 + c1 < e.lengthM || root(a) === root(b)) return;
    junctionEdges[root(a) - edges.length]?.push(...(junctionEdges[root(b) - edges.length] ?? []));
    sameAs.set(root(b), root(a));
  });

  // Roads that cross without a junction in the map data.
  const crossings = edges.map(() => [] as { s0: number; s1: number; slot: number }[]);
  const crossingSlots = new Map<string, number>();
  const boxes = ribbons.map((r) => {
    const box = new THREE.Box2();
    for (const [x, y] of [...r.left, ...r.right]) box.expandByPoint(new THREE.Vector2(x, y));
    return box;
  });
  edges.forEach((e, i) => {
    const r = ribbons[i];
    const box = boxes[i];
    if (!r || !box) return;
    edges.forEach((o, k) => {
      const other = ribbons[k];
      if (k === i || !other || !boxes[k]?.intersectsBox(box)) return;
      const ends = [o.fromNode, o.toNode];
      if (ends.includes(e.fromNode) || ends.includes(e.toNode)) return;
      const span = overlapSpan(r, e.lengthM, (x, y) => onRibbon(other, x, y));
      if (!span) return;
      const street = (x: EdgeData) => [x.fromNode, x.toNode].sort().join("|");
      const key = [street(e), street(o)].sort().join("&");
      let slot = crossingSlots.get(key);
      if (slot === undefined) {
        slot = edges.length + junctionEdges.length;
        crossingSlots.set(key, slot);
        junctionEdges.push([]);
      }
      junctionEdges[slot - edges.length]?.push(i);
      crossings[i]?.push({ ...span, slot });
    });
    // The corner of a junction next door can reach over this road.
    for (const { hull, slot } of hulls) {
      const own = slots[i] ?? [i, i];
      if (root(own[0]) === root(slot) || root(own[1]) === root(slot)) continue;
      if (!hull.some(([x, y]) => box.containsPoint(new THREE.Vector2(x, y)))) continue;
      const span = overlapSpan(r, e.lengthM, (x, y) => inHull(hull, x, y));
      if (span) crossings[i]?.push({ ...span, slot: root(slot) });
    }
  });

  edges.forEach((e, slot) => {
    const r = ribbons[slot];
    const own = slots[slot];
    const over = crossings[slot] ?? [];
    if (!r || !own) return;
    let [cut0, cut1] = cuts[slot] ?? [0, 0];
    if (cut0 + cut1 > e.lengthM) {
      const share = e.lengthM / (cut0 + cut1);
      cut0 *= share;
      cut1 *= share;
    }
    const base = e.highway.split("_")[0];
    const cls = base === "primary" || base === "secondary" ? 2 : base === "tertiary" ? 1 : 0;
    // Paint only what still fits between the junction and the stop line.
    const fits = (atEnd: boolean, cut: number) =>
      wantsCrosswalk(e, atEnd) && (atEnd ? e.stopLineOffsetM : e.startOffsetM) - 0.6 - cut >= 1.5;
    const signal = nodeById.get(e.toNode)?.control === "signal" && cut1 <= e.stopLineOffsetM + 0.05;
    const endCode = (signal ? 1 : 0) + (fits(true, cut1) ? 2 : 0);
    const startCross = fits(false, cut0) ? 1 : 0;

    const quad = (s0: number, s1: number, lanes: number, color: number) => {
      const from = crossSection(r, s0 + 1e-5);
      const to = crossSection(r, s1 - 1e-5);
      if (!from || !to) return;
      const corner = (p: Point2D, across: number, s: number) => {
        pos.push(p[0], ROAD_Y, -p[1]);
        roadA.push(across, s, e.lengthM, color);
        roadB.push(
          r.width,
          lanes,
          Math.max(e.startOffsetM, cut0),
          Math.max(e.stopLineOffsetM, cut1),
        );
        roadC.push(cls, e.oneway ? 1 : 0, startCross, endCode);
      };
      corner(from[0], 0, s0);
      corner(from[1], r.width, s0);
      corner(to[1], r.width, s1);
      corner(from[0], 0, s0);
      corner(to[1], r.width, s1);
      corner(to[0], 0, s1);
      triangleToEdgeId.push(e.id, e.id);
    };
    const total = r.at[r.at.length - 1] ?? 0;
    const stops = [...r.at, cut0, total - cut1, ...over.flatMap((o) => [o.s0, o.s1])]
      .filter((s) => s >= 0 && s <= total)
      .sort((a, b) => a - b);
    for (let i = 0; i < stops.length - 1; i++) {
      const [s0, s1] = [stops[i] ?? 0, stops[i + 1] ?? 0];
      if (s1 - s0 < 1e-3) continue;
      const mid = (s0 + s1) / 2;
      const crossed = over.find((o) => mid > o.s0 && mid < o.s1);
      if (mid < cut0) quad(s0, s1, 0, root(own[0]));
      else if (mid > total - cut1) quad(s0, s1, 0, root(own[1]));
      else if (crossed) quad(s0, s1, 0, crossed.slot);
      else quad(s0, s1, e.lanes, slot);
    }
  });

  // Fills the corners between the roads.
  for (const { hull, slot } of hulls) {
    for (let i = 1; i < hull.length - 1; i++) {
      for (const p of [hull[0], hull[i], hull[i + 1]]) {
        if (!p) continue;
        pos.push(p[0], ROAD_Y, -p[1]);
        roadA.push(5, 0, 0, root(slot));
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
