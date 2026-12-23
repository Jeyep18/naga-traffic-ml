import type * as THREE from "three";

import type { BuildingData, Point2D } from "@/data/schemas";
import {
  addAwning,
  cap,
  mainAxis,
  offsetRing,
  signedArea,
  SURFACE,
  toWorld,
  vaultRoof,
  wall,
} from "@/scene/buildingModels";
import { MeshBuilder, type Rgb, rgb, type Vec3 } from "@/scene/meshBuilder";

type Range = readonly [number, number];

interface BlockLook {
  color: Rgb;
  surface?: number;
  floorM?: number;
  roof?: Rgb | null;
}

const DARK_OPENING = rgb("#20262a");

/**
 * Local measuring frame for one landmark, in meters: `u` runs inward from the middle of the front,
 * `v` runs to the right of someone walking in, `y` is height.
 */
class Site {
  constructor(
    readonly mb: MeshBuilder,
    private readonly origin: Point2D,
    private readonly inward: Point2D,
  ) {}

  p(u: number, v: number): Point2D {
    const [ax, ay] = this.inward;
    return [this.origin[0] + ax * u + ay * v, this.origin[1] + ay * u - ax * v];
  }

  at(u: number, v: number, y: number): Vec3 {
    return toWorld(this.p(u, v), y);
  }

  paint(color: Rgb, surface: number = SURFACE.plain, floorM = 0) {
    this.mb.color = color;
    this.mb.tag = [surface, 0.31, floorM, 0];
  }

  /** Four walls and, unless `roof` is null, a flat top. */
  block([u0, u1]: Range, [v0, v1]: Range, [y0, y1]: Range, look: BlockLook) {
    const ring = [this.p(u0, v0), this.p(u0, v1), this.p(u1, v1), this.p(u1, v0)];
    this.paint(look.color, look.surface, look.floorM);
    ring.forEach((a, i) => wall(this.mb, a, ring[(i + 1) % 4] ?? a, y0, y1));
    if (look.roof === null) return;
    this.paint(look.roof ?? look.color);
    cap(this.mb, ring, y1);
  }

  /** Pitched roof with its ridge along u or v, closed at both ends. */
  gable(
    [u0, u1]: Range,
    [v0, v1]: Range,
    base: number,
    rise: number,
    ridge: "u" | "v",
    roof: Rgb,
    ends: Rgb,
    over = 0.6,
  ) {
    const along = ridge === "u";
    const [s0, s1, w0, w1] = along ? [u0, u1, v0, v1] : [v0, v1, u0, u1];
    const mid = (w0 + w1) / 2;
    const at = (s: number, w: number, y: number) => (along ? this.at(s, w, y) : this.at(w, s, y));
    const drop = (rise / ((w1 - w0) / 2)) * over;
    // Seen from outside, winding flips with the ridge direction.
    const quad = (a: Vec3, b: Vec3, c: Vec3, d: Vec3, uv?: readonly number[]) =>
      along ? this.mb.quad(a, b, c, d, uv) : this.mb.quad(d, c, b, a, uv && uv.slice().reverse());
    const tri = (a: Vec3, b: Vec3, c: Vec3) =>
      along ? this.mb.tri(a, b, c) : this.mb.tri(c, b, a);

    this.paint(ends);
    tri(at(s0, w0, base), at(s0, w1, base), at(s0, mid, base + rise));
    tri(at(s1, w1, base), at(s1, w0, base), at(s1, mid, base + rise));

    const len = s1 - s0 + over * 2;
    const run = Math.hypot((w1 - w0) / 2 + over, rise + drop);
    const uv = [0, 0, len, 0, len, run, 0, run];
    const [a, b] = [s0 - over, s1 + over];
    const top = base + rise + 0.08;
    const low = base - drop + 0.08;
    this.paint(roof, SURFACE.metalRoof);
    quad(at(a, w1 + over, low), at(b, w1 + over, low), at(b, mid, top), at(a, mid, top), uv);
    quad(at(b, w0 - over, low), at(a, w0 - over, low), at(a, mid, top), at(b, mid, top), uv);
    // Dark underside of the eaves.
    this.paint([roof[0] * 0.3, roof[1] * 0.3, roof[2] * 0.3]);
    const y = 0.14;
    quad(
      at(a, mid, top - y),
      at(b, mid, top - y),
      at(b, w1 + over, low - y),
      at(a, w1 + over, low - y),
    );
    quad(
      at(b, mid, top - y),
      at(a, mid, top - y),
      at(a, w0 - over, low - y),
      at(b, w0 - over, low - y),
    );
  }

