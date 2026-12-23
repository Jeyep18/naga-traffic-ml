import * as THREE from "three";

/** Uniforms shared by every custom material, so one write per frame updates the whole scene. */
export const SCENE_UNIFORMS = {
  /** 0 = day, 1 = night. */
  uNight: { value: 0 },
  /** 0 = camera at street level, 1 = camera high above the city. */
  uFar: { value: 0 },
  /** Visibility of live traffic colors, 0..1. */
  uOverlay: { value: 1 },
  uTime: { value: 0 },
};

/** Value noise plus anti-aliased shape helpers. Shapes fade to their average instead of shimmering. */
export const GLSL_HELPERS = /* glsl */ `
float hash11(float p) { p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }
float hash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x), f.y);
}
float fbm(vec2 p) { return vnoise(p) * 0.55 + vnoise(p * 2.13 + 7.1) * 0.3 + vnoise(p * 4.7 + 3.3) * 0.15; }
float stripe(float d, float halfWidth) {
  float w = max(fwidth(d), 1e-4);
  return clamp((halfWidth - abs(d)) / w + 0.5, 0.0, 1.0) * min(1.0, 2.0 * halfWidth / w);
}
float span(float x, float a, float b) {
  float w = max(fwidth(x), 1e-4);
  return clamp((x - a) / w + 0.5, 0.0, 1.0) * clamp((b - x) / w + 0.5, 0.0, 1.0);
}
`;

type Shader = Parameters<THREE.Material["onBeforeCompile"]>[0];

/** Attach the shared uniforms and add code at named three.js shader chunks. */
export function patchShader(
  shader: Shader,
  uniforms: Record<string, THREE.IUniform>,
  vertex: { head: string; body: string },
  fragment: { head: string; chunks: Record<string, string> },
): void {
  Object.assign(shader.uniforms, SCENE_UNIFORMS, uniforms);
  shader.vertexShader = shader.vertexShader
    .replace("#include <common>", `#include <common>\n${vertex.head}`)
    .replace("#include <begin_vertex>", `#include <begin_vertex>\n${vertex.body}`);
  let frag = shader.fragmentShader.replace(
    "#include <common>",
    `#include <common>
uniform float uNight; uniform float uFar; uniform float uOverlay; uniform float uTime;
${GLSL_HELPERS}
${fragment.head}`,
  );
  for (const [chunk, code] of Object.entries(fragment.chunks)) {
    frag = frag.replace(`#include <${chunk}>`, `#include <${chunk}>\n${code}`);
  }
  shader.fragmentShader = frag;
}

const textureLoader = new THREE.TextureLoader();

/** Load a tiling surface texture. */
export function loadTiled(url: string, isColor: boolean): THREE.Texture {
  const t = textureLoader.load(url);
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  if (isColor) t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
