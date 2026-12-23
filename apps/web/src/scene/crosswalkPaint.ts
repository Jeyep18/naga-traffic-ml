import type { StreetPaint } from "@naga/sim-core";
import * as THREE from "three";

import { ROAD_Y } from "@/scene/roadSurface";
import { patchShader } from "@/scene/sceneUniforms";

const BAR_M = 0.52;
const BAR_STEP_M = 0.95;
/** Curb to curb is wider than the lanes; paint keeps this far (m) from the walking path. */
const CURB_M = 1.15;

/** Zebra bars and stop lines where the simulation has them, as one flat mesh on the asphalt. */
export function buildCrosswalkGeometry(paint: StreetPaint): THREE.BufferGeometry {
  const pos: number[] = [];
  /** Rectangle around (x, y), `halfU` along (ux, uy) and `halfV` across it. */
  const rect = (x: number, y: number, ux: number, uy: number, halfU: number, halfV: number) => {
    const corner = (u: number, v: number) => {
      pos.push(x + ux * u - uy * v, ROAD_Y + 0.012, -(y + uy * u + ux * v));
    };
    corner(-halfU, -halfV);
    corner(halfU, -halfV);
    corner(halfU, halfV);
    corner(-halfU, -halfV);
    corner(halfU, halfV);
    corner(-halfU, halfV);
  };
  for (const c of paint.crosswalks) {
    const dx = c.bx - c.ax;
    const dy = c.by - c.ay;
    const len = Math.hypot(dx, dy);
    const [ux, uy] = [dx / len, dy / len];
    const room = len - CURB_M * 2;
    const bars = Math.max(1, Math.floor((room - BAR_M) / BAR_STEP_M) + 1);
    const first = len / 2 - ((bars - 1) * BAR_STEP_M) / 2;
    for (let i = 0; i < bars; i++) {
      const u = first + i * BAR_STEP_M;
      rect(c.ax + ux * u, c.ay + uy * u, ux, uy, BAR_M / 2, c.halfDepthM);
    }
  }
  for (const l of paint.stopLines) rect(l.x, l.y, l.ux, l.uy, 0.2, l.widthM / 2 - 0.15);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  const normals = new Float32Array(pos.length);
  for (let i = 1; i < normals.length; i += 3) normals[i] = 1;
  geo.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  geo.computeBoundingSphere();
  return geo;
}

/** Worn white road paint, matching the lane markings drawn by the road material. */
export function createRoadPaintMaterial(): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    roughness: 0.9,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  mat.onBeforeCompile = (shader) =>
    patchShader(
      shader,
      {},
      { head: "varying vec3 vWp;", body: "vWp = (modelMatrix * vec4(transformed, 1.0)).xyz;" },
      {
        head: "varying vec3 vWp;",
        chunks: {
          color_fragment: `diffuseColor.rgb = vec3(0.74, 0.73, 0.70);
diffuseColor.a = (0.6 + 0.4 * smoothstep(0.25, 0.6, fbm(vWp.xz * 1.7))) * (1.0 - 0.75 * uFar);`,
        },
      },
    );
  mat.customProgramCacheKey = () => "road-paint";
  return mat;
}