  /** Round-headed door or window laid on a wall that faces `side`. */
  arch(
    side: "front" | "left" | "right",
    u: number,
    v: number,
    [y0, y1]: Range,
    width: number,
    color: Rgb,
  ) {
    const out = 0.08;
    const point = (s: number, y: number): Vec3 =>
      side === "front"
        ? this.at(u - out, v + s, y)
        : side === "right"
          ? this.at(u + s, v + out, y)
          : this.at(u - s, v - out, y);
    const r = width / 2;
    const spring = y1 - r;
    this.paint(color);
    const outline: Vec3[] = [point(-r, y0), point(r, y0)];
    for (let i = 0; i <= 10; i++) {
      const t = (i / 10) * Math.PI;
      outline.push(point(Math.cos(t) * r, spring + Math.sin(t) * r));
    }
    for (let i = 1; i < outline.length - 1; i++) {
      const [a, b, c] = [outline[0], outline[i], outline[i + 1]];
      if (a && b && c) this.mb.tri(a, b, c);
    }
  }

  /** Solid wall between two piers with a round-headed passage cut through it. */
  archway([u0, u1]: Range, [v0, v1]: Range, top: number, color: Rgb) {
    const r = (v1 - v0) / 2;
    const mid = (v0 + v1) / 2;
    const spring = top - r - 0.5;
    this.paint(color);
    const steps = 10;
    for (let i = 0; i < steps; i++) {
      const [t0, t1] = [Math.PI * (1 - i / steps), Math.PI * (1 - (i + 1) / steps)];
      const [va, ya] = [mid + Math.cos(t0) * r, spring + Math.sin(t0) * r];
      const [vb, yb] = [mid + Math.cos(t1) * r, spring + Math.sin(t1) * r];
      this.mb.quad(
        this.at(u0, va, ya),
        this.at(u0, vb, yb),
        this.at(u0, vb, top),
        this.at(u0, va, top),
      );
      this.mb.quad(
        this.at(u1, vb, yb),
        this.at(u1, va, ya),
        this.at(u1, va, top),
        this.at(u1, vb, top),
      );
      this.mb.quad(
        this.at(u0, vb, yb),
        this.at(u0, va, ya),
        this.at(u1, va, ya),
        this.at(u1, vb, yb),
      );
    }
  }

  dome(u: number, v: number, y: number, radius: number, height: number, color: Rgb, sides = 16) {
    const [cx, , cz] = this.at(u, v, 0);
    const at = (i: number, k: number): Vec3 => {
      const [a, e] = [(i / sides) * Math.PI * 2, (k / 6) * Math.PI * 0.5];
      const r = Math.cos(e) * radius;
      return [cx + Math.cos(a) * r, y + Math.sin(e) * height, cz + Math.sin(a) * r];
    };
    this.paint(color, SURFACE.steel);
    this.mb.roundFrom = [cx, y - height * 0.1, cz];
    for (let i = 0; i < sides; i++)
      for (let k = 0; k < 6; k++)
        this.mb.quad(at(i + 1, k), at(i, k), at(i, k + 1), at(i + 1, k + 1));
    this.mb.roundFrom = null;
  }

  drum(u: number, v: number, [y0, y1]: Range, radius: number, sides: number, color: Rgb) {
    const [x, , z] = this.at(u, v, 0);
    this.paint(color);
    this.mb.cylinder(x, y0, z, radius, y1 - y0, sides);
  }

  cross(u: number, v: number, y: number, size: number) {
    const [x, , z] = this.at(u, v, 0);
    const [ax, ay] = this.inward;
    this.paint(rgb("#d9d4c6"));
    this.mb.box(x, y + size / 2, z, size * 0.12, size, size * 0.12, ax, -ay);
    this.mb.box(x, y + size * 0.66, z, size * 0.12, size * 0.12, size * 0.62, ax, -ay);
  }
}

