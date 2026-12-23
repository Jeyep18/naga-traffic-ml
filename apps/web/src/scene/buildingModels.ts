import * as THREE from "three";

import concreteUrl from "@/assets/textures/concrete.webp";
import type { BuildingData, Point2D, SceneryBuilding } from "@/data/schemas";
import { MeshBuilder, type Rgb, rgb, seedFrom, type Vec3 } from "@/scene/meshBuilder";
import { loadTiled, patchShader } from "@/scene/sceneUniforms";

/** Surface types understood by the facade material. */
export const SURFACE = {
  plain: 0,
  homeWall: 1,
  shopWall: 2,
  officeWall: 3,
  mallWall: 4,
  metalRoof: 5,
  flatRoof: 6,
  steel: 7,
  fabric: 8,
  hallWall: 9,
  membraneRoof: 10,
} as const;

/** Sun-faded paints common on Philippine town buildings. Bare concrete is listed twice on purpose. */
const HOUSE_PAINT = [
  "#d9d2c3",
  "#cfc3a6",
  "#b9b4aa",
  "#c9b49a",
  "#b7c2b4",
  "#d6c9b8",
  "#aeb9bd",
  "#a9a59c",
];
const SHOP_PAINT = [
  "#d8d0bf",
  "#cdbd98",
  "#bfc7bd",
  "#d3c0ae",
  "#b8bcb9",
  "#e0dace",
  "#c4a98c",
  "#a8b6ba",
];
const OFFICE_PAINT = ["#d9d7d0", "#c8c5bc", "#cfd3d2", "#d8cfbf"];
const ROOF_PAINT = [
  "#7d4a3a",
  "#8a8f8f",
  "#6f7f76",
  "#8b5a45",
  "#9a9c98",
  "#5f6f7c",
  "#7a3f37",
  "#a09a8e",
];
const AWNING_PAINT = ["#2f5d50", "#8c3b2e", "#2e4d6b", "#b07a2a", "#7b7f82", "#5e3a4a"];

const FLOOR_M = 3.2;

function pick(list: readonly string[], t: number, gain = 1): Rgb {
  return rgb(list[Math.min(list.length - 1, Math.floor(t * list.length))] ?? "#cccccc", gain);
}

export function toWorld(p: Point2D, h: number): Vec3 {
  return [p[0], h, -p[1]];
}

export function signedArea(ring: readonly Point2D[]): number {
  let sum = 0;
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length] ?? a;
    sum += a[0] * b[1] - b[0] * a[1];
  });
  return sum / 2;
}

/** Move every wall of a counter-clockwise ring by `d` meters (positive = outward). */
export function offsetRing(ring: readonly Point2D[], d: number): Point2D[] {
  const n = ring.length;
  return ring.map((p, i) => {
    const a = ring[(i + n - 1) % n] ?? p;
    const b = ring[(i + 1) % n] ?? p;
    const l1 = Math.hypot(p[0] - a[0], p[1] - a[1]) || 1;
    const l2 = Math.hypot(b[0] - p[0], b[1] - p[1]) || 1;
    const n1 = [(p[1] - a[1]) / l1, -(p[0] - a[0]) / l1] as const;
    const n2 = [(b[1] - p[1]) / l2, -(b[0] - p[0]) / l2] as const;
    const k = d / Math.max(0.35, 1 + n1[0] * n2[0] + n1[1] * n2[1]);
    return [p[0] + (n1[0] + n2[0]) * k, p[1] + (n1[1] + n2[1]) * k];
  });
}

/** Unit direction of the longest wall, which roof seams and equipment line up with. */
export function mainAxis(ring: readonly Point2D[]): Point2D {
  let best: Point2D = [1, 0];
  let longest = 0;
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length] ?? a;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len > longest) {
      longest = len;
      best = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    }
  });
  return best;
}

export function cap(
  mb: MeshBuilder,
  ring: readonly Point2D[],
  h: number,
  [ax, ay]: Point2D = [1, 0],
) {
  const local = (p: Point2D) => [p[0] * ax + p[1] * ay, p[1] * ax - p[0] * ay] as const;
  const contour = ring.map(([x, y]) => new THREE.Vector2(x, y));
  for (const [i = 0, j = 0, k = 0] of THREE.ShapeUtils.triangulateShape(contour, [])) {
    const a = ring[i];
    const b = ring[j];
    const c = ring[k];
    if (!a || !b || !c) continue;
    mb.tri(toWorld(a, h), toWorld(b, h), toWorld(c, h), [...local(a), ...local(b), ...local(c)]);
  }
}

