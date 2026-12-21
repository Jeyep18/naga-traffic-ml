import type { NagaStandbyStation } from "@naga/sim-core";
import type { ThreeEvent } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";

export interface StationMarkersProps {
  stations: readonly NagaStandbyStation[];
  selectedStationId: string | null;
  onSelectStation: (stationId: string) => void;
}

const STATION_COLORS = {
  busTerminal: new THREE.Color("#dc2626"),
  officialBay: new THREE.Color("#eab308"),
  informalBay: new THREE.Color("#0d9488"),
  selected: new THREE.Color("#2563eb"),
} as const;

/**
 * Renders the 18 user-marked Naga tricycle/e-trike standby stations plus Bicol Central Station
 * (CBD Bus Terminal) as clickable curb bay pads + shelter canopies in 2 InstancedMesh draw calls.
 */
export function StationMarkers({
  stations,
  selectedStationId,
  onSelectStation,
}: StationMarkersProps) {
  const padRef = useRef<THREE.InstancedMesh>(null);
  const canopyRef = useRef<THREE.InstancedMesh>(null);
  const pointerDownPos = useRef<{ x: number; y: number } | null>(null);

  const padGeo = useMemo(() => {
    const g = new THREE.CylinderGeometry(3.4, 3.6, 0.25, 16);
    g.translate(0, 0.2, 0);
    return g;
  }, []);

  const canopyGeo = useMemo(() => {
    // Merge canopy roof + 2 slender waiting-shed support posts into 1 BufferGeometry (0 extra draw calls)
    const parts = [
      { sx: 3.2, sy: 0.35, sz: 2.0, x: 0, y: 3.2, z: 0 },
      { sx: 0.24, sy: 3.0, sz: 0.24, x: -1.25, y: 1.65, z: 0 },
      { sx: 0.24, sy: 3.0, sz: 0.24, x: 1.25, y: 1.65, z: 0 },
    ];
    const boxes = parts.map((p) => {
      const b = new THREE.BoxGeometry(p.sx, p.sy, p.sz);
      b.translate(p.x, p.y, p.z);
      const nonIdx = b.toNonIndexed();
      b.dispose();
      return nonIdx;
    });
    const totalVerts = boxes.reduce((acc, g) => acc + g.getAttribute("position").count, 0);
    const positions = new Float32Array(totalVerts * 3);
    const normals = new Float32Array(totalVerts * 3);
    let offset = 0;
    for (const g of boxes) {
      const pos = g.getAttribute("position") as THREE.BufferAttribute;
      const norm = g.getAttribute("normal") as THREE.BufferAttribute;
      positions.set(pos.array, offset * 3);
      normals.set(norm.array, offset * 3);
      offset += pos.count;
      g.dispose();
    }
    const merged = new THREE.BufferGeometry();
    merged.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    merged.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
    merged.computeBoundingSphere();
    return merged;
  }, []);

  useEffect(() => () => padGeo.dispose(), [padGeo]);
  useEffect(() => () => canopyGeo.dispose(), [canopyGeo]);

  useEffect(() => {
    const pad = padRef.current;
    const canopy = canopyRef.current;
    if (!pad || !canopy || stations.length === 0) return;

    pad.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 10000);
    canopy.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 10000);

    const dummy = new THREE.Object3D();
    for (let i = 0; i < stations.length; i++) {
      const st = stations[i];
      if (!st) continue;
      const isSelected = st.id === selectedStationId;
      const isBus = st.kind === "bus_terminal";
      const scale = isBus ? 1.75 : isSelected ? 1.35 : 1.0;

      dummy.position.set(st.x, 0, -st.y);
      dummy.scale.set(scale, 1, scale);
      dummy.updateMatrix();
      pad.setMatrixAt(i, dummy.matrix);
      canopy.setMatrixAt(i, dummy.matrix);

      const c = isSelected
        ? STATION_COLORS.selected
        : isBus
          ? STATION_COLORS.busTerminal
          : st.isOfficial
            ? STATION_COLORS.officialBay
            : STATION_COLORS.informalBay;
      pad.setColorAt(i, c);
      canopy.setColorAt(i, c);
    }

    pad.instanceMatrix.needsUpdate = true;
    canopy.instanceMatrix.needsUpdate = true;
    if (pad.instanceColor) pad.instanceColor.needsUpdate = true;
    if (canopy.instanceColor) canopy.instanceColor.needsUpdate = true;
  }, [stations, selectedStationId]);

  if (stations.length === 0) return null;

  const handlePointerDown = (e: ThreeEvent<PointerEvent>) => {
    pointerDownPos.current = { x: e.clientX, y: e.clientY };
  };

  const handleClick = (e: ThreeEvent<MouseEvent>) => {
    e.stopPropagation();
    const down = pointerDownPos.current;
    if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) return;
    if (e.instanceId === undefined) return;
    const st = stations[e.instanceId];
    if (st) onSelectStation(st.id);
  };

  return (
    <>
      <instancedMesh
        ref={padRef}
        args={[padGeo, undefined, stations.length]}
        frustumCulled={false}
        onPointerDown={handlePointerDown}
        onClick={handleClick}
      >
        <meshStandardMaterial color="#ffffff" roughness={0.75} metalness={0.05} />
      </instancedMesh>
      <instancedMesh
        ref={canopyRef}
        args={[canopyGeo, undefined, stations.length]}
        frustumCulled={false}
        onPointerDown={handlePointerDown}
        onClick={handleClick}
      >
        <meshStandardMaterial color="#ffffff" roughness={0.6} metalness={0.1} />
      </instancedMesh>
    </>
  );
}
