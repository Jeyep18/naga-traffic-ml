/**
 * Models for the six Naga vehicle classes, built in code to the simulation's exact footprints.
 *
 * Axes: +X forward, +Y up (0 = road surface), +Z right (curb side, where a tricycle's sidecar sits).
 * Every class has three detail levels sharing one silhouette, so swapping them is hard to notice.
 */

import { VEHICLE_PROFILES, VehicleTypeCode } from "@naga/sim-core";
import * as THREE from "three";
import { toCreasedNormals } from "three/examples/jsm/utils/BufferGeometryUtils.js";

/** What a surface is made of. The vehicle material reads this per vertex. */
export const PART = {
  fixed: 0,
  /** Takes the per-vehicle paint color. */
  paint: 1,
  glass: 2,
  chrome: 3,
  headlight: 4,
  tailLight: 5,
  /** Rolls with the distance travelled. */
  wheel: 6,
  turnSignal: 7,
} as const;

/** 0 = close-up, 1 = street, 2 = far. */
export type DetailLevel = 0 | 1 | 2;
export const DETAIL_LEVELS: readonly DetailLevel[] = [0, 1, 2];

type P2 = readonly [number, number];

class ModelBuilder {
  private readonly pos: number[] = [];
  private readonly nor: number[] = [];
  private readonly col: number[] = [];
  private readonly part: number[] = [];
  private readonly hub: number[] = [];

  constructor(readonly detail: DetailLevel) {}

  /** Add a shape if it belongs in this detail level (`upTo` = coarsest level that keeps it). */
  add(
    geo: THREE.BufferGeometry,
    color: string,
    part: number,
    upTo: DetailLevel,
    hub: P2 = [0, 0],
  ): void {
    if (this.detail > upTo) {
      geo.dispose();
      return;
    }
    const flat = geo.index ? geo.toNonIndexed() : geo;
    const p = flat.getAttribute("position");
    const n = flat.getAttribute("normal");
    const c = new THREE.Color(color);
    for (let i = 0; i < p.count; i++) {
      this.pos.push(p.getX(i), p.getY(i), p.getZ(i));
      this.nor.push(n.getX(i), n.getY(i), n.getZ(i));
      this.col.push(c.r, c.g, c.b);
      this.part.push(part);
      this.hub.push(hub[0], hub[1]);
    }
    flat.dispose();
    geo.dispose();
  }

  box(
    size: readonly [number, number, number],
    at: readonly [number, number, number],
    color: string,
    part: number = PART.fixed,
    upTo: DetailLevel = 0,
    tilt = 0,
  ): void {
    const g = new THREE.BoxGeometry(...size);
    if (tilt !== 0) g.rotateZ(tilt);
    g.translate(...at);
    this.add(g, color, part, upTo);
  }

  /**
   * Side profile pulled across the vehicle's width with rounded edges. `taper` narrows it per meter
   * above `taperFrom`, giving cabins their inward lean.
   */
  profile(
    points: readonly P2[],
    width: number,
    z: number,
    color: string,
    part: number,
    upTo: DetailLevel,
    opts: { bevel?: number; taper?: number; taperFrom?: number } = {},
  ): void {
    const { taper = 0, taperFrom = 0 } = opts;
    const bevel = this.detail === 0 ? (opts.bevel ?? 0.05) : 0;
    const shape = new THREE.Shape();
    points.forEach(([x, y], i) => (i === 0 ? shape.moveTo(x, y) : shape.lineTo(x, y)));
    shape.closePath();
    const g = new THREE.ExtrudeGeometry(shape, {
      depth: Math.max(0.01, width - bevel * 2),
      bevelEnabled: bevel > 0,
      bevelThickness: bevel,
      bevelSize: bevel,
      bevelOffset: -bevel,
      bevelSegments: 2,
      curveSegments: 6,
    });
    g.translate(0, 0, -width / 2 + bevel);
    if (taper > 0) {
      const p = g.getAttribute("position");
      for (let i = 0; i < p.count; i++) {
        p.setZ(i, p.getZ(i) * (1 - taper * Math.max(0, p.getY(i) - taperFrom)));
      }
      g.computeVertexNormals();
    }
    g.translate(0, 0, z);
    // Panels blend into each other like pressed steel; real corners stay sharp.
    this.add(this.detail === 0 ? toCreasedNormals(g, 0.75) : g, color, part, upTo);
  }

