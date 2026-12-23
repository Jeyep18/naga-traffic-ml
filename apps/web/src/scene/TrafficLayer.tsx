import {
  type CurbObstacleSnapshot,
  VEHICLE_PROFILES,
  VEHICLE_TYPE_COUNT,
  VehicleStateFlags,
  VehicleTypeCode,
} from "@naga/sim-core";
import { type ThreeEvent, useFrame } from "@react-three/fiber";
import { type RefObject, useEffect, useMemo, useRef } from "react";
import * as THREE from "three";

import { createVehicleMaterial } from "@/scene/vehicleMaterial";
import { buildVehicleGeometry, DETAIL_LEVELS, vehiclePaint } from "@/scene/vehicleModels";
import { type QualityMode, useAppStore } from "@/store/useAppStore";
import type { LiveSimFrameRef } from "@/worker/useSimulationWorker";

/** Enough for 1,000 moving vehicles plus every parked and waiting one in a single class. */
const MAX_PER_MESH = 1700;
const MAX_TOTAL = 1700;
const ROAD_SURFACE_Y = 0.15;

/** Camera distances (m) where a coarser model takes over, and the width of each cross-fade. */
const LOD_NEAR_M = { normal: 95, low: 35 } as const;
const LOD_MID_M = { normal: 420, low: 180 } as const;
const FADE_SHARE = 0.16;

const VEHICLE_CLASSES: readonly VehicleTypeCode[] = [
  VehicleTypeCode.Car,
  VehicleTypeCode.Motorcycle,
  VehicleTypeCode.Jeepney,
  VehicleTypeCode.Tricycle,
  VehicleTypeCode.ETrike,
  VehicleTypeCode.Bus,
];

const PARKED_PAINT = new THREE.Color("#9a9c9b");

interface VehicleMesh {
  mesh: THREE.InstancedMesh;
  paint: THREE.InstancedBufferAttribute;
  state: THREE.InstancedBufferAttribute;
  /** Vehicle id per instance; -1 for parked vehicles, which cannot be followed. */
  ids: Int32Array;
  used: number;
}

/** Soft dark patch that grounds a vehicle where the shadow map is off or too coarse. */
function createContactShadow(): THREE.InstancedMesh {
  const geo = new THREE.PlaneGeometry(1, 1);
  geo.rotateX(-Math.PI / 2);
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    vertexShader: `varying vec2 vP; void main() {
  vP = uv * 2.0 - 1.0;
  gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
}`,
    fragmentShader: `varying vec2 vP; void main() {
  vec2 e = 1.0 - smoothstep(vec2(0.55), vec2(1.0), abs(vP));
  gl_FragColor = vec4(0.01, 0.012, 0.016, e.x * e.y * 0.62);
}`,
  });
  const mesh = new THREE.InstancedMesh(geo, mat, MAX_TOTAL);
  mesh.frustumCulled = false;
  mesh.count = 0;
  mesh.renderOrder = 1;
  mesh.raycast = () => {};
  return mesh;
}

function createFleet() {
  const material = createVehicleMaterial();
  // Picking must keep working after instances move, so never let a stale sphere reject the ray.
  const district = new THREE.Sphere(new THREE.Vector3(), 10000);
  const meshes = VEHICLE_CLASSES.map((cls) =>
    DETAIL_LEVELS.map((detail): VehicleMesh => {
      const geo = buildVehicleGeometry(cls, detail);
      const paint = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PER_MESH * 3), 3);
      const state = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PER_MESH * 4), 4);
      paint.setUsage(THREE.DynamicDrawUsage);
      state.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute("aPaint", paint);
      geo.setAttribute("aState", state);
      const mesh = new THREE.InstancedMesh(geo, material, MAX_PER_MESH);
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.boundingSphere = district;
      mesh.frustumCulled = false;
      mesh.count = 0;
      return { mesh, paint, state, ids: new Int32Array(MAX_PER_MESH), used: 0 };
    }),
  );
  return { material, meshes, contact: createContactShadow() };
}

type Fleet = ReturnType<typeof createFleet>;

function createScratch() {
  return {
    pose: { id: 0, x: 0, y: 0, ux: 1, uy: 0, speed: 0, type: 0, flags: 0 },
    mat: new THREE.Matrix4(),
    fwd: new THREE.Vector3(),
    up: new THREE.Vector3(0, 1, 0),
    right: new THREE.Vector3(),
    viewProj: new THREE.Matrix4(),
    frustum: new THREE.Frustum(),
    sphere: new THREE.Sphere(new THREE.Vector3(), 14),
    rolled: new Map<number, number>(),
    contactCount: 0,
  };
}

