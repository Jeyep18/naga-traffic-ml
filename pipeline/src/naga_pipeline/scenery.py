"""Build scenery.json: visual-only streetscape shapes layered over the simulation map.

Reads the committed network, building and water files without changing them, so the simulation and
the trained signal policy are unaffected. Curbs, trees, poles and most heights are estimates.
"""

from __future__ import annotations

import argparse
import itertools
import json
import math
import random
import re
from pathlib import Path
from typing import Any, Literal

import numpy as np
import shapely
import shapely.ops
from pydantic import BaseModel
from shapely.geometry import LineString, MultiPoint, Point, Polygon, box
from shapely.geometry.base import BaseGeometry
from shapely.ops import unary_union

from naga_pipeline.builder import DistrictConfig
from naga_pipeline.extractor import extract_osm_features
from naga_pipeline.projection import LocalProjector
from naga_pipeline.schemas import Point2D

# Every mapped building in the district.
CITY_BOUNDS = (-680.0, -700.0, 2470.0, 2080.0)
SIDEWALK_M = 1.9
# Gap kept between a drawn building and the edge of the road.
ROAD_GAP_M = 0.35
POLE_SPACING_M = 34.0
FRONTAGE_M = 13.0
PARKING_REACH_M = 30.0
BAY_WIDTH_M = 2.5
BAY_LENGTH_M = 5.0
AISLE_M = 7.0
BANK_M = 2.6
ROAD_TILE_M = 350.0
WALKWAY_M = 1.4

HeightBasis = Literal["osm", "levels", "open-buildings", "area"]
BuildingKind = Literal[
    "house",
    "shophouse",
    "office",
    "mall",
    "church",
    "school",
    "warehouse",
    "shed",
    "arena",
]


class PolygonShape(BaseModel):
    outer: list[Point2D]
    holes: list[list[Point2D]] = []


class SceneryBuilding(BaseModel):
    id: str
    kind: BuildingKind
    name: str | None = None
    heightM: float
    heightBasis: HeightBasis
    # Indexes of footprint walls that face a street (wall i runs from vertex i to i + 1).
    streetWalls: list[int]
    # Free space between the walls and the road, which limits eaves and awnings.
    clearanceM: float


class Pole(BaseModel):
    x: float
    y: float
    # Unit vector pointing from the pole toward the road.
    ux: float
    uy: float
    lamp: bool


class Bridge(BaseModel):
    name: str | None
    # Centerline over the river plus a short approach, and half the width with walkways.
    line: list[Point2D]
    halfM: float


class SceneryFile(BaseModel):
    version: Literal[1] = 1
    districtId: str
    bounds: tuple[float, float, float, float]
    heightSource: str = "Google Open Buildings 2.5D Temporal (2023), CC BY 4.0"
    asphalt: list[PolygonShape]
    sidewalks: list[PolygonShape]
    paved: list[PolygonShape]
    # Estimated car parks around malls: OSM does not map them here.
    parking: list[PolygonShape]
    # Corner of each parking bay plus the unit direction it runs in, away from the wall.
    bays: list[tuple[float, float, float, float]]
    # Whole city: footprints cut back where the drawn road is wider than the mapped gap between
    # buildings. An empty list means nothing useful was left. buildings.json keeps the OSM shape.
    trims: dict[str, list[list[Point2D]]]
    buildings: list[SceneryBuilding]
    # x, y and relative size. Positions are estimated.
    trees: list[tuple[float, float, float]]
    poles: list[Pole]
    # Opening in the ground for the river, its sloping banks, and the water surface.
    river: list[PolygonShape]
    banks: list[PolygonShape]
    waterline: list[PolygonShape]
    bridges: list[Bridge]
    # Pairs of pole indexes joined by overhead wires.
    wires: list[tuple[int, int]]


def polygons_of(geom: BaseGeometry, min_area: float) -> list[Polygon]:
    parts = getattr(geom, "geoms", [geom])
    return [p for p in parts if p.geom_type == "Polygon" and p.area >= min_area]


