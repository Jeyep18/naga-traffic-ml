import type { NagaStandbyStation } from "@naga/sim-core";
import { type ThreeEvent, useFrame } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";

import type { EdgeData, Point2D } from "@/data/schemas";
import { MeshBuilder, rgb, type Rgb } from "@/scene/meshBuilder";
import { SCENE_UNIFORMS } from "@/scene/sceneUniforms";

export interface StationMarkersProps {
  stations: readonly NagaStandbyStation[];
  edges: readonly EdgeData[];
  selectedStationId: string | null;
  onSelectStation: (stationId: string) => void;
}

const COLORS = { bus: "#a8322c", official: "#d39a1e", informal: "#1f7f78", selected: "#2f62c9" };

function stationColor(st: NagaStandbyStation, selectedId: string | null): string {
  if (st.id === selectedId) return COLORS.selected;
  if (st.kind === "bus_terminal") return COLORS.bus;
  return st.isOfficial ? COLORS.official : COLORS.informal;
}

/** Direction of travel at the station and the distance from its center point to the curb. */
export function stationPlacement(
  st: NagaStandbyStation,
  edge: EdgeData | undefined,
): { dir: Point2D; curb: Point2D } {
  if (!edge) return { dir: [1, 0], curb: [st.x, st.y] };
  let s = Math.min(Math.max(st.sOnEdge, 0), edge.lengthM);
  let i = 0;
  while (i < edge.segLengths.length - 1 && s > (edge.segLengths[i] ?? 0)) {
    s -= edge.segLengths[i] ?? 0;
    i++;
  }
  const p = edge.points[i] ?? [st.x, st.y];
  const dir = edge.segUnits[i] ?? [1, 0];
  // Shelters stand on the sidewalk, just behind the curb on the right.
  const right = edge.lanes * edge.laneWidthM * (edge.oneway ? 0.5 : 1) + 1.15;
  return {
    dir,
    curb: [p[0] + dir[0] * s + dir[1] * right, p[1] + dir[1] * s - dir[0] * right],
  };
}

/** Waiting shed: local +X runs along the road and -Z faces it. */
function addShelter(
  mb: MeshBuilder,
  x: number,
  y: number,
  [ux, uy]: Point2D,
  color: Rgb,
  big: boolean,
) {
  const length = big ? 9 : 3.6;
  const box = (
    along: number,
    up: number,
    back: number,
    size: readonly [number, number, number],
    paint: Rgb,
  ) => {
    mb.color = paint;
    // Away from the road is to the right of travel.
    mb.box(x + ux * along + uy * back, up, -(y + uy * along - ux * back), ...size, ux, -uy);
  };
  const steel = rgb("#8a9092");
  const concrete = rgb("#aaa59a");
  box(0, 0.33, 0.1, [length, 0.12, 1.5], concrete);
  const posts = big ? 5 : 2;
  for (let i = 0; i < posts; i++) {
    const a = -length / 2 + 0.25 + (i * (length - 0.5)) / (posts - 1);
    box(a, 1.5, 0.65, [0.09, 2.4, 0.09], steel);
    box(a, 1.4, -0.35, [0.07, 2.2, 0.07], steel);
  }
  box(0, 2.72, 0.1, [length + 0.4, 0.1, 1.75], color);
  box(0, 2.6, -0.74, [length + 0.4, 0.34, 0.06], color);
  box(0, 0.8, 0.45, [length - 0.8, 0.07, 0.42], rgb("#7a5a3c"));
  for (const a of [-1, 1]) box((a * (length - 1.4)) / 2, 0.56, 0.45, [0.08, 0.45, 0.36], concrete);
  box(0, 1.55, 0.68, [length - 0.5, 1.1, 0.04], rgb("#c4c8c4"));
  // Name board on its own post.
  box(length / 2 + 0.6, 1.5, -0.3, [0.07, 2.6, 0.07], steel);
  box(length / 2 + 0.6, 2.55, -0.3, [0.62, 0.62, 0.05], color);
}