type Scratch = ReturnType<typeof createScratch>;

/** Pick each visible vehicle's detail level and write this frame's instance data. */
function updateFleet(
  fleet: Fleet,
  s: Scratch,
  camera: THREE.Camera,
  frame: LiveSimFrameRef,
  beacon: THREE.Mesh | null,
  quality: QualityMode,
  delta: number,
) {
  const { interpolator, curbObstacles } = frame;
  const { simRunning, simSpeed, followedVehicleId } = useAppStore.getState();
  s.viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  s.frustum.setFromProjectionMatrix(s.viewProj);
  for (const levels of fleet.meshes) for (const m of levels) m.used = 0;
  s.contactCount = 0;

  const near = LOD_NEAR_M[quality];
  const mid = LOD_MID_M[quality];

  const write = (
    cls: VehicleTypeCode,
    detail: number,
    id: number,
    paint: THREE.Color,
    roll: number,
    braking: number,
    hazard: number,
    fade: number,
  ) => {
    const m = fleet.meshes[cls]?.[detail];
    if (!m || m.used >= MAX_PER_MESH) return;
    const i = m.used++;
    m.mesh.setMatrixAt(i, s.mat);
    m.paint.setXYZ(i, paint.r, paint.g, paint.b);
    m.state.setXYZW(i, roll, braking, hazard, fade);
    m.ids[i] = id;
  };

  const place = (
    cls: VehicleTypeCode,
    x: number,
    y: number,
    ux: number,
    uy: number,
    id: number,
    paint: THREE.Color,
    roll: number,
    braking: number,
    hazard: number,
  ) => {
    s.sphere.center.set(x, 1, -y);
    // Keep vehicles just outside the view: their shadows can still reach it.
    if (!s.frustum.intersectsSphere(s.sphere)) return;
    s.fwd.set(ux, 0, -uy);
    s.right.set(uy, 0, ux);
    s.mat.makeBasis(s.fwd, s.up, s.right);
    s.mat.setPosition(x, ROAD_SURFACE_Y, -y);
    const dist = camera.position.distanceTo(s.sphere.center);

    const levelBlend = (edge: number) =>
      Math.min(1, Math.max(0, (dist - edge * (1 - FADE_SHARE)) / (edge * FADE_SHARE)));
    const toMid = levelBlend(near);
    const toFar = levelBlend(mid);
    if (toMid < 1) write(cls, 0, id, paint, roll, braking, hazard, toMid > 0 ? 1 - toMid : 2);
    if (toMid > 0 && toFar < 1) {
      const fade = toMid < 1 ? -toMid : toFar > 0 ? 1 - toFar : 2;
      write(cls, 1, id, paint, roll, braking, hazard, fade);
    }
    if (toFar > 0) write(cls, 2, id, paint, roll, braking, hazard, toFar < 1 ? -toFar : 2);

    if (s.contactCount < MAX_TOTAL && dist < 900) {
      const p = VEHICLE_PROFILES[cls];
      const L = p.lengthM + 0.7;
      const W = p.widthM + 0.6;
      s.mat.makeBasis(s.fwd.multiplyScalar(L), s.up, s.right.multiplyScalar(W));
      s.mat.setPosition(x, ROAD_SURFACE_Y + 0.015, -y);
      fleet.contact.setMatrixAt(s.contactCount++, s.mat);
    }
  };

  const alpha = interpolator.computeAlpha(performance.now(), simRunning);
  const count = interpolator.getVehicleCount();
  const travel = simRunning ? Math.min(delta, 0.1) * simSpeed : 0;
  let followedFound = false;
  for (let i = 0; i < count; i++) {
    if (!interpolator.sampleSlot(i, alpha, s.pose)) continue;
    const { id, x, y, ux, uy, speed, flags } = s.pose;
    const cls: VehicleTypeCode = VEHICLE_CLASSES[Math.floor(s.pose.type)] ?? VehicleTypeCode.Car;
    const roll = ((s.rolled.get(id) ?? 0) + speed * travel) % 1000;
    s.rolled.set(id, roll);
    const braking = (flags & VehicleStateFlags.Braking) !== 0 || speed < 0.15 ? 1 : 0;
    const hazard = (flags & VehicleStateFlags.LoadingPassengers) !== 0 ? 1 : 0;
    place(cls, x, y, ux, uy, id, vehiclePaint(cls, id), roll, braking, hazard);
    if (id === followedVehicleId && beacon) {
      const top = VEHICLE_PROFILES[cls].heightM + 1.3;
      beacon.position.set(x, ROAD_SURFACE_Y + top, -y);
      followedFound = true;
    }
  }
  // Forget vehicles that have left the map.
  if (s.rolled.size > count + 400) s.rolled.clear();

  for (let i = 0; i < curbObstacles.length; i++) {
    const o: CurbObstacleSnapshot | undefined = curbObstacles[i];
    if (!o) continue;
    const cls =
      o.kind === "station_standby_trike"
        ? VehicleTypeCode.Tricycle
        : o.kind === "station_standby_etrike"
          ? VehicleTypeCode.ETrike
          : VehicleTypeCode.Car;
    const paint =
      cls === VehicleTypeCode.Car && i % 3 === 0 ? PARKED_PAINT : vehiclePaint(cls, o.id * 7 + 3);
    place(cls, o.x, o.y, o.ux, o.uy, -1, paint, 0, 0, o.kind === "parked_momentary" ? 1 : 0);
  }

  for (let c = 0; c < VEHICLE_TYPE_COUNT; c++) {
    for (const m of fleet.meshes[c] ?? []) {
      m.mesh.count = m.used;
      if (m.used === 0) continue;
      for (const attr of [m.mesh.instanceMatrix, m.paint, m.state]) {
        attr.clearUpdateRanges();
        attr.addUpdateRange(0, m.used * attr.itemSize);
        attr.needsUpdate = true;
      }
    }
  }
  fleet.contact.count = s.contactCount;
  fleet.contact.instanceMatrix.needsUpdate = true;
  if (beacon) beacon.visible = followedFound;
}

