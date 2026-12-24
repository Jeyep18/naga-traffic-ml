import * as THREE from "three";
import { describe, expect, it } from "vitest";

import type { BuildingData, EdgeData, WaterPolygon } from "@/data/schemas";
import {
  buildMergedBuildingsGeometry,
  buildMergedRoadsGeometry,
  buildMergedWaterGeometry,
  pickNearestEdge,
} from "./geometryBuilders";

function geometricNormalY(pos: THREE.BufferAttribute, triIndex: number): number {
  const i = triIndex * 3;
  const v0 = new THREE.Vector3(pos.getX(i), pos.getY(i), pos.getZ(i));
  const v1 = new THREE.Vector3(pos.getX(i + 1), pos.getY(i + 1), pos.getZ(i + 1));
  const v2 = new THREE.Vector3(pos.getX(i + 2), pos.getY(i + 2), pos.getZ(i + 2));
  const e1 = v1.sub(v0);
  const e2 = v2.sub(v0);
  return e1.cross(e2).y;
}

describe("geometryBuilders", () => {
  const eastboundEdge: EdgeData = {
    id: "e-east",
    osmWayId: 100,
    fromNode: "n1",
    toNode: "n2",
    name: "Panganiban Drive",
    highway: "secondary",
    oneway: false,
    onewaySource: "estimated",
    lanes: 2,
    lanesSource: "estimated",
    laneWidthM: 3.1,
    shoulderM: 0,
    shoulderSource: "estimated",
    laneWidthSource: "estimated",
    maxSpeedMps: 9.72,
    speedSource: "estimated",
    lengthM: 100,
    startOffsetM: 5,
    stopLineOffsetM: 5,
    points: [
      [0, 0],
      [100, 0],
    ],
    segLengths: [100],
    segUnits: [[1, 0]],
  };

  const westboundEdge: EdgeData = {
    ...eastboundEdge,
    id: "e-west",
    fromNode: "n2",
    toNode: "n1",
    points: [
      [100, 0],
      [0, 0],
    ],
    segUnits: [[-1, 0]],
  };

  it("merges road ribbons with upward geometric normals and triangle-to-edge map", () => {
    const { geometry, triangleToEdgeId } = buildMergedRoadsGeometry([eastboundEdge, westboundEdge]);
    const pos = geometry.getAttribute("position") as THREE.BufferAttribute;
    expect(pos.count).toBe(12);
    expect(triangleToEdgeId).toEqual(["e-east", "e-east", "e-west", "e-west"]);
    for (let t = 0; t < 4; t++) {
      expect(geometricNormalY(pos, t)).toBeGreaterThan(0);
    }
    geometry.dispose();
  });

  it("emits upward-facing (+Y) building roofs for both CCW and CW input footprints", () => {
    const ccw: BuildingData = {
      id: "ccw",
      footprint: [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
      ],
      heightM: 8,
      heightSource: "estimated",
      areaM2: 100,
    };
    const cw: BuildingData = {
      ...ccw,
      id: "cw",
      footprint: [...ccw.footprint].reverse(),
    };

    for (const b of [ccw, cw]) {
      const built = buildMergedBuildingsGeometry([b], 0);
      const pos = built.geometry.getAttribute("position") as THREE.BufferAttribute;
      // First 2 triangles are the roof cap of a 4-vertex square
      expect(geometricNormalY(pos, 0)).toBeGreaterThan(0);
      expect(geometricNormalY(pos, 1)).toBeGreaterThan(0);
      built.geometry.dispose();
    }
  });

  it("emits upward-facing (+Y) water triangles for both CCW and CW input rings", () => {
    const ccwWater: WaterPolygon = {
      id: "w-ccw",
      name: "Naga River",
      ring: [
        [0, 0],
        [50, 0],
        [50, 15],
        [0, 15],
      ],
    };
    const cwWater: WaterPolygon = {
      ...ccwWater,
      id: "w-cw",
      ring: [...ccwWater.ring].reverse(),
    };

    for (const w of [ccwWater, cwWater]) {
      const geo = buildMergedWaterGeometry([w]);
      const pos = geo.getAttribute("position") as THREE.BufferAttribute;
      expect(pos.count).toBe(6);
      expect(geometricNormalY(pos, 0)).toBeGreaterThan(0);
      expect(geometricNormalY(pos, 1)).toBeGreaterThan(0);
      geo.dispose();
    }
  });

  it("filters small buildings in low-quality mode", () => {
    const buildings: BuildingData[] = [
      {
        id: "small",
        footprint: [
          [0, 0],
          [5, 0],
          [5, 5],
          [0, 5],
        ],
        heightM: 4.5,
        heightSource: "estimated",
        areaM2: 25,
      },
      {
        id: "large",
        footprint: [
          [20, 20],
          [40, 20],
          [40, 35],
          [20, 35],
        ],
        heightM: 11,
        heightSource: "osm",
        areaM2: 300,
      },
    ];

    const full = buildMergedBuildingsGeometry(buildings, 0);
    const low = buildMergedBuildingsGeometry(buildings, 60);
    expect(full.renderedCount).toBe(2);
    expect(low.renderedCount).toBe(1);
    full.geometry.dispose();
    low.geometry.dispose();
  });

  it("picks the correct direction on opposite sides of a two-way street", () => {
    const pair = [eastboundEdge, westboundEdge];
    // Eastbound (+X) sits south (-Y) of centerline; Westbound (-X) sits north (+Y) of centerline.
    expect(pickNearestEdge(pair, 50, -2.5)?.id).toBe("e-east");
    expect(pickNearestEdge(pair, 50, 2.5)?.id).toBe("e-west");
    expect(pickNearestEdge(pair, 50, 60)).toBeNull();
  });
});