def to_shapes(
    geom: BaseGeometry, min_area: float, tolerance: float = 0.08
) -> list[PolygonShape]:
    def ring(coords: Any) -> list[Point2D]:
        return [(round(x, 2), round(y, 2)) for x, y in list(coords)[:-1]]

    return [
        PolygonShape(
            outer=ring(p.exterior.coords),
            holes=[ring(h.coords) for h in p.interiors if Polygon(h).area >= 1.0],
        )
        for p in polygons_of(geom.simplify(tolerance), min_area)
    ]


def trim_to_road(poly: Polygon, road: BaseGeometry) -> list[Polygon] | None:
    """Building parts left outside `road`, or None when the building is already clear of it."""
    if poly.intersection(road).area < 0.02:
        return None
    # Opening by 0.4 m removes slivers too thin to be a wall.
    left = (
        poly.difference(road)
        .buffer(-0.4)
        .buffer(0.4, join_style="mitre")
        .difference(road)
    )
    parts = [Polygon(p.exterior).simplify(0.12) for p in polygons_of(left, 4.0)]
    return [shapely.geometry.polygon.orient(p) for p in parts]


def parse_width(tags: dict[str, str]) -> float:
    m = re.search(r"\d+(?:\.\d+)?", tags.get("width", ""))
    return min(30.0, float(m.group(0))) if m else 0.0


def road_half_width(edge: dict[str, Any], osm_width: float) -> float:
    """Half the drawn road width. Never narrower than the simulated lanes."""
    lanes = edge["lanes"] * edge["laneWidthM"]
    return max(lanes * (0.5 if edge["oneway"] else 1.0), osm_width * 0.5)


def classify_building(
    tags: dict[str, str], area: float, near_main_road: bool
) -> BuildingKind:
    b = tags.get("building", "yes")
    amenity = tags.get("amenity", "")
    if b in ("church", "chapel", "cathedral") or amenity == "place_of_worship":
        return "church"
    if b in ("stadium", "sports_hall"):
        return "arena"
    if b in ("school", "university", "college") or amenity in (
        "school",
        "university",
        "college",
    ):
        return "school"
    if b in ("industrial", "warehouse"):
        return "warehouse"
    if b == "roof" and area > 700.0:
        return "warehouse"
    if b == "roof" or area < 18.0:
        return "shed"
    if area > 5000.0 and (b == "retail" or "shop" in tags or amenity == "marketplace"):
        return "mall"
    if b in ("house", "residential"):
        return "house"
    if (
        b in ("commercial", "retail", "public", "hospital", "apartments")
        or "office" in tags
    ):
        return "office" if area > 320.0 else "shophouse"
    if area > 700.0:
        return "office"
    return "shophouse" if near_main_road else "house"


def mall_parking(
    poly: Polygon, blocked: BaseGeometry
) -> tuple[BaseGeometry, list[tuple[float, float, float, float]]]:
    """Car park around a mall, with one row of bays facing each long wall."""
    lot = (
        poly.buffer(PARKING_REACH_M, join_style="mitre")
        .difference(blocked)
        .buffer(-3.5)
        .buffer(3.5)
    )
    # Ground cut off by neighbouring houses is not part of the car park.
    lot = unary_union([p for p in polygons_of(lot, 40.0) if p.distance(poly) < 2.0])
    bays: list[tuple[float, float, float, float]] = []
    taken: list[Polygon] = []
    ring = list(shapely.geometry.polygon.orient(poly.simplify(1.0)).exterior.coords)
    for (ax, ay), (bx, by) in itertools.pairwise(ring):
        length = math.hypot(bx - ax, by - ay)
        if length < 14.0:
            continue
        tx, ty = (bx - ax) / length, (by - ay) / length
        nx, ny = ty, -tx
        for k in range(int(length / BAY_WIDTH_M)):
            # Leave a gap for people and planting after every 12 bays.
            if k % 13 == 12:
                continue
            x = ax + tx * k * BAY_WIDTH_M + nx * AISLE_M
            y = ay + ty * k * BAY_WIDTH_M + ny * AISLE_M
            w, d = BAY_WIDTH_M, BAY_LENGTH_M
            bay = Polygon(
                [
                    (x, y),
                    (x + tx * w, y + ty * w),
                    (x + tx * w + nx * d, y + ty * w + ny * d),
                    (x + nx * d, y + ny * d),
                ]
            )
            if lot.contains(bay) and not any(
                t.intersection(bay).area > 0.1 for t in taken[-200:]
            ):
                taken.append(bay)
                bays.append((round(x, 2), round(y, 2), round(nx, 4), round(ny, 4)))
    return lot, bays