interface TrafficLayerProps {
  simFrameRef: RefObject<LiveSimFrameRef>;
}

/** All moving, parked and waiting vehicles: one instanced mesh per class and detail level. */
export function TrafficLayer({ simFrameRef }: TrafficLayerProps) {
  const theme = useAppStore((s) => s.theme);
  const quality = useAppStore((s) => s.quality);
  const followVehicle = useAppStore((s) => s.followVehicle);
  const beaconRef = useRef<THREE.Mesh>(null);
  const pointerDownPos = useRef<{ x: number; y: number } | null>(null);

  const fleet = useMemo(() => createFleet(), []);

  useEffect(
    () => () => {
      for (const levels of fleet.meshes) {
        for (const m of levels) {
          m.mesh.geometry.dispose();
          m.mesh.dispose();
        }
      }
      fleet.material.dispose();
      fleet.contact.geometry.dispose();
      (fleet.contact.material as THREE.Material).dispose();
      fleet.contact.dispose();
    },
    [fleet],
  );

  useEffect(() => {
    fleet.meshes.forEach((levels) =>
      levels.forEach((m, detail) => {
        m.mesh.castShadow = quality === "normal" && detail < 2;
        m.mesh.receiveShadow = quality === "normal";
      }),
    );
  }, [fleet, quality]);

  const scratch = useMemo(() => createScratch(), []);

  useFrame(({ camera }, delta) => {
    updateFleet(fleet, scratch, camera, simFrameRef.current, beaconRef.current, quality, delta);
  });

  const handleClick = (m: VehicleMesh) => (e: ThreeEvent<MouseEvent>) => {
    const vid = e.instanceId === undefined ? -1 : (m.ids[e.instanceId] ?? -1);
    e.stopPropagation();
    const down = pointerDownPos.current;
    if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) return;
    if (vid > 0) followVehicle(vid);
  };

  return (
    <>
      {fleet.meshes.map((levels, c) =>
        levels.map((m, detail) => (
          <primitive
            key={`${c}-${detail}`}
            object={m.mesh}
            onPointerDown={(e: ThreeEvent<PointerEvent>) => {
              pointerDownPos.current = { x: e.clientX, y: e.clientY };
            }}
            onClick={handleClick(m)}
          />
        )),
      )}
      <primitive object={fleet.contact} />

      {/* Ring above the followed vehicle */}
      <mesh ref={beaconRef} visible={false} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[1.5, 1.85, 40]} />
        <meshBasicMaterial
          color={theme === "light" ? "#ffffff" : "#ffe3a3"}
          side={THREE.DoubleSide}
        />
      </mesh>
    </>
  );
}
