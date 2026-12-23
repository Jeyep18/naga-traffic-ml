import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";

import type { BuildingData, Point2D, PolygonShape, SceneryFile } from "@/data/schemas";
import {
  buildDetailedBuildings,
  concreteTexture,
  createFacadeMaterial,
} from "@/scene/buildingModels";
import { MeshBuilder, rgb, seedFrom, type Vec3 } from "@/scene/meshBuilder";
import { createPlainAsphaltMaterial } from "@/scene/roadSurface";
import { patchShader, SCENE_UNIFORMS } from "@/scene/sceneUniforms";
import type { QualityMode, ThemeMode } from "@/store/useAppStore";

const NO_RAYCAST = () => null;
const CURB_TOP = 0.28;

/** Flat polygons with holes at height `y`; `skirt` adds curb faces down to the ground. */
export function buildPolygonGeometry(
  shapes: readonly PolygonShape[],
  y: number,
  skirt = false,
): THREE.BufferGeometry {
  const pos: number[] = [];
  const nor: number[] = [];
  const v2 = (r: readonly Point2D[]) => r.map(([x, z]) => new THREE.Vector2(x, z));
  for (const s of shapes) {
    const outer = v2(s.outer);
    if (THREE.ShapeUtils.isClockWise(outer)) outer.reverse();
    const holes = s.holes.map((h) => {
      const ring = v2(h);
      if (!THREE.ShapeUtils.isClockWise(ring)) ring.reverse();
      return ring;
    });
    const all = [outer, ...holes].flat();
    for (const tri of THREE.ShapeUtils.triangulateShape(outer, holes)) {
      for (const i of tri) {
        const p = all[i];
        if (!p) continue;
        pos.push(p.x, y, -p.y);
        nor.push(0, 1, 0);
      }
    }
    if (!skirt) continue;
    for (const ring of [outer, ...holes]) {
      ring.forEach((a, i) => {
        const b = ring[(i + 1) % ring.length];
        if (!b) return;
        const len = a.distanceTo(b);
        if (len < 1e-3) return;
        const n = [(b.y - a.y) / len, 0, (b.x - a.x) / len] as const;
        pos.push(
          a.x,
          0,
          -a.y,
          b.x,
          0,
          -b.y,
          b.x,
          y,
          -b.y,
          a.x,
          0,
          -a.y,
          b.x,
          y,
          -b.y,
          a.x,
          y,
          -a.y,
        );
        for (let k = 0; k < 6; k++) nor.push(...n);
      });
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  g.computeBoundingSphere();
  return g;
}

/** Concrete slabs with joints and stains. */
function createConcreteMaterial(tint: string, joint: number): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ color: tint, roughness: 0.93 });
  mat.onBeforeCompile = (shader) =>
    patchShader(
      shader,
      { uConcrete: { value: concreteTexture() } },
      { head: "varying vec3 vWp;", body: "vWp = (modelMatrix * vec4(transformed, 1.0)).xyz;" },
      {
        head: "uniform sampler2D uConcrete; varying vec3 vWp;",
        chunks: {
          color_fragment: `{
  vec2 p = vWp.xz;
  diffuseColor.rgb *= 0.55 + 0.7 * texture2D(uConcrete, p * 0.13).g;
  vec2 cell = abs(mod(p, ${joint.toFixed(1)}) - ${(joint / 2).toFixed(2)});
  diffuseColor.rgb *= 1.0 - 0.28 * max(stripe(cell.x, 0.018), stripe(cell.y, 0.018));
  diffuseColor.rgb *= 1.0 - 0.32 * smoothstep(0.48, 0.8, fbm(p * 0.17));
  diffuseColor.rgb *= 0.88 + 0.2 * hash21(floor((p + ${(joint / 2).toFixed(2)}) / ${joint.toFixed(1)}));
}`,
        },
      },
    );
  mat.customProgramCacheKey = () => `concrete-${joint}`;
  return mat;
}