class NearbyPoints:
    """Accepts points only when none accepted before is closer than `gap`."""

    def __init__(self, gap: float) -> None:
        self.gap = gap
        self.cells: dict[tuple[int, int], list[Point2D]] = {}

    def add(self, x: float, y: float) -> bool:
        i, j = math.floor(x / self.gap), math.floor(y / self.gap)
        for di, dj in itertools.product((-1, 0, 1), repeat=2):
            for px, py in self.cells.get((i + di, j + dj), []):
                if math.hypot(px - x, py - y) < self.gap:
                    return False
        self.cells.setdefault((i, j), []).append((x, y))
        return True


class HeightRaster:
    """Google Open Buildings height band cropped to the district (0.5 m cells, UTM 51N)."""

    def __init__(self, path: Path, projector: LocalProjector) -> None:
        with np.load(path) as f:
            self.height = f["data"][1]
            self.presence = f["data"][2]
            self.left = float(f["bounds"][0]) - projector.origin_x
            self.top = float(f["bounds"][3]) - projector.origin_y

    def sample(self, poly: Polygon) -> float | None:
        # Effective resolution is about 4 m, so keep away from edges where the footprint allows.
        inner = poly.buffer(-1.5)
        poly = poly if inner.is_empty else inner
        x0, y0, x1, y1 = poly.bounds
        c0, c1 = int((x0 - self.left) * 2), int((x1 - self.left) * 2) + 1
        r0, r1 = int((self.top - y1) * 2), int((self.top - y0) * 2) + 1
        if c0 < 0 or r0 < 0 or r1 > self.height.shape[0] or c1 > self.height.shape[1]:
            return None
        rows, cols = np.mgrid[r0:r1, c0:c1]
        inside = shapely.contains_xy(
            poly, self.left + (cols + 0.5) * 0.5, self.top - (rows + 0.5) * 0.5
        )
        ok = (
            inside
            & (self.presence[r0:r1, c0:c1] > 0.3)
            & (self.height[r0:r1, c0:c1] > 1.0)
        )
        if ok.sum() < 8:
            return None
        return float(np.percentile(self.height[r0:r1, c0:c1][ok], 70))


def building_height(
    b: dict[str, Any], poly: Polygon, raster: HeightRaster | None
) -> tuple[float, HeightBasis]:
    if b["heightSource"] == "osm":
        return b["heightM"], "osm"
    if b.get("levels"):
        return b["heightM"], "levels"
    h = raster.sample(poly) if raster else None
    if h is None:
        return b["heightM"], "area"
    return round(max(2.8, min(90.0, h)), 1), "open-buildings"


