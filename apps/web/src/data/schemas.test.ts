import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { EdgeDataSchema, NetworkFileSchema, validateDistrictBundle } from "./schemas";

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
