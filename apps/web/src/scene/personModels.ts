/**
 * People on foot, built in code. Axes: +X forward, +Y up from the pavement, +Z to their right.
 *
 * One model carries every pose: the material swings legs and arms, and hides the umbrella unless
 * the person has one. Standing height is 1.62 m before the per-person scale.
 */

import * as THREE from "three";

import { SCENE_UNIFORMS } from "@/scene/sceneUniforms";

export const PERSON_PART = {
  shirt: 0,
  pants: 1,
  skin: 2,
  hair: 3,
  shoe: 4,
  umbrella: 5,
  bag: 6,
} as const;

/** 0 = close-up, 1 = street, 2 = far. */
export type PersonDetail = 0 | 1 | 2;

/** Which limb a vertex belongs to: 0 none, 1/2 left/right leg, 3/4 left/right arm. */
type Limb = 0 | 1 | 2 | 3 | 4;

const HIP_Y = 0.82;
const SHOULDER_Y = 1.34;

export function buildPersonGeometry(detail: PersonDetail): THREE.BufferGeometry {
  const pos: number[] = [];
  const nor: number[] = [];
  const info: number[] = [];
  const add = (geo: THREE.BufferGeometry, part: number, limb: Limb = 0): void => {
    const flat = geo.index ? geo.toNonIndexed() : geo;
    const p = flat.getAttribute("position");
    const n = flat.getAttribute("normal");
    const pivot = limb === 0 ? 0 : limb < 3 ? HIP_Y : SHOULDER_Y;
    for (let i = 0; i < p.count; i++) {
      pos.push(p.getX(i), p.getY(i), p.getZ(i));
      nor.push(n.getX(i), n.getY(i), n.getZ(i));
      info.push(part, limb, pivot);
    }
    flat.dispose();
    geo.dispose();
  };
  /** Tapered, optionally flattened tube from `y0` up to `y1`. */
  const tube = (
    r0: number,
    r1: number,
    y0: number,
    y1: number,
    z: number,
    sides: number,
    flat = 1,
  ) => {
    const g = new THREE.CylinderGeometry(r1, r0, y1 - y0, sides, 1, false);
    g.scale(flat, 1, 1);
    g.translate(0, (y0 + y1) / 2, z);
    return g;
  };
  const box = (sx: number, sy: number, sz: number, x: number, y: number, z: number) => {
    const g = new THREE.BoxGeometry(sx, sy, sz);
    g.translate(x, y, z);
    return g;
  };

  if (detail === 2) {
    add(box(0.17, 0.82, 0.26, 0, 0.41, 0), PERSON_PART.pants);
    add(box(0.21, 0.58, 0.4, 0, 1.09, 0), PERSON_PART.shirt);
    add(box(0.19, 0.24, 0.17, 0, 1.5, 0), PERSON_PART.hair);
  } else {
    const near = detail === 0;
    const sides = near ? 9 : 5;
    for (const side of [-1, 1] as const) {
      const leg: Limb = side < 0 ? 1 : 2;
      const arm: Limb = side < 0 ? 3 : 4;
      add(tube(0.055, 0.085, 0.06, HIP_Y + 0.04, side * 0.085, sides), PERSON_PART.pants, leg);
      add(box(0.24, 0.07, 0.09, 0.04, 0.035, side * 0.085), PERSON_PART.shoe, leg);
      add(tube(0.048, 0.056, 1.06, SHOULDER_Y + 0.03, side * 0.205, sides), PERSON_PART.shirt, arm);
      add(tube(0.032, 0.04, 0.78, 1.07, side * 0.205, sides), PERSON_PART.skin, arm);
      if (near) {
        const hand = new THREE.SphereGeometry(0.042, 6, 5);
        hand.translate(0.01, 0.75, side * 0.205);
        add(hand, PERSON_PART.skin, arm);
      }
    }
    add(tube(0.15, 0.17, 0.78, 0.95, 0, sides, 0.68), PERSON_PART.pants);
    add(tube(0.155, 0.2, 0.92, 1.3, 0, sides, 0.6), PERSON_PART.shirt);
    add(tube(0.2, 0.09, 1.3, 1.4, 0, sides, 0.6), PERSON_PART.shirt);
    add(tube(0.05, 0.05, 1.36, 1.46, 0, near ? 7 : 4), PERSON_PART.skin);
    const head = new THREE.SphereGeometry(0.1, near ? 12 : 6, near ? 9 : 5);
    head.scale(0.95, 1.18, 0.85);
    head.translate(0.01, 1.51, 0);
    add(head, PERSON_PART.skin);
    const hair = new THREE.SphereGeometry(
      0.112,
      near ? 12 : 6,
      near ? 7 : 4,
      0,
      Math.PI * 2,
      0,
      Math.PI * 0.52,
    );
    hair.scale(1, 1.12, 0.92);
    hair.rotateZ(0.42);
    hair.translate(-0.012, 1.52, 0);
    add(hair, PERSON_PART.hair);
    add(box(0.12, 0.34, 0.25, -0.17, 1.12, 0), PERSON_PART.bag);
  }

  const canopy = new THREE.ConeGeometry(0.52, 0.2, detail === 0 ? 10 : 7, 1, true);
  canopy.translate(0.05, 1.88, 0);
  add(canopy, PERSON_PART.umbrella);
  if (detail === 0) {
    const stick = new THREE.CylinderGeometry(0.01, 0.01, 0.95, 4);
    stick.translate(0.05, 1.45, 0.2);
    add(stick, PERSON_PART.umbrella);
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  out.setAttribute("aInfo", new THREE.Float32BufferAttribute(info, 3));
  return out;
}

export interface PersonLook {
  readonly shirt: THREE.Color;
  readonly pants: THREE.Color;
  /** 0..1 from light to dark brown. */
  readonly skin: number;
  /** Carries: 0 nothing, 1 bag, 2 umbrella, 3 both. */
  readonly carries: number;
  readonly height: number;
}

const color = (hex: string) => new THREE.Color(hex);
const SHIRTS = [
  "#d8d6cf",
  "#b9423a",
  "#2f5d8c",
  "#33373c",
  "#d7a13b",
  "#4b7a52",
  "#8d5a7c",
  "#7fa3b8",
  "#c9774f",
  "#e4e2dc",
].map(color);
const PANTS = ["#2b3442", "#3d4a63", "#4d463d", "#23262b", "#7a7263", "#58616c"].map(color);
/** School uniform: white top with a navy or dark red bottom. */
const UNIFORM_SHIRT = color("#ecebe6");
const UNIFORM_PANTS = ["#1e2b4a", "#5c1f2a"].map(color);

/** The same person always looks the same. */
export function personLook(id: number): PersonLook {
  const roll = (salt: number): number =>
    ((Math.imul(id + salt * 977, 2654435761) >>> 9) % 1000) / 1000;
  const student = roll(1) < 0.2;
  const pick = (list: readonly THREE.Color[], r: number): THREE.Color =>
    list[Math.floor(r * list.length)] ?? UNIFORM_SHIRT;
  return {
    shirt: student ? UNIFORM_SHIRT : pick(SHIRTS, roll(2)),
    pants: student ? pick(UNIFORM_PANTS, roll(3)) : pick(PANTS, roll(3)),
    skin: 0.2 + roll(4) * 0.7,
    carries: (student || roll(5) < 0.25 ? 1 : 0) + (roll(6) < 0.13 ? 2 : 0),
    height: student ? 0.86 + roll(7) * 0.12 : 0.94 + roll(7) * 0.12,
  };
}

const VERTEX_HEAD = /* glsl */ `
attribute vec3 aInfo; attribute vec3 aShirt; attribute vec3 aPants; attribute vec4 aPose; attribute vec2 aLook;
varying vec3 vTone; varying float vShown; varying float vFade;
vec2 swing(vec2 p, float pivot, float angle) {
  float c = cos(angle), s = sin(angle);
  vec2 r = p - vec2(0.0, pivot);
  return vec2(r.x * c - r.y * s, r.x * s + r.y * c) + vec2(0.0, pivot);
}
float limbAngle() {
  int limb = int(aInfo.y + 0.5);
  float stride = sin(aPose.x) * aPose.y;
  if (limb == 1) return stride * 0.52;
  if (limb == 2) return -stride * 0.52;
  if (limb == 3) return -stride * 0.42;
  if (limb == 4) return mix(stride * 0.42, 2.1, aPose.z);
  return 0.0;
}`;

const VERTEX_BODY = /* glsl */ `
{
  int part = int(aInfo.x + 0.5);
  bool umbrella = aLook.y > 1.5;
  bool bag = mod(aLook.y, 2.0) > 0.5;
  vShown = (part == 5 && !umbrella) || (part == 6 && !bag) ? 0.0 : 1.0;
  if (vShown < 0.5) transformed = vec3(0.0);
  transformed.xy = swing(transformed.xy, aInfo.z, limbAngle());
  transformed.y += abs(cos(aPose.x)) * aPose.y * 0.025;
  vec3 skin = mix(vec3(0.66, 0.42, 0.28), vec3(0.27, 0.14, 0.08), aLook.x);
  vTone = part == 0 ? aShirt : part == 1 ? aPants : part == 2 ? skin
    : part == 3 ? vec3(0.018, 0.014, 0.012) : part == 4 ? vec3(0.05, 0.045, 0.04)
    : part == 5 ? mix(aPants.bgr, aShirt, 0.5) : aPants * 0.8;
  vFade = aPose.w;
}`;

/**
 * Per-instance data: `aPose` = stride phase, stride size 0..1, raised arm 0..1, cross-fade (as in the
 * vehicle material); `aLook` = skin tone, carried things.
 */
export function createPersonMaterial(): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.85, side: THREE.DoubleSide });
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, SCENE_UNIFORMS);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\n${VERTEX_HEAD}`)
      .replace(
        "#include <beginnormal_vertex>",
        `#include <beginnormal_vertex>\nobjectNormal.xy = swing(objectNormal.xy, 0.0, limbAngle());`,
      )
      .replace("#include <begin_vertex>", `#include <begin_vertex>\n${VERTEX_BODY}`);
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
varying vec3 vTone; varying float vShown; varying float vFade;
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }`,
      )
      .replace(
        "#include <clipping_planes_fragment>",
        `#include <clipping_planes_fragment>
{ float n = ign(gl_FragCoord.xy); if (vFade >= 0.0 ? n >= vFade : n < 1.0 + vFade) discard; }`,
      )
      .replace("#include <color_fragment>", `#include <color_fragment>\ndiffuseColor.rgb = vTone;`);
  };
  mat.customProgramCacheKey = () => "person";
  return mat;
}