/** Vertical wall panel from a to b (outside on the right of a counter-clockwise ring). */
export function wall(mb: MeshBuilder, a: Point2D, b: Point2D, y0: number, y1: number) {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (len < 0.05) return;
  mb.quad(
    toWorld(a, y0),
    toWorld(b, y0),
    toWorld(b, y1),
    toWorld(a, y1),
    [0, y0, len, y0, len, y1, 0, y1],
    [len, y1],
  );
}

/** Pitched metal roof over a four-sided footprint: ridge along the long side, eaves overhanging. */
function pitchedRoof(
  mb: MeshBuilder,
  ring: readonly Point2D[],
  h: number,
  seed: number,
  paint: Rgb,
  over: number,
) {
  const [p0, p1, p2, p3] = ring;
  if (!p0 || !p1 || !p2 || !p3) return;
  const d = (a: Point2D, b: Point2D) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  // Order corners so a-b and c-d are the short gable ends.
  const long01 = d(p0, p1) + d(p2, p3) > d(p1, p2) + d(p3, p0);
  const [a, b, c, e] = long01 ? [p1, p2, p3, p0] : [p0, p1, p2, p3];
  const short = (d(a, b) + d(c, e)) / 2;
  const rise = Math.min(3.4, short * (0.17 + 0.1 * seed));
  const mid = (p: Point2D, q: Point2D): Point2D => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
  const m1 = mid(a, b);
  const m2 = mid(c, e);
  const wallTag = mb.tag;
  const wallColor = mb.color;

  // Gable triangles in the wall paint.
  mb.tag = [SURFACE.plain, seed, 0, 0];
  mb.tri(toWorld(a, h), toWorld(b, h), toWorld(m1, h + rise));
  mb.tri(toWorld(c, h), toWorld(e, h), toWorld(m2, h + rise));

  const len = d(m1, m2) || 1;
  const ax: Point2D = [(m2[0] - m1[0]) / len, (m2[1] - m1[1]) / len];
  const slope = rise / (short / 2);
  const eave = (p: Point2D, m: Point2D, end: number): Vec3 => {
    const w = d(p, m) || 1;
    const sx = (p[0] - m[0]) / w;
    const sy = (p[1] - m[1]) / w;
    return toWorld(
      [p[0] + sx * over + ax[0] * end * over, p[1] + sy * over + ax[1] * end * over],
      h - slope * over + 0.06,
    );
  };
  const r1 = toWorld([m1[0] - ax[0] * over, m1[1] - ax[1] * over], h + rise + 0.06);
  const r2 = toWorld([m2[0] + ax[0] * over, m2[1] + ax[1] * over], h + rise + 0.06);
  const run = Math.hypot(short / 2 + over, rise);
  mb.color = paint;
  mb.tag = [SURFACE.metalRoof, seed, 0, 0];
  const uv = [0, 0, len, 0, len, run, 0, run];
  const [ea, eb, ec, ed] = [eave(a, m1, -1), eave(b, m1, -1), eave(c, m2, 1), eave(e, m2, 1)];
  mb.quad(eb, ec, r2, r1, uv);
  mb.quad(ed, ea, r1, r2, uv);
  // Dark underside, seen from the street.
  mb.color = [paint[0] * 0.35, paint[1] * 0.35, paint[2] * 0.35];
  mb.tag = [SURFACE.plain, seed, 0, 0];
  const lower = (v: Vec3): Vec3 => [v[0], v[1] - 0.1, v[2]];
  mb.quad(lower(r1), lower(r2), lower(ec), lower(eb));
  mb.quad(lower(r2), lower(r1), lower(ea), lower(ed));
  mb.quad(lower(eb), lower(ec), ec, eb);
  mb.quad(lower(ed), lower(ea), ea, ed);
  mb.tag = wallTag;
  mb.color = wallColor;
}