function unit(a: Point2D, b: Point2D): Point2D {
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  return [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
}

/** Site whose front wall runs from `left` to `right` as seen from outside. */
function siteFacing(mb: MeshBuilder, left: Point2D, right: Point2D): Site {
  const [tx, ty] = unit(left, right);
  return new Site(mb, [(left[0] + right[0]) / 2, (left[1] + right[1]) / 2], [-ty, tx]);
}

/** Squat stone front between two six-sided belfries, long nave behind. */
function cathedral(mb: MeshBuilder, r: readonly Point2D[]) {
  const [left, right] = [r[5], r[0]];
  if (!left || !right) return;
  const s = siteFacing(mb, left, right);
  const stone = rgb("#b9ad97");
  const trim = rgb("#d2c8b4");
  const roof = rgb("#7e4a3a");
  s.block([1, 73], [-15.6, 15.6], [0, 9], { color: stone, roof: null });
  s.gable([1, 73], [-15.6, 15.6], 9, 8, "u", roof, stone);
  s.block([49.5, 65.2], [-23.8, 23], [0, 10], { color: stone, roof: null });
  s.gable([49.5, 65.2], [-23.8, 23], 10, 6, "v", roof, stone);

  s.block([-4.5, 1.5], [-10.5, 10.5], [0, 14.5], { color: stone });
  s.block([-4.9, 1.7], [-10.8, 10.8], [8.1, 8.7], { color: trim });
  s.block([-4.9, 1.7], [-10.8, 10.8], [14.2, 14.9], { color: trim });
  s.gable([-4.4, 1.4], [-8, 8], 14.9, 3.6, "u", trim, stone, 0.25);
  for (const y0 of [0, 8.7])
    for (const v of [-9.4, -7.6, -4.6, 4.6, 7.6, 9.4])
      s.block([-4.95, -4.4], [v - 0.38, v + 0.38], [y0, y0 + (y0 ? 5.4 : 8)], { color: trim });
  s.arch("front", -4.5, 0, [0, 6.8], 4.4, rgb("#3a2618"));
  for (const v of [-6.1, 6.1]) s.arch("front", -4.5, v, [1.6, 5.4], 1.5, DARK_OPENING);
  for (const v of [-6.1, 0, 6.1]) s.arch("front", -4.5, v, [9.6, 13.2], 1.8, DARK_OPENING);

  // Small cupola on columns above the pediment.
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    s.drum(-1.5 + Math.cos(a) * 1.3, Math.sin(a) * 1.3, [18, 20.6], 0.17, 6, trim);
  }
  s.drum(-1.5, 0, [17.6, 18.2], 1.8, 12, trim);
  s.dome(-1.5, 0, 20.6, 1.8, 1.7, rgb("#8f8a7c"));
  s.cross(-1.5, 0, 22.2, 1.8);

  for (const v of [-13, 13]) {
    s.drum(-1.2, v, [0, 13], 3.7, 6, stone);
    s.drum(-1.2, v, [13, 13.6], 4, 6, trim);
    s.drum(-1.2, v, [13.6, 18.4], 3.1, 6, stone);
    s.arch("front", -1.2 - 2.75, v, [14.4, 17.4], 1.7, DARK_OPENING);
    s.drum(-1.2, v, [18.4, 18.9], 3.5, 6, trim);
    s.dome(-1.2, v, 18.9, 3, 2.6, rgb("#8f8a7c"), 12);
    s.cross(-1.2, v, 21.3, 1.5);
  }
  for (let u = 8; u < 47; u += 6.5) {
    s.arch("right", u, 15.6, [2.4, 7], 1.9, DARK_OPENING);
    s.arch("left", u, -15.6, [2.4, 7], 1.9, DARK_OPENING);
    for (const v of [-15.9, 15.9])
      s.block([u + 2.7, u + 3.7], [v - 0.5, v + 0.5], [0, 7.6], { color: trim });
  }
}