function icoClump(mb: MeshBuilder, c: Vec3, r: number, seed: number, dark: string, light: string) {
  const g = new THREE.IcosahedronGeometry(1, 1);
  const p = g.getAttribute("position");
  const [d, l] = [rgb(dark), rgb(light)];
  const vert = (i: number): Vec3 => {
    const [x, y, z] = [p.getX(i), p.getY(i), p.getZ(i)];
    const wob = 0.78 + 0.4 * seedFrom(`${x.toFixed(2)},${y.toFixed(2)},${z.toFixed(2)}`, seed);
    return [c[0] + x * r * wob, c[1] + y * r * 0.82 * wob, c[2] + z * r * wob];
  };
  mb.tag = [1, 0, 0, 0];
  mb.roundFrom = c;
  for (let i = 0; i < p.count; i += 3) {
    const [a, b, e] = [vert(i), vert(i + 1), vert(i + 2)];
    const t = Math.min(1, Math.max(0, ((a[1] + b[1] + e[1]) / 3 - c[1]) / (r * 1.5) + 0.45));
    mb.color = [d[0] + (l[0] - d[0]) * t, d[1] + (l[1] - d[1]) * t, d[2] + (l[2] - d[2]) * t];
    mb.tri(a, b, e);
  }
  mb.roundFrom = null;
  g.dispose();
}

function buildTree(kind: "broad" | "round" | "palm"): THREE.BufferGeometry {
  const mb = new MeshBuilder();
  if (kind === "palm") {
    mb.color = rgb("#7a6a55");
    for (let i = 0; i < 6; i++) mb.cylinder(0.035 * i * i, i * 1.15, 0, 0.17 - i * 0.012, 1.2, 6);
    const top: Vec3 = [1.05, 6.9, 0];
    for (let i = 0; i < 13; i++) {
      const a = (i / 13) * Math.PI * 2 + (i % 2) * 0.2;
      const lift = i % 2 === 0 ? 0.75 : 0.15;
      const [cx, cz] = [Math.cos(a), Math.sin(a)];
      const at = (s: number, w: number): Vec3 => [
        top[0] + cx * s * 2.7 - cz * w,
        top[1] + lift * Math.sin(s * 2.2) - s * s * 1.5 - Math.abs(w) * 0.35,
        top[2] + cz * s * 2.7 + cx * w,
      ];
      for (let k = 0; k < 4; k++) {
        const [s0, s1] = [k / 4, (k + 1) / 4];
        const [w0, w1] = [0.42 * Math.sin(0.35 + s0 * 2.6), 0.42 * Math.sin(0.35 + s1 * 2.6)];
        mb.color = rgb(i % 3 === 0 ? "#5f6d3c" : "#4b5f37", 0.9 + k * 0.12);
        for (const side of [1, -1]) {
          mb.quad(at(s0, 0), at(s0, w0 * side), at(s1, w1 * side), at(s1, 0));
          mb.quad(at(s1, 0), at(s1, w1 * side), at(s0, w0 * side), at(s0, 0));
        }
      }
    }
  } else {
    mb.color = rgb("#5a4a3a");
    mb.cylinder(0, 0, 0, 0.19, 2.6, 7);
    const [dark, light] = kind === "broad" ? ["#2b3823", "#76834f"] : ["#253324", "#5d7047"];
    const clumps: readonly (readonly [number, number, number, number])[] =
      kind === "broad"
        ? [
            [0, 4.4, 0, 1.7],
            [1.4, 3.9, 0.5, 1.25],
            [-1.2, 3.8, 0.8, 1.3],
            [0.2, 3.9, -1.4, 1.3],
            [0.5, 5.5, 0.3, 1.1],
          ]
        : [
            [0, 3.7, 0, 1.75],
            [0.7, 4.5, 0.4, 1.2],
            [-0.7, 4.3, -0.4, 1.25],
          ];
    clumps.forEach(([x, y, z, r], i) => icoClump(mb, [x, y, z], r, i, dark, light));
  }
  return mb.build("aUnusedA", "aLeaf");
}

