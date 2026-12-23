import * as THREE from "three";

export type Vec3 = readonly [number, number, number];
export type Rgb = readonly [number, number, number];

const scratchColor = new THREE.Color();

/** Hex color to linear RGB, scaled by `gain`. */
export function rgb(hex: string, gain = 1): Rgb {
  scratchColor.set(hex);
  return [scratchColor.r * gain, scratchColor.g * gain, scratchColor.b * gain];
}

/** Stable pseudo-random number in 0..1 from an id, so scenery looks the same on every load. */
export function seedFrom(id: string, salt = 0): number {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  h ^= h >>> 13;
  h = Math.imul(h, 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Collects flat-shaded triangles with color and two custom vec4 attributes. */
export class MeshBuilder {
  private readonly pos: number[] = [];
  private readonly nor: number[] = [];
  private readonly col: number[] = [];
  private readonly a: number[] = [];
  private readonly b: number[] = [];

  color: Rgb = [1, 1, 1];
  /** Second custom attribute, constant until changed. */
  tag: readonly [number, number, number, number] = [0, 0, 0, 0];
  /** When set, normals point away from this center, so faceted shapes shade as round ones. */
  roundFrom: Vec3 | null = null;

  get triangleCount(): number {
    return this.pos.length / 9;
  }

  /** Counter-clockwise triangle. `uv` holds the first custom attribute's x and y per corner. */
  tri(
    p: Vec3,
    q: Vec3,
    r: Vec3,
    uv?: readonly number[],
    extent: readonly [number, number] = [0, 0],
  ) {
    const ux = q[0] - p[0];
    const uy = q[1] - p[1];
    const uz = q[2] - p[2];
    const vx = r[0] - p[0];
    const vy = r[1] - p[1];
    const vz = r[2] - p[2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-9) return;
    this.pos.push(...p, ...q, ...r);
    const corners = [p, q, r];
    for (let i = 0; i < 3; i++) {
      const v = corners[i];
      const c = this.roundFrom;
      if (c && v) {
        const d = Math.hypot(v[0] - c[0], v[1] - c[1], v[2] - c[2]) || 1;
        this.nor.push((v[0] - c[0]) / d, (v[1] - c[1]) / d, (v[2] - c[2]) / d);
      } else {
        this.nor.push(nx / len, ny / len, nz / len);
      }
      this.col.push(...this.color);
      this.a.push(uv?.[i * 2] ?? 0, uv?.[i * 2 + 1] ?? 0, extent[0], extent[1]);
      this.b.push(...this.tag);
    }
  }

  quad(
    p: Vec3,
    q: Vec3,
    r: Vec3,
    s: Vec3,
    uv: readonly number[] = [0, 0, 0, 0, 0, 0, 0, 0],
    extent: readonly [number, number] = [0, 0],
  ) {
    const [a0 = 0, a1 = 0, b0 = 0, b1 = 0, c0 = 0, c1 = 0, d0 = 0, d1 = 0] = uv;
    this.tri(p, q, r, [a0, a1, b0, b1, c0, c1], extent);
    this.tri(p, r, s, [a0, a1, c0, c1, d0, d1], extent);
  }

  /** Box centred at (x, y, z) and turned to face the horizontal unit direction (ux, uz). */
  box(x: number, y: number, z: number, sx: number, sy: number, sz: number, ux = 1, uz = 0) {
    const c = (i: number, j: number, k: number): Vec3 => [
      x + ((i * sx) / 2) * ux - ((k * sz) / 2) * uz,
      y + (j * sy) / 2,
      z + ((i * sx) / 2) * uz + ((k * sz) / 2) * ux,
    ];
    this.quad(c(-1, -1, 1), c(1, -1, 1), c(1, 1, 1), c(-1, 1, 1));
    this.quad(c(1, -1, -1), c(-1, -1, -1), c(-1, 1, -1), c(1, 1, -1));
    this.quad(c(1, -1, 1), c(1, -1, -1), c(1, 1, -1), c(1, 1, 1));
    this.quad(c(-1, -1, -1), c(-1, -1, 1), c(-1, 1, 1), c(-1, 1, -1));
    this.quad(c(-1, 1, 1), c(1, 1, 1), c(1, 1, -1), c(-1, 1, -1));
    this.quad(c(-1, -1, -1), c(1, -1, -1), c(1, -1, 1), c(-1, -1, 1));
  }

  cylinder(x: number, y: number, z: number, radius: number, height: number, sides = 10) {
    for (let i = 0; i < sides; i++) {
      const t0 = (i / sides) * Math.PI * 2;
      const t1 = ((i + 1) / sides) * Math.PI * 2;
      const a: Vec3 = [x + Math.cos(t0) * radius, y, z + Math.sin(t0) * radius];
      const b: Vec3 = [x + Math.cos(t1) * radius, y, z + Math.sin(t1) * radius];
      const up = (p: Vec3): Vec3 => [p[0], y + height, p[2]];
      this.quad(b, a, up(a), up(b));
      this.tri(up(b), up(a), [x, y + height, z]);
    }
  }

  build(nameA: string, nameB: string): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute(nameA, new THREE.Float32BufferAttribute(this.a, 4));
    g.setAttribute(nameB, new THREE.Float32BufferAttribute(this.b, 4));
    g.computeBoundingSphere();
    return g;
  }
}