/** Cross-shaped church in white and yellow under green roofs, with a tall domed bell tower. */
function basilica(mb: MeshBuilder, r: readonly Point2D[]) {
  const [left, right] = [r[7], r[6]];
  if (!left || !right) return;
  const s = siteFacing(mb, left, right);
  const white = rgb("#e6e2d6");
  const yellow = rgb("#d9b75e");
  const roof = rgb("#4c6f58");
  const glass = rgb("#2b4650");
  s.block([0, 7.2], [-21.5, 21.5], [0, 8.5], { color: white, roof: rgb("#a9a79f") });
  s.block([-0.2, 7.4], [-21.8, 21.8], [8.1, 8.8], { color: yellow, roof: rgb("#a9a79f") });
  s.block([2.5, 52], [-13, 12.8], [0, 13], { color: white, roof: null });
  s.gable([2.5, 52], [-13, 12.8], 13, 7.5, "u", roof, white, 0.9);
  s.block([33.5, 51.9], [-28.8, 23.7], [0, 12.5], { color: white, roof: null });
  s.gable([33.5, 51.9], [-28.8, 23.7], 12.5, 6.5, "v", roof, white, 0.9);
  s.block([51.9, 65.8], [-13, 5.1], [0, 10.5], { color: white, roof: null });
  s.gable([51.9, 65.8], [-13, 5.1], 10.5, 5, "u", roof, white, 0.7);

  s.arch("front", 2.5, 0, [8.8, 18.2], 8.6, yellow);
  s.arch("front", 2.4, 0, [8.8, 17.6], 7.4, glass);
  for (const v of [-16.5, -11, -5.5, 0, 5.5, 11, 16.5]) {
    s.arch("front", 0, v, [0, 7], 4.1, yellow);
    s.arch("front", -0.1, v, [0, 6.5], 3.3, v === 0 ? rgb("#3a2618") : glass);
  }
  for (let u = 11; u < 32; u += 5.4) {
    s.arch("left", u, -13, [2, 11], 3, glass);
    if (u < 22) s.arch("right", u, 12.8, [2, 11], 3, glass);
  }
  for (const u of [37.5, 42.7, 47.9]) {
    s.arch("left", u, -28.8, [2, 10.5], 3.2, glass);
    s.arch("right", u, 23.7, [2, 10.5], 3.2, glass);
  }

  // Tower over the crossing.
  s.block([38, 47.4], [-4.8, 4.6], [13, 25], { color: white });
  s.block([37.7, 47.7], [-5.1, 4.9], [24.5, 25.3], { color: yellow });
  s.arch("front", 38, -0.1, [20, 24], 3.4, glass);
  s.arch("left", 42.7, -4.8, [20, 24], 3.4, glass);
  s.arch("right", 42.7, 4.6, [20, 24], 3.4, glass);
  s.dome(42.7, -0.1, 25.3, 4.4, 4.2, roof);
  s.cross(42.7, -0.1, 29.4, 2.6);

  // Bell tower in front of the right transept.
  s.block([24.6, 30.8], [14.6, 20.8], [0, 27], { color: white });
  for (const y of [9, 18, 26.6]) s.block([24.4, 31], [14.4, 21], [y, y + 0.6], { color: yellow });
  s.block([25.5, 29.9], [15.5, 19.9], [27.2, 33], { color: white });
  for (const y0 of [2, 11, 20]) s.arch("front", 24.6, 17.7, [y0, y0 + 5.6], 2.4, glass);
  for (const y0 of [2, 11, 20]) s.arch("right", 27.7, 20.8, [y0, y0 + 5.6], 2.4, glass);
  s.arch("front", 25.5, 17.7, [27.8, 32], 2.2, DARK_OPENING);
  s.arch("right", 27.7, 19.9, [27.8, 32], 2.2, DARK_OPENING);
  s.arch("left", 27.7, 15.5, [27.8, 32], 2.2, DARK_OPENING);
  s.dome(27.7, 17.7, 33, 2.4, 2.6, roof);
  s.cross(27.7, 17.7, 35.5, 2.2);
}