/** Shallow curved roof for arenas: rings that shrink toward the middle while rising. */
export function vaultRoof(mb: MeshBuilder, ring: readonly Point2D[], h: number, rise: number) {
  const cx = ring.reduce((s, p) => s + p[0], 0) / ring.length;
  const cy = ring.reduce((s, p) => s + p[1], 0) / ring.length;
  const steps = 7;
  const at = (p: Point2D, t: number): Vec3 =>
    toWorld(
      [cx + (p[0] - cx) * (1 - t), cy + (p[1] - cy) * (1 - t)],
      h + rise * Math.sin(t * Math.PI * 0.5),
    );
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length] ?? a;
    const w = Math.hypot(a[0] - b[0], a[1] - b[1]);
    for (let s = 0; s < steps; s++) {
      const t0 = s / steps;
      const t1 = (s + 1) / steps;
      mb.quad(at(a, t0), at(b, t0), at(b, t1), at(a, t1), [
        0,
        s * 4,
        w,
        s * 4,
        w,
        s * 4 + 4,
        0,
        s * 4 + 4,
      ]);
    }
  });
}

function addRooftopEquipment(
  mb: MeshBuilder,
  ring: readonly Point2D[],
  area: number,
  h: number,
  id: string,
) {
  const xs = ring.map((p) => p[0]);
  const ys = ring.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const inner = offsetRing(ring, -1.4);
  const contains = (x: number, y: number) => {
    let inside = false;
    for (let i = 0, j = inner.length - 1; i < inner.length; j = i++) {
      const a = inner[i];
      const b = inner[j];
      if (!a || !b) continue;
      if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0])
        inside = !inside;
    }
    return inside;
  };
  if (area > 5000) {
    addPlantRows(mb, ring, h, id, contains);
    return;
  }
  const count = Math.min(46, Math.round(area / 55));
  for (let i = 0; i < count; i++) {
    const x = x0 + (x1 - x0) * seedFrom(id, i * 7 + 1);
    const y = y0 + (y1 - y0) * seedFrom(id, i * 7 + 2);
    if (!contains(x, y)) continue;
    const kind = seedFrom(id, i * 7 + 3);
    if (kind < 0.3 && area < 1500) {
      // Stainless water tank on a short stand.
      mb.color = rgb("#6d6f6e");
      mb.tag = [SURFACE.plain, 0, 0, 0];
      mb.box(x, h + 0.45, -y, 1, 0.9, 1);
      mb.color = rgb("#c9cdd0");
      mb.tag = [SURFACE.steel, 0, 0, 0];
      mb.cylinder(x, h + 0.9, -y, 0.55, 1.5);
    } else {
      const s = area > 1500 ? 2.2 + kind * 2 : 0.9;
      mb.color = rgb("#b9bcba");
      mb.tag = [SURFACE.steel, 1, 0, 0];
      mb.box(x, h + s * 0.35, -y, s, s * 0.7, s * 0.6);
      mb.color = rgb("#3c4043");
      mb.tag = [SURFACE.plain, 0, 0, 0];
      mb.box(x, h + s * 0.72, -y, s * 0.55, 0.06, s * 0.45);
    }
  }
}