/** Leaves: noise breaks up the outline and shades small clusters, so crowns stay cheap. */
function createFoliageMaterial(): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 });
  mat.onBeforeCompile = (shader) =>
    patchShader(
      shader,
      {},
      {
        head: "attribute vec4 aLeaf; varying float vLeaf; varying vec3 vObj;",
        body: "vLeaf = aLeaf.x; vObj = position;",
      },
      {
        head: `varying float vLeaf; varying vec3 vObj;
float leafNoise(float s) {
  // Turned off-axis so the noise grid never lines up with the crown.
  vec3 q = mat3(0.36, 0.48, -0.8, -0.8, 0.6, 0.0, 0.48, 0.64, 0.6) * vObj * s;
  return (vnoise(q.xy + q.z * 0.31) + vnoise(q.zy + q.x * 0.27 + 9.0) + vnoise(q.xz + q.y * 0.29 + 4.0)) / 3.0;
}`,
        chunks: {
          color_fragment: `if (vLeaf > 0.5) {
  float px = max(fwidth(vObj.x), max(fwidth(vObj.y), fwidth(vObj.z)));
  float near = 1.0 - smoothstep(0.03, 0.12, px);
  float n = mix(0.5, smoothstep(0.32, 0.68, leafNoise(13.0)), near);
  float rim = abs(dot(normalize(vNormal), normalize(vViewPosition)));
  if (n < mix(0.0, 0.75, near) * (1.0 - smoothstep(0.1, 0.8, rim))) discard;
  float clump = smoothstep(0.3, 0.7, leafNoise(2.1));
  diffuseColor.rgb *= 0.35 + 0.4 * clump + 0.75 * n;
  diffuseColor.rgb *= mix(vec3(0.9, 1.0, 0.85), vec3(1.15, 1.05, 0.8), clump);
}`,
        },
      },
    );
  mat.customProgramCacheKey = () => "foliage";
  return mat;
}

function buildPole(lamp: boolean): THREE.BufferGeometry {
  // Local +X points at the road.
  const mb = new MeshBuilder();
  mb.color = rgb("#9a958b");
  mb.cylinder(0, 0, 0, 0.15, 9.2, 8);
  mb.color = rgb("#5b5349");
  mb.box(0, 8.5, 0, 0.1, 0.12, 1.9);
  mb.box(0, 7.7, 0, 0.1, 0.1, 1.2);
  mb.color = rgb("#3b3f42");
  for (const z of [-0.8, 0, 0.8]) mb.cylinder(0, 8.56, z, 0.05, 0.2, 6);
  if (lamp) {
    mb.color = rgb("#83898c");
    mb.box(0.95, 7.2, 0, 1.8, 0.07, 0.07);
    mb.box(1.95, 7.18, 0, 0.62, 0.12, 0.24);
    mb.color = rgb("#ffffff");
    mb.tag = [1, 0, 0, 0];
    mb.box(1.95, 7.1, 0, 0.5, 0.05, 0.18);
  } else {
    // Distribution transformer.
    mb.color = rgb("#8b9190");
    mb.cylinder(0.34, 6.5, 0, 0.26, 0.85, 10);
  }
  return mb.build("aUnusedA", "aGlow");
}

function createPropMaterial(): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9 });
  mat.onBeforeCompile = (shader) =>
    patchShader(
      shader,
      {},
      { head: "attribute vec4 aGlow; varying float vGlow;", body: "vGlow = aGlow.x;" },
      {
        head: "varying float vGlow;",
        chunks: {
          emissivemap_fragment:
            "totalEmissiveRadiance += vec3(1.0, 0.76, 0.42) * vGlow * uNight * 5.0;",
        },
      },
    );
  mat.customProgramCacheKey = () => "street-prop";
  return mat;
}

/** Additive pools of light under street lamps, visible only at night. */
function createLampGlowMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
    vertexShader: `varying vec2 vP; void main() {
  vP = uv * 2.0 - 1.0;
  gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
}`,
    fragmentShader: `varying vec2 vP; void main() {
  float f = max(0.0, 1.0 - length(vP));
  gl_FragColor = vec4(vec3(1.0, 0.68, 0.34) * f * f * 0.34, 1.0);
}`,
  });
}

