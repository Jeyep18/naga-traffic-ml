import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  EdgeDataSchema,
  loadDistrictBundle,
  loadScenery,
  NetworkFileSchema,
  validateDistrictBundle,
} from "./schemas";

describe("district data schemas", () => {
  it("rejects unknown future schema versions cleanly", () => {
    const res = NetworkFileSchema.safeParse({ version: 99, districtId: "naga" });
    expect(res.success).toBe(false);
  });

  it("rejects excessive lane counts and mismatched segment arrays", () => {
    const badLanes = EdgeDataSchema.safeParse({
      id: "e0",
      osmWayId: 1,
      fromNode: "n1",
      toNode: "n2",
      name: "Bad Lanes",
      highway: "secondary",
      oneway: false,
      onewaySource: "estimated",
      lanes: 20, // exceeds max 6
      lanesSource: "estimated",
      laneWidthM: 3.0,
      laneWidthSource: "estimated",
      maxSpeedMps: 10,
      speedSource: "estimated",
      lengthM: 50,
      startOffsetM: 4,
      stopLineOffsetM: 4,
      points: [
        [0, 0],
        [50, 0],
      ],
      segLengths: [50],
      segUnits: [[1, 0]],
    });
    expect(badLanes.success).toBe(false);

    const badSegs = EdgeDataSchema.safeParse({
      id: "e0",
      osmWayId: 1,
      fromNode: "n1",
      toNode: "n2",
      name: "Bad Segments",
      highway: "secondary",
      oneway: false,
      onewaySource: "estimated",
      lanes: 2,
      lanesSource: "estimated",
      laneWidthM: 3.0,
      laneWidthSource: "estimated",
      maxSpeedMps: 10,
      speedSource: "estimated",
      lengthM: 50,
      startOffsetM: 4,
      stopLineOffsetM: 4,
      points: [
        [0, 0],
        [25, 0],
        [50, 0],
      ],
      segLengths: [50], // should be 2
      segUnits: [[1, 0]],
    });
    expect(badSegs.success).toBe(false);
  });

  it("validates generated Naga City map files and rejects mismatched district IDs", () => {
    const dataDir = path.resolve(import.meta.dirname, "../../../../data/naga-centro-magsaysay");
    const netRaw: unknown = JSON.parse(fs.readFileSync(path.join(dataDir, "network.json"), "utf-8"));
    const bldRaw: unknown = JSON.parse(
      fs.readFileSync(path.join(dataDir, "buildings.json"), "utf-8"),
    );
    const watRaw: unknown = JSON.parse(fs.readFileSync(path.join(dataDir, "water.json"), "utf-8"));

    const bundle = validateDistrictBundle(netRaw, bldRaw, watRaw);
    expect(bundle.network.districtId).toBe("naga-centro-magsaysay-v1");
    expect(bundle.network.nodes.length).toBeGreaterThan(200);
    expect(bundle.network.edges.length).toBeGreaterThan(500);
    expect(bundle.buildings.buildings.length).toBeGreaterThan(4000);
    expect(bundle.water.polygons.length).toBeGreaterThanOrEqual(1);
    expect(bundle.network.edges.some((e) => e.name === "Panganiban Drive")).toBe(true);
    expect(bundle.network.edges.some((e) => e.name === "Magsaysay Avenue")).toBe(true);

    // Mismatched district ID must fail bundle validation
    const mismatchedWater = { ...(watRaw as Record<string, unknown>), districtId: "other-city" };
    expect(() => validateDistrictBundle(netRaw, bldRaw, mismatchedWater)).toThrow(
      /District mismatch/,
    );
  });
});

describe("loading the map before its scenery", () => {
  const dataDir = path.resolve(import.meta.dirname, "../../../../data/naga-centro-magsaysay");
  const requested: string[] = [];

  /** Serves the real map files; `scenery` replaces the reply for scenery.json. */
  function serveMap(scenery?: () => Response) {
    requested.length = 0;
    vi.stubGlobal("fetch", (url: string) => {
      const file = path.basename(url);
      requested.push(file);
      if (file === "scenery.json" && scenery) return Promise.resolve(scenery());
      return Promise.resolve(new Response(fs.readFileSync(path.join(dataDir, file), "utf-8")));
    });
  }

  afterEach(() => vi.unstubAllGlobals());

  it("gives a usable map without asking for the scenery file", async () => {
    serveMap();
    const base = await loadDistrictBundle("/map");
    expect(base.scenery).toBeNull();
    expect(base.buildings.buildings.length).toBeGreaterThan(4000);
    expect(requested.sort()).toEqual(["buildings.json", "network.json", "water.json"]);
  });

  it("adds scenery later and keeps the same road network, so the simulation is not restarted", async () => {
    serveMap();
    const base = await loadDistrictBundle("/map");
    const detailed = await loadScenery(base, "/map");
    expect(detailed.scenery?.buildings.length).toBeGreaterThan(1000);
    expect(detailed.buildings.buildings.some((b) => b.osmFootprint)).toBe(true);
    expect(detailed.network).toBe(base.network);
  });

  it("keeps the plain map when scenery is missing or for another district", async () => {
    serveMap(() => new Response("", { status: 404 }));
    const base = await loadDistrictBundle("/map");
    expect(await loadScenery(base, "/map")).toBe(base);

    const other = JSON.parse(
      fs.readFileSync(path.join(dataDir, "scenery.json"), "utf-8"),
    ) as Record<string, unknown>;
    serveMap(() => Response.json({ ...other, districtId: "other-city" }));
    expect(await loadScenery(base, "/map")).toBe(base);
  });
});
