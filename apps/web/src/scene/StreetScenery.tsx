import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";

import type { BuildingData, Point2D, PolygonShape, SceneryFile } from "@/data/schemas";
import { concreteTexture, createFacadeMaterial } from "@/scene/buildingModels";
import { CityTiles } from "@/scene/cityTiles";
import type { Vec3 } from "@/scene/meshBuilder";
import {
  buildBankGeometry,
  buildBridgeGeometry,
  buildWaterGeometry,
  createWaterMaterial,
} from "@/scene/river";
import { createPlainAsphaltMaterial } from "@/scene/roadSurface";
import { patchShader, SCENE_UNIFORMS } from "@/scene/sceneUniforms";
import {
  buildPole,
  createFoliageMaterial,
  createLampGlowMaterial,
  createPropMaterial,
  instanced,
} from "@/scene/streetProps";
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

/** One-pixel wires fade out with distance, where they would bunch into dark streaks. */
function createWireMaterial(): THREE.LineBasicMaterial {
  const mat = new THREE.LineBasicMaterial({ color: "#1c1e20", transparent: true });
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying float vDepth;")
      .replace("#include <project_vertex>", "#include <project_vertex>\nvDepth = -mvPosition.z;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying float vDepth;")
      .replace(
        "#include <color_fragment>",
        "diffuseColor.a *= 0.75 * (1.0 - smoothstep(60.0, 260.0, vDepth));",
      );
  };
  mat.customProgramCacheKey = () => "wire";
  return mat;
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

function setShadows(city: CityTiles, poles: readonly THREE.Object3D[], on: boolean) {
  city.setShadows(on);
  for (const m of poles) {
    m.castShadow = on;
    m.receiveShadow = on;
  }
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

/** Buildings, river, bridges, sidewalks, trees, poles and lamps from scenery.json. */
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
      city: new CityTiles(scenery, buildings, facade, foliage),
      facade,
      wire: createWireMaterial(),
      water: createWaterMaterial(),
      bank: createConcreteMaterial("#8d8a78", 3.0),
      asphalt,
      sidewalk,
      paved,
      poles,
      pools,
      bays,
      disposables: [facade, asphalt, sidewalk, paved, prop, foliage, glow, bayPaint],
      bankGeo: buildBankGeometry(scenery),
      waterGeo: buildWaterGeometry(scenery),
      bridgeGeo: buildBridgeGeometry(scenery.bridges),
      asphaltGeo: buildPolygonGeometry(scenery.asphalt, 0.1),
      sidewalkGeo: buildPolygonGeometry(scenery.sidewalks, CURB_TOP, true),
      pavedGeo: buildPolygonGeometry(scenery.paved, 0.05),
      parkingGeo: buildPolygonGeometry(scenery.parking, 0.08),
      wireGeo: buildWires(scenery),
    };
  }, [scenery, buildings]);

  useEffect(
    () => () => {
      for (const m of [...built.poles, built.pools, built.bays]) {
        m.geometry.dispose();
        m.dispose();
      }
      built.city.dispose();
      for (const m of [...built.disposables, built.water, built.bank, built.wire]) m.dispose();
      for (const g of [
        built.bankGeo,
        built.waterGeo,
        built.bridgeGeo,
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
    setShadows(built.city, built.poles, shadows);
    setVisible(built.pools, theme === "dark");
  }, [built, shadows, theme]);

  useFrame(({ camera }) => {
    built.city.update(camera.position, quality === "normal");
    const wires = wiresRef.current;
    if (!wires) return;
    hideWhenFar(built.bays);
    setVisible(wires, camera.position.y < 260);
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
        geometry={built.bankGeo}
        material={built.bank}
        receiveShadow={shadows}
        raycast={NO_RAYCAST}
      />
      <mesh
        geometry={built.waterGeo}
        material={built.water}
        receiveShadow={shadows}
        raycast={NO_RAYCAST}
      />
      <mesh
        geometry={built.bridgeGeo}
        material={built.facade}
        castShadow={shadows}
        receiveShadow={shadows}
        raycast={NO_RAYCAST}
      />
      <primitive object={built.city.group} />
      {built.poles.map((m, i) => (
        <primitive key={`pole-${i}`} object={m} />
      ))}
      <primitive object={built.pools} />
      <lineSegments
        ref={wiresRef}
        geometry={built.wireGeo}
        material={built.wire}
        raycast={NO_RAYCAST}
      />
    </>
  );
}
