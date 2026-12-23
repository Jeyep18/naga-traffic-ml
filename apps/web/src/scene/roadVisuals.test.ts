import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
  NetworkFileSchema,
  type Point2D,
  SceneryFileSchema,
  validateDistrictBundle,
} from "@/data/schemas";
import { buildDetailedBuildings } from "@/scene/buildingModels";
import { buildRoadSurface } from "@/scene/roadSurface";
import { buildPolygonGeometry } from "@/scene/StreetScenery";
import { TrafficColorSmoother } from "@/scene/trafficColors";

const DATA = resolve(process.cwd(), "../../data/naga-centro-magsaysay");
const readJson = (name: string): unknown => JSON.parse(readFileSync(resolve(DATA, name), "utf8"));

const STEP = 1 / 60;
function run(s: TrafficColorSmoother, seconds: number) {
  for (let t = 0; t < seconds; t += STEP) s.step(STEP);
}
const opacity = (s: TrafficColorSmoother, slot = 0) => s.data[slot * 4 + 1] ?? 0;
const level = (s: TrafficColorSmoother, slot = 0) => s.data[slot * 4] ?? 0;

describe("TrafficColorSmoother", () => {
  it("does not blink when a road is empty for a moment", () => {
    const s = new TrafficColorSmoother(1);
    s.setTargets(new Uint8Array([90]));
    run(s, 5);
    const before = opacity(s);
    s.setTargets(new Uint8Array([0]));
    run(s, 10);
    expect(before).toBeGreaterThan(0.95);
    expect(opacity(s)).toBeCloseTo(before, 2);
    run(s, 60);
    expect(opacity(s)).toBe(0);
  });

  it("never jumps between two frames, even from free flow to a jam", () => {
    const s = new TrafficColorSmoother(1);
    s.setTargets(new Uint8Array([40]));
    run(s, 5);
    s.setTargets(new Uint8Array([240]));
    let last = level(s);
    for (let i = 0; i < 900; i++) {
      s.step(STEP);
      expect(Math.abs(level(s) - last)).toBeLessThan(0.01);
      last = level(s);
    }
    expect(last).toBeGreaterThan(0.9);
  });

  it("colors a junction with the average of its busy roads and clears on reset", () => {
    const s = new TrafficColorSmoother(4);
    s.setTargets(new Uint8Array([100, 200, 0]), [[0, 1, 2]]);
    run(s, 1);
    expect(level(s, 3)).toBeCloseTo(150 / 255, 3);
    s.clear();
    expect(s.data.every((v) => v === 0)).toBe(true);
  });
});

describe("road surface", () => {
  it("covers every road and keeps a road id for each triangle", () => {
    const { edges, nodes } = NetworkFileSchema.parse(readJson("network.json"));
    const road = buildRoadSurface(edges, nodes);
    const pos = road.geometry.getAttribute("position");
    expect(road.triangleToEdgeId.length).toBe(pos.count / 3);
    expect(new Set(road.triangleToEdgeId.filter(Boolean)).size).toBe(edges.length);
    expect((pos.array as Float32Array).every(Number.isFinite)).toBe(true);
    road.geometry.dispose();
  });
});

describe("scenery.json", () => {
  const scenery = SceneryFileSchema.parse(readJson("scenery.json"));
  const { buildings } = validateDistrictBundle(
    readJson("network.json"),
    readJson("buildings.json"),
    readJson("water.json"),
    scenery,
  ).buildings;

  it("only points at walls, poles and buildings that exist", () => {
    const byId = new Map(buildings.map((b) => [b.id, b]));
    for (const b of scenery.buildings) {
      const walls = byId.get(b.id)?.footprint.length ?? 0;
      expect(walls, b.id).toBeGreaterThanOrEqual(3);
      for (const w of b.streetWalls) expect(w).toBeLessThan(walls);
    }
    for (const [a, b] of scenery.wires) {
      expect(Math.max(a, b)).toBeLessThan(scenery.poles.length);
    }
  });

  it("draws no wall, eave or awning over the road", () => {
    const inside = (ring: readonly Point2D[], x: number, y: number) => {
      let hit = false;
      ring.forEach((a, i) => {
        const b = ring[(i + 1) % ring.length] ?? a;
        if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0])
          hit = !hit;
      });
      return hit;
    };
    const geo = buildDetailedBuildings(buildings, scenery.buildings);
    const pos = geo.getAttribute("position");
    const points = new Set<string>();
    for (let i = 0; i < pos.count; i++) {
      points.add(`${pos.getX(i).toFixed(2)},${(-pos.getZ(i)).toFixed(2)}`);
    }
    const onRoad = [...points].filter((key) => {
      const [x = 0, y = 0] = key.split(",").map(Number);
      return scenery.asphalt.some(
        (s) => inside(s.outer, x, y) && !s.holes.some((h) => inside(h, x, y)),
      );
    });
    expect(points.size).toBeGreaterThan(1000);
    expect(onRoad).toEqual([]);
    geo.dispose();
  });

  it("triangulates ground polygons with their holes left open", () => {
    const geo = buildPolygonGeometry(scenery.asphalt, 0.1);
    const pos = geo.getAttribute("position");
    let area = 0;
    for (let i = 0; i < pos.count; i += 3) {
      const [ax, az] = [pos.getX(i), pos.getZ(i)];
      const cross =
        (pos.getX(i + 1) - ax) * (pos.getZ(i + 2) - az) -
        (pos.getX(i + 2) - ax) * (pos.getZ(i + 1) - az);
      area += Math.abs(cross) / 2;
    }
    const ring = (r: readonly (readonly [number, number])[]) =>
      Math.abs(
        r.reduce((sum, a, i) => {
          const b = r[(i + 1) % r.length] ?? a;
          return sum + a[0] * b[1] - b[0] * a[1];
        }, 0) / 2,
      );
    const expected = scenery.asphalt.reduce(
      (sum, s) => sum + ring(s.outer) - s.holes.reduce((h, r) => h + ring(r), 0),
      0,
    );
    expect(area / expected).toBeCloseTo(1, 2);
    geo.dispose();
  });
});
