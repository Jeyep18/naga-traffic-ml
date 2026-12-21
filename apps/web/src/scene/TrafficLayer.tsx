import { VehicleStateFlags } from "@naga/sim-core";
import { type ThreeEvent, useFrame } from "@react-three/fiber";
import { type RefObject, useEffect, useMemo, useRef } from "react";
import * as THREE from "three";

import type { InterpolatedPose } from "@/scene/trafficInterpolation";
import { useAppStore } from "@/store/useAppStore";
import type { LiveSimFrameRef } from "@/worker/useSimulationWorker";

const MAX_RENDER_VEHICLES = 1200;
const ROAD_SURFACE_Y = 0.16;

/**
 * Builds a single-draw-call architectural maquette car geometry (4.4 m long x 1.5 m high x 1.8 m wide).
 * Local +X points forward (hood), +Y up, +Z right — matching our right-handed `[F, U, R]` basis.
 */
function buildMaquetteCarGeometry(): THREE.BufferGeometry {
  // Lower body: 4.4 m long, 0.82 m high, 1.8 m wide (centered at y = 0.41)
  const lower = new THREE.BoxGeometry(4.4, 0.82, 1.8);
  lower.translate(0, 0.41, 0);

  // Upper cabin: 2.35 m long, 0.68 m high, 1.56 m wide, shifted -0.25 m back so hood is clearly forward (+X)
  const cabin = new THREE.BoxGeometry(2.35, 0.68, 1.56);
  cabin.translate(-0.25, 1.16, 0);

  const lNonIdx = lower.toNonIndexed();
  const cNonIdx = cabin.toNonIndexed();
  lower.dispose();
  cabin.dispose();

  const lPos = lNonIdx.getAttribute("position") as THREE.BufferAttribute;
  const cPos = cNonIdx.getAttribute("position") as THREE.BufferAttribute;
  const lNorm = lNonIdx.getAttribute("normal") as THREE.BufferAttribute;
  const cNorm = cNonIdx.getAttribute("normal") as THREE.BufferAttribute;

  const totalVerts = lPos.count + cPos.count;
  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);

  positions.set(lPos.array, 0);
  positions.set(cPos.array, lPos.count * 3);
  normals.set(lNorm.array, 0);
  normals.set(cNorm.array, lNorm.count * 3);

  lNonIdx.dispose();
  cNonIdx.dispose();

  const merged = new THREE.BufferGeometry();
  merged.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  merged.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  merged.computeBoundingSphere();
  return merged;
}

interface TrafficLayerProps {
  simFrameRef: RefObject<LiveSimFrameRef>;
}

const CAR_PALETTE = {
  light: {
    normal: new THREE.Color("#2563eb"), // DESIGN.md cobalt blue
    braking: new THREE.Color("#1d4ed8"),
    followed: new THREE.Color("#f59e0b"), // High-visibility amber highlight on followed car
  },
  dark: {
    normal: new THREE.Color("#3b82f6"),
    braking: new THREE.Color("#60a5fa"),
    followed: new THREE.Color("#fbbf24"),
  },
} as const;

/**
 * Renders up to 1,200 smoothly interpolated vehicles in a single GPU InstancedMesh draw call,
 * plus an overhead beacon ring on the currently followed vehicle.
 */