/** Aligned rows of air conditioning units and raised skylights on very large roofs. */
export function addPlantRows(
  mb: MeshBuilder,
  ring: readonly Point2D[],
  h: number,
  id: string,
  contains: (x: number, y: number) => boolean,
) {
  const [ax, ay] = mainAxis(ring);
  const us = ring.map((p) => p[0] * ax + p[1] * ay);
  const vs = ring.map((p) => p[1] * ax - p[0] * ay);
  const [u0, u1, v0, v1] = [Math.min(...us), Math.max(...us), Math.min(...vs), Math.max(...vs)];
  const put = (u: number, v: number, y: number, su: number, sy: number, sv: number) => {
    const [x, z] = [u * ax - v * ay, -(u * ay + v * ax)];
    mb.box(x, y, z, su, sy, sv, ax, -ay);
  };
  let row = 0;
  for (let v = v0 + 14; v < v1 - 8; v += 17, row++) {
    for (let u = u0 + 10; u < u1 - 6; u += row % 3 === 1 ? 13 : 8.5) {
      const [x, y] = [u * ax - v * ay, u * ay + v * ax];
      if (!contains(x + ax * 6, y + ay * 6) || !contains(x - ax * 6, y - ay * 6)) continue;
      if (!contains(x - ay * 3, y + ax * 3) || !contains(x + ay * 3, y - ax * 3)) continue;
      const t = seedFrom(id, Math.round(u * 3 + v * 997));
      if (row % 3 === 1) {
        mb.tag = [SURFACE.steel, 1, 0, 0];
        mb.color = rgb("#8fa3ad");
        put(u, v, h + 0.35, 9, 0.7, 2.6);
      } else if (t < 0.55) {
        mb.tag = [SURFACE.steel, 1, 0, 0];
        mb.color = rgb("#b4b8b7", 0.85 + 0.3 * t);
        put(u, v, h + 0.95, 5.2, 1.5, 2.3);
        mb.tag = [SURFACE.plain, 0, 0, 0];
        mb.color = rgb("#33373a");
        for (const du of [-1.5, 0, 1.5]) put(u + du, v, h + 1.72, 1.15, 0.06, 1.15);
        mb.color = rgb("#9b9e9c");
        put(u, v + 2.6, h + 0.45, 7.5, 0.5, 0.7);
      }
    }
  }
}

/** Sloped shop awning over a street wall. */
export function addAwning(
  mb: MeshBuilder,
  a: Point2D,
  b: Point2D,
  len: number,
  seed: number,
  reach: number,
) {
  const nx = (b[1] - a[1]) / len;
  const ny = -(b[0] - a[0]) / len;
  const at = (p: Point2D, out: number, y: number): Vec3 =>
    toWorld([p[0] + nx * out, p[1] + ny * out], y);
  mb.color = pick(AWNING_PAINT, seed);
  mb.tag = [SURFACE.fabric, seed, 0, 0];
  const uv = [0, 0, len, 0, len, 1.2, 0, 1.2];
  const [f0, f1, w0, w1] = [
    at(a, reach, 2.62),
    at(b, reach, 2.62),
    at(a, 0.02, 2.98),
    at(b, 0.02, 2.98),
  ];
  mb.quad(f0, f1, w1, w0, uv);
  mb.quad(w0, w1, f1, f0, uv);
  mb.quad(at(a, reach, 2.4), at(b, reach, 2.4), f1, f0, uv);
}

function wallSurface(kind: SceneryBuilding["kind"], onStreet: boolean): number {
  switch (kind) {
    case "mall":
      return SURFACE.mallWall;
    case "office":
    case "school":
      return SURFACE.officeWall;
    case "shophouse":
      return onStreet ? SURFACE.shopWall : SURFACE.homeWall;
    case "arena":
    case "church":
    case "warehouse":
      return SURFACE.hallWall;
    case "shed":
      return SURFACE.plain;
    default:
      return SURFACE.homeWall;
  }
}