  /** Dark, round-topped wheel well on the outside of a body panel. */
  arch(x: number, z: number, wheelRadius: number, bottom: number): void {
    const r = wheelRadius * 1.17;
    const shape = new THREE.Shape();
    shape.moveTo(x + r, bottom);
    shape.absarc(x, wheelRadius, r, 0, Math.PI, false);
    shape.lineTo(x - r, bottom);
    shape.closePath();
    const g = new THREE.ExtrudeGeometry(shape, {
      depth: 0.012,
      bevelEnabled: false,
      curveSegments: this.detail === 0 ? 14 : 5,
    });
    g.translate(0, 0, z - 0.006);
    this.add(g, "#0c0d0e", PART.fixed, 1);
  }

  wheel(x: number, z: number, radius: number, width: number, rim = "#a8adb0"): void {
    if (this.detail === 2) return;
    const sides = this.detail === 0 ? 20 : 9;
    const hub: P2 = [x, radius];
    const tire = new THREE.CylinderGeometry(radius, radius, width, sides);
    tire.rotateX(Math.PI / 2);
    tire.translate(x, radius, z);
    this.add(tire, "#17181a", PART.wheel, 1, hub);
    if (this.detail > 0) return;
    const outer = Math.sign(z) || 1;
    for (const side of z === 0 ? [1, -1] : [outer]) {
      const face = z + side * (width / 2 + 0.006);
      const disc = new THREE.CylinderGeometry(radius * 0.6, radius * 0.6, 0.012, 18);
      disc.rotateX(Math.PI / 2);
      disc.translate(x, radius, face);
      this.add(disc, "#33363a", PART.wheel, 0, hub);
      for (let i = 0; i < 5; i++) {
        const spoke = new THREE.BoxGeometry(radius * 0.52, radius * 0.17, 0.02);
        spoke.translate(radius * 0.29, 0, 0);
        spoke.rotateZ((i / 5) * Math.PI * 2);
        spoke.translate(x, radius, face + side * 0.008);
        this.add(spoke, rim, PART.wheel, 0, hub);
      }
    }
  }

