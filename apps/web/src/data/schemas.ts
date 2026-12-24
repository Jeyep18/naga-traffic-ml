import { z } from "zod";

const Point2DSchema = z.tuple([z.number(), z.number()]);
const ProvenanceSchema = z.enum(["osm", "estimated"]);

function validateSegmentArrays(
  val: { points: unknown[]; segLengths: unknown[]; segUnits: unknown[] },
  ctx: z.RefinementCtx,
): void {
  const expected = val.points.length - 1;
  if (val.segLengths.length !== expected) {
    ctx.addIssue({
      code: "custom",
      message: `segLengths length (${val.segLengths.length}) must equal points.length - 1 (${expected})`,
      path: ["segLengths"],
    });
  }
  if (val.segUnits.length !== expected) {
    ctx.addIssue({
      code: "custom",
      message: `segUnits length (${val.segUnits.length}) must equal points.length - 1 (${expected})`,
      path: ["segUnits"],
    });
  }
}

export const TurnMovementSchema = z
  .object({
    id: z.string(),
    fromEdge: z.string(),
    fromLane: z.number().int().min(0).max(5),
    toEdge: z.string(),
    toLane: z.number().int().min(0).max(5),
    turnType: z.enum(["straight", "right", "left", "uturn"]),
    points: z.array(Point2DSchema).min(2),
    lengthM: z.number().positive(),
    segLengths: z.array(z.number().positive()).min(1),
    segUnits: z.array(Point2DSchema).min(1),
    conflictsWith: z.array(z.string()),
  })
  .superRefine(validateSegmentArrays);

export const SignalPhaseSchema = z.object({
  id: z.string(),
  name: z.string(),
  allowedMovementIds: z.array(z.string()),
  arbitration: z.enum(["protected", "permissive_reservation"]).default("permissive_reservation"),
  greenSec: z.number().int().min(5).max(120),
  yellowSec: z.number().int().min(1).max(10),
  allRedSec: z.number().int().min(0).max(5),
  minGreenSec: z.number().int().min(5).max(60),
  maxGreenSec: z.number().int().min(10).max(180),
});

export const SignalConfigSchema = z.object({
  phases: z.array(SignalPhaseSchema).min(1),
  offsetSec: z.number().int().min(0),
  timingSource: ProvenanceSchema.default("estimated"),
});

export const NodeDataSchema = z.object({
  id: z.string(),
  osmId: z.number().int(),
  x: z.number(),
  y: z.number(),
  control: z.enum(["none", "yield", "signal"]),
  controlSource: ProvenanceSchema,
  signalConfig: SignalConfigSchema.nullable(),
  movements: z.array(TurnMovementSchema),
});

export const EdgeDataSchema = z
  .object({
    id: z.string(),
    osmWayId: z.number().int().nullable(),
    fromNode: z.string(),
    toNode: z.string(),
    name: z.string().nullable(),
    highway: z.string(),
    oneway: z.boolean(),
    onewaySource: ProvenanceSchema,
    lanes: z.number().int().min(1).max(6),
    lanesSource: ProvenanceSchema,
    laneWidthM: z.number().gt(1.5).lte(5.0),
    laneWidthSource: ProvenanceSchema.default("estimated"),
    shoulderM: z.number().min(0).default(0),
    shoulderSource: ProvenanceSchema.default("estimated"),
    maxSpeedMps: z.number().gt(1.0).lte(40.0),
    speedSource: ProvenanceSchema,
    lengthM: z.number().gte(1.0),
    startOffsetM: z.number().min(0),
    stopLineOffsetM: z.number().min(0),
    points: z.array(Point2DSchema).min(2),
    segLengths: z.array(z.number().positive()).min(1),
    segUnits: z.array(Point2DSchema).min(1),
  })
  .superRefine(validateSegmentArrays);

export const ContextRoadSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  highway: z.string(),
  widthM: z.number().gt(1.0).lte(20.0),
  points: z.array(Point2DSchema).min(2),
});

export const PoiDataSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  category: z.string(),
  x: z.number(),
  y: z.number(),
  nearestNodeId: z.string(),
  weight: z.number().positive(),
});

