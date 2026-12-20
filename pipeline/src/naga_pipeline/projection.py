"""UTM Zone 51N local-meter projection and deterministic polyline kinematics."""

from __future__ import annotations

import math

from pyproj import Transformer

from naga_pipeline.schemas import Point2D


class LocalProjector:
    """Projects WGS84 (lon, lat) into local meters centered on an origin."""

    def __init__(self, origin_lat: float, origin_lon: float, epsg: int = 32651) -> None:
        self._transformer = Transformer.from_crs("EPSG:4326", f"EPSG:{epsg}", always_xy=True)
        ox, oy = self._transformer.transform(origin_lon, origin_lat)
        self.origin_x = float(ox)
        self.origin_y = float(oy)

    def to_local(self, lon: float, lat: float, decimals: int = 2) -> Point2D:
        x, y = self._transformer.transform(lon, lat)
        return (round(float(x) - self.origin_x, decimals), round(float(y) - self.origin_y, decimals))


def compute_polyline_kinematics(
    raw_points: list[Point2D],
    decimals: int = 2,
    min_total_length_m: float = 0.05,
) -> tuple[list[Point2D], float, list[float], list[Point2D]] | None:
    """Remove duplicate consecutive vertices and compute segment lengths and unit vectors.

    Returns None when the polyline is degenerate (shorter than `min_total_length_m`)
    instead of fabricating synthetic geometry.
    """
    pts: list[Point2D] = []
    for x, y in raw_points:
        p = (round(x, decimals), round(y, decimals))
        if not pts or math.hypot(p[0] - pts[-1][0], p[1] - pts[-1][1]) >= 0.05:
            pts.append(p)

    if len(pts) < 2:
        return None

    seg_lengths: list[float] = []
    seg_units: list[Point2D] = []
    total = 0.0
    for i in range(len(pts) - 1):
        dx = pts[i + 1][0] - pts[i][0]
        dy = pts[i + 1][1] - pts[i][1]
        seg_len = math.hypot(dx, dy)
        if seg_len < 1e-4:
            continue
        seg_lengths.append(round(seg_len, 4))
        seg_units.append((round(dx / seg_len, 6), round(dy / seg_len, 6)))
        total += seg_len

    if not seg_lengths or total < min_total_length_m:
        return None

    return pts, round(total, 3), seg_lengths, seg_units


def sample_point_along_polyline(
    points: list[Point2D],
    seg_lengths: list[float],
    seg_units: list[Point2D],
    distance_m: float,
) -> tuple[Point2D, Point2D]:
    """Return (position, unit_vector) at `distance_m` along a polyline."""
    if distance_m <= 0.0:
        return points[0], seg_units[0]
    acc = 0.0
    for idx, seg_len in enumerate(seg_lengths):
        if acc + seg_len >= distance_m or idx == len(seg_lengths) - 1:
            t = max(0.0, min(seg_len, distance_m - acc))
            ux, uy = seg_units[idx]
            x = points[idx][0] + ux * t
            y = points[idx][1] + uy * t
            return (x, y), (ux, uy)
        acc += seg_len
    return points[-1], seg_units[-1]


def offset_point_right(point: Point2D, unit: Point2D, right_offset_m: float) -> Point2D:
    """Shift a point to the right of its heading vector (+X East, +Y North)."""
    ux, uy = unit
    rx, ry = uy, -ux
    return (point[0] + rx * right_offset_m, point[1] + ry * right_offset_m)


def sample_quadratic_bezier(
    p0: Point2D,
    p1: Point2D,
    p2: Point2D,
    segments: int = 4,
) -> list[Point2D]:
    """Sample a quadratic Bezier curve into a piecewise-linear polyline."""
    out: list[Point2D] = []
    for i in range(segments + 1):
        t = i / segments
        u = 1.0 - t
        x = u * u * p0[0] + 2.0 * u * t * p1[0] + t * t * p2[0]
        y = u * u * p0[1] + 2.0 * u * t * p1[1] + t * t * p2[1]
        out.append((round(x, 2), round(y, 2)))
    return out
