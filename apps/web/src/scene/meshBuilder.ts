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

const NO_UV: readonly number[] = [];

function faceNormal(p: Vec3, q: Vec3, r: Vec3): Vec3 | null {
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
  return len < 1e-9 ? null : [nx / len, ny / len, nz / len];
}

/** Number list backed by a typed array, so big meshes do not go through slow JS arrays. */
class Floats {
  private data = new Float32Array(1024);
  length = 0;

  push4(a: number, b: number, c: number, d: number) {
    if (this.length + 4 > this.data.length) {
      const bigger = new Float32Array(this.data.length * 2);
      bigger.set(this.data);
      this.data = bigger;
    }
    this.data[this.length++] = a;
    this.data[this.length++] = b;
    this.data[this.length++] = c;
    this.data[this.length++] = d;
  }

  values(): Float32Array {
    return this.data.subarray(0, this.length);
  }
}

/** Keep only the first three of every four numbers. */
function dropFourth(source: Float32Array): Float32Array {
  const out = new Float32Array((source.length / 4) * 3);
  for (let i = 0, o = 0; i < source.length; i += 4) {
    out[o++] = source[i] ?? 0;
    out[o++] = source[i + 1] ?? 0;
    out[o++] = source[i + 2] ?? 0;
  }
  return out;
}

function toHalf(source: Float32Array): THREE.Float16BufferAttribute {
  const out = new Uint16Array(source.length);
  for (let i = 0; i < source.length; i++) out[i] = THREE.DataUtils.toHalfFloat(source[i] ?? 0);
  return new THREE.Float16BufferAttribute(out, 4);
}

function toSignedBytes(source: Float32Array): THREE.BufferAttribute {
  const out = new Int8Array(source.length);
  for (let i = 0; i < source.length; i++) out[i] = Math.round((source[i] ?? 0) * 127);
  return new THREE.BufferAttribute(out, 4, true);
}

/** Collects flat-shaded triangles with color and two custom vec4 attributes. */
export class MeshBuilder {
  private readonly pos = new Floats();
  private readonly nor = new Floats();
  private readonly col = new Floats();
  private readonly a = new Floats();
  private readonly b = new Floats();
  private readonly index: number[] = [];

  color: Rgb = [1, 1, 1];
  /** Second custom attribute, constant until changed. */
  tag: readonly [number, number, number, number] = [0, 0, 0, 0];
  /** When set, normals point away from this center, so faceted shapes shade as round ones. */
  roundFrom: Vec3 | null = null;

  get triangleCount(): number {
    return this.index.length / 3;
  }

  private vertex(p: Vec3, n: Vec3, u: number, v: number, extent: readonly [number, number]) {
    const c = this.roundFrom;
    const at = this.pos.length / 4;
    this.pos.push4(p[0], p[1], p[2], 0);
    if (c) {
      const d = Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]) || 1;
      this.nor.push4((p[0] - c[0]) / d, (p[1] - c[1]) / d, (p[2] - c[2]) / d, 0);
    } else {
      this.nor.push4(n[0], n[1], n[2], 0);
    }
    this.col.push4(this.color[0], this.color[1], this.color[2], 1);
    this.a.push4(u, v, extent[0], extent[1]);
    this.b.push4(...this.tag);
    return at;
  }

  /** Counter-clockwise triangle. `uv` holds the first custom attribute's x and y per corner. */
  tri(
    p: Vec3,
    q: Vec3,
    r: Vec3,
    uv: readonly number[] = NO_UV,
    extent: readonly [number, number] = [0, 0],
  ) {
    const n = faceNormal(p, q, r);
    if (!n) return;
    const i = this.vertex(p, n, uv[0] ?? 0, uv[1] ?? 0, extent);
    this.vertex(q, n, uv[2] ?? 0, uv[3] ?? 0, extent);
    this.vertex(r, n, uv[4] ?? 0, uv[5] ?? 0, extent);
    this.index.push(i, i + 1, i + 2);
  }

  /** Flat counter-clockwise quad. */
  quad(
    p: Vec3,
    q: Vec3,
    r: Vec3,
    s: Vec3,
    uv: readonly number[] = NO_UV,
    extent: readonly [number, number] = [0, 0],
  ) {
    const n = faceNormal(p, q, r) ?? faceNormal(p, r, s);
    if (!n) return;
    const i = this.vertex(p, n, uv[0] ?? 0, uv[1] ?? 0, extent);
    this.vertex(q, n, uv[2] ?? 0, uv[3] ?? 0, extent);
    this.vertex(r, n, uv[4] ?? 0, uv[5] ?? 0, extent);
    this.vertex(s, n, uv[6] ?? 0, uv[7] ?? 0, extent);
    this.index.push(i, i + 1, i + 2, i, i + 2, i + 3);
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
    g.setIndex(this.index);
    g.setAttribute("position", new THREE.BufferAttribute(dropFourth(this.pos.values()), 3));
    g.setAttribute("normal", toSignedBytes(this.nor.values()));
    g.setAttribute("color", toHalf(this.col.values()));
    // Wall measurements stay at full precision: windows are placed from them.
    g.setAttribute(nameA, new THREE.BufferAttribute(this.a.values().slice(), 4));
    g.setAttribute(nameB, toHalf(this.b.values()));
    g.computeBoundingSphere();
    return g;
  }
}
