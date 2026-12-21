/**
 * Procedural flat-shaded multi-part maquette 3D geometries for all 6 Naga vehicle classes
 * plus curbside parked cars, modeled directly after the user's 5 local reference photos.
 *
 * Local coordinate convention (right-handed [Forward, Up, Right] basis):
 * - +X = Forward (hood / windshield / headlight)
 * - +Y = Up (y = 0 rests flush on road surface)
 * - +Z = Right (curb / sidecar side)
 *
 * Every model bakes clean vertex colors into a single merged BufferGeometry so each vehicle class
 * renders in 1 GPU InstancedMesh draw call (6 draw calls total for all 1,000 active vehicles).
 */

import { VehicleTypeCode } from "@naga/sim-core";
import * as THREE from "three";

interface ColoredBoxPart {
  readonly sx: number;
  readonly sy: number;
  readonly sz: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly color: string;
}

function mergeColoredParts(parts: readonly ColoredBoxPart[]): THREE.BufferGeometry {
  const geoms: THREE.BufferGeometry[] = [];
  const colors: THREE.Color[] = [];
  let totalVerts = 0;

  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (!p) continue;
    const box = new THREE.BoxGeometry(p.sx, p.sy, p.sz);
    box.translate(p.x, p.y, p.z);
    const nonIdx = box.toNonIndexed();
    box.dispose();
    const pos = nonIdx.getAttribute("position") as THREE.BufferAttribute;
    totalVerts += pos.count;
    geoms.push(nonIdx);
    colors.push(new THREE.Color(p.color));
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const vertColors = new Float32Array(totalVerts * 3);
  let vertOffset = 0;

  for (let i = 0; i < geoms.length; i++) {
    const g = geoms[i];
    const c = colors[i];
    if (!g || !c) continue;
    const pos = g.getAttribute("position") as THREE.BufferAttribute;
    const norm = g.getAttribute("normal") as THREE.BufferAttribute;
    positions.set(pos.array, vertOffset * 3);
    normals.set(norm.array, vertOffset * 3);
    for (let v = 0; v < pos.count; v++) {
      const idx = (vertOffset + v) * 3;
      vertColors[idx] = c.r;
      vertColors[idx + 1] = c.g;
      vertColors[idx + 2] = c.b;
    }
    vertOffset += pos.count;
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  merged.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  merged.setAttribute("color", new THREE.BufferAttribute(vertColors, 3));
  merged.computeBoundingSphere();
  return merged;
}

/** Car (4.4 x 1.8 x 1.5 m): cobalt blue sedan with recessed hood and dark cabin window band. */
export function buildCarGeometry(): THREE.BufferGeometry {
  return mergeColoredParts([
    // Lower chassis
    { sx: 4.35, sy: 0.72, sz: 1.78, x: 0, y: 0.44, z: 0, color: "#2563eb" },
    // Dark glass band
    { sx: 2.35, sy: 0.46, sz: 1.56, x: -0.22, y: 1.0, z: 0, color: "#1e293b" },
    // Roof cap
    { sx: 2.05, sy: 0.22, sz: 1.52, x: -0.26, y: 1.32, z: 0, color: "#3b82f6" },
    // Dark bumpers / wheel line
    { sx: 4.42, sy: 0.16, sz: 1.82, x: 0, y: 0.14, z: 0, color: "#1e293b" },
  ]);
}

/**
 * Philippine Jeepney (6.8 x 2.0 x 2.35 m, based on Photo 1):
 * Protruding crimson front hood & silver bumper, yellow signboard visor above windshield,
 * long stainless-and-crimson passenger body, open dark side window band, and light roof.
 */
export function buildJeepneyGeometry(): THREE.BufferGeometry {
  return mergeColoredParts([
    // Front chrome/silver bumper
    { sx: 0.28, sy: 0.34, sz: 1.96, x: 3.26, y: 0.36, z: 0, color: "#cbd5e1" },
    // Protruding front engine hood (crimson)
    { sx: 1.65, sy: 0.92, sz: 1.62, x: 2.42, y: 0.78, z: 0, color: "#dc2626" },
    // Front wheel fenders (crimson)
    { sx: 1.15, sy: 0.45, sz: 1.96, x: 2.35, y: 0.56, z: 0, color: "#ef4444" },
    // Lower long passenger cabin body (stainless steel + red lower stripe)
    { sx: 4.95, sy: 0.95, sz: 1.94, x: -0.82, y: 0.78, z: 0, color: "#94a3b8" },
    { sx: 4.98, sy: 0.32, sz: 1.98, x: -0.82, y: 0.42, z: 0, color: "#dc2626" },
    // Dark windshield & open side passenger windows
    { sx: 4.88, sy: 0.74, sz: 1.88, x: -0.78, y: 1.6, z: 0, color: "#1e293b" },
    // Iconic golden/yellow front route signboard visor
    { sx: 0.44, sy: 0.36, sz: 1.94, x: 1.56, y: 2.08, z: 0, color: "#facc15" },
    // Long white/crimson roof deck
    { sx: 5.05, sy: 0.24, sz: 1.96, x: -0.85, y: 2.1, z: 0, color: "#f8fafc" },
    { sx: 4.8, sy: 0.12, sz: 1.86, x: -0.85, y: 2.26, z: 0, color: "#dc2626" },
  ]);
}

/**
 * Provincial / CBD Coach Bus (11.2 x 2.45 x 3.2 m, based on Photo 2):
 * Long sleek red high-deck coach, panoramic dark tinted window strip, rooftop AC pod.
 */
export function buildBusGeometry(): THREE.BufferGeometry {
  return mergeColoredParts([
    // Lower baggage deck & skirt (deep crimson)
    { sx: 11.15, sy: 1.28, sz: 2.42, x: 0, y: 0.84, z: 0, color: "#b91c1c" },
    // Dark chassis / wheel skirt
    { sx: 11.2, sy: 0.24, sz: 2.46, x: 0, y: 0.22, z: 0, color: "#1e293b" },
    // Silver beltline trim
    { sx: 11.18, sy: 0.12, sz: 2.46, x: 0, y: 1.5, z: 0, color: "#e2e8f0" },
    // Panoramic tinted glass band & tall front windshield
    { sx: 10.95, sy: 1.12, sz: 2.44, x: 0.04, y: 2.1, z: 0, color: "#0f172a" },
    // Red roof crown
    { sx: 11.1, sy: 0.34, sz: 2.4, x: 0, y: 2.82, z: 0, color: "#dc2626" },
    // Rooftop AC pod
    { sx: 3.1, sy: 0.26, sz: 1.45, x: -0.6, y: 3.1, z: 0, color: "#f1f5f9" },
  ]);
}

/**
 * Naga Sidecar Tricycle (2.6 x 1.45 x 1.75 m, based on Photo 3):
 * Left motorcycle + rider (`-Z`) paired with bright yellow enclosed sidecar (`+Z`)
 * and extended bright blue canopy roof.
 */
export function buildTricycleGeometry(): THREE.BufferGeometry {
  return mergeColoredParts([
    // Left motorcycle body & wheels (-Z side)
    { sx: 2.15, sy: 0.65, sz: 0.36, x: 0.05, y: 0.42, z: -0.46, color: "#1e293b" },
    // Driver torso + blue shirt (-Z)
    { sx: 0.52, sy: 0.65, sz: 0.42, x: -0.15, y: 1.05, z: -0.46, color: "#1d4ed8" },
    // Yellow passenger sidecar lower cab (+Z side)
    { sx: 1.75, sy: 0.72, sz: 0.82, x: -0.08, y: 0.56, z: 0.26, color: "#eab308" },
    // Blue sidecar fender & trim
    { sx: 1.8, sy: 0.2, sz: 0.88, x: -0.08, y: 0.24, z: 0.26, color: "#2563eb" },
    // Sidecar windshield & open cab interior
    { sx: 1.58, sy: 0.58, sz: 0.76, x: -0.1, y: 1.2, z: 0.26, color: "#1e293b" },
    // Yellow sidecar front pillar frame
    { sx: 0.22, sy: 0.64, sz: 0.82, x: 0.72, y: 1.2, z: 0.26, color: "#facc15" },
    // Extended blue canopy roof spanning both sidecar & driver
    { sx: 1.98, sy: 0.16, sz: 1.42, x: -0.08, y: 1.66, z: -0.02, color: "#2563eb" },
  ]);
}

/**
 * Naga Electric E-Trike (2.7 x 1.35 x 1.75 m, based on Photo 4):
 * Compact rounded green lower skirt + crisp white upper frame/canopy & dark open cab.
 */
export function buildETrikeGeometry(): THREE.BufferGeometry {
  return mergeColoredParts([
    // Green lower body skirt & nose bumper
    { sx: 2.65, sy: 0.64, sz: 1.32, x: 0, y: 0.46, z: 0, color: "#16a34a" },
    // White front cowl & rear body pillars
    { sx: 0.52, sy: 0.48, sz: 1.28, x: 0.98, y: 0.92, z: 0, color: "#f8fafc" },
    { sx: 0.65, sy: 0.85, sz: 1.28, x: -0.96, y: 1.15, z: 0, color: "#f8fafc" },
    // Dark windshield & open passenger seating bay
    { sx: 1.55, sy: 0.78, sz: 1.16, x: 0.05, y: 1.18, z: 0, color: "#1e293b" },
    // White roof canopy with green side stripe
    { sx: 2.38, sy: 0.18, sz: 1.3, x: -0.06, y: 1.66, z: 0, color: "#f8fafc" },
    { sx: 2.25, sy: 0.12, sz: 1.34, x: -0.06, y: 0.22, z: 0, color: "#15803d" },
  ]);
}

/**
 * Motorcycle / Scooter + Rider (2.0 x 0.8 x 1.15 m, based on Photo 5):
 * Slim dark chassis, bright red/amber front fairing, upright rider + high-visibility helmet.
 */
export function buildMotorcycleGeometry(): THREE.BufferGeometry {
  return mergeColoredParts([
    // Narrow chassis & tires
    { sx: 1.92, sy: 0.48, sz: 0.34, x: 0, y: 0.34, z: 0, color: "#1e293b" },
    // Front fairing & handlebars (red/crimson scooter nose)
    { sx: 0.54, sy: 0.58, sz: 0.64, x: 0.52, y: 0.68, z: 0, color: "#ef4444" },
    // Rider jacket/torso
    { sx: 0.56, sy: 0.54, sz: 0.48, x: -0.18, y: 0.88, z: 0, color: "#334155" },
    // High-visibility amber helmet (stands out sharply while side-filtering!)
    { sx: 0.36, sy: 0.34, sz: 0.36, x: -0.12, y: 1.3, z: 0, color: "#f59e0b" },
  ]);
}

/** Parked curbside vehicle (4.4 x 1.8 x 1.5 m): muted slate/stone sedan so curb obstacles read clearly. */
export function buildParkedCarGeometry(momentaryHazard: boolean): THREE.BufferGeometry {
  const parts: ColoredBoxPart[] = [
    {
      sx: 4.35,
      sy: 0.72,
      sz: 1.78,
      x: 0,
      y: 0.44,
      z: 0,
      color: momentaryHazard ? "#64748b" : "#78716c",
    },
    { sx: 2.32, sy: 0.46, sz: 1.56, x: -0.22, y: 1.0, z: 0, color: "#1e293b" },
    {
      sx: 2.02,
      sy: 0.22,
      sz: 1.52,
      x: -0.26,
      y: 1.32,
      z: 0,
      color: momentaryHazard ? "#94a3b8" : "#a8a29e",
    },
    { sx: 4.42, sy: 0.16, sz: 1.82, x: 0, y: 0.14, z: 0, color: "#1e293b" },
  ];
  if (momentaryHazard) {
    // Crisp amber hazard roof indicator on temporary drop-off / delivery stops
    parts.push({ sx: 0.55, sy: 0.18, sz: 0.55, x: -0.2, y: 1.52, z: 0, color: "#f59e0b" });
  }
  return mergeColoredParts(parts);
}

export function buildVehicleGeometryForClass(type: VehicleTypeCode): THREE.BufferGeometry {
  switch (type) {
    case VehicleTypeCode.Car:
      return buildCarGeometry();
    case VehicleTypeCode.Motorcycle:
      return buildMotorcycleGeometry();
    case VehicleTypeCode.Jeepney:
      return buildJeepneyGeometry();
    case VehicleTypeCode.Tricycle:
      return buildTricycleGeometry();
    case VehicleTypeCode.ETrike:
      return buildETrikeGeometry();
    case VehicleTypeCode.Bus:
      return buildBusGeometry();
  }
}
