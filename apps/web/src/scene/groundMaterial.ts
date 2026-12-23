import * as THREE from "three";

import grassUrl from "@/assets/textures/grass.webp";
import groundUrl from "@/assets/textures/ground.webp";
import { loadTiled, patchShader } from "@/scene/sceneUniforms";

/** Grass worn down to bare soil in large, irregular patches. */
export function createGroundMaterial(): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ roughness: 1 });
  const grass = loadTiled(grassUrl, true);
  const soil = loadTiled(groundUrl, true);
  mat.onBeforeCompile = (shader) =>
    patchShader(
      shader,
      { uGrass: { value: grass }, uSoil: { value: soil } },
      { head: "varying vec3 vWp;", body: "vWp = (modelMatrix * vec4(transformed, 1.0)).xyz;" },
      {
        head: "uniform sampler2D uGrass; uniform sampler2D uSoil; varying vec3 vWp;",
        chunks: {
          color_fragment: `{
  vec2 p = vWp.xz;
  vec3 g = mix(texture2D(uGrass, p * 0.19).rgb, texture2D(uGrass, p.yx * 0.043).rgb, 0.4);
  vec3 s = mix(texture2D(uSoil, p * 0.12).rgb, texture2D(uSoil, p.yx * 0.031).rgb, 0.4);
  float grey = dot(s, vec3(0.33));
  s = mix(vec3(grey), s, 0.45) * vec3(1.25, 1.08, 0.88);
  float worn = smoothstep(0.36, 0.66, fbm(p * 0.021) * 0.7 + fbm(p * 0.13) * 0.3);
  vec3 c = mix(g * vec3(0.95, 0.92, 0.85), s, worn);
  diffuseColor.rgb = c * (0.78 + 0.4 * fbm(p * 0.006 + 4.0));
}`,
        },
      },
    );
  mat.customProgramCacheKey = () => "ground";
  mat.addEventListener("dispose", () => {
    grass.dispose();
    soil.dispose();
  });
  return mat;
}