/** Older stone shrine: single nave, corner bell tower and one deep transept. */
function shrine(mb: MeshBuilder, r: readonly Point2D[]) {
  const [left, right] = [r[0], r[1]];
  if (!left || !right) return;
  const s = siteFacing(mb, left, right);
  const stone = rgb("#c4b89f");
  const trim = rgb("#ddd5c3");
  const roof = rgb("#83503d");
  s.block([0.6, 45], [-6.6, 6.6], [0, 7.5], { color: stone, roof: null });
  s.gable([0.6, 45], [-6.6, 6.6], 7.5, 4.4, "u", roof, stone);
  s.block([34.4, 53.5], [-13.8, 5.6], [0, 7.5], { color: stone, roof: null });
  s.gable([34.4, 53.5], [-13.8, 5.6], 7.5, 4, "v", roof, stone);
  s.block([34.4, 44.4], [5.6, 11.8], [0, 6.5], { color: stone });
  s.block([0, 1], [-6.6, 6.6], [0, 8.6], { color: stone });
  s.gable([0, 1], [-6.4, 6.4], 8.6, 4.6, "u", trim, stone, 0.2);
  s.block([-0.2, 1.1], [-6.8, 6.8], [8, 8.5], { color: trim });
  s.arch("front", 0, 0, [0, 5], 3, rgb("#3a2618"));
  s.arch("front", 0, 0, [8.9, 11.2], 1.8, DARK_OPENING);
  s.arch("front", 0, 4.4, [2, 5], 1.4, DARK_OPENING);
  s.block([-0.3, 3.9], [-6.9, -2.9], [0, 13], { color: stone });
  s.block([-0.5, 4.1], [-7.1, -2.7], [12.7, 13.3], { color: trim });
  s.arch("front", -0.3, -4.9, [9.4, 12.2], 1.6, DARK_OPENING);
  s.arch("left", 1.8, -6.9, [9.4, 12.2], 1.6, DARK_OPENING);
  s.dome(1.8, -4.9, 13.3, 1.9, 2.1, rgb("#8f8a7c"), 12);
  s.cross(1.8, -4.9, 15.3, 1.4);
  for (let u = 7; u < 33; u += 5.2) {
    s.arch("right", u, 6.6, [2.2, 5.6], 1.5, DARK_OPENING);
    s.arch("left", u, -6.6, [2.2, 5.6], 1.5, DARK_OPENING);
  }
}

/** Three-bay memorial arch with a gilded statue on top. */
function portaMariae(mb: MeshBuilder, r: readonly Point2D[]) {
  const [left, right] = [r[0], r[1]];
  if (!left || !right) return;
  const s = siteFacing(mb, left, right);
  const stone = rgb("#d6ccb6");
  const trim = rgb("#e6dfcf");
  const gold = rgb("#b8903a");
  for (const m of [-1, 1]) {
    const range = (a: number, b: number): Range => (m > 0 ? [a, b] : [-b, -a]);
    s.block([0, 5.5], range(2.8, 4.4), [0, 10], { color: stone });
    s.block([0, 5.5], range(7.2, 9.2), [0, 7], { color: stone });
    s.archway([0, 5.5], range(4.4, 7.2), 7, stone);
    s.block([-0.25, 5.75], range(4.4, 9.45), [7, 7.6], { color: trim });
    s.drum(-0.45, m * 3.6, [0, 8.8], 0.42, 10, trim);
    s.drum(-0.45, m * 8.2, [0, 6.4], 0.36, 10, trim);
    s.drum(2.75, m * 8.2, [7.6, 9.6], 0.35, 8, gold);
  }
  s.archway([0, 5.5], [-2.8, 2.8], 10, stone);
  s.block([-0.9, 6], [-4.8, 4.8], [10, 10.8], { color: trim });
  s.block([0.3, 5.2], [-4, 4], [10.8, 12.8], { color: stone });
  s.block([0, 5.5], [-4.3, 4.3], [12.8, 13.3], { color: trim });
  s.drum(2.75, 0, [13.3, 14.3], 1, 12, stone);
  s.drum(2.75, 0, [14.3, 16.2], 0.5, 10, gold);
  s.dome(2.75, 0, 16.2, 0.35, 0.6, gold, 10);
}