export const NetworkFileSchema = z.object({
  version: z.literal(1),
  districtId: z.string().min(1),
  districtName: z.string().min(1),
  generatedAt: z.string(),
  osmSource: z.string(),
  coordinateSystem: z.string(),
  originLatLon: Point2DSchema,
  outerBboxLonLat: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  centroBboxLonLat: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  bboxMeters: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  stats: z.object({
    nodeCount: z.number().int().min(0),
    edgeCount: z.number().int().min(0),
    contextRoadCount: z.number().int().min(0),
    osmSignalCount: z.number().int().min(0),
    estimatedSignalCount: z.number().int().min(0),
    estimatedOnewayEdges: z.number().int().min(0).default(0),
    estimatedLanesEdges: z.number().int().min(0),
    estimatedSpeedEdges: z.number().int().min(0),
    poiCount: z.number().int().min(0),
  }),
  nodes: z.array(NodeDataSchema).min(1),
  edges: z.array(EdgeDataSchema).min(1),
  contextRoads: z.array(ContextRoadSchema),
  pois: z.array(PoiDataSchema),
  crossings: z.array(z.object({ osmId: z.number(), x: z.number(), y: z.number() })).default([]),
});

export const BuildingDataSchema = z.object({
  id: z.string(),
  footprint: z.array(Point2DSchema).min(3),
  heightM: z.number().gt(1.5).lte(120.0),
  heightSource: ProvenanceSchema,
  levels: z.number().positive().nullable().optional(),
  areaM2: z.number().positive(),
});

export const BuildingsFileSchema = z.object({
  version: z.literal(1),
  districtId: z.string().min(1),
  generatedAt: z.string(),
  totalCount: z.number().int().min(0),
  osmHeightCount: z.number().int().min(0),
  estimatedHeightCount: z.number().int().min(0),
  buildings: z.array(BuildingDataSchema),
});

export const WaterPolygonSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  ring: z.array(Point2DSchema).min(3),
});

export const WaterFileSchema = z.object({
  version: z.literal(1),
  districtId: z.string().min(1),
  generatedAt: z.string(),
  polygons: z.array(WaterPolygonSchema),
});

const PolygonShapeSchema = z.object({
  outer: z.array(Point2DSchema).min(3),
  holes: z.array(z.array(Point2DSchema).min(3)),
});

export const SceneryBuildingSchema = z.object({
  id: z.string(),
  kind: z.enum([
    "house",
    "shophouse",
    "office",
    "mall",
    "church",
    "school",
    "warehouse",
    "shed",
    "arena",
  ]),
  name: z.string().nullable(),
  heightM: z.number().gt(1.5).lte(120.0),
  heightBasis: z.enum(["osm", "levels", "open-buildings", "area"]),
  streetWalls: z.array(z.number().int().min(0)),
  /** Free space between the walls and the road. */
  clearanceM: z.number().min(0),
});

/** Visual-only street scenery. The simulation never reads it. */
export const SceneryFileSchema = z.object({
  version: z.literal(1),
  districtId: z.string().min(1),
  bounds: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  heightSource: z.string(),
  asphalt: z.array(PolygonShapeSchema),
  sidewalks: z.array(PolygonShapeSchema),
  paved: z.array(PolygonShapeSchema),
  parking: z.array(PolygonShapeSchema),
  /** Bay corner x and y, then the unit direction the bay runs in. */
  bays: z.array(z.tuple([z.number(), z.number(), z.number(), z.number()])),
  /** Citywide footprints cut back to the curb, by building id. Empty = nothing left to draw. */
  trims: z.record(z.string(), z.array(z.array(Point2DSchema).min(3))),
  buildings: z.array(SceneryBuildingSchema),
  /** x, y and relative size. Positions are estimated. */
  trees: z.array(z.tuple([z.number(), z.number(), z.number()])),
  /** Opening in the ground for the river, its sloping banks, and the water surface. */
  river: z.array(PolygonShapeSchema),
  banks: z.array(PolygonShapeSchema),
  waterline: z.array(PolygonShapeSchema),
  bridges: z.array(
    z.object({
      name: z.string().nullable(),
      line: z.array(Point2DSchema).min(2),
      halfM: z.number().positive(),
    }),
  ),
  poles: z.array(
    z.object({
      x: z.number(),
      y: z.number(),
      ux: z.number(),
      uy: z.number(),
      lamp: z.boolean(),
    }),
  ),
  wires: z.array(z.tuple([z.number().int().min(0), z.number().int().min(0)])),
});

