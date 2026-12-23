import { PedestrianState } from "@naga/sim-core";
import { useFrame } from "@react-three/fiber";
import { type RefObject, useEffect, useMemo } from "react";
import * as THREE from "three";

import {
  buildPersonGeometry,
  createPersonMaterial,
  type PersonDetail,
  type PersonLook,
  personLook,
} from "@/scene/personModels";
import { type QualityMode, useAppStore } from "@/store/useAppStore";
import type { LiveSimFrameRef } from "@/worker/useSimulationWorker";

const MAX_PEOPLE = 1200;
const DETAILS: readonly PersonDetail[] = [0, 1, 2];
/** Camera distances (m) where a simpler figure takes over, and where people are no longer drawn. */
const LOD_M = {
  normal: { near: 38, mid: 130, end: 900 },
  low: { near: 0, mid: 45, end: 320 },
} as const;
const BLEND = 0.15;
const APPEAR_SEC = 0.45;
const SIDEWALK_Y = 0.285;
const ROAD_Y = 0.145;
/** Meters walked per full stride cycle. */
const STRIDE_M = 1.35;

const ON_ROAD: ReadonlySet<number> = new Set([
  PedestrianState.Crossing,
  PedestrianState.Boarding,
  PedestrianState.Alighting,
]);
const WAITING_FOR_RIDE: number = PedestrianState.WaitingForRide;

interface Walker {
  look: PersonLook;
  /** Shown share, 0..1; people fade in and out where they enter and leave buildings. */
  shown: number;
  seen: number;
  phase: number;
  stride: number;
  arm: number;
  x: number;
  y: number;
  height: number;
  ux: number;
  uy: number;
}

function createCrowd() {
  const material = createPersonMaterial();
  const meshes = DETAILS.map((detail) => {
    const geo = buildPersonGeometry(detail);
    const attribute = (name: string, size: number) => {
      const a = new THREE.InstancedBufferAttribute(new Float32Array(MAX_PEOPLE * size), size);
      a.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute(name, a);
      return a;
    };
    const attributes = {
      shirt: attribute("aShirt", 3),
      pants: attribute("aPants", 3),
      pose: attribute("aPose", 4),
      look: attribute("aLook", 2),
    };
    const mesh = new THREE.InstancedMesh(geo, material, MAX_PEOPLE);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.count = 0;
    mesh.raycast = () => {};
    return { mesh, attributes, used: 0 };
  });
  return {
    material,
    meshes,
    walkers: new Map<number, Walker>(),
    frame: 0,
    pose: { id: 0, x: 0, y: 0, ux: 1, uy: 0, speed: 0, type: 0, flags: 0 },
    mat: new THREE.Matrix4(),
    fwd: new THREE.Vector3(),
    up: new THREE.Vector3(),
    right: new THREE.Vector3(),
    viewProj: new THREE.Matrix4(),
    frustum: new THREE.Frustum(),
    sphere: new THREE.Sphere(new THREE.Vector3(), 3),
  };
}

type Crowd = ReturnType<typeof createCrowd>;

function draw(crowd: Crowd, w: Walker, camera: THREE.Camera, quality: QualityMode): void {
  crowd.sphere.center.set(w.x, 1, -w.y);
  if (!crowd.frustum.intersectsSphere(crowd.sphere)) return;
  const dist = camera.position.distanceTo(crowd.sphere.center);
  const lod = LOD_M[quality];
  if (dist > lod.end) return;

  const s = w.look.height;
  crowd.fwd.set(w.ux * s, 0, -w.uy * s);
  crowd.up.set(0, s, 0);
  crowd.right.set(w.uy * s, 0, w.ux * s);
  crowd.mat.makeBasis(crowd.fwd, crowd.up, crowd.right);
  crowd.mat.setPosition(w.x, w.height, -w.y);

  const write = (detail: PersonDetail, fade: number): void => {
    const m = crowd.meshes[detail];
    if (!m || m.used >= MAX_PEOPLE) return;
    const i = m.used++;
    const { look } = w;
    m.mesh.setMatrixAt(i, crowd.mat);
    m.attributes.shirt.setXYZ(i, look.shirt.r, look.shirt.g, look.shirt.b);
    m.attributes.pants.setXYZ(i, look.pants.r, look.pants.g, look.pants.b);
    m.attributes.pose.setXYZW(i, w.phase, w.stride, w.arm, fade);
    m.attributes.look.setXY(i, look.skin, look.carries);
  };
  const past = (edge: number): number =>
    edge === 0 ? 1 : Math.min(1, Math.max(0, (dist - edge * (1 - BLEND)) / (edge * BLEND)));
  const toMid = past(lod.near);
  const toFar = past(lod.mid);
  // While someone fades in or out they use a single figure; two cross-fades cannot be combined
  if (w.shown < 1) {
    write(toFar > 0.5 ? 2 : toMid > 0.5 ? 1 : 0, w.shown);
    return;
  }
  if (toMid < 1) write(0, toMid > 0 ? 1 - toMid : 2);
  if (toMid > 0 && toFar < 1) write(1, toMid < 1 ? -toMid : toFar > 0 ? 1 - toFar : 2);
  if (toFar > 0) write(2, toFar < 1 ? -toFar : 2);
}

