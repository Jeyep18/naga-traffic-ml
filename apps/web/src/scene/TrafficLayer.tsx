import { VEHICLE_TYPE_COUNT, VehicleTypeCode } from "@naga/sim-core";
import { type ThreeEvent, useFrame } from "@react-three/fiber";
import { type RefObject, useEffect, useMemo, useRef } from "react";
import * as THREE from "three";

import type { InterpolatedPose } from "@/scene/trafficInterpolation";
import {
  buildETrikeGeometry,
  buildParkedCarGeometry,
  buildTricycleGeometry,
  buildVehicleGeometryForClass,
} from "@/scene/vehicleModels";
import { useAppStore } from "@/store/useAppStore";
import type { LiveSimFrameRef } from "@/worker/useSimulationWorker";

const MAX_PER_CLASS = 1200;
const MAX_OBSTACLES = 160;
const ROAD_SURFACE_Y = 0.16;

interface TrafficLayerProps {
  simFrameRef: RefObject<LiveSimFrameRef>;
}

const VEHICLE_CLASSES: readonly VehicleTypeCode[] = [
  VehicleTypeCode.Car,
  VehicleTypeCode.Motorcycle,
  VehicleTypeCode.Jeepney,
  VehicleTypeCode.Tricycle,
  VehicleTypeCode.ETrike,
  VehicleTypeCode.Bus,
] as const;

/**
 * Renders all 6 Naga vehicle classes (car, motorcycle, jeepney, tricycle, e-trike, CBD bus)
 * in 6 GPU InstancedMesh draw calls, plus curbside parked cars & station standby queues.
 * Maintains exact rendered slot-to-vehicleId arrays and full-district bounding spheres for reliable picking.
 */