export type PolygonShape = z.infer<typeof PolygonShapeSchema>;
export type SceneryBuilding = z.infer<typeof SceneryBuildingSchema>;
export type SceneryFile = z.infer<typeof SceneryFileSchema>;
export type Point2D = z.infer<typeof Point2DSchema>;
export type NodeData = z.infer<typeof NodeDataSchema>;
export type EdgeData = z.infer<typeof EdgeDataSchema>;
export type ContextRoad = z.infer<typeof ContextRoadSchema>;
export type NetworkFile = z.infer<typeof NetworkFileSchema>;
export type BuildingData = z.infer<typeof BuildingDataSchema> & {
  /** Mapped outline, kept when `footprint` was cut back to the curb. */
  osmFootprint?: Point2D[];
};
export type BuildingsFile = Omit<z.infer<typeof BuildingsFileSchema>, "buildings"> & {
  buildings: BuildingData[];
};
export type WaterPolygon = z.infer<typeof WaterPolygonSchema>;
export type WaterFile = z.infer<typeof WaterFileSchema>;

export interface DistrictBundle {
  network: NetworkFile;
  buildings: BuildingsFile;
  water: WaterFile;
  /** Null until the scenery file arrives, or for good when it is missing or invalid. */
  scenery: SceneryFile | null;
}

/** Swap in the footprints that were cut back to the curb, so no building is drawn on a road. */
function applyTrims(file: BuildingsFile, scenery: SceneryFile): BuildingsFile {
  const buildings = file.buildings.flatMap((b) => {
    const parts = scenery.trims[b.id];
    return parts ? parts.map((footprint) => ({ ...b, footprint, osmFootprint: b.footprint })) : [b];
  });
  return { ...file, buildings };
}

export function validateDistrictBundle(
  netRaw: unknown,
  bldRaw: unknown,
  watRaw: unknown,
  sceneryRaw?: unknown,
): DistrictBundle {
  const network = NetworkFileSchema.parse(netRaw);
  const buildings = BuildingsFileSchema.parse(bldRaw);
  const water = WaterFileSchema.parse(watRaw);

  if (buildings.districtId !== network.districtId || water.districtId !== network.districtId) {
    throw new Error(
      `District mismatch across map files (network=${network.districtId}, buildings=${buildings.districtId}, water=${water.districtId})`,
    );
  }

  return addScenery({ network, buildings, water, scenery: null }, sceneryRaw);
}

/** The map with its scenery, or the same map when the scenery file is not usable. */
function addScenery(base: DistrictBundle, sceneryRaw: unknown): DistrictBundle {
  const parsed = SceneryFileSchema.safeParse(sceneryRaw);
  if (sceneryRaw && !parsed.success) {
    console.warn("scenery.json does not match this app version; showing the plain map.");
  }
  if (!parsed.success || parsed.data.districtId !== base.network.districtId) return base;

  const scenery = parsed.data;
  return { ...base, buildings: applyTrims(base.buildings, scenery), scenery };
}

/** Rechecks with the server each time, so a cached file never meets a newer app version. */
async function fetchJson(url: string, signal?: AbortSignal): Promise<unknown> {
  const response = await fetch(url, { signal, cache: "no-cache" });
  if (!response.ok) {
    throw new Error(`Failed to fetch ${url} (HTTP ${response.status})`);
  }
  return response.json() as Promise<unknown>;
}

/** Loads what the map and the simulation need. `loadScenery` adds the details afterwards. */
export async function loadDistrictBundle(
  basePath = "/data/naga-centro-magsaysay",
  signal?: AbortSignal,
): Promise<DistrictBundle> {
  const [netRaw, bldRaw, watRaw] = await Promise.all([
    fetchJson(`${basePath}/network.json`, signal),
    fetchJson(`${basePath}/buildings.json`, signal),
    fetchJson(`${basePath}/water.json`, signal),
  ]);

  return validateDistrictBundle(netRaw, bldRaw, watRaw);
}

/**
 * Adds the scenery file, the largest download, to a map that is already showing.
 * Never rejects: scenery only changes looks, so a failed load returns the same bundle.
 */
export async function loadScenery(
  base: DistrictBundle,
  basePath = "/data/naga-centro-magsaysay",
  signal?: AbortSignal,
): Promise<DistrictBundle> {
  const raw = await fetchJson(`${basePath}/scenery.json`, signal).catch(() => null);
  return addScenery(base, raw);
}
