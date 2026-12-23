import * as THREE from "three";

import type { Point2D, PolygonShape, SceneryFile } from "@/data/schemas";
import { SURFACE } from "@/scene/buildingModels";
import { MeshBuilder, rgb } from "@/scene/meshBuilder";
import { offsetPolyline } from "@/scene/roadSurface";
import { patchShader } from "@/scene/sceneUniforms";

/** River surface below street level. */
const WATER_Y = -2.6;
const DECK_TOP = 0.09;

function ringOf(points: readonly Point2D[], clockwise: boolean): THREE.Vector2[] {
  const ring = points.map(([x, y]) => new THREE.Vector2(x, y));
  if (THREE.ShapeUtils.isClockWise(ring) !== clockwise) ring.reverse();
  return ring;
}

function flatGeometry(
  shapes: readonly PolygonShape[],
  height: (x: number, y: number) => number,
): THREE.BufferGeometry {
  const pos: number[] = [];
  for (const s of shapes) {
    const outer = ringOf(s.outer, false);
    const holes = s.holes.map((h) => ringOf(h, true));
    const all = [outer, ...holes].flat();
    for (const tri of THREE.ShapeUtils.triangulateShape(outer, holes)) {
      for (const i of tri) {
        const p = all[i];
        if (p) pos.push(p.x, height(p.x, p.y), -p.y);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  g.computeBoundingSphere();
  return g;
}

/** Ground around the city with an opening where the river runs. */
export function buildGroundGeometry(
  [x0, y0, x1, y1]: readonly [number, number, number, number],
  river: readonly PolygonShape[],
): THREE.BufferGeometry {
  const outer: Point2D[] = [
    [x0, y0],
    [x1, y0],
    [x1, y1],
    [x0, y1],
  ];
  const islands = river.flatMap((r) =>
    r.holes.map((outerRing) => ({ outer: outerRing, holes: [] })),
  );
  return flatGeometry([{ outer, holes: river.map((r) => r.outer) }, ...islands], () => 0);
}

/** Banks slope from street level down to the edge of the water. */
export function buildBankGeometry(scenery: SceneryFile): THREE.BufferGeometry {
  const key = (x: number, y: number) => `${x.toFixed(2)},${y.toFixed(2)}`;
  const wet = new Set(
    scenery.waterline.flatMap((s) => [s.outer, ...s.holes].flat().map(([x, y]) => key(x, y))),
  );
  return flatGeometry(scenery.banks, (x, y) => (wet.has(key(x, y)) ? WATER_Y - 0.15 : 0));
}

export function buildWaterGeometry(scenery: SceneryFile): THREE.BufferGeometry {
  return flatGeometry(scenery.waterline, () => WATER_Y);
}

/** Concrete decks, walkways, railings and piers under the roads that cross the river. */
export function buildBridgeGeometry(bridges: SceneryFile["bridges"]): THREE.BufferGeometry {
  const mb = new MeshBuilder();
  const beam = (
    line: readonly Point2D[],
    right: number,
    width: number,
    [y0, y1]: readonly [number, number],
  ) => {
    const c = offsetPolyline(line, right);
    for (let i = 0; i < c.length - 1; i++) {
      const [a, b] = [c[i], c[i + 1]];
      if (!a || !b) continue;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len < 0.05) continue;
      const [ux, uy] = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
      const [x, y] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      mb.box(x, (y0 + y1) / 2, -y, len + 0.12, y1 - y0, width, ux, -uy);
    }
  };
  for (const { line, halfM } of bridges) {
    mb.tag = [SURFACE.plain, 0, 0, 0];
    mb.color = rgb("#8f8b82");
    beam(line, 0, halfM * 2, [-0.55, DECK_TOP - 0.02]);
    mb.color = rgb("#7b776f");
    for (const f of [-0.75, -0.25, 0.25, 0.75]) beam(line, halfM * f, 0.5, [-1.35, -0.55]);

    const length = line.reduce((n, p, i) => {
      const q = line[i - 1];
      return q ? n + Math.hypot(p[0] - q[0], p[1] - q[1]) : 0;
    }, 0);
    for (const side of [-1, 1]) {
      mb.color = rgb("#b5b0a6");
      beam(line, side * (halfM - 0.7), 1.4, [0, 0.3]);
      mb.color = rgb("#cfcabd");
      beam(line, side * (halfM - 0.12), 0.24, [0.3, 0.5]);
      beam(line, side * (halfM - 0.12), 0.16, [0.78, 0.88]);
      beam(line, side * (halfM - 0.12), 0.22, [1.16, 1.32]);
    }

    // Railing posts and two rows of piers.
    let walked = 0;
    for (let i = 0; i < line.length - 1; i++) {
      const [a, b] = [line[i], line[i + 1]];
      if (!a || !b) continue;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const [ux, uy] = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
      for (let s = 2 - (walked % 2); s <= len; s += 2) {
        for (const side of [-1, 1]) {
          const off = side * (halfM - 0.12);
          mb.color = rgb("#cfcabd");
          mb.box(
            a[0] + ux * s + uy * off,
            0.8,
            -(a[1] + uy * s - ux * off),
            0.24,
            1.1,
            0.24,
            ux,
            -uy,
          );
        }
      }
      for (const f of [0.34, 0.66]) {
        const s = f * length - walked;
        if (s < 0 || s >= len) continue;
        const [x, y] = [a[0] + ux * s, a[1] + uy * s];
        mb.color = rgb("#87837a");
        mb.box(x, -1.65, -y, 1, 0.6, halfM * 1.8, ux, -uy);
        for (const k of [-0.6, 0, 0.6]) {
          mb.cylinder(x + uy * halfM * k, -5, -(y - ux * halfM * k), 0.45, 3.4, 10);
        }
      }
      walked += len;
    }
  }
  return mb.build("aWall", "aLook");
}

/** Slow, silty river water with moving ripples and a view-dependent sky reflection. */
export function createWaterMaterial(): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ color: "#59624a", roughness: 0.16 });
  mat.onBeforeCompile = (shader) =>
    patchShader(
      shader,
      {},
      { head: "varying vec3 vWp;", body: "vWp = (modelMatrix * vec4(transformed, 1.0)).xyz;" },
      {
        head: `varying vec3 vWp;
float ripple(vec2 p) {
  float t = uTime * 0.35;
  return vnoise(p * 0.9 + vec2(t, t * 0.6)) * 0.6 + vnoise(p * 2.3 - vec2(t * 1.3, -t)) * 0.4;
}`,
        chunks: {
          color_fragment: `diffuseColor.rgb *= 0.8 + 0.4 * fbm(vWp.xz * 0.035 + uTime * 0.004);`,
          normal_fragment_maps: `{
  // Ripples flatten out with distance, where they would only sparkle.
  float soft = 1.0 - smoothstep(0.05, 0.9, fwidth(vWp.x) + fwidth(vWp.z));
  float h = ripple(vWp.xz);
  vec2 slope = vec2(ripple(vWp.xz + vec2(0.12, 0.0)) - h, ripple(vWp.xz + vec2(0.0, 0.12)) - h) / 0.12;
  normal = normalize(mat3(viewMatrix) * normalize(vec3(-slope.x * 0.13 * soft, 1.0, -slope.y * 0.13 * soft)));
}`,
        },
      },
    );
  mat.customProgramCacheKey = () => "river-water";
  return mat;
}