export function TrafficLayer({ simFrameRef }: TrafficLayerProps) {
  const theme = useAppStore((s) => s.theme);
  const quality = useAppStore((s) => s.quality);
  const followVehicle = useAppStore((s) => s.followVehicle);

  const meshRefs = useRef<Array<THREE.InstancedMesh | null>>([null, null, null, null, null, null]);
  const renderedIdsByClass = useRef<Int32Array[]>(
    Array.from({ length: VEHICLE_TYPE_COUNT }, () => new Int32Array(MAX_PER_CLASS)),
  );
  const beaconRef = useRef<THREE.Mesh>(null);
  const pointerDownPos = useRef<{ x: number; y: number } | null>(null);

  // Curbside obstacle instanced meshes (indefinite parked cars, momentary hazard cars, standby trikes/e-trikes)
  const parkedIndefRef = useRef<THREE.InstancedMesh>(null);
  const parkedMomRef = useRef<THREE.InstancedMesh>(null);
  const standbyTrikeRef = useRef<THREE.InstancedMesh>(null);
  const standbyETrikeRef = useRef<THREE.InstancedMesh>(null);
  const lastObstacleVersionRef = useRef(-1);

  const classGeos = useMemo(
    () => VEHICLE_CLASSES.map((cls) => buildVehicleGeometryForClass(cls)),
    [],
  );
  const parkedIndefGeo = useMemo(() => buildParkedCarGeometry(false), []);
  const parkedMomGeo = useMemo(() => buildParkedCarGeometry(true), []);
  const standbyTrikeGeo = useMemo(() => buildTricycleGeometry(), []);
  const standbyETrikeGeo = useMemo(() => buildETrikeGeometry(), []);

  useEffect(() => {
    return () => {
      for (const g of classGeos) g.dispose();
      parkedIndefGeo.dispose();
      parkedMomGeo.dispose();
      standbyTrikeGeo.dispose();
      standbyETrikeGeo.dispose();
    };
  }, [classGeos, parkedIndefGeo, parkedMomGeo, standbyTrikeGeo, standbyETrikeGeo]);

  // Pre-assign full-district bounding spheres so Three.js raycasting never rejects moved instances
  useEffect(() => {
    const fullDistrictSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 10000);
    for (let c = 0; c < VEHICLE_TYPE_COUNT; c++) {
      const m = meshRefs.current[c];
      if (m) {
        m.boundingSphere = fullDistrictSphere.clone();
        m.count = 0;
      }
    }
    for (const obsMesh of [
      parkedIndefRef.current,
      parkedMomRef.current,
      standbyTrikeRef.current,
      standbyETrikeRef.current,
    ]) {
      if (obsMesh) {
        obsMesh.boundingSphere = fullDistrictSphere.clone();
        obsMesh.count = 0;
      }
    }
    lastObstacleVersionRef.current = -1;
  }, [theme]);

  const scratchRef = useRef({
    pose: {
      id: 0,
      x: 0,
      y: 0,
      ux: 1,
      uy: 0,
      speed: 0,
      type: 0,
      flags: 0,
    } satisfies InterpolatedPose,
    mat: new THREE.Matrix4(),
    fwd: new THREE.Vector3(),
    up: new THREE.Vector3(0, 1, 0),
    right: new THREE.Vector3(),
    pos: new THREE.Vector3(),
    classCounts: new Int32Array(VEHICLE_TYPE_COUNT),
  });

  useFrame(() => {
    const { interpolator, curbObstacles, obstacleVersion } = simFrameRef.current;
    const { simRunning, followedVehicleId } = useAppStore.getState();
    const { pose, mat, fwd, up, right, pos, classCounts } = scratchRef.current;

    // 1. Update active moving vehicles split cleanly across the 6 class InstancedMeshes
    classCounts.fill(0);
    const totalCount = Math.min(MAX_PER_CLASS, interpolator.getVehicleCount());
    const alpha = interpolator.computeAlpha(performance.now(), simRunning);
    let followedFound = false;

    for (let i = 0; i < totalCount; i++) {
      if (!interpolator.sampleSlot(i, alpha, pose)) continue;
      const clsIdx = Math.floor(pose.type);
      const cls: VehicleTypeCode = VEHICLE_CLASSES[clsIdx] ?? VehicleTypeCode.Car;
      const mesh = meshRefs.current[cls];
      const idTable = renderedIdsByClass.current[cls];
      if (!mesh || !idTable) continue;

      const slot = classCounts[cls] ?? 0;
      if (slot >= MAX_PER_CLASS) continue;
      classCounts[cls] = slot + 1;
      idTable[slot] = pose.id;

      fwd.set(pose.ux, 0, -pose.uy);
      right.set(pose.uy, 0, pose.ux);
      pos.set(pose.x, ROAD_SURFACE_Y, -pose.y);

      mat.makeBasis(fwd, up, right);
      mat.setPosition(pos);
      mesh.setMatrixAt(slot, mat);

      if (followedVehicleId !== null && pose.id === followedVehicleId && beaconRef.current) {
        beaconRef.current.visible = true;
        const beaconY =
          cls === VehicleTypeCode.Bus ? 4.4 : cls === VehicleTypeCode.Jeepney ? 3.5 : 2.8;
        beaconRef.current.position.set(pose.x, ROAD_SURFACE_Y + beaconY, -pose.y);
        followedFound = true;
      }
    }

    for (let c = 0; c < VEHICLE_TYPE_COUNT; c++) {
      const m = meshRefs.current[c];
      if (!m) continue;
      m.count = classCounts[c] ?? 0;
      if (m.count > 0) m.instanceMatrix.needsUpdate = true;
    }

    if (beaconRef.current && !followedFound) {
      beaconRef.current.visible = false;
    }

    // 2. Refresh curbside parked cars & station standby queues only when obstacleVersion updates
    if (obstacleVersion !== lastObstacleVersionRef.current) {
      lastObstacleVersionRef.current = obstacleVersion;
      let cIndef = 0;
      let cMom = 0;
      let cTrike = 0;
      let cETrike = 0;

      for (let i = 0; i < curbObstacles.length; i++) {
        const obs = curbObstacles[i];
        if (!obs) continue;
        fwd.set(obs.ux, 0, -obs.uy);
        right.set(obs.uy, 0, obs.ux);
        pos.set(obs.x, ROAD_SURFACE_Y, -obs.y);
        mat.makeBasis(fwd, up, right);
        mat.setPosition(pos);

        if (obs.kind === "parked_indefinite" && parkedIndefRef.current && cIndef < MAX_OBSTACLES) {
          parkedIndefRef.current.setMatrixAt(cIndef++, mat);
        } else if (
          obs.kind === "parked_momentary" &&
          parkedMomRef.current &&
          cMom < MAX_OBSTACLES
        ) {
          parkedMomRef.current.setMatrixAt(cMom++, mat);
        } else if (
          obs.kind === "station_standby_trike" &&
          standbyTrikeRef.current &&
          cTrike < MAX_OBSTACLES
        ) {
          standbyTrikeRef.current.setMatrixAt(cTrike++, mat);
        } else if (
          obs.kind === "station_standby_etrike" &&
          standbyETrikeRef.current &&
          cETrike < MAX_OBSTACLES
        ) {
          standbyETrikeRef.current.setMatrixAt(cETrike++, mat);
        }
      }

      if (parkedIndefRef.current) {
        parkedIndefRef.current.count = cIndef;
        parkedIndefRef.current.instanceMatrix.needsUpdate = true;
      }
      if (parkedMomRef.current) {
        parkedMomRef.current.count = cMom;
        parkedMomRef.current.instanceMatrix.needsUpdate = true;
      }
      if (standbyTrikeRef.current) {
        standbyTrikeRef.current.count = cTrike;
        standbyTrikeRef.current.instanceMatrix.needsUpdate = true;
      }
      if (standbyETrikeRef.current) {
        standbyETrikeRef.current.count = cETrike;
        standbyETrikeRef.current.instanceMatrix.needsUpdate = true;
      }
    }
  });

  const makeClickHandler = (cls: VehicleTypeCode) => (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    const down = pointerDownPos.current;
    if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) return;
    if (e.instanceId === undefined) return;
    const mesh = meshRefs.current[cls];
    if (!mesh || e.instanceId < 0 || e.instanceId >= mesh.count) return;
    const vid = renderedIdsByClass.current[cls]?.[e.instanceId] ?? -1;
    if (vid > 0) {
      followVehicle(vid);
    }
  };

  const matRoughness = theme === "light" ? 0.56 : 0.48;

  return (
    <>
      {VEHICLE_CLASSES.map((cls, idx) => (
        <instancedMesh
          key={cls}
          ref={(el) => {
            meshRefs.current[cls] = el;
          }}
          args={[classGeos[idx], undefined, MAX_PER_CLASS]}
          frustumCulled={false}
          castShadow={false}
          receiveShadow={quality === "normal"}
          onPointerDown={(e) => {
            pointerDownPos.current = { x: e.clientX, y: e.clientY };
          }}
          onClick={makeClickHandler(cls)}
        >
          <meshStandardMaterial vertexColors roughness={matRoughness} metalness={0.08} />
        </instancedMesh>
      ))}

      {/* Curbside parked cars (indefinite & momentary hazard stops) + station standby trikes/e-trikes */}
      <instancedMesh
        ref={parkedIndefRef}
        args={[parkedIndefGeo, undefined, MAX_OBSTACLES]}
        frustumCulled={false}
      >
        <meshStandardMaterial vertexColors roughness={0.68} metalness={0.05} />
      </instancedMesh>

      <instancedMesh
        ref={parkedMomRef}
        args={[parkedMomGeo, undefined, MAX_OBSTACLES]}
        frustumCulled={false}
      >
        <meshStandardMaterial vertexColors roughness={0.62} metalness={0.08} />
      </instancedMesh>

      <instancedMesh
        ref={standbyTrikeRef}
        args={[standbyTrikeGeo, undefined, MAX_OBSTACLES]}
        frustumCulled={false}
      >
        <meshStandardMaterial vertexColors roughness={matRoughness} metalness={0.06} />
      </instancedMesh>

      <instancedMesh
        ref={standbyETrikeRef}
        args={[standbyETrikeGeo, undefined, MAX_OBSTACLES]}
        frustumCulled={false}
      >
        <meshStandardMaterial vertexColors roughness={matRoughness} metalness={0.06} />
      </instancedMesh>

      {/* Overhead highlight ring on the currently followed vehicle */}
      <mesh ref={beaconRef} visible={false} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[2.4, 3.3, 24]} />
        <meshBasicMaterial
          color={theme === "light" ? "#f59e0b" : "#fbbf24"}
          side={THREE.DoubleSide}
        />
      </mesh>
    </>
  );
}