/** `body` is the shape seen from anywhere; `detail` holds small parts only drawn up close. */
function addBuilding(
  body: MeshBuilder | null,
  detail: MeshBuilder | null,
  source: BuildingData,
  look: SceneryBuilding,
) {
  const flip = signedArea(source.footprint) < 0;
  const n = source.footprint.length;
  const ring = flip ? [...source.footprint].reverse() : [...source.footprint];
  const street = new Set(look.streetWalls.map((i) => (flip ? (2 * n - 2 - i) % n : i)));
  const { id, kind } = look;
  const seed = seedFrom(id);
  const area = source.areaM2;
  // Mall floors are taller than the 3.2 m per level that the map build assumes.
  const h = kind === "mall" && look.heightBasis === "levels" ? look.heightM * 1.45 : look.heightM;
  const floors = Math.max(1, Math.round(h / (kind === "mall" ? 4.6 : FLOOR_M)));

  const paints =
    kind === "house" || kind === "shed"
      ? HOUSE_PAINT
      : kind === "shophouse"
        ? SHOP_PAINT
        : OFFICE_PAINT;
  const paint =
    kind === "mall" ? rgb("#dcdedd") : pick(paints, seedFrom(id, 5), 0.92 + 0.16 * seed);
  const pitched =
    n === 4 && h < 9.5 && area < 420 && (kind === "shophouse" ? seed < 0.45 : kind !== "office");
  // Eaves and awnings stop short of the road.
  const overhang = Math.max(0.05, look.clearanceM - 0.1);
  const awning = Math.min(1.15, overhang);
  const big = kind === "arena" || kind === "warehouse";
  const parapet =
    pitched || big || kind === "shed" ? 0 : area < 25 ? 0.25 : kind === "mall" ? 1.4 : 0.75;

  ring.forEach((a, i) => {
    const b = ring[(i + 1) % n] ?? a;
    // Every long mall wall faces its own car park.
    const onStreet =
      street.has(i) || (kind === "mall" && Math.hypot(b[0] - a[0], b[1] - a[1]) > 14);
    if (body) {
      body.color = paint;
      body.tag = [wallSurface(kind, onStreet), seed, h / floors, onStreet ? 1 : 0];
      wall(body, a, b, 0, h + parapet);
    }
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const shopfront = kind === "shophouse" && onStreet && len > 3 && h > 3.6;
    if (detail && shopfront && awning > 0.5 && seedFrom(id, i + 40) < 0.62) {
      addAwning(detail, a, b, len, seedFrom(id, i + 60), awning);
    }
  });

  const roofPaint = pick(ROOF_PAINT, seedFrom(id, 9), 0.9 + 0.2 * seed);
  if (pitched) {
    if (!body) return;
    body.color = paint;
    pitchedRoof(body, ring, h, seedFrom(id, 3), roofPaint, Math.min(0.55, overhang * 0.7));
    return;
  }
  if (big) {
    if (!body) return;
    body.color = rgb(kind === "arena" ? "#a9b4b8" : "#8f9695");
    body.tag = [SURFACE.metalRoof, seed, 0, 0];
    vaultRoof(body, ring, h, Math.min(9, Math.sqrt(area) * 0.09));
    return;
  }

  const huge = area > 5000;
  if (body) {
    body.color = kind === "shed" ? roofPaint : rgb("#a7a49c", 0.85 + 0.3 * seedFrom(id, 11));
    if (huge) body.color = rgb("#c6c7c2");
    body.tag = [
      kind === "shed" ? SURFACE.metalRoof : huge ? SURFACE.membraneRoof : SURFACE.flatRoof,
      seed,
      0,
      0,
    ];
    cap(body, ring, h, mainAxis(ring));
  }
  if (!detail) return;
  if (parapet > 0) {
    const inner = offsetRing(ring, -0.18);
    ring.forEach((a, i) => {
      const j = (i + 1) % n;
      const [b, c, d] = [ring[j], inner[j], inner[i]];
      if (!b || !c || !d) return;
      detail.color = [paint[0] * 0.92, paint[1] * 0.92, paint[2] * 0.92];
      detail.tag = [SURFACE.plain, seed, 0, 0];
      const top = h + parapet;
      detail.quad(toWorld(a, top), toWorld(b, top), toWorld(c, top), toWorld(d, top));
      detail.quad(toWorld(c, h), toWorld(d, h), toWorld(d, top), toWorld(c, top));
    });
  }
  if (area > 45) addRooftopEquipment(detail, ring, area, h, id);
}

export interface DrawnBuilding {
  source: BuildingData;
  look: SceneryBuilding;
}

/** Merge buildings into one mesh: their main shapes, or only the small parts seen up close. */
export function buildDetailedBuildings(
  list: readonly DrawnBuilding[],
  part: "body" | "detail",
): THREE.BufferGeometry {
  const mb = new MeshBuilder();
  for (const { source, look } of list) {
    if (source.footprint.length < 3) continue;
    addBuilding(part === "body" ? mb : null, part === "detail" ? mb : null, source, look);
  }
  return mb.build("aWall", "aLook");
}

let concreteTex: THREE.Texture | null = null;

export function concreteTexture(): THREE.Texture {
  concreteTex ??= loadTiled(concreteUrl, true);
  return concreteTex;
}