function instanced(
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  items: readonly {
    x: number;
    y: number;
    h?: number;
    ux?: number;
    uy?: number;
    scale?: number;
    sy?: number;
  }[],
): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(geo, mat, Math.max(1, items.length));
  const m = new THREE.Matrix4();
  const [f, up, r] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  items.forEach(({ x, y, h = 0, ux = 1, uy = 0, scale = 1, sy = scale }, i) => {
    m.makeBasis(
      f.set(ux * scale, 0, -uy * scale),
      up.set(0, sy, 0),
      r.set(uy * scale, 0, ux * scale),
    );
    m.setPosition(x, h, -y);
    mesh.setMatrixAt(i, m);
  });
  mesh.count = items.length;
  mesh.raycast = () => {};
  mesh.computeBoundingSphere();
  return mesh;
}

function buildWires(scenery: SceneryFile): THREE.BufferGeometry {
  const pos: number[] = [];
  for (const [i, j] of scenery.wires) {
    const a = scenery.poles[i];
    const b = scenery.poles[j];
    if (!a || !b) continue;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    for (const [side, h] of [
      [-0.8, 8.75],
      [0, 8.75],
      [0.8, 8.75],
      [0.4, 7.75],
      [-0.4, 7.6],
    ] as const) {
      const at = (t: number): Vec3 => {
        const ox = (-a.uy * (1 - t) - b.uy * t) * side;
        const oy = (a.ux * (1 - t) + b.ux * t) * side;
        const sag = 4 * t * (1 - t) * len * 0.018;
        return [a.x + (b.x - a.x) * t + ox, h - sag, -(a.y + (b.y - a.y) * t + oy)];
      };
      for (let k = 0; k < 6; k++) pos.push(...at(k / 6), ...at((k + 1) / 6));
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  return g;
}

/** Thin paint would only shimmer from high up. */
function hideWhenFar(mesh: THREE.Object3D) {
  mesh.visible = SCENE_UNIFORMS.uFar.value < 0.45;
}

function setVisible(object: THREE.Object3D, visible: boolean) {
  object.visible = visible;
}

interface StreetSceneryProps {
  scenery: SceneryFile;
  buildings: readonly BuildingData[];
  theme: ThemeMode;
  quality: QualityMode;
}

/** Detailed buildings, sidewalks, trees, poles and lamps for the area covered by scenery.json. */
export function StreetScenery({ scenery, buildings, theme, quality }: StreetSceneryProps) {
  const wiresRef = useRef<THREE.LineSegments>(null);

  const built = useMemo(() => {
    const facade = createFacadeMaterial();
    const asphalt = createPlainAsphaltMaterial(0.98);
    const sidewalk = createConcreteMaterial("#b5b0a6", 1.5);
    const paved = createConcreteMaterial("#a39d91", 4.0);
    const prop = createPropMaterial();
    const foliage = createFoliageMaterial();
    const bayPaint = new THREE.MeshStandardMaterial({ color: "#c9c7bf", roughness: 0.9 });
    const glow = createLampGlowMaterial();

    const kinds = ["broad", "round", "palm"] as const;
    const trees = kinds.map((kind, k) =>
      instanced(
        buildTree(kind),
        foliage,
        scenery.trees
          .filter((_, i) => {
            const t = seedFrom(String(i));
            return (t < 0.42 ? 0 : t < 0.76 ? 1 : 2) === k;
          })
          .map((t, i) => {
            const a = seedFrom(String(i), 9) * Math.PI * 2;
            return { x: t.x, y: t.y, ux: Math.cos(a), uy: Math.sin(a), scale: t.size };
          }),
      ),
    );
    const lamps = scenery.poles.filter((p) => p.lamp);
    const poles = [true, false].map((lamp) =>
      instanced(
        buildPole(lamp),
        prop,
        scenery.poles.filter((p) => p.lamp === lamp),
      ),
    );
    const pool = new THREE.PlaneGeometry(1, 1);
    pool.rotateX(-Math.PI / 2);
    const pools = instanced(
      pool,
      glow,
      lamps.map((p) => ({ x: p.x + p.ux * 2.6, y: p.y + p.uy * 2.6, h: 0.31, scale: 24, sy: 1 })),
    );
    pools.renderOrder = 2;

    // One painted line per bay; the next bay's line closes it.
    const line = new THREE.PlaneGeometry(5, 0.1);
    line.rotateX(-Math.PI / 2);
    line.translate(2.5, 0, 0);
    const bays = instanced(
      line,
      bayPaint,
      scenery.bays.map(([x, y, ux, uy]) => ({ x, y, ux, uy, h: 0.1 })),
    );

    return {
      facade,
      asphalt,
      sidewalk,
      paved,
      trees,
      poles,
      pools,
      bays,
      disposables: [facade, asphalt, sidewalk, paved, prop, foliage, glow, bayPaint],
      buildingGeo: buildDetailedBuildings(buildings, scenery.buildings),
      asphaltGeo: buildPolygonGeometry(scenery.asphalt, 0.1),
      sidewalkGeo: buildPolygonGeometry(scenery.sidewalks, CURB_TOP, true),
      pavedGeo: buildPolygonGeometry(scenery.paved, 0.05),
      parkingGeo: buildPolygonGeometry(scenery.parking, 0.08),
      wireGeo: buildWires(scenery),
    };
  }, [scenery, buildings]);

  useEffect(
    () => () => {
      for (const m of [...built.trees, ...built.poles, built.pools, built.bays]) {
        m.geometry.dispose();
        m.dispose();
      }
      for (const m of built.disposables) m.dispose();
      for (const g of [
        built.buildingGeo,
        built.asphaltGeo,
        built.sidewalkGeo,
        built.pavedGeo,
        built.parkingGeo,
        built.wireGeo,
      ]) {
        g.dispose();
      }
    },
    [built],
  );

  const shadows = quality === "normal";
  useEffect(() => {
    for (const m of [...built.trees, ...built.poles]) {
      m.castShadow = shadows;
      m.receiveShadow = shadows;
    }
    setVisible(built.pools, theme === "dark");
  }, [built, shadows, theme]);

  useFrame(() => {
    // Wires are one pixel wide, so they would turn into a dark mesh from high up.
    const wires = wiresRef.current;
    if (!wires) return;
    hideWhenFar(built.bays);
    const opacity = Math.max(0, 0.75 - SCENE_UNIFORMS.uFar.value * 1.6);
    wires.visible = opacity > 0.02;
    (wires.material as THREE.LineBasicMaterial).opacity = opacity;
  });

  return (
    <>
      <mesh
        geometry={built.pavedGeo}
        material={built.paved}
        receiveShadow={shadows}
        raycast={NO_RAYCAST}
      />
      <mesh
        geometry={built.parkingGeo}
        material={built.asphalt}
        receiveShadow={shadows}
        raycast={NO_RAYCAST}
      />
      <primitive object={built.bays} />
      <mesh
        geometry={built.asphaltGeo}
        material={built.asphalt}
        receiveShadow={shadows}
        raycast={NO_RAYCAST}
      />
      <mesh
        geometry={built.sidewalkGeo}
        material={built.sidewalk}
        receiveShadow={shadows}
        raycast={NO_RAYCAST}
      />
      <mesh
        geometry={built.buildingGeo}
        material={built.facade}
        castShadow={shadows}
        receiveShadow={shadows}
      />
      {built.trees.map((m, i) => (
        <primitive key={`tree-${i}`} object={m} />
      ))}
      {built.poles.map((m, i) => (
        <primitive key={`pole-${i}`} object={m} />
      ))}
      <primitive object={built.pools} />
      <lineSegments ref={wiresRef} geometry={built.wireGeo} raycast={NO_RAYCAST}>
        <lineBasicMaterial color="#1c1e20" transparent opacity={0.7} />
      </lineSegments>
    </>
  );
}