/** Round arena: glazed base, white fins, ring beam and a ribbed shallow dome. */
function coliseum(mb: MeshBuilder, r: readonly Point2D[]) {
  const ring = signedArea(r) < 0 ? [...r].reverse() : [...r];
  const white = rgb("#dcdcd6");
  const walls = (list: readonly Point2D[], y0: number, y1: number) =>
    list.forEach((a, i) => wall(mb, a, list[(i + 1) % list.length] ?? a, y0, y1));
  mb.color = rgb("#c2c6c4");
  mb.tag = [SURFACE.officeWall, 0.2, 4.2, 1];
  walls(offsetRing(ring, -1.6), 0, 8.4);
  mb.tag = [SURFACE.plain, 0.4, 0, 0];
  mb.color = white;
  walls(offsetRing(ring, 0.4), 8.2, 10.4);
  mb.color = rgb("#2f5d86");
  walls(offsetRing(ring, 0.46), 8.9, 9.6);
  const [cx, cy] = [
    ring.reduce((n, p) => n + p[0], 0) / ring.length,
    ring.reduce((n, p) => n + p[1], 0) / ring.length,
  ];
  mb.color = white;
  for (const p of ring) {
    const [ux, uy] = unit([cx, cy], p);
    mb.box(p[0] - ux * 0.5, 4.2, -(p[1] - uy * 0.5), 2, 8.4, 0.5, ux, -uy);
  }
  mb.color = rgb("#b3bec2");
  mb.tag = [SURFACE.metalRoof, 0.2, 0, 0];
  vaultRoof(mb, offsetRing(ring, 0.4), 10.4, 10);
  mb.color = white;
  mb.tag = [SURFACE.plain, 0, 0, 0];
  mb.cylinder(cx, 19.8, -cy, 4.5, 1.6, 20);
}

/** Two-storey civic building with deep eaves and a columned entrance. */
function cityHall(mb: MeshBuilder, r: readonly Point2D[], full: readonly Point2D[]) {
  const [right, left] = [full[1], full[2]];
  if (!left || !right) return;
  const ring = signedArea(r) < 0 ? [...r].reverse() : [...r];
  const white = rgb("#dedacd");
  const roof = rgb("#8a4a37");
  mb.color = white;
  mb.tag = [SURFACE.officeWall, 0.6, 3.9, 1];
  ring.forEach((a, i) => wall(mb, a, ring[(i + 1) % ring.length] ?? a, 0, 8));
  mb.color = rgb("#a7a49c");
  mb.tag = [SURFACE.flatRoof, 0.3, 0, 0];
  cap(mb, ring, 8, mainAxis(ring));
  const s = siteFacing(mb, left, right);
  s.gable([1, 38], [-33, 32], 8, 6, "v", roof, white, 0.9);
  s.gable([19, 40], [32, 51], 8, 3.6, "v", roof, white, 0.6);
  s.block([1, 6], [-9, 9], [8, 9.6], { color: white });
  s.gable([0.6, 14], [-9, 9], 9.6, 3.8, "u", roof, white, 0.5);
  for (const v of [-8, -4.8, -1.7, 1.7, 4.8, 8]) s.drum(0.4, v, [0, 9.4], 0.42, 12, white);
  s.block([-0.1, 0.8], [-9, 9], [8.9, 9.8], { color: white });
}