def build_scenery(
    data_dir: Path,
    osm_xml: Path,
    heights: Path | None,
    bounds: tuple[float, float, float, float],
    cfg: DistrictConfig,
) -> SceneryFile:
    network = json.loads((data_dir / "network.json").read_text(encoding="utf-8"))
    buildings = json.loads((data_dir / "buildings.json").read_text(encoding="utf-8"))[
        "buildings"
    ]
    water_raw = json.loads((data_dir / "water.json").read_text(encoding="utf-8"))[
        "polygons"
    ]
    osm = extract_osm_features(osm_xml, cfg.outer_bbox)
    projector = LocalProjector(cfg.origin_lat, cfg.origin_lon)
    raster = HeightRaster(heights, projector) if heights else None

    area = box(*bounds)
    reach = area.buffer(40.0)
    way_width = {w.osm_id: parse_width(w.tags) for w in osm.road_ways}
    building_tags = {f"b-{w.osm_id}": w.tags for w in osm.buildings}

    # Roads: lanes, junction corners and every turn path, joined with rounded curb corners.
    strips: list[BaseGeometry] = []
    centerlines: list[tuple[LineString, float, bool]] = []
    bridges: list[Bridge] = []
    water = unary_union([Polygon(w["ring"]).buffer(0) for w in water_raw])
    seen: set[frozenset[str]] = set()
    corner_points: dict[str, list[Point2D]] = {}
    for e in network["edges"]:
        line = LineString(e["points"])
        half = road_half_width(e, way_width.get(e["osmWayId"], 0.0))
        strips.append(line.buffer(half, cap_style="flat", join_style="round"))
        main = e["highway"].split("_")[0] in ("primary", "secondary", "tertiary")
        key = frozenset((e["fromNode"], e["toNode"]))
        if e["oneway"] or key not in seen:
            seen.add(key)
            centerlines.append((line, half, main))
            over = line.intersection(water)
            if over.length > 1.0:
                s = sorted(
                    line.project(Point(p))
                    for g in getattr(over, "geoms", [over])
                    for p in g.coords
                )
                span = shapely.ops.substring(
                    line, max(0.0, s[0] - 2.0), min(line.length, s[-1] + 2.0)
                )
                bridges.append(
                    Bridge(
                        name=e["name"],
                        line=[(round(x, 2), round(y, 2)) for x, y in span.coords],
                        halfM=round(half + WALKWAY_M, 2),
                    )
                )
        for node, dist in (
            (e["fromNode"], e["startOffsetM"]),
            (e["toNode"], e["lengthM"] - e["stopLineOffsetM"]),
        ):
            p, q = line.interpolate(dist), line.interpolate(dist + 0.1)
            d = math.hypot(q.x - p.x, q.y - p.y) or 1.0
            nx, ny = -(q.y - p.y) / d * half, (q.x - p.x) / d * half
            corner_points.setdefault(node, []).extend(
                [(p.x + nx, p.y + ny), (p.x - nx, p.y - ny)]
            )
    for n in network["nodes"]:
        if len(corner_points.get(n["id"], [])) >= 6:
            strips.append(MultiPoint(corner_points[n["id"]]).convex_hull)
        strips += [LineString(m["points"]).buffer(1.4) for m in n["movements"]]
    for r in network["contextRoads"]:
        line = LineString(r["points"])
        width = max(r["widthM"], way_width.get(int(r["id"].split("-")[1]), 0.0))
        strips.append(line.buffer(width * 0.5, cap_style="round"))
    asphalt = unary_union(strips).buffer(2.5).buffer(-2.5)

    keep_clear = asphalt.buffer(ROAD_GAP_M)
    clear_parts = shapely.STRtree(polygons_of(keep_clear, 0.0))
    trims: dict[str, list[list[Point2D]]] = {}
    footprints: list[tuple[dict[str, Any], Polygon]] = []
    for b in buildings:
        poly = Polygon(b["footprint"]).buffer(0)
        near = clear_parts.query(poly, predicate="intersects")
        parts = trim_to_road(poly, keep_clear) if len(near) else None
        if parts is None:
            footprints.append((b, poly))
            continue
        trims[b["id"]] = [s.outer for p in parts for s in to_shapes(p, 0.0, 0.0)]
        footprints += [
            ({**b, "footprint": ring}, Polygon(ring)) for ring in trims[b["id"]]
        ]
    local = [
        (b, p)
        for b, p in footprints
        if p.intersects(reach) and p.geom_type == "Polygon"
    ]
    built = unary_union([p for _, p in local])
    sidewalks = (
        asphalt.buffer(SIDEWALK_M, join_style="round")
        .difference(asphalt)
        .difference(built.buffer(0.05))
        .difference(water)
        .buffer(-0.3)
        .buffer(0.3)
    )

    out_buildings: list[SceneryBuilding] = []
    paved: list[BaseGeometry] = []
    parking: list[BaseGeometry] = []
    bays: list[tuple[float, float, float, float]] = []
    not_lot = unary_union([asphalt.buffer(SIDEWALK_M), built.buffer(4.0), water])
    main_roads = unary_union([c.buffer(h) for c, h, main in centerlines if main])
    any_road = unary_union([c.buffer(h) for c, h, _ in centerlines])
    for shape in (main_roads, any_road, built, asphalt):
        shapely.prepare(shape)
    for b, poly in local:
        if not area.contains(poly.centroid):
            continue
        tags = building_tags.get(b["id"], {})
        kind = classify_building(
            tags, b["areaM2"], poly.distance(main_roads) < FRONTAGE_M
        )
        height, basis = building_height(b, poly, raster)
        ring = b["footprint"]
        ccw = Polygon(ring).exterior.is_ccw
        street: list[int] = []
        for i, a in enumerate(ring):
            c = ring[(i + 1) % len(ring)]
            length = math.hypot(c[0] - a[0], c[1] - a[1])
            if length < 2.5:
                continue
            side = 1.0 if ccw else -1.0
            nx, ny = (c[1] - a[1]) / length * side, -(c[0] - a[0]) / length * side
            mx, my = (a[0] + c[0]) / 2, (a[1] + c[1]) / 2
            ray = LineString(
                [
                    (mx + nx * 0.2, my + ny * 0.2),
                    (mx + nx * FRONTAGE_M, my + ny * FRONTAGE_M),
                ]
            )
            if ray.intersects(any_road) and not ray.intersects(built):
                street.append(i)
        out_buildings.append(
            SceneryBuilding(
                id=b["id"],
                kind=kind,
                name=tags.get("name"),
                heightM=height,
                heightBasis=basis,
                streetWalls=street,
                clearanceM=round(min(9.0, poly.distance(asphalt)), 2),
            )
        )
        if kind == "mall":
            lot, lot_bays = mall_parking(
                poly, not_lot.difference(poly.buffer(4.0)).union(poly.buffer(1.0))
            )
            parking.append(lot)
            bays += lot_bays
        if kind in ("mall", "office", "shophouse", "school", "church"):
            paved.append(poly.buffer(7.0, join_style="mitre"))

    rng = random.Random(7)
    pole_blocked = unary_union([asphalt.buffer(0.25), built.buffer(0.5), water])
    shapely.prepare(pole_blocked)
    pole_grid = NearbyPoints(12.0)
    poles: list[Pole] = []
    wires: list[tuple[int, int]] = []
    for line, half, _main in centerlines:
        if line.length < 24.0:
            continue
        previous: int | None = None
        count = max(1, round(line.length / POLE_SPACING_M))
        for k in range(count):
            s = (k + 0.5) / count * line.length
            p, q = line.interpolate(s), line.interpolate(min(line.length, s + 0.2))
            d = math.hypot(q.x - p.x, q.y - p.y) or 1.0
            rx, ry = (q.y - p.y) / d, -(q.x - p.x) / d
            x, y = p.x + rx * (half + 0.75), p.y + ry * (half + 0.75)
            pt = Point(x, y)
            if (
                not area.contains(pt)
                or pole_blocked.contains(pt)
                or not pole_grid.add(x, y)
            ):
                previous = None
                continue
            poles.append(
                Pole(
                    x=round(x, 2),
                    y=round(y, 2),
                    ux=round(-rx, 4),
                    uy=round(-ry, 4),
                    lamp=k % 2 == 0,
                )
            )
            if previous is not None:
                wires.append((previous, len(poles) - 1))
            previous = len(poles) - 1

    trees: list[tuple[float, float, float]] = []
    tree_grid = NearbyPoints(4.0)
    riverside = water.buffer(16.0)
    shapely.prepare(riverside)
    lots = unary_union(parking).intersection(area) if parking else Polygon()
    tree_blocked = unary_union([asphalt.buffer(1.2), built.buffer(1.6), water, lots])
    shapely.prepare(tree_blocked)
    x0, y0, x1, y1 = bounds
    for _ in range(int(area.area / 45.0)):
        x, y = rng.uniform(x0, x1), rng.uniform(y0, y1)
        # Slow noise groups trees into clumps instead of an even scatter.
        clump = (
            math.sin(x * 0.031 + 1.7) + math.sin(y * 0.037) + math.sin((x + y) * 0.019)
        )
        at = Point(x, y)
        if tree_blocked.contains(at):
            continue
        if clump + (1.6 if riverside.contains(at) else 0.0) < rng.uniform(-0.5, 2.7):
            continue
        if tree_grid.add(x, y):
            trees.append((round(x, 1), round(y, 1), round(rng.uniform(0.65, 1.3), 2)))

    # Banks stop short of houses and roads beside the river, but run on under the bridges.
    decks = unary_union(
        [LineString(b.line).buffer(b.halfM + 6.0, cap_style="flat") for b in bridges]
    )
    beside = unary_union(
        [built.buffer(0.6), asphalt.buffer(SIDEWALK_M).difference(decks)]
    )
    river = water.difference(beside).buffer(-1.0).buffer(1.0).simplify(0.2)
    river = unary_union(polygons_of(river, 60.0))
    waterline = unary_union(polygons_of(river.buffer(-BANK_M).simplify(0.2), 20.0))

    tiles = [
        box(x, y, x + ROAD_TILE_M, y + ROAD_TILE_M)
        for x in np.arange(x0, x1, ROAD_TILE_M)
        for y in np.arange(y0, y1, ROAD_TILE_M)
    ]
    asphalt_shapes = [
        s
        for t in tiles
        for s in to_shapes(asphalt.intersection(area).intersection(t), 1.0)
    ]

    paved_area = (
        unary_union(paved).intersection(area).difference(water) if paved else Polygon()
    )
    return SceneryFile(
        districtId=network["districtId"],
        bounds=bounds,
        asphalt=asphalt_shapes,
        sidewalks=to_shapes(sidewalks.intersection(area), 2.0),
        paved=to_shapes(paved_area, 10.0),
        parking=to_shapes(lots, 40.0),
        bays=bays,
        trims=trims,
        buildings=out_buildings,
        trees=trees,
        river=to_shapes(river, 0.0, 0.0),
        banks=to_shapes(river.difference(waterline), 0.5, 0.0),
        waterline=to_shapes(waterline, 0.0, 0.0),
        bridges=bridges,
        poles=poles,
        wires=wires,
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--data", type=Path, default=Path("../data/naga-centro-magsaysay")
    )
    parser.add_argument(
        "--osm-xml",
        type=Path,
        default=Path("../.cache/osm/naga-centro-magsaysay.osm.xml"),
    )
    parser.add_argument(
        "--heights", type=Path, default=Path("../.cache/heights/naga_2023.npz")
    )
    args = parser.parse_args()

    heights = args.heights if args.heights.exists() else None
    if heights is None:
        print("No height raster found: keeping heights guessed from footprint area.")
    scenery = build_scenery(
        args.data, args.osm_xml, heights, CITY_BOUNDS, DistrictConfig()
    )
    out = args.data / "scenery.json"
    out.write_text(scenery.model_dump_json(), encoding="utf-8")

    def tally(values: list[str]) -> dict[str, int]:
        return {v: values.count(v) for v in sorted(set(values))}

    print(
        f"Trimmed to the curb: {len(scenery.trims)}, left out: {sum(not t for t in scenery.trims.values())}"
    )
    print(f"Kinds:   {tally([b.kind for b in scenery.buildings])}")
    print(f"Heights: {tally([b.heightBasis for b in scenery.buildings])}")
    print(
        f"Asphalt {len(scenery.asphalt)}, sidewalks {len(scenery.sidewalks)}, trees {len(scenery.trees)}, "
        f"poles {len(scenery.poles)}, size {out.stat().st_size / 1024:.0f} KiB"
    )


if __name__ == "__main__":
    main()