export function TrafficLayer({ simFrameRef }: TrafficLayerProps) {
  const theme = useAppStore((s) => s.theme);
  const quality = useAppStore((s) => s.quality);
  const followVehicle = useAppStore((s) => s.followVehicle);

  const meshRef = useRef<THREE.InstancedMesh>(null);
  const beaconRef = useRef<THREE.Mesh>(null);
  const pointerDownPos = useRef<{ x: number; y: number } | null>(null);
  // Exact vehicle IDs matching the matrices currently drawn in each GPU instance slot (Medium #6)
  const renderedIdsRef = useRef<Int32Array>(new Int32Array(MAX_RENDER_VEHICLES));

  const carGeo = useMemo(() => buildMaquetteCarGeometry(), []);
  useEffect(() => () => carGeo.dispose(), [carGeo]);

  // Pre-allocate instanceColor and a full-district boundingSphere so Three.js InstancedMesh
  // raycasting never rejects cars after spawning or moving away from the origin (Medium #6).
  useEffect(() => {
    const mesh = meshRef.current;
    if (!mesh) return;
    mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 10000);
    const initColor = CAR_PALETTE[theme].normal;
    for (let i = 0; i < MAX_RENDER_VEHICLES; i++) {
      mesh.setColorAt(i, initColor);
    }
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.count = 0;
  }, [theme]);

  // Pre-allocated scratch objects so `useFrame` generates zero GC garbage at 144 FPS
  const scratch = useMemo(
    () => ({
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
    }),
    [],
  );

  useFrame(() => {
    const mesh = meshRef.current;
    if (!mesh) return;

    const { interpolator } = simFrameRef.current;
    const { simRunning, followedVehicleId, theme: curTheme } = useAppStore.getState();
    const palette = CAR_PALETTE[curTheme];

    const count = Math.min(MAX_RENDER_VEHICLES, interpolator.getVehicleCount());
    mesh.count = count;

    if (count === 0) {
      if (beaconRef.current) beaconRef.current.visible = false;
      return;
    }

    const alpha = interpolator.computeAlpha(performance.now(), simRunning);
    const { pose, mat, fwd, up, right, pos } = scratch;
    let followedFound = false;

    const renderedIds = renderedIdsRef.current;
    for (let i = 0; i < count; i++) {
      if (!interpolator.sampleSlot(i, alpha, pose)) {
        renderedIds[i] = -1;
        continue;
      }
      renderedIds[i] = pose.id;

      // Local +X = Forward (ux, 0, -uy), +Y = Up (0, 1, 0), +Z = Right (uy, 0, ux)
      fwd.set(pose.ux, 0, -pose.uy);
      right.set(pose.uy, 0, pose.ux);
      pos.set(pose.x, ROAD_SURFACE_Y, -pose.y);

      mat.makeBasis(fwd, up, right);
      mat.setPosition(pos);
      mesh.setMatrixAt(i, mat);

      const isFollowed = followedVehicleId !== null && pose.id === followedVehicleId;
      const isBraking = (pose.flags & VehicleStateFlags.Braking) !== 0;
      mesh.setColorAt(
        i,
        isFollowed ? palette.followed : isBraking ? palette.braking : palette.normal,
      );

      if (isFollowed && beaconRef.current) {
        beaconRef.current.visible = true;
        beaconRef.current.position.set(pose.x, ROAD_SURFACE_Y + 2.8, -pose.y);
        followedFound = true;
      }
    }

    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    if (beaconRef.current && !followedFound) {
      beaconRef.current.visible = false;
    }
  });

  const handleClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    const down = pointerDownPos.current;
    if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) {
      return;
    }
    if (e.instanceId === undefined) return;
    const mesh = meshRef.current;
    if (!mesh || e.instanceId < 0 || e.instanceId >= mesh.count) return;
    const vid = renderedIdsRef.current[e.instanceId] ?? -1;
    if (vid > 0) {
      followVehicle(vid);
    }
  };

  return (
    <>
      <instancedMesh
        ref={meshRef}
        args={[carGeo, undefined, MAX_RENDER_VEHICLES]}
        frustumCulled={false}
        castShadow={false}
        receiveShadow={quality === "normal"}
        onPointerDown={(e) => {
          pointerDownPos.current = { x: e.clientX, y: e.clientY };
        }}
        onClick={handleClick}
      >
        <meshStandardMaterial
          color="#ffffff"
          roughness={theme === "light" ? 0.55 : 0.48}
          metalness={0.08}
        />
      </instancedMesh>

      {/* Subtle overhead marker ring on the currently followed vehicle */}
      <mesh ref={beaconRef} visible={false} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[2.2, 3.0, 24]} />
        <meshBasicMaterial
          color={theme === "light" ? "#f59e0b" : "#fbbf24"}
          side={THREE.DoubleSide}
        />
      </mesh>
    </>
  );
}