/** Three-storey public market. The upper floors carry on over the street running through it. */
function peoplesMall(mb: MeshBuilder, parts: readonly (readonly Point2D[])[]) {
  const ground = 4.7;
  const top = 11.6;
  const wallPaint = rgb("#cfc6ae");
  const roof = rgb("#8d9793");
  const rings = parts.map((r) => (signedArea(r) < 0 ? [...r].reverse() : [...r]));
  for (const ring of rings) {
    ring.forEach((a, i) => {
      const b = ring[(i + 1) % ring.length] ?? a;
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      mb.color = wallPaint;
      mb.tag = [SURFACE.shopWall, 0.37, ground, 1];
      wall(mb, a, b, 0, ground);
      mb.tag = [SURFACE.officeWall, 0.37, (top - ground) / 2, 0];
      wall(mb, a, b, ground, top);
      if (len > 12) addAwning(mb, a, b, len, 0.3, 0.28);
    });
    mb.color = roof;
    mb.tag = [SURFACE.metalRoof, 0.7, 0, 0];
    cap(mb, ring, top + 0.01, mainAxis(ring));
  }

  // Join the parts across the street.
  const [a, b] = rings;
  if (!a || !b) return;
  const center = (r: readonly Point2D[]): Point2D => [
    r.reduce((n, p) => n + p[0], 0) / r.length,
    r.reduce((n, p) => n + p[1], 0) / r.length,
  ];
  // The long wall that looks at the other part.
  const near = (from: readonly Point2D[], to: readonly Point2D[]): readonly Point2D[] => {
    const [tx, ty] = center(to);
    let best: readonly Point2D[] = [];
    let closest = Infinity;
    from.forEach((p, i) => {
      const q = from[(i + 1) % from.length] ?? p;
      if (Math.hypot(q[0] - p[0], q[1] - p[1]) < 25) return;
      const d = Math.hypot((p[0] + q[0]) / 2 - tx, (p[1] + q[1]) / 2 - ty);
      if (d < closest) [best, closest] = [[p, q], d];
    });
    return best;
  };
  const corners = [...near(a, b), ...near(b, a)];
  const cx = corners.reduce((n, p) => n + p[0], 0) / 4;
  const cy = corners.reduce((n, p) => n + p[1], 0) / 4;
  corners.sort((p, q) => Math.atan2(p[1] - cy, p[0] - cx) - Math.atan2(q[1] - cy, q[0] - cx));
  mb.color = wallPaint;
  mb.tag = [SURFACE.officeWall, 0.37, (top - ground) / 2, 0];
  corners.forEach((p, i) => wall(mb, p, corners[(i + 1) % 4] ?? p, ground, top));
  mb.color = roof;
  mb.tag = [SURFACE.metalRoof, 0.7, 0, 0];
  cap(mb, corners, top + 0.01, mainAxis(a));
  mb.color = rgb("#5d5b55");
  mb.tag = [SURFACE.plain, 0, 0, 0];
  const [p, q, t, w] = corners;
  if (p && q && t && w)
    mb.quad(toWorld(w, ground), toWorld(t, ground), toWorld(q, ground), toWorld(p, ground));

  // Raised vents along the ridge.
  const [ax, ay] = mainAxis(a);
  const mx = a.reduce((n, v) => n + v[0], 0) / a.length;
  const my = a.reduce((n, v) => n + v[1], 0) / a.length;
  for (const side of [-18, 0, 18])
    for (let k = -4; k <= 4; k++) {
      const [x, y] = [mx + ax * k * 13 - ay * side, my + ay * k * 13 + ax * side];
      mb.color = rgb("#a9b1ad");
      mb.tag = [SURFACE.steel, 1, 0, 0];
      mb.box(x, top + 0.6, -y, 10, 1.2, 2.4, ax, -ay);
    }
}

const LANDMARKS: Readonly<
  Record<string, (mb: MeshBuilder, parts: Point2D[][], full: Point2D[]) => void>
> = {
  "b-23666715": (mb, [r = []]) => cathedral(mb, r),
  "b-23670362": (mb, [r = []]) => basilica(mb, r),
  "b-606888524": (mb, [r = []]) => shrine(mb, r),
  "b-358807129": (mb, [r = []]) => portaMariae(mb, r),
  "b-425056186": (mb, [r = []]) => coliseum(mb, r),
  "b-23669724": (mb, [r = []], full) => cityHall(mb, r, full),
  "b-23674855": (mb, parts) => peoplesMall(mb, parts),
};

export const LANDMARK_IDS: ReadonlySet<string> = new Set(Object.keys(LANDMARKS));

/** Hand-shaped landmarks on their OSM footprints. Heights and facades are estimates. */
export function buildLandmarks(buildings: readonly BuildingData[]): THREE.BufferGeometry {
  const mb = new MeshBuilder();
  const parts = new Map<string, Point2D[][]>();
  const full = new Map<string, Point2D[]>();
  for (const b of buildings) {
    if (!LANDMARK_IDS.has(b.id)) continue;
    parts.set(b.id, [...(parts.get(b.id) ?? []), b.footprint]);
    full.set(b.id, b.osmFootprint ?? b.footprint);
  }
  for (const [id, rings] of parts) LANDMARKS[id]?.(mb, rings, full.get(id) ?? []);
  return mb.build("aWall", "aLook");
}