function scaleWithHeight(mesh: THREE.InstancedMesh | null, spots: readonly Point2D[]) {
  if (!mesh) return;
  // Absent at street level, then growing so stations can be found from high up.
  const far = SCENE_UNIFORMS.uFar.value;
  const size = THREE.MathUtils.smoothstep(far, 0.03, 0.3) * (1 + 3.4 * far);
  mesh.visible = size > 0.01;
  const m = new THREE.Matrix4();
  spots.forEach(([x, y], i) => {
    m.makeScale(size, size, size).setPosition(x, 5 + size * 2, -y);
    mesh.setMatrixAt(i, m);
  });
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
}

function paintInstances(mesh: THREE.InstancedMesh | null, colors: readonly string[]) {
  if (!mesh) return;
  const c = new THREE.Color();
  colors.forEach((hex, i) => {
    mesh.setColorAt(i, c.set(hex));
  });
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
}

/** Tricycle and e-trike stations plus the bus terminal, as waiting sheds with overview pins. */
export function StationMarkers({
  stations,
  edges,
  selectedStationId,
  onSelectStation,
}: StationMarkersProps) {
  const pinRef = useRef<THREE.InstancedMesh>(null);
  const pointerDownPos = useRef<{ x: number; y: number } | null>(null);

  const places = useMemo(() => {
    const byId = new Map(edges.map((e) => [e.id, e]));
    return stations.map((st) => stationPlacement(st, byId.get(st.edgeId)));
  }, [stations, edges]);
  const spots = useMemo(() => places.map((p) => p.curb), [places]);
  const colors = useMemo(
    () => stations.map((st) => stationColor(st, selectedStationId)),
    [stations, selectedStationId],
  );

  const { sheds, ranges } = useMemo(() => {
    const mb = new MeshBuilder();
    const ends: number[] = [];
    stations.forEach((st, i) => {
      const place = places[i];
      if (place) {
        const [x, y] = place.curb;
        addShelter(mb, x, y, place.dir, rgb(colors[i] ?? "#888888"), st.kind === "bus_terminal");
      }
      ends.push(mb.triangleCount);
    });
    return { sheds: mb.build("aUnusedA", "aUnusedB"), ranges: ends };
  }, [stations, places, colors]);
  useEffect(() => () => sheds.dispose(), [sheds]);

  const pinGeo = useMemo(() => new THREE.OctahedronGeometry(1.5, 0), []);
  useEffect(() => () => pinGeo.dispose(), [pinGeo]);
  useEffect(() => {
    paintInstances(pinRef.current, colors);
  }, [colors]);
  useFrame(() => {
    scaleWithHeight(pinRef.current, spots);
  });

  if (stations.length === 0) return null;

  const onPointerDown = (e: ThreeEvent<PointerEvent>) => {
    pointerDownPos.current = { x: e.clientX, y: e.clientY };
  };
  const select = (e: ThreeEvent<MouseEvent>, index: number | undefined) => {
    e.stopPropagation();
    const down = pointerDownPos.current;
    if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) return;
    const st = index === undefined ? undefined : stations[index];
    if (st) onSelectStation(st.id);
  };

  return (
    <>
      <mesh
        geometry={sheds}
        castShadow
        receiveShadow
        onPointerDown={onPointerDown}
        onClick={(e) => {
          const face = e.faceIndex;
          select(e, face == null ? undefined : ranges.findIndex((end) => face < end));
        }}
      >
        <meshStandardMaterial vertexColors roughness={0.7} metalness={0.1} />
      </mesh>
      <instancedMesh
        key={stations.length}
        ref={pinRef}
        args={[pinGeo, undefined, stations.length]}
        frustumCulled={false}
        onPointerDown={onPointerDown}
        onClick={(e) => {
          select(e, e.instanceId);
        }}
      >
        <meshStandardMaterial roughness={0.55} />
      </instancedMesh>
    </>
  );
}