/** Draws windows, shutters, signs, roof ribs and weathering from wall measurements in meters. */
export function createFacadeMaterial(): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88 });
  mat.onBeforeCompile = (shader) =>
    patchShader(
      shader,
      { uConcrete: { value: concreteTexture() } },
      {
        head: `attribute vec4 aWall; attribute vec4 aLook;
varying vec4 vWall; flat varying vec4 vLook; varying vec3 vWp;`,
        body: `vWp = (modelMatrix * vec4(transformed, 1.0)).xyz; vWall = aWall; vLook = aLook;`,
      },
      {
        head: /* glsl */ `
uniform sampler2D uConcrete;
varying vec4 vWall; flat varying vec4 vLook; varying vec3 vWp;
float sGlass; float sMetal; float sRough; vec3 sGlow;
float cellMask(vec2 p, vec2 size, vec2 lo, vec2 hi) {
  float sharp = span(p.x, lo.x, hi.x) * span(p.y, lo.y, hi.y);
  float average = (hi.x - lo.x) * (hi.y - lo.y) / (size.x * size.y);
  float w = max(fwidth(vWall.x) / size.x, fwidth(vWall.y) / size.y);
  return mix(sharp, average, smoothstep(0.22, 0.6, w));
}`,
        chunks: {
          color_fragment: /* glsl */ `{
  int surface = int(vLook.x + 0.5);
  float seed = vLook.y;
  float u = vWall.x, v = vWall.y, wallLen = vWall.z, wallTop = vWall.w;
  float floorH = max(vLook.z, 2.6);
  vec3 col = diffuseColor.rgb;
  sGlass = 0.0; sMetal = 0.0; sRough = 0.88; sGlow = vec3(0.0);

  bool isWall = surface == 1 || surface == 2 || surface == 3 || surface == 4 || surface == 9;
  if (isWall) {
    float grain = texture2D(uConcrete, vec2(u, v) * 0.16 + seed * 7.0).g;
    col *= 0.62 + 0.62 * grain;
    // Rain streaks run down from the top; splash dirt climbs from the ground.
    float streak = vnoise(vec2(u * 2.4 + seed * 40.0, v * 0.22));
    col *= 1.0 - 0.30 * smoothstep(0.55, 0.95, streak) * smoothstep(-3.5, 0.5, v - wallTop + 1.5);
    col = mix(col, vec3(0.20, 0.17, 0.14), 0.42 * (1.0 - smoothstep(0.0, 1.1, v + vnoise(vec2(u, 3.0)) * 0.5)));

    float bays = max(1.0, floor(wallLen / (surface == 3 ? 3.0 : 2.7) + 0.35));
    float bayW = wallLen / bays;
    float level = floor(v / floorH);
    float bay = floor(u / bayW);
    vec2 size = vec2(bayW, floorH);
    vec2 p = vec2(u - bay * bayW, v - level * floorH);
    float id = hash21(vec2(bay + seed * 91.0, level + seed * 37.0));
    float inside = step(1.8, wallLen) * step(v, wallTop - 0.9);
    float glass = 0.0, frame = 0.0;

    if (surface == 1 || (surface == 2 && level > 0.5)) {
      float skip = step(0.24, id);
      float hw = min(bayW * 0.36, 0.62 + 0.28 * fract(id * 7.0));
      vec2 lo = vec2(bayW * 0.5 - hw, 0.95), hi = vec2(bayW * 0.5 + hw, 2.2);
      frame = cellMask(p, size, lo - 0.09, hi + 0.09) * skip;
      glass = cellMask(p, size, lo, hi) * skip;
      glass *= 1.0 - stripe(p.x - bayW * 0.5, 0.03) * 0.9;
      // Jalousie slats.
      glass *= 1.0 - 0.35 * stripe(mod(p.y, 0.16) - 0.08, 0.018);
    } else if (surface == 3) {
      vec2 lo = vec2(0.14, 0.9), hi = vec2(bayW - 0.14, floorH - 0.45);
      glass = cellMask(p, size, lo, hi);
      frame = cellMask(p, size, lo - 0.07, hi + 0.07);
      glass *= 1.0 - stripe(p.x - bayW * 0.5, 0.035);
      col *= 1.0 - 0.13 * stripe(p.y - floorH + 0.12, 0.12);
      if (level < 0.5 && vLook.w > 0.5) { glass = cellMask(p, size, vec2(0.1, 0.1), vec2(bayW - 0.1, 2.7)); }
    } else if (surface == 4) {
      vec2 panel = vec2(mod(u, 2.4), mod(v, 1.6));
      col *= 1.0 - 0.16 * max(stripe(panel.x, 0.02), stripe(panel.y, 0.02));
      // Cladding changes tone from bay to bay, with tall poster panels between entrances.
      float panelBay = floor(u / 12.0);
      col *= 0.84 + 0.2 * hash11(panelBay + seed * 31.0);
      float poster = vLook.w * step(0.55, hash11(panelBay * 3.7 + seed * 5.0)) * step(24.0, wallLen);
      vec2 q = vec2(mod(u, 12.0), v);
      float inPoster = poster * span(q.x, 2.5, 9.5) * span(q.y, 5.2, wallTop - 4.2);
      vec3 ad = mix(vec3(0.42, 0.10, 0.08), mix(vec3(0.62, 0.45, 0.14), vec3(0.10, 0.30, 0.34), step(0.5, hash11(panelBay + 2.0))), step(0.35, hash11(panelBay + 9.0)));
      ad = mix(ad, vec3(0.78, 0.76, 0.70), span(q.x + (q.y - 7.0) * 0.6, 4.0, 6.2) * 0.75);
      col = mix(col, ad, inPoster);
      col = mix(col, vec3(0.035, 0.12, 0.36), span(v, wallTop - 3.1, wallTop - 1.5));
      float entrance = vLook.w * step(0.62, hash11(floor(u / 24.0) + seed * 13.0));
      glass = entrance * span(v, 0.0, 8.6) * (1.0 - 0.85 * max(stripe(mod(u, 2.0) - 1.0, 0.05), stripe(mod(v, 2.15), 0.05)));
      frame = entrance * span(v, 0.0, 8.8);
      if (vLook.w > 0.5) {
        float shop = span(v, 0.2, 3.8) * (1.0 - stripe(mod(u, 4.0), 0.12)) * (1.0 - entrance);
        glass = max(glass, shop);
      }
      inside = 1.0;
    } else if (surface == 9) {
      vec2 lo = vec2(bayW * 0.2, floorH * 0.62), hi = vec2(bayW * 0.8, floorH * 0.84);
      glass = cellMask(p, size, lo, hi);
      frame = cellMask(p, size, lo - 0.08, hi + 0.08);
      col *= 1.0 - 0.2 * stripe(p.x, 0.18);
    }

    glass *= inside; frame *= inside;
    vec3 frameCol = surface == 1 || surface == 2 ? mix(vec3(0.60, 0.58, 0.53), vec3(0.16, 0.12, 0.09), step(0.5, seed)) : vec3(0.35, 0.37, 0.38);
    col = mix(col, frameCol, frame);
    vec3 pane = mix(vec3(0.022, 0.030, 0.036), vec3(0.16, 0.15, 0.13), step(0.62, fract(id * 13.0)) * 0.55);
    col = mix(col, pane, glass);
    sGlass = glass;
    float lit = step(surface == 3 ? 0.72 : 0.6, fract(id * 29.0)) * (0.45 + 0.55 * fract(id * 41.0));
    vec3 lamp = mix(vec3(1.0, 0.62, 0.28), vec3(0.75, 0.88, 1.0), step(0.6, fract(id * 17.0)));
    sGlow = lamp * glass * lit * (surface == 4 ? 0.7 : 0.55);

    if (surface == 2 && level < 0.5) {
      // Shopfront: each bay is an open shop or a closed roll-up shutter under one sign board.
      float shopW = wallLen / max(1.0, floor(wallLen / 3.6 + 0.4));
      float shop = floor(u / shopW);
      float sid = hash21(vec2(shop + seed * 53.0, 9.0));
      float opening = span(u - shop * shopW, 0.22, shopW - 0.22) * span(v, 0.12, 2.5);
      float ribs = 0.80 + 0.20 * sin(v * 48.0) * (1.0 - smoothstep(0.02, 0.06, fwidth(v)));
      vec3 shutter = mix(vec3(0.34, 0.35, 0.35), mix(vec3(0.11, 0.22, 0.20), vec3(0.27, 0.11, 0.08), fract(sid * 5.0)), step(0.5, fract(sid * 3.0))) * ribs;
      float goods = hash21(floor(vec2(u * 3.2, v * 3.4)) + sid * 20.0);
      vec3 stock = mix(vec3(0.03), mix(vec3(0.30, 0.12, 0.06), vec3(0.12, 0.20, 0.25), fract(goods * 9.0)), step(0.55, goods) * step(v, 1.7) * (1.0 - smoothstep(0.08, 0.25, fwidth(u))));
      float open = step(0.4, sid);
      col = mix(col, mix(shutter, stock, open), opening);
      sGlow = vec3(1.0, 0.82, 0.55) * opening * open * 0.55;
      float hue = fract(sid * 11.0);
      vec3 sign = hue < 0.25 ? vec3(0.42, 0.05, 0.04) : hue < 0.5 ? vec3(0.05, 0.13, 0.32) : hue < 0.75 ? vec3(0.55, 0.36, 0.05) : vec3(0.55, 0.53, 0.48);
      float board = span(u - shop * shopW, 0.12, shopW - 0.12) * span(v, 2.95, 3.0 + min(0.75, floorH * 0.2));
      vec3 ink = hue < 0.75 ? vec3(0.75) : vec3(0.35, 0.05, 0.05);
      float text = span(v, 3.13, 3.42) * step(0.35, hash21(vec2(floor(u * 5.0), sid * 60.0))) * span(u - shop * shopW, 0.6, shopW - 0.6);
      col = mix(col, mix(sign, ink, text * 0.75), board);
      sGlow += mix(sign, ink, text) * board * 0.55;
    }
  } else if (surface == 5) {
    float rib = sin(u * 20.0);
    float detail = 1.0 - smoothstep(0.06, 0.18, fwidth(u));
    col *= 0.93 + 0.12 * rib * detail;
    col *= 1.0 - 0.18 * stripe(mod(v, 2.4), 0.03);
    float rust = smoothstep(0.52, 0.80, fbm(vWp.xz * 0.42 + seed * 30.0));
    col = mix(col, vec3(0.20, 0.085, 0.040), rust * 0.62);
    col *= 0.86 + 0.28 * vnoise(vec2(floor(u / 0.9), seed * 50.0));
    sRough = 0.55 + 0.35 * rust; sMetal = 0.25 * (1.0 - rust);
  } else if (surface == 6) {
    col *= 0.60 + 0.65 * texture2D(uConcrete, vWp.xz * 0.11).g;
    col *= 1.0 - 0.34 * smoothstep(0.45, 0.75, fbm(vWp.xz * 0.21 + seed * 10.0));
  } else if (surface == 10) {
    // Welded roofing sheets with drains; dirt gathers along the seams.
    vec2 sheet = vec2(u / 18.0, v / 2.1);
    col *= 0.90 + 0.13 * hash21(floor(sheet));
    col *= 0.88 + 0.16 * hash21(floor(vec2(u / 54.0, v / 33.0)) + 5.0);
    col *= 1.0 - 0.22 * max(stripe(mod(u, 18.0), 0.05), stripe(mod(v, 2.1), 0.03));
    col *= 0.86 + 0.24 * texture2D(uConcrete, vec2(u, v) * 0.05).g;
    col *= 1.0 - 0.16 * smoothstep(0.5, 0.8, fbm(vec2(u * 0.05, v * 0.22)));
  } else if (surface == 7) {
    sMetal = seed < 0.5 ? 0.85 : 0.3; sRough = 0.34;
  } else if (surface == 8) {
    col *= 1.0 - 0.35 * step(0.5, fract(u * 1.1)) * step(0.5, seed);
    sRough = 0.95;
  } else {
    col *= 0.78 + 0.34 * fbm(vWp.xz * 0.8 + vWp.y * 0.6);
  }
  diffuseColor.rgb = col;
}`,
          roughnessmap_fragment: `roughnessFactor = mix(sRough, 0.10, sGlass);`,
          metalnessmap_fragment: `metalnessFactor = sMetal;`,
          emissivemap_fragment: `totalEmissiveRadiance += sGlow * uNight;`,
        },
      },
    );
  mat.customProgramCacheKey = () => "facade";
  return mat;
}
