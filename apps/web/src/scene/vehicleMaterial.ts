import * as THREE from "three";

import { patchShader } from "@/scene/sceneUniforms";

/**
 * One material for every vehicle part. Per-instance data:
 * - `aPaint`: body color
 * - `aState`: wheel roll (m), braking 0/1, hazard lights 0/1, cross-fade
 *
 * Cross-fade: a detail level covers `fade` of the pixels when positive, and the pixels the other
 * level leaves out when negative, so two levels blend without transparency sorting.
 */
export function createVehicleMaterial(): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.4, metalness: 0 });
  mat.onBeforeCompile = (shader) =>
    patchShader(
      shader,
      {},
      {
        head: `attribute float aPart; attribute vec2 aHub; attribute vec3 aPaint; attribute vec4 aState;
flat varying int vPart; varying vec3 vPaint; flat varying vec3 vLights;`,
        body: /* glsl */ `
vPart = int(aPart + 0.5); vPaint = aPaint; vLights = aState.yzw;
if (vPart == 6) {
  float turn = -aState.x / max(aHub.y, 0.1);
  float cs = cos(turn), sn = sin(turn);
  vec2 r = transformed.xy - aHub;
  transformed.xy = aHub + vec2(r.x * cs - r.y * sn, r.x * sn + r.y * cs);
}`,
      },
      {
        head: `flat varying int vPart; varying vec3 vPaint; flat varying vec3 vLights;
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }`,
        chunks: {
          clipping_planes_fragment: `{
  float n = ign(gl_FragCoord.xy);
  if (vLights.z >= 0.0 ? n >= vLights.z : n < 1.0 + vLights.z) discard;
}`,
          color_fragment: `if (vPart == 1) diffuseColor.rgb *= vPaint;`,
          roughnessmap_fragment: `roughnessFactor = vPart == 2 ? 0.06 : vPart == 3 ? 0.22 : vPart == 1 ? 0.32 : vPart == 6 ? 0.8 : vPart == 4 ? 0.15 : 0.7;`,
          metalnessmap_fragment: `metalnessFactor = vPart == 3 ? 0.9 : 0.0;`,
          emissivemap_fragment: `
if (vPart == 4) totalEmissiveRadiance += vec3(1.0, 0.93, 0.78) * (0.12 + 3.0 * uNight);
if (vPart == 5) totalEmissiveRadiance += vec3(1.0, 0.03, 0.02) * (vLights.x * 1.8 + 0.45 * uNight);
if (vPart == 7) totalEmissiveRadiance += vec3(1.0, 0.36, 0.02) * vLights.y * 2.2 * step(0.5, fract(uTime * 1.4));`,
        },
      },
    );
  mat.customProgramCacheKey = () => "vehicle";
  return mat;
}