  tube(
    a: THREE.Vector3Tuple,
    b: THREE.Vector3Tuple,
    r: number,
    color: string,
    part: number = PART.fixed,
    upTo: DetailLevel = 0,
  ): void {
    const from = new THREE.Vector3(...a);
    const to = new THREE.Vector3(...b);
    const g = new THREE.CylinderGeometry(r, r, from.distanceTo(to), this.detail === 0 ? 7 : 4);
    g.applyQuaternion(
      new THREE.Quaternion().setFromUnitVectors(
        new THREE.Vector3(0, 1, 0),
        to.clone().sub(from).normalize(),
      ),
    );
    g.translate((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2);
    this.add(g, color, part, upTo);
  }

  ball(
    at: THREE.Vector3Tuple,
    size: THREE.Vector3Tuple,
    color: string,
    part: number,
    upTo: DetailLevel,
  ): void {
    const g =
      this.detail === 0 ? new THREE.SphereGeometry(1, 12, 8) : new THREE.IcosahedronGeometry(1, 0);
    g.scale(...size);
    g.translate(...at);
    this.add(g, color, part, upTo);
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute("aPart", new THREE.Float32BufferAttribute(this.part, 1));
    g.setAttribute("aHub", new THREE.Float32BufferAttribute(this.hub, 2));
    g.computeBoundingBox();
    g.computeBoundingSphere();
    return g;
  }
}

const DARK = "#1b1d20";
const RUBBER = "#26282b";
const GLASS = "#11181d";
const HANDLEBAR_Y = 1.02;

function car(m: ModelBuilder): void {
  const far = m.detail === 2;
  // Sedan: bonnet, cabin and boot in one side profile.
  m.profile(
    [
      [2.02, 0.2],
      [2.17, 0.36],
      [2.18, 0.58],
      [2.08, 0.72],
      [1.6, 0.86],
      [0.92, 0.95],
      [-1.5, 1.0],
      [-2.06, 0.98],
      [-2.17, 0.8],
      [-2.18, 0.4],
      [-2.05, 0.2],
    ],
    1.76,
    0,
    "#ffffff",
    PART.paint,
    2,
    { bevel: 0.07 },
  );
  m.profile(
    [
      [1.05, 0.92],
      [0.28, 1.4],
      [-0.1, 1.45],
      [-0.95, 1.44],
      [-1.78, 0.98],
    ],
    1.62,
    0,
    GLASS,
    PART.glass,
    2,
    { bevel: 0.05, taper: 0.34, taperFrom: 0.95 },
  );
  m.profile(
    [
      [0.3, 1.4],
      [0.02, 1.47],
      [-0.45, 1.5],
      [-0.92, 1.48],
      [-1.12, 1.4],
    ],
    far ? 1.4 : 1.38,
    0,
    "#ffffff",
    PART.paint,
    2,
    { bevel: 0.03 },
  );
  for (const s of [1, -1]) {
    // Roof pillars between the windows.
    m.tube([-0.36, 0.95, s * 0.79], [-0.4, 1.44, s * 0.68], 0.03, "#ffffff", PART.paint);
    m.tube([1.02, 0.94, s * 0.79], [0.28, 1.42, s * 0.68], 0.028, "#ffffff", PART.paint);
    m.tube([-1.7, 1.0, s * 0.78], [-0.98, 1.44, s * 0.68], 0.04, "#ffffff", PART.paint);
    m.box([0.26, 0.11, 0.4], [2.03, 0.65, s * 0.61], "#f4f6f4", PART.headlight, 2);
    m.box([0.1, 0.13, 0.38], [-2.125, 0.8, s * 0.62], "#7a0f0f", PART.tailLight, 2);
    m.box([0.1, 0.07, 0.16], [2.1, 0.5, s * 0.72], "#a85a10", PART.turnSignal, 0);
    m.box([0.1, 0.05, 0.14], [-2.14, 0.68, s * 0.72], "#a85a10", PART.turnSignal, 0);
    m.box([0.16, 0.12, 0.07], [0.78, 1.02, s * 0.865], "#ffffff", PART.paint, 0);
    m.box([0.16, 0.03, 0.02], [0.1, 0.82, s * 0.885], "#8d9194", PART.chrome, 0);
    m.box([0.16, 0.03, 0.02], [-0.85, 0.84, s * 0.885], "#8d9194", PART.chrome, 0);
    m.box([2.0, 0.1, 0.03], [0, 0.26, s * 0.875], RUBBER, PART.fixed, 0);
    m.arch(1.32, s * 0.882, 0.32, 0.2);
    m.arch(-1.35, s * 0.882, 0.32, 0.2);
    m.wheel(1.32, s * 0.81, 0.32, 0.17);
    m.wheel(-1.35, s * 0.81, 0.32, 0.17);
  }
  m.box([0.06, 0.16, 0.95], [2.165, 0.45, 0], DARK, PART.fixed, 1);
  m.box([0.03, 0.12, 0.42], [2.185, 0.3, 0], "#d8d8d2", PART.fixed, 0);
  m.box([0.03, 0.13, 0.42], [-2.185, 0.58, 0], "#d8d8d2", PART.fixed, 0);
}

function jeepney(m: ModelBuilder): void {
  const chrome = "#c3c8cb";
  // Long passenger body with open sides: lower panels, posts, then the roof.
  m.box([4.75, 0.72, 1.9], [-0.98, 0.86, 0], "#ffffff", PART.paint, 2);
  m.box([4.77, 0.2, 1.92], [-0.98, 1.0, 0], chrome, PART.chrome, 1);
  m.box([4.77, 0.05, 1.93], [-0.98, 0.72, 0], "#d9a520", PART.fixed, 0);
  m.box([4.6, 0.72, 1.7], [-1.02, 1.56, 0], "#0e0f11", PART.fixed, 2);
  m.profile(
    [
      [1.72, 1.9],
      [1.62, 2.12],
      [1.3, 2.22],
      [-3.2, 2.22],
      [-3.38, 2.12],
      [-3.38, 1.92],
    ],
    1.98,
    0,
    "#ffffff",
    PART.paint,
    2,
    { bevel: 0.06 },
  );
  // Signboard above the windshield.
  m.box([0.14, 0.24, 1.5], [1.64, 2.08, 0], "#e8c02c", PART.fixed, 2);
  m.box([0.02, 0.12, 1.1], [1.72, 2.08, 0], "#7a1f16", PART.fixed, 0);
  // Bonnet, fenders and the tall chrome grille.
  m.profile(
    [
      [3.16, 0.52],
      [3.18, 1.12],
      [2.95, 1.2],
      [1.35, 1.28],
      [1.35, 0.52],
    ],
    1.18,
    0,
    "#ffffff",
    PART.paint,
    2,
    { bevel: 0.07 },
  );
  m.box([0.06, 0.52, 0.86], [3.2, 0.86, 0], chrome, PART.chrome, 1);
  for (let i = -3; i <= 3; i++)
    m.box([0.03, 0.46, 0.05], [3.24, 0.86, i * 0.12], DARK, PART.fixed, 0);
  m.box([0.2, 0.2, 1.9], [3.3, 0.45, 0], chrome, PART.chrome, 2);
  // Split windshield.
  m.box([0.05, 0.56, 1.66], [1.5, 1.58, 0], GLASS, PART.glass, 1, 0.16);
  m.box([0.07, 0.6, 0.06], [1.52, 1.58, 0], chrome, PART.chrome, 0, 0.16);
  for (const s of [1, -1]) {
    m.profile(
      [
        [3.1, 0.5],
        [2.95, 0.84],
        [2.6, 0.96],
        [2.2, 0.92],
        [1.8, 0.62],
        [1.3, 0.5],
      ],
      0.36,
      s * 0.78,
      "#ffffff",
      PART.paint,
      1,
      { bevel: 0.05 },
    );
    for (const x of [-3.24, -2.3, -1.36, -0.42, 0.52, 1.38]) {
      m.box([0.09, 0.76, 0.05], [x, 1.57, s * 0.92], chrome, PART.chrome, 1);
    }
    // Rolled-up rain curtains, benches and a grab rail.
    m.box([4.5, 0.1, 0.05], [-0.98, 1.88, s * 0.93], "#c8b27c", PART.fixed, 0);
    m.box([4.1, 0.12, 0.4], [-1.2, 1.22, s * 0.62], "#7a2d22", PART.fixed, 0);
    m.ball([3.22, 0.98, s * 0.56], [0.06, 0.13, 0.13], "#f6f4ea", PART.headlight, 1);
    m.box([0.06, 0.1, 0.12], [3.2, 0.74, s * 0.66], "#a85a10", PART.turnSignal, 0);
    m.box([0.06, 0.18, 0.16], [-3.38, 0.82, s * 0.8], "#7a0f0f", PART.tailLight, 2);
    m.box([0.14, 0.18, 0.05], [1.7, 1.5, s * 0.965], chrome, PART.chrome, 0);
    m.wheel(2.3, s * 0.78, 0.38, 0.22, chrome);
    m.wheel(-2.2, s * 0.8, 0.38, 0.26, chrome);
  }
  // Rear step and dark doorway.
  m.box([0.02, 1.2, 0.72], [-3.365, 1.32, 0], "#0a0b0c", PART.fixed, 1);
  m.box([0.2, 0.06, 0.8], [-3.3, 0.42, 0], chrome, PART.chrome, 0);
  // Roof rack.
  for (const s of [1, -1])
    m.tube([0.8, 2.32, s * 0.72], [-3.1, 2.32, s * 0.72], 0.02, chrome, PART.chrome);
  for (const x of [0.6, -0.6, -1.8, -3.0])
    m.tube([x, 2.32, -0.72], [x, 2.32, 0.72], 0.016, chrome, PART.chrome);
}

function bus(m: ModelBuilder): void {
  m.profile(
    [
      [5.42, 0.36],
      [5.56, 0.7],
      [5.54, 1.3],
      [5.36, 2.72],
      [5.1, 2.98],
      [-5.35, 3.0],
      [-5.55, 2.8],
      [-5.58, 0.7],
      [-5.5, 0.36],
    ],
    2.4,
    0,
    "#ffffff",
    PART.paint,
    2,
    { bevel: 0.1 },
  );
  // Windshield follows the raked nose.
  m.box([0.06, 1.42, 2.16], [5.445, 1.98, 0], GLASS, PART.glass, 2, 0.12);
  m.box([0.05, 0.22, 1.5], [5.4, 2.72, 0], "#111315", PART.fixed, 0, 0.12);
  m.box([0.05, 0.9, 1.9], [-5.56, 2.1, 0], GLASS, PART.glass, 1);
  for (const s of [1, -1]) {
    m.box([10.1, 0.98, 0.04], [-0.2, 2.08, s * 1.195], GLASS, PART.glass, 2);
    for (let i = 0; i < 7; i++)
      m.box([0.05, 0.98, 0.02], [4.0 - i * 1.4, 2.08, s * 1.218], DARK, PART.fixed, 0);
    m.box([10.6, 0.09, 0.03], [-0.1, 1.45, s * 1.205], "#d5d8da", PART.chrome, 1);
    m.profile(
      [
        [4.6, 0.75],
        [1.2, 1.3],
        [-5.3, 1.3],
        [-5.3, 1.08],
        [1.4, 1.05],
        [4.2, 0.62],
      ],
      0.02,
      s * 1.212,
      "#e9e4d8",
      PART.fixed,
      1,
      { bevel: 0 },
    );
    for (let i = 0; i < 4; i++)
      m.box([0.02, 0.5, 0.02], [1.6 - i * 1.15, 0.72, s * 1.206], "#3a0d0d", PART.fixed, 0);
    m.box([0.1, 0.2, 0.42], [5.52, 0.82, s * 0.86], "#f6f8f8", PART.headlight, 2);
    m.box([0.06, 0.08, 0.3], [5.54, 0.64, s * 0.9], "#a85a10", PART.turnSignal, 0);
    m.box([0.05, 0.5, 0.2], [-5.58, 1.15, s * 1.0], "#7a0f0f", PART.tailLight, 2);
    m.box([0.1, 0.36, 0.12], [5.35, 2.3, s * 1.2], DARK, PART.fixed, 0);
    for (const x of [3.55, -3.3]) {
      m.arch(x, s * 1.208, 0.48, 0.32);
      m.wheel(x, s * 1.09, 0.48, 0.26);
    }
  }
  // Curb-side door.
  m.box([0.86, 2.0, 0.03], [4.75, 1.42, 1.206], "#1a2126", PART.glass, 1);
  m.box([3.2, 0.2, 1.6], [-0.6, 3.08, 0], "#dfe2e2", PART.fixed, 2);
  m.box([1.2, 0.18, 1.4], [3.2, 3.07, 0], "#dfe2e2", PART.fixed, 1);
}

/** Rider sitting at (x, y) on a motorcycle seat. */
function rider(
  m: ModelBuilder,
  x: number,
  y: number,
  z: number,
  shirt: number,
  helmet: string,
): void {
  const denim = "#2c3646";
  const skin = "#8a5a3c";
  const torso = new THREE.CapsuleGeometry(0.165, 0.32, 3, m.detail === 0 ? 10 : 5);
  torso.scale(0.85, 1, 1.15);
  torso.rotateZ(-0.18);
  torso.translate(x + 0.04, y + 0.32, z);
  m.add(torso, "#5b6470", shirt, 2);
  m.ball([x + 0.13, y + 0.75, z], [0.15, 0.155, 0.14], helmet, PART.fixed, 2);
  m.box([0.05, 0.1, 0.2], [x + 0.25, y + 0.75, z], "#0d1012", PART.glass, 0);
  for (const s of [1, -1]) {
    m.tube([x + 0.06, y + 0.5, z + s * 0.19], [x + 0.3, y + 0.25, z + s * 0.29], 0.045, skin);
    m.tube([x + 0.3, y + 0.25, z + s * 0.29], [x + 0.65, HANDLEBAR_Y, z + s * 0.27], 0.038, skin);
    m.tube(
      [x, y + 0.06, z + s * 0.1],
      [x + 0.4, y - 0.02, z + s * 0.17],
      0.07,
      denim,
      PART.fixed,
      1,
    );
    m.tube(
      [x + 0.4, y - 0.02, z + s * 0.17],
      [x + 0.28, y - 0.42, z + s * 0.17],
      0.055,
      denim,
      PART.fixed,
      1,
    );
    m.box([0.24, 0.07, 0.09], [x + 0.34, y - 0.46, z + s * 0.17], "#1b1b1b");
  }
}

/** Underbone motorcycle, about 1.95 m long. */
function bike(m: ModelBuilder, z: number, paint: number): void {
  m.wheel(0.66, z, 0.29, 0.1);
  m.wheel(-0.62, z, 0.29, 0.11);
  m.profile(
    [
      [0.5, 0.86],
      [0.42, 0.98],
      [0.3, 0.86],
      [0.1, 0.58],
      [-0.12, 0.6],
      [-0.3, 0.74],
      [-0.86, 0.86],
      [-0.9, 0.74],
      [-0.5, 0.5],
      [-0.3, 0.34],
      [0.2, 0.32],
      [0.42, 0.55],
    ],
    0.24,
    z,
    "#ffffff",
    paint,
    2,
    { bevel: 0.04 },
  );
  m.box([0.72, 0.09, 0.25], [-0.38, 0.83, z], DARK, PART.fixed, 1, -0.06);
  m.box([0.4, 0.28, 0.24], [0, 0.36, z], "#3f4347", PART.fixed, 1);
  m.tube([0.66, 0.3, z + 0.08], [0.42, 0.95, z + 0.07], 0.025, "#9a9ea1", PART.chrome);
  m.tube([0.66, 0.3, z - 0.08], [0.42, 0.95, z - 0.07], 0.025, "#9a9ea1", PART.chrome);
  m.tube([-0.2, 0.3, z + 0.17], [-0.85, 0.38, z + 0.17], 0.045, "#8d9194", PART.chrome);
  m.tube([0.36, HANDLEBAR_Y, z - 0.37], [0.36, HANDLEBAR_Y, z + 0.37], 0.02, DARK, PART.fixed, 1);
  m.box([0.34, 0.05, 0.13], [0.68, 0.6, z], "#ffffff", paint, 0);
  m.box([0.08, 0.13, 0.17], [0.53, 0.9, z], "#f6f4ea", PART.headlight, 1);
  m.box([0.05, 0.08, 0.14], [-0.91, 0.79, z], "#7a0f0f", PART.tailLight, 1);
}

function motorcycle(m: ModelBuilder): void {
  bike(m, 0, PART.paint);
  rider(m, -0.3, 0.86, 0, PART.fixed, "#c9cdd0");
}

function tricycle(m: ModelBuilder): void {
  // Motorcycle on the left, passenger sidecar on the curb side, one roof over both.
  bike(m, -0.44, PART.fixed);
  rider(m, -0.3, 0.7, -0.44, PART.fixed, "#30343a");
  m.profile(
    [
      [1.12, 0.36],
      [1.2, 0.62],
      [0.92, 0.98],
      [0.3, 1.0],
      [-0.98, 1.0],
      [-1.08, 0.8],
      [-1.02, 0.34],
    ],
    0.88,
    0.26,
    "#ffffff",
    PART.paint,
    2,
    { bevel: 0.06 },
  );
  m.box([1.7, 0.09, 0.9], [-0.05, 0.6, 0.26], "#d6dadb", PART.chrome, 1);
  m.box([1.5, 0.62, 0.74], [-0.2, 1.28, 0.26], "#101214", PART.fixed, 2);
  m.box([0.03, 0.52, 0.76], [0.74, 1.28, 0.26], GLASS, PART.glass, 1, 0.3);
  m.box([0.5, 0.14, 0.7], [-0.6, 1.06, 0.26], "#7a2d22", PART.fixed, 0);
  for (const [x, z] of [
    [0.62, 0.67],
    [0.62, -0.13],
    [-1.0, 0.67],
    [-1.0, -0.13],
    [-0.2, 0.67],
  ] as const) {
    m.box([0.05, 0.72, 0.05], [x, 1.32, z], "#ffffff", PART.paint, 1);
  }
  m.profile(
    [
      [1.02, 1.6],
      [0.9, 1.7],
      [0.2, 1.75],
      [-1.05, 1.74],
      [-1.2, 1.64],
      [-1.18, 1.6],
    ],
    1.4,
    0,
    "#ffffff",
    PART.paint,
    2,
    { bevel: 0.04 },
  );
  m.wheel(-0.3, 0.6, 0.27, 0.11);
  m.box([0.64, 0.06, 0.16], [-0.3, 0.6, 0.63], "#ffffff", PART.paint, 1);
  m.box([0.06, 0.12, 0.14], [1.17, 0.66, 0.48], "#f6f4ea", PART.headlight, 1);
  m.box([0.05, 0.1, 0.14], [-1.08, 0.66, 0.56], "#7a0f0f", PART.tailLight, 1);
}

function eTrike(m: ModelBuilder): void {
  m.profile(
    [
      [1.18, 0.3],
      [1.32, 0.56],
      [1.22, 0.86],
      [0.86, 1.02],
      [0.72, 0.62],
      [-0.2, 0.58],
      [-0.32, 0.86],
      [-1.24, 0.9],
      [-1.32, 0.7],
      [-1.26, 0.3],
    ],
    1.28,
    0,
    "#ffffff",
    PART.paint,
    2,
    { bevel: 0.07 },
  );
  m.box([0.04, 0.62, 1.12], [0.86, 1.28, 0], GLASS, PART.glass, 1, 0.24);
  m.box([1.1, 0.5, 1.04], [-0.72, 1.24, 0], "#14171a", PART.fixed, 2);
  m.box([0.46, 0.12, 1.0], [-0.55, 0.96, 0], "#30343a", PART.fixed, 0);
  m.box([0.4, 0.12, 0.5], [0.15, 0.8, 0], "#30343a", PART.fixed, 0);
  for (const s of [1, -1]) {
    m.tube([0.95, 0.98, s * 0.58], [0.72, 1.62, s * 0.58], 0.028, "#e4e7e6", PART.fixed, 1);
    m.tube([-0.25, 0.86, s * 0.6], [-0.25, 1.62, s * 0.6], 0.025, "#e4e7e6", PART.fixed, 1);
    m.tube([-1.22, 0.86, s * 0.58], [-1.18, 1.62, s * 0.58], 0.03, "#e4e7e6", PART.fixed, 1);
    m.box([0.06, 0.12, 0.2], [1.27, 0.68, s * 0.42], "#f6f8f8", PART.headlight, 1);
    m.box([0.05, 0.14, 0.14], [-1.31, 0.62, s * 0.5], "#7a0f0f", PART.tailLight, 1);
    m.wheel(-0.82, s * 0.56, 0.25, 0.13);
  }
  m.wheel(0.98, 0, 0.25, 0.12);
  m.profile(
    [
      [1.02, 1.6],
      [0.86, 1.69],
      [-1.1, 1.73],
      [-1.3, 1.66],
      [-1.28, 1.6],
    ],
    1.34,
    0,
    "#eceeec",
    PART.fixed,
    2,
    { bevel: 0.04 },
  );
  // Driver, seated in the open front.
  m.ball([0.2, 1.42, 0], [0.11, 0.14, 0.11], "#8a5a3c", PART.fixed, 1);
  m.box([0.24, 0.46, 0.38], [0.14, 1.08, 0], "#4d5a66", PART.fixed, 1);
}

export function buildVehicleGeometry(
  type: VehicleTypeCode,
  detail: DetailLevel,
): THREE.BufferGeometry {
  const m = new ModelBuilder(detail);
  switch (type) {
    case VehicleTypeCode.Car:
      car(m);
      break;
    case VehicleTypeCode.Motorcycle:
      motorcycle(m);
      break;
    case VehicleTypeCode.Jeepney:
      jeepney(m);
      break;
    case VehicleTypeCode.Tricycle:
      tricycle(m);
      break;
    case VehicleTypeCode.ETrike:
      eTrike(m);
      break;
    case VehicleTypeCode.Bus:
      bus(m);
      break;
  }
  const geo = m.build();
  // Mirrors and trim must stay inside the width the simulation keeps clear.
  geo.computeBoundingBox();
  const box = geo.boundingBox;
  const reach = box ? Math.max(-box.min.z, box.max.z) : 0;
  const half = VEHICLE_PROFILES[type].widthM / 2;
  if (reach > half) geo.scale(1, 1, half / reach);
  return geo;
}

const PAINTS: Readonly<Record<VehicleTypeCode, readonly string[]>> = {
  [VehicleTypeCode.Car]: [
    "#d9dbda",
    "#8d9398",
    "#24272b",
    "#b9bcbe",
    "#7d1a1c",
    "#23415f",
    "#c9c4b6",
    "#4b5358",
  ],
  [VehicleTypeCode.Motorcycle]: ["#a01c1c", "#1d1f22", "#1c3f7a", "#c26a12", "#c9cbcb"],
  [VehicleTypeCode.Jeepney]: ["#a3201d", "#1f4c8c", "#22683f", "#c98a12", "#5b2a6b", "#b9bdc0"],
  [VehicleTypeCode.Tricycle]: ["#d99e10", "#1f55a0", "#d99e10", "#a3201d", "#d99e10"],
  [VehicleTypeCode.ETrike]: ["#1f8a46", "#1f8a46", "#2b7f9b", "#1f8a46"],
  [VehicleTypeCode.Bus]: ["#a81c1c", "#a81c1c", "#d9d8d2", "#1f4c8c"],
};

const PAINT_COLORS = Object.fromEntries(
  Object.entries(PAINTS).map(([type, list]) => [type, list.map((hex) => new THREE.Color(hex))]),
) as Record<VehicleTypeCode, THREE.Color[]>;

const WHITE = new THREE.Color("#d9dbda");

/** A vehicle keeps the same paint for its whole trip. */
export function vehiclePaint(type: VehicleTypeCode, id: number): THREE.Color {
  const list = PAINT_COLORS[type];
  return list[(Math.imul(id ^ (id >>> 5), 2654435761) >>> 8) % list.length] ?? list[0] ?? WHITE;
}
