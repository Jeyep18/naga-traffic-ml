"""Checks for the visual-only street scenery."""

from __future__ import annotations

import pytest
from shapely.geometry import Point, Polygon, box

pytest.importorskip("numpy")

from naga_pipeline.scenery import (
    classify_building,
    mall_parking,
    polygons_of,
    road_half_width,
    to_shapes,
    trim_to_road,
)


def test_drawn_road_is_never_narrower_than_simulated_lanes() -> None:
    two_way = {"lanes": 2, "laneWidthM": 3.2, "oneway": False}
    one_way = {"lanes": 2, "laneWidthM": 3.2, "oneway": True}
    assert road_half_width(two_way, 0.0) == pytest.approx(6.4)
    assert road_half_width(one_way, 0.0) == pytest.approx(3.2)
    # A narrow OSM width is ignored; a wider one is used.
    assert road_half_width(two_way, 5.0) == pytest.approx(6.4)
    assert road_half_width(two_way, 16.0) == pytest.approx(8.0)


def test_buildings_are_classified_from_tags_then_size() -> None:
    assert classify_building({"building": "church"}, 900.0, True) == "church"
    assert classify_building({"building": "retail"}, 28_000.0, True) == "mall"
    assert classify_building({"building": "yes"}, 120.0, True) == "shophouse"
    assert classify_building({"building": "yes"}, 120.0, False) == "house"
    assert classify_building({"building": "yes"}, 10.0, False) == "shed"


def test_parking_bays_stay_inside_the_lot_and_apart() -> None:
    mall = box(0, 0, 120, 80)
    road = box(-60, -14, 180, -8)
    lot, bays = mall_parking(mall, road.union(mall))
    assert len(bays) > 40
    assert lot.intersection(road).area == pytest.approx(0.0, abs=1e-6)
    corners = {(x, y) for x, y, _, _ in bays}
    assert len(corners) == len(bays)
    for x, y, ux, uy in bays:
        assert lot.buffer(0.05).contains(Point(x + ux * 2.5, y + uy * 2.5))
        assert ux * ux + uy * uy == pytest.approx(1.0, abs=1e-3)


def test_buildings_are_cut_back_to_the_road() -> None:
    road = box(0, 0, 100, 6)
    assert trim_to_road(box(10, 6.5, 20, 16), road) is None
    (part,) = trim_to_road(box(10, 4, 20, 16), road) or []
    assert part.area == pytest.approx(100.0)
    assert part.intersection(road).area == pytest.approx(0.0, abs=1e-6)
    # Split by the road, and swallowed by it.
    assert len(trim_to_road(box(10, -10, 20, 16), road) or []) == 2
    assert trim_to_road(box(10, 1, 14, 5), road) == []


def test_shapes_keep_holes() -> None:
    ring = box(0, 0, 20, 20).difference(box(5, 5, 15, 15))
    (shape,) = to_shapes(ring, 1.0)
    assert len(shape.holes) == 1
    assert Polygon(shape.outer, shape.holes).area == pytest.approx(ring.area)
    assert polygons_of(box(0, 0, 1, 1), 5.0) == []