/** Moves every figure to this frame's place and pose. */
function updateCrowd(
  crowd: Crowd,
  camera: THREE.Camera,
  frame: LiveSimFrameRef,
  quality: QualityMode,
  delta: number,
): void {
  const { people } = frame;
  const { simRunning, simSpeed } = useAppStore.getState();
  const { pose, walkers } = crowd;
  crowd.frame += 1;
  crowd.viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  crowd.frustum.setFromProjectionMatrix(crowd.viewProj);
  for (const m of crowd.meshes) m.used = 0;

  const dt = Math.min(delta, 0.1);
  const alpha = people.computeAlpha(performance.now(), simRunning);
  const ease = 1 - Math.exp(-dt * 9);
  for (let i = 0; i < people.getVehicleCount(); i++) {
    if (!people.sampleSlot(i, alpha, pose)) continue;
    const state: number = pose.type;
    const onRoad = ON_ROAD.has(state);
    // Low graphics shows every other person on the sidewalk, but always everyone on the road
    if (quality === "low" && !onRoad && pose.id % 2 === 1) continue;
    let w = walkers.get(pose.id);
    if (!w) {
      w = {
        look: personLook(pose.id),
        shown: 0,
        seen: 0,
        phase: (pose.id * 1.7) % 6.28,
        stride: 0,
        arm: 0,
        x: pose.x,
        y: pose.y,
        height: onRoad ? ROAD_Y : SIDEWALK_Y,
        ux: pose.ux,
        uy: pose.uy,
      };
      walkers.set(pose.id, w);
    }
    w.seen = crowd.frame;
    w.x = pose.x;
    w.y = pose.y;
    w.shown = Math.min(1, w.shown + dt / APPEAR_SEC);
    const moving = simRunning && pose.speed > 0.15;
    if (moving) w.phase = (w.phase + (pose.speed * simSpeed * dt * 6.283) / STRIDE_M) % 6.283;
    w.stride += ((moving ? 1 : 0) - w.stride) * ease;
    // Hail a ride now and then, not all day long
    const hailing = state === WAITING_FOR_RIDE && Math.sin(crowd.frame * 0.012 + pose.id) > 0.55;
    w.arm += ((hailing ? 1 : 0) - w.arm) * ease;
    w.height += ((onRoad ? ROAD_Y : SIDEWALK_Y) - w.height) * ease;
    const ux = w.ux + (pose.ux - w.ux) * ease;
    const uy = w.uy + (pose.uy - w.uy) * ease;
    const len = Math.hypot(ux, uy);
    w.ux = len > 0.05 ? ux / len : pose.ux;
    w.uy = len > 0.05 ? uy / len : pose.uy;
    draw(crowd, w, camera, quality);
  }
  for (const [id, w] of walkers) {
    if (w.seen === crowd.frame) continue;
    w.shown -= dt / APPEAR_SEC;
    if (w.shown <= 0) walkers.delete(id);
    else draw(crowd, w, camera, quality);
  }

  for (const { mesh, attributes, used } of crowd.meshes) {
    mesh.count = used;
    if (used === 0) continue;
    for (const a of [mesh.instanceMatrix, ...Object.values(attributes)]) {
      a.clearUpdateRanges();
      a.addUpdateRange(0, used * a.itemSize);
      a.needsUpdate = true;
    }
  }
}

/** Everyone on foot, as one instanced mesh per detail level. */
export function PeopleLayer({ simFrameRef }: { simFrameRef: RefObject<LiveSimFrameRef> }) {
  const quality = useAppStore((s) => s.quality);
  const crowd = useMemo(() => createCrowd(), []);

  useEffect(
    () => () => {
      for (const { mesh } of crowd.meshes) {
        mesh.geometry.dispose();
        mesh.dispose();
      }
      crowd.material.dispose();
    },
    [crowd],
  );
  useEffect(() => {
    crowd.meshes.forEach(({ mesh }, detail) => {
      mesh.castShadow = quality === "normal" && detail < 2;
      mesh.receiveShadow = quality === "normal";
    });
  }, [crowd, quality]);

  useFrame(({ camera }, delta) => {
    updateCrowd(crowd, camera, simFrameRef.current, quality, delta);
  });

  return crowd.meshes.map(({ mesh }, i) => <primitive key={i} object={mesh} />);
}
