"""Build validated network.json, buildings.json, and water.json from clipped OSM XML."""

from __future__ import annotations

import math
import re
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import networkx as nx
import osmnx as ox
from shapely.geometry import LineString, MultiLineString, MultiPolygon, Polygon, box
from shapely.ops import unary_union

from naga_pipeline.extractor import (
    DRIVABLE_HIGHWAYS,
    ExtractedOsmData,
    extract_osm_features,
    parse_width,
)
from naga_pipeline.projection import (
    LocalProjector,
    compute_polyline_kinematics,
    offset_point_right,
    sample_point_along_polyline,
    sample_quadratic_bezier,
)
from naga_pipeline.schemas import (
    BuildingData,
    BuildingsFile,
    ContextRoad,
    CrossingData,
    EdgeData,
    NetworkFile,
    NetworkStats,
    NodeData,
    PhaseArbitration,
    PoiData,
    Point2D,
    Provenance,
    SignalConfig,
    SignalPhase,
    TurnMovement,
    TurnType,
    WaterFile,
    WaterPolygon,
)

MAIN_SIM_CLASSES = frozenset(
    {
        "motorway",
        "trunk",
        "primary",
        "secondary",
        "tertiary",
        "unclassified",
        "motorway_link",
        "trunk_link",
        "primary_link",
        "secondary_link",
        "tertiary_link",
    }
)
CENTRO_EXTRA_CLASSES = frozenset({"residential", "living_street"})

DEFAULT_LANES_PER_DIR: dict[str, int] = {
    "motorway": 2,
    "trunk": 2,
    "primary": 2,
    "secondary": 2,
    "tertiary": 1,
    "unclassified": 1,
    "residential": 1,
    "living_street": 1,
}

DEFAULT_LANE_WIDTH_M: dict[str, float] = {
    "motorway": 3.4,
    "trunk": 3.3,
    "primary": 3.2,
    "secondary": 3.1,
    "tertiary": 3.0,
    "unclassified": 2.9,
    "residential": 2.8,
    "living_street": 2.6,
}

DEFAULT_SPEED_KPH: dict[str, float] = {
    "motorway": 60.0,
    "trunk": 45.0,
    "primary": 40.0,
    "secondary": 35.0,
    "tertiary": 30.0,
    "unclassified": 25.0,
    "residential": 22.0,
    "living_street": 15.0,
}

POI_WEIGHTS: dict[str, float] = {
    "university": 5.0,
    "college": 3.5,
    "school": 3.0,
    "marketplace": 4.5,
    "mall": 4.5,
    "supermarket": 2.5,
    "hospital": 3.0,
    "bus_station": 4.0,
    "townhall": 2.5,
    "office": 2.0,
    "bank": 1.5,
    "clinic": 1.5,
    "place_of_worship": 2.0,
}


@dataclass(frozen=True)
class DistrictConfig:
    district_id: str = "naga-centro-magsaysay-v1"
    district_name: str = "Naga City (Centro, Panganiban Drive, Magsaysay Ave & Balatas)"
    outer_bbox: tuple[float, float, float, float] = (123.182, 13.618, 123.210, 13.642)
    centro_bbox: tuple[float, float, float, float] = (123.183, 13.619, 123.200, 13.632)
    origin_lat: float = 13.6235
    origin_lon: float = 123.1878
    osm_source: str = "Geofabrik philippines-latest.osm.pbf (OpenStreetMap contributors, ODbL)"


def _first_str(val: Any) -> str | None:
    if val is None:
        return None
    if isinstance(val, list):
        return str(val[0]) if val else None
    return str(val)


def _first_int(val: Any) -> int | None:
    s = _first_str(val)
    if s is None:
        return None
    m = re.search(r"\d+", s)
    return int(m.group(0)) if m else None


def _base_hw_class(hw: str) -> str:
    return hw.removesuffix("_link")


def _parse_lanes(raw_lanes: str | None, hw_base: str, oneway: bool) -> tuple[int, Provenance]:
    if raw_lanes:
        m = re.search(r"\d+", raw_lanes)
        if m:
            total = int(m.group(0))
            if oneway and total >= 1:
                return min(6, total), "osm"
            if not oneway and total >= 2:
                # Two-way road with >= 2 total lanes splits cleanly per direction
                return min(6, total // 2), "osm"
            # Two-way road tagged lanes=1 (shared single-lane alley) expanded to 1 per dir is estimated
            return 1, "estimated"
    return DEFAULT_LANES_PER_DIR.get(hw_base, 1), "estimated"


def _parse_speed_mps(raw: str | None, hw_base: str) -> tuple[float, Provenance]:
    if raw:
        m = re.search(r"(\d+(?:\.\d+)?)", raw)
        if m:
            val = float(m.group(1))
            if "mph" in raw.lower():
                val *= 1.60934
            val = max(10.0, min(100.0, val))
            return round(val / 3.6, 3), "osm"
    kph = DEFAULT_SPEED_KPH.get(hw_base, 25.0)
    return round(kph / 3.6, 3), "estimated"


def _parse_building_height(tags: dict[str, str], area_m2: float) -> tuple[float, Provenance, float | None]:
    """Return (heightM, heightSource, rawLevels). Only explicit OSM `height` tags count as 'osm'."""
    lvl_raw = tags.get("building:levels")
    levels_val: float | None = None
    if lvl_raw:
        m_lvl = re.search(r"(\d+(?:\.\d+)?)", lvl_raw)
        if m_lvl:
            levels_val = round(max(1.0, min(30.0, float(m_lvl.group(1)))), 1)

    h_raw = tags.get("height")
    if h_raw:
        m = re.search(r"(\d+(?:\.\d+)?)", h_raw)
        if m:
            h = max(2.5, min(90.0, float(m.group(1))))
            return round(h, 2), "osm", levels_val

    if levels_val is not None:
        return round(levels_val * 3.2, 2), "estimated", levels_val
    if area_m2 < 120.0:
        return 4.5, "estimated", None
    if area_m2 < 400.0:
        return 7.5, "estimated", None
    return 11.0, "estimated", None


def _in_bbox(lon: float, lat: float, bbox: tuple[float, float, float, float]) -> bool:
    west, south, east, north = bbox
    return west <= lon <= east and south <= lat <= north


def _lane_right_offset(lane_index: int, total_lanes: int, lane_width_m: float, oneway: bool) -> float:
    """Right-hand traffic lateral offset from road centerline (lane 0 = curb/rightmost)."""
    if oneway:
        return ((total_lanes - 1) * 0.5 - lane_index) * lane_width_m
    return ((total_lanes - 1 - lane_index) + 0.5) * lane_width_m


def _classify_turn(in_u: Point2D, out_u: Point2D, is_reverse: bool) -> TurnType:
    if is_reverse:
        return "uturn"
    dot = in_u[0] * out_u[0] + in_u[1] * out_u[1]
    cross = in_u[0] * out_u[1] - in_u[1] * out_u[0]
    if dot > 0.707:
        return "straight"
    if dot < -0.85:
        return "uturn"
    return "left" if cross > 0 else "right"


def _approach_axis_bucket(unit: Point2D) -> int:
    """Cluster incoming approaches modulo 180 deg into 45-degree orientation buckets (0..3)."""
    angle = math.degrees(math.atan2(unit[1], unit[0])) % 180.0
    return int(((angle + 22.5) % 180.0) // 45.0)


def _turn_control_point(p0: Point2D, in_u: Point2D, p2: Point2D, out_u: Point2D) -> Point2D:
    """Bezier control point where the entry and exit lane directions meet.

    Keeps each turn path tangent to its own lanes, so neighboring and opposing lanes stay a lane
    width apart through the junction. Near-parallel or diverging lanes use the straight midpoint.
    """
    dx, dy = p2[0] - p0[0], p2[1] - p0[1]
    mid = (p0[0] + dx * 0.5, p0[1] + dy * 0.5)
    cross = in_u[0] * out_u[1] - in_u[1] * out_u[0]
    if abs(cross) < 0.17:  # Under about 10 degrees apart
        return mid
    along_in = (dx * out_u[1] - dy * out_u[0]) / cross
    along_out = (in_u[0] * dy - in_u[1] * dx) / cross
    chord = (dx * dx + dy * dy) ** 0.5
    if not (0.0 < along_in < 1.5 * chord and 0.0 < along_out < 1.5 * chord):
        return mid
    return (p0[0] + in_u[0] * along_in, p0[1] + in_u[1] * along_in)


def _build_node_movements_and_signals(
    nodes_by_id: dict[str, NodeData],
    edges_by_id: dict[str, EdgeData],
) -> None:
    incoming: dict[str, list[EdgeData]] = {nid: [] for nid in nodes_by_id}
    outgoing: dict[str, list[EdgeData]] = {nid: [] for nid in nodes_by_id}
    for e in edges_by_id.values():
        incoming[e.toNode].append(e)
        outgoing[e.fromNode].append(e)

    for nid in sorted(nodes_by_id.keys()):
        node = nodes_by_id[nid]
        in_list = sorted(incoming[nid], key=lambda e: e.id)
        out_list = sorted(outgoing[nid], key=lambda e: e.id)
        if not in_list or not out_list:
            continue

        movements: list[TurnMovement] = []
        mov_lines: dict[str, LineString] = {}
        mov_in_source: dict[str, tuple[str, int]] = {}
        mov_out_target: dict[str, tuple[str, int]] = {}

        for e_in in in_list:
            non_reverse_outs = [eo for eo in out_list if eo.toNode != e_in.fromNode]
            candidate_outs = non_reverse_outs if non_reverse_outs else out_list

            stop_dist = max(0.0, e_in.lengthM - e_in.stopLineOffsetM)
            in_base_pt, in_u = sample_point_along_polyline(
                e_in.points, e_in.segLengths, e_in.segUnits, stop_dist
            )

            for e_out in candidate_outs:
                is_rev = e_out.toNode == e_in.fromNode
                start_dist = min(e_out.lengthM * 0.45, e_out.startOffsetM)
                out_base_pt, out_u = sample_point_along_polyline(
                    e_out.points, e_out.segLengths, e_out.segUnits, start_dist
                )
                turn_type = _classify_turn(in_u, out_u, is_rev)

                lane_pairs: list[tuple[int, int]] = []
                if turn_type == "right":
                    lane_pairs.append((0, 0))
                elif turn_type in ("left", "uturn"):
                    lane_pairs.append((e_in.lanes - 1, e_out.lanes - 1))
                else:
                    for fl in range(e_in.lanes):
                        tl = min(fl, e_out.lanes - 1)
                        lane_pairs.append((fl, tl))

                for fl, tl in lane_pairs:
                    in_off = _lane_right_offset(fl, e_in.lanes, e_in.laneWidthM, e_in.oneway)
                    out_off = _lane_right_offset(tl, e_out.lanes, e_out.laneWidthM, e_out.oneway)
                    p0 = offset_point_right(in_base_pt, in_u, in_off)
                    p2 = offset_point_right(out_base_pt, out_u, out_off)
                    ctrl = _turn_control_point(p0, in_u, p2, out_u)
                    raw_curve = sample_quadratic_bezier(p0, ctrl, p2, segments=4)
                    kin = compute_polyline_kinematics(raw_curve, min_total_length_m=0.05)
                    if kin is None:
                        # Straight zero-width connector fallback using heading direction
                        p_end = (round(p0[0] + in_u[0] * 0.5, 2), round(p0[1] + in_u[1] * 0.5, 2))
                        pts = [(round(p0[0], 2), round(p0[1], 2)), p_end]
                        length_m = 0.5
                        seg_lens = [0.5]
                        seg_units = [in_u]
                    else:
                        pts, length_m, seg_lens, seg_units = kin

                    mid_id = f"{nid}:{e_in.id}[{fl}]->{e_out.id}[{tl}]"
                    movements.append(
                        TurnMovement(
                            id=mid_id,
                            fromEdge=e_in.id,
                            fromLane=fl,
                            toEdge=e_out.id,
                            toLane=tl,
                            turnType=turn_type,
                            points=pts,
                            lengthM=max(0.5, length_m),
                            segLengths=seg_lens,
                            segUnits=seg_units,
                        )
                    )
                    mov_lines[mid_id] = LineString(pts)
                    mov_in_source[mid_id] = (e_in.id, fl)
                    mov_out_target[mid_id] = (e_out.id, tl)

        # Compute symmetric conflicts between movements from distinct incoming lanes (including same-edge lane merges!)
        for i, m1 in enumerate(movements):
            l1 = mov_lines[m1.id]
            for j in range(i + 1, len(movements)):
                m2 = movements[j]
                if mov_in_source[m1.id] == mov_in_source[m2.id]:
                    continue
                same_exit_lane = mov_out_target[m1.id] == mov_out_target[m2.id]
                crosses = l1.intersects(mov_lines[m2.id])
                if same_exit_lane or crosses:
                    m1.conflictsWith.append(m2.id)
                    m2.conflictsWith.append(m1.id)

        node.movements = movements
        mov_by_id = {m.id: m for m in movements}

        if node.control == "signal":
            buckets: dict[int, list[str]] = {}
            bucket_major: dict[int, bool] = {}
            for e_in in in_list:
                b = _approach_axis_bucket(e_in.segUnits[-1])
                buckets.setdefault(b, []).append(e_in.id)
                if _base_hw_class(e_in.highway) in ("motorway", "trunk", "primary", "secondary"):
                    bucket_major[b] = True

            phases: list[SignalPhase] = []
            phase_labels = ["East-West", "NE-SW", "North-South", "NW-SE"]
            for idx, b in enumerate(sorted(buckets.keys())):
                edge_set = set(buckets[b])
                allowed = [m.id for m in movements if m.fromEdge in edge_set]
                if not allowed:
                    continue
                allowed_set = set(allowed)
                has_internal_conflict = any(
                    any(cid in allowed_set for cid in mov_by_id[mid].conflictsWith)
                    for mid in allowed
                )
                arbitration: PhaseArbitration = (
                    "permissive_reservation" if has_internal_conflict else "protected"
                )
                green_sec = 30 if bucket_major.get(b, False) else 22
                phases.append(
                    SignalPhase(
                        id=f"{nid}-p{idx}",
                        name=phase_labels[b % 4],
                        allowedMovementIds=allowed,
                        arbitration=arbitration,
                        greenSec=green_sec,
                        yellowSec=3,
                        allRedSec=1,
                        minGreenSec=10,
                        maxGreenSec=60,
                    )
                )

            if not phases and movements:
                phases.append(
                    SignalPhase(
                        id=f"{nid}-p0",
                        name="All Approaches",
                        allowedMovementIds=[m.id for m in movements],
                        arbitration="permissive_reservation",
                        greenSec=25,
                    )
                )

            if phases:
                node.signalConfig = SignalConfig(
                    phases=phases,
                    offsetSec=(node.osmId % 4) * 5,
                    timingSource="estimated",
                )


def _extract_clipped_segments(geom: LineString, bbox_poly: Polygon) -> list[list[tuple[float, float]]]:
    clipped = geom.intersection(bbox_poly)
    if clipped.is_empty:
        return []
    if isinstance(clipped, LineString):
        return [list(clipped.coords)]
    if isinstance(clipped, MultiLineString):
        return [list(part.coords) for part in clipped.geoms if len(part.coords) >= 2]
    return []


def build_district_from_osm_xml(
    osm_xml_path: Path,
    cfg: DistrictConfig,
) -> tuple[NetworkFile, BuildingsFile, WaterFile]:
    """Full public pipeline seam: clipped OSM XML -> validated Network, Buildings, Water models."""
    projector = LocalProjector(cfg.origin_lat, cfg.origin_lon)
    extracted: ExtractedOsmData = extract_osm_features(osm_xml_path, cfg.outer_bbox)
    raw_road_tags_by_way: dict[int, dict[str, str]] = {
        rw.osm_id: rw.tags for rw in extracted.road_ways
    }
    way_width = {wid: parse_width(tags) for wid, tags in raw_road_tags_by_way.items()}

    # 1. Load raw unsimplified graph via OSMnx 2.2
    raw_graph: nx.MultiDiGraph = ox.graph_from_xml(
        str(osm_xml_path),
        bidirectional=False,
        simplify=False,
        retain_all=True,
    )

    # 2. Filter strictly to explicitly drivable highway edges BEFORE simplification so non-road
    # ways (buildings, waterways, amenities) never enter or merge into the road graph.
    drivable_graph = nx.MultiDiGraph()
    drivable_graph.graph.update(raw_graph.graph)

    for u, v, k, data in raw_graph.edges(keys=True, data=True):
        if u == v:
            continue
        hw = _first_str(data.get("highway"))
        if hw is None or hw not in DRIVABLE_HIGHWAYS:
            continue

        wid = _first_int(data.get("osmid"))
        orig_tags = raw_road_tags_by_way.get(wid, {}) if wid is not None else {}

        # Preserve explicit source-tag presence BEFORE simplification merges segments
        enriched = dict(data)
        enriched["_oneway_src"] = "osm" if "oneway" in orig_tags else "estimated"
        enriched["_lanes_raw"] = orig_tags.get("lanes")
        enriched["_speed_raw"] = orig_tags.get("maxspeed")

        drivable_graph.add_node(u, **raw_graph.nodes[u])
        drivable_graph.add_node(v, **raw_graph.nodes[v])
        drivable_graph.add_edge(u, v, key=k, **enriched)

    if drivable_graph.number_of_nodes() == 0:
        raise ValueError("No drivable highway edges found in OSM XML input")

    # 3. Simplify ONLY consecutive segments with matching road attributes and provenance
    simplified: nx.MultiDiGraph = ox.simplify_graph(
        drivable_graph,
        node_attrs_include=["highway"],
        edge_attrs_differ=[
            "highway",
            "name",
            "oneway",
            "_oneway_src",
            "_lanes_raw",
            "_speed_raw",
        ],
    )

    # 4. Filter edges to Centro (all drivable) + outer Magsaysay/Balatas (main arterials/collectors),
    # and reject degenerate sub-meter edges BEFORE computing the largest strongly connected component!
    candidate_graph = nx.MultiDiGraph()
    edge_kinematics: dict[tuple[int, int, int], tuple[list[Point2D], float, list[float], list[Point2D]]] = {}
    node_local_raw: dict[int, Point2D] = {}

    for u, v, k, data in simplified.edges(keys=True, data=True):
        if u == v:
            continue
        hw = _first_str(data.get("highway"))
        if hw is None or (hw not in MAIN_SIM_CLASSES and hw not in CENTRO_EXTRA_CLASSES):
            continue

        u_lat, u_lon = float(simplified.nodes[u]["y"]), float(simplified.nodes[u]["x"])
        v_lat, v_lon = float(simplified.nodes[v]["y"]), float(simplified.nodes[v]["x"])
        geom = data.get("geometry")
        outer_poly = box(*cfg.outer_bbox)
        edge_line = geom if geom is not None else LineString([(u_lon, u_lat), (v_lon, v_lat)])
        if not edge_line.intersects(outer_poly):
            continue

        mid_lon, mid_lat = (u_lon + v_lon) * 0.5, (u_lat + v_lat) * 0.5
        in_centro = (
            _in_bbox(mid_lon, mid_lat, cfg.centro_bbox)
            or _in_bbox(u_lon, u_lat, cfg.centro_bbox)
            or _in_bbox(v_lon, v_lat, cfg.centro_bbox)
        )
        if hw not in MAIN_SIM_CLASSES and not (in_centro and hw in CENTRO_EXTRA_CLASSES):
            continue

        if u not in node_local_raw:
            node_local_raw[u] = projector.to_local(u_lon, u_lat)
        if v not in node_local_raw:
            node_local_raw[v] = projector.to_local(v_lon, v_lat)

        raw_pts = (
            [projector.to_local(float(x), float(y)) for x, y in geom.coords]
            if geom is not None
            else [node_local_raw[u], node_local_raw[v]]
        )
        kin = compute_polyline_kinematics(raw_pts, min_total_length_m=1.0)
        if kin is None:
            continue

        candidate_graph.add_node(u, **simplified.nodes[u])
        candidate_graph.add_node(v, **simplified.nodes[v])
        candidate_graph.add_edge(u, v, key=k, **data)
        edge_kinematics[(u, v, k)] = kin

    if candidate_graph.number_of_nodes() == 0:
        raise ValueError("Filtered simulation graph has no valid non-degenerate edges")

    # 5. Take largest strongly connected component AFTER degenerate edge filtering
    sccs = sorted(nx.strongly_connected_components(candidate_graph), key=len, reverse=True)
    largest_scc = sccs[0]
    sim_graph = candidate_graph.subgraph(largest_scc).copy()
    if sim_graph.number_of_nodes() == 0 or sim_graph.number_of_edges() == 0:
        raise ValueError("Largest strongly connected component is empty")

    # Track OSM way IDs included in the simulation graph so contextRoads doesn't duplicate them
    sim_osm_way_ids: set[int] = set()
    for _, _, data in sim_graph.edges(data=True):
        osmid_val = data.get("osmid")
        if isinstance(osmid_val, list):
            for wid in osmid_val:
                if isinstance(wid, int):
                    sim_osm_way_ids.add(wid)
        elif isinstance(osmid_val, int):
            sim_osm_way_ids.add(osmid_val)

    # 6. Build local-meter nodes and assign signals cleanly (no proximity duplication!)
    signal_pts_local = [
        (sid, projector.to_local(lon, lat)) for sid, lon, lat in extracted.signal_coords
    ]

    nodes_by_id: dict[str, NodeData] = {}
    node_id_map: dict[int, str] = {}
    node_local_pos: dict[int, Point2D] = {}
    undirected = sim_graph.to_undirected()

    for osm_nid in sorted(sim_graph.nodes()):
        node_local_pos[osm_nid] = node_local_raw[osm_nid]
        node_id_map[osm_nid] = f"n{osm_nid}"

    signal_positions: list[Point2D] = []
    node_control: dict[int, tuple[str, Provenance]] = {}

    # Pass A1: Direct OSM traffic_signals node ID matches -> 'osm'
    matched_signal_ids: set[int] = set()
    for sid, _pos in signal_pts_local:
        if sid in sim_graph.nodes and undirected.degree(sid) >= 2:
            node_control[sid] = ("signal", "osm")
            signal_positions.append(node_local_pos[sid])
            matched_signal_ids.add(sid)

    # Pass A2: Snap any orphan OSM signal node to AT MOST ONE nearest intersection within 18 m -> 'estimated'
    for sid, (sx, sy) in signal_pts_local:
        if sid in matched_signal_ids:
            continue
        best_nid: int | None = None
        best_dist = 18.0
        for osm_nid in sorted(sim_graph.nodes()):
            if osm_nid in node_control or undirected.degree(osm_nid) < 2:
                continue
            px, py = node_local_pos[osm_nid]
            d = math.hypot(px - sx, py - sy)
            if d <= best_dist:
                best_dist = d
                best_nid = osm_nid
        if best_nid is not None:
            node_control[best_nid] = ("signal", "estimated")
            signal_positions.append(node_local_pos[best_nid])

    # Pass B: Infer estimated signals on major junctions spaced >= 45 m from existing signals
    for osm_nid in sorted(sim_graph.nodes()):
        if osm_nid in node_control:
            continue
        deg = undirected.degree(osm_nid)
        if deg < 3:
            node_control[osm_nid] = ("none", "estimated")
            continue

        major_arms = 0
        tertiary_arms = 0
        for nbr in undirected.neighbors(osm_nid):
            arm_classes: set[str] = set()
            for d in (sim_graph.get_edge_data(osm_nid, nbr) or {}).values():
                arm_classes.add(_base_hw_class(_first_str(d.get("highway")) or ""))
            for d in (sim_graph.get_edge_data(nbr, osm_nid) or {}).values():
                arm_classes.add(_base_hw_class(_first_str(d.get("highway")) or ""))
            if arm_classes & {"motorway", "trunk", "primary", "secondary"}:
                major_arms += 1
            elif "tertiary" in arm_classes:
                tertiary_arms += 1

        px, py = node_local_pos[osm_nid]
        too_close = any(math.hypot(px - sx, py - sy) < 45.0 for sx, sy in signal_positions)
        should_signal = (not too_close) and (
            (major_arms >= 3)
            or (major_arms >= 2 and (major_arms + tertiary_arms) >= 3)
            or (deg >= 4 and major_arms >= 1 and tertiary_arms >= 2)
        )
        if should_signal:
            node_control[osm_nid] = ("signal", "estimated")
            signal_positions.append((px, py))
        else:
            node_control[osm_nid] = ("yield", "estimated")

    for osm_nid in sorted(sim_graph.nodes()):
        nid = node_id_map[osm_nid]
        px, py = node_local_pos[osm_nid]
        ctrl, src = node_control[osm_nid]
        nodes_by_id[nid] = NodeData(
            id=nid,
            osmId=int(osm_nid),
            x=px,
            y=py,
            control=ctrl,  # type: ignore[arg-type]
            controlSource=src,
        )

    # 7. Build directed edges with accurate per-way oneway/lanes/speed provenance
    edges_by_id: dict[str, EdgeData] = {}
    edge_counter = 0

    for u, v, k, data in sorted(
        sim_graph.edges(keys=True, data=True), key=lambda t: (t[0], t[1], t[2])
    ):
        hw = _first_str(data.get("highway"))
        if hw is None:
            continue
        hw_base = _base_hw_class(hw)
        pts, length_m, seg_lens, seg_units = edge_kinematics[(u, v, k)]

        # Use the way's own normalized direction independently of parallel opposite-way edges
        oneway = bool(data.get("oneway", False))
        raw_ow_src = _first_str(data.get("_oneway_src"))
        oneway_source: Provenance = "osm" if raw_ow_src == "osm" else "estimated"

        lanes, lanes_src = _parse_lanes(_first_str(data.get("_lanes_raw")), hw_base, oneway)
        lane_width = DEFAULT_LANE_WIDTH_M.get(hw_base, 3.0)
        max_speed, speed_src = _parse_speed_mps(_first_str(data.get("_speed_raw")), hw_base)

        half_lanes = lanes * lane_width * (0.5 if oneway else 1.0)
        osm_way_id = _first_int(data.get("osmid"))
        mapped_width = way_width.get(osm_way_id or 0, 0.0)
        shoulder = max(0.0, mapped_width * 0.5 - half_lanes)

        setback = min(length_m * 0.22, max(3.5, lanes * lane_width * 1.1))
        eid = f"e{edge_counter}"
        edge_counter += 1

        edges_by_id[eid] = EdgeData(
            id=eid,
            osmWayId=osm_way_id,
            fromNode=node_id_map[u],
            toNode=node_id_map[v],
            name=_first_str(data.get("name")),
            highway=hw,
            oneway=oneway,
            onewaySource=oneway_source,
            lanes=lanes,
            lanesSource=lanes_src,
            laneWidthM=lane_width,
            laneWidthSource="estimated",
            shoulderM=round(shoulder, 2),
            shoulderSource="osm" if mapped_width > 0 else "estimated",
            maxSpeedMps=max_speed,
            speedSource=speed_src,
            lengthM=length_m,
            startOffsetM=round(setback, 2),
            stopLineOffsetM=round(setback, 2),
            points=pts,
            segLengths=seg_lens,
            segUnits=seg_units,
        )

    # 8. Build explicit lane-to-lane movements, symmetric conflict matrices, and signal phases
    _build_node_movements_and_signals(nodes_by_id, edges_by_id)

    # 9. Export non-simulated backdrop roads clipped cleanly to the outer bbox
    outer_poly = box(*cfg.outer_bbox)
    context_roads: list[ContextRoad] = []
    ctx_counter = 0
    for rw in extracted.road_ways:
        if rw.osm_id in sim_osm_way_ids:
            continue
        for seg_lonlat in _extract_clipped_segments(LineString(rw.coords), outer_poly):
            pts_local = [projector.to_local(lon, lat, decimals=1) for lon, lat in seg_lonlat]
            if len(pts_local) < 2:
                continue
            line = LineString(pts_local).simplify(0.6, preserve_topology=False)
            simp_pts = [(round(x, 1), round(y, 1)) for x, y in line.coords]
            if len(simp_pts) < 2 or line.length < 3.0:
                continue
            hw = rw.tags.get("highway", "residential")
            width = 5.0 if hw in ("residential", "unclassified") else 4.0
            context_roads.append(
                ContextRoad(
                    id=f"ctx-{rw.osm_id}-{ctx_counter}",
                    name=rw.tags.get("name"),
                    highway=hw,
                    widthM=width,
                    points=simp_pts,
                )
            )
            ctx_counter += 1

    crossings: list[CrossingData] = []
    for osm_id, lon, lat in extracted.crossings:
        cx, cy = projector.to_local(lon, lat)
        crossings.append(CrossingData(osmId=osm_id, x=cx, y=cy))

    # 10. Snap POIs to nearest final simulation node
    node_list = list(nodes_by_id.values())
    pois: list[PoiData] = []
    for raw_poi in extracted.pois:
        px, py = projector.to_local(raw_poi.lon, raw_poi.lat)
        nearest = min(node_list, key=lambda n: (n.x - px) ** 2 + (n.y - py) ** 2)
        pois.append(
            PoiData(
                id=raw_poi.osm_id,
                name=raw_poi.name,
                category=raw_poi.category,  # type: ignore[arg-type]
                x=px,
                y=py,
                nearestNodeId=nearest.id,
                weight=POI_WEIGHTS.get(raw_poi.category, 1.5),
            )
        )

    # 11. Extract and simplify buildings with honest height provenance
    buildings_list: list[BuildingData] = []
    osm_h_count = 0
    est_h_count = 0
    for rw in extracted.buildings:
        ring = [projector.to_local(lon, lat, decimals=1) for lon, lat in rw.coords]
        poly = Polygon(ring)
        if not poly.is_valid:
            poly = poly.buffer(0)
        if poly.is_empty or poly.geom_type != "Polygon":
            continue
        area_m2 = round(float(poly.area), 1)
        if area_m2 < 8.0:
            continue
        simp = poly.simplify(0.25, preserve_topology=True)
        if simp.is_empty or simp.geom_type != "Polygon":
            continue
        ext_coords = [(round(x, 1), round(y, 1)) for x, y in list(simp.exterior.coords)[:-1]]
        if len(ext_coords) < 3:
            continue
        height_m, h_src, levels_val = _parse_building_height(rw.tags, area_m2)
        if h_src == "osm":
            osm_h_count += 1
        else:
            est_h_count += 1
        buildings_list.append(
            BuildingData(
                id=f"b-{rw.osm_id}",
                footprint=ext_coords,
                heightM=height_m,
                heightSource=h_src,
                levels=levels_val,
                areaM2=area_m2,
            )
        )

    # 12. Build flat water landmark polygons clipped to outer bbox
    min_x, min_y = projector.to_local(cfg.outer_bbox[0], cfg.outer_bbox[1])
    max_x, max_y = projector.to_local(cfg.outer_bbox[2], cfg.outer_bbox[3])
    local_clip_box = box(min_x, min_y, max_x, max_y)

    water_geoms: list[Polygon] = []
    for rw in extracted.water_polygons:
        ring = [projector.to_local(lon, lat, decimals=1) for lon, lat in rw.coords]
        poly = Polygon(ring)
        if not poly.is_valid:
            poly = poly.buffer(0)
        poly = poly.intersection(local_clip_box)
        if not poly.is_empty and poly.area >= 40.0:
            if poly.geom_type == "Polygon":
                water_geoms.append(poly)
            elif isinstance(poly, MultiPolygon):
                water_geoms.extend([g for g in poly.geoms if g.area >= 40.0])

    for rw in extracted.water_lines:
        for seg_lonlat in _extract_clipped_segments(LineString(rw.coords), outer_poly):
            pts_local = [projector.to_local(lon, lat, decimals=1) for lon, lat in seg_lonlat]
            if len(pts_local) < 2:
                continue
            buf_radius = 11.0 if rw.tags.get("waterway") == "river" else 4.0
            buffered = (
                LineString(pts_local)
                .buffer(buf_radius, cap_style="flat", join_style="mitre")
                .intersection(local_clip_box)
            )
            if buffered.geom_type == "Polygon" and buffered.area >= 40.0:
                water_geoms.append(buffered)
            elif isinstance(buffered, MultiPolygon):
                water_geoms.extend([g for g in buffered.geoms if g.area >= 40.0])

    water_polygons: list[WaterPolygon] = []
    if water_geoms:
        merged = unary_union(water_geoms)
        polys = (
            [merged]
            if merged.geom_type == "Polygon"
            else list(merged.geoms)
            if isinstance(merged, MultiPolygon)
            else []
        )
        for idx, p in enumerate(polys):
            simp = p.simplify(1.0, preserve_topology=True)
            if simp.is_empty or simp.geom_type != "Polygon":
                continue
            coords = [(round(x, 1), round(y, 1)) for x, y in list(simp.exterior.coords)[:-1]]
            if len(coords) >= 3:
                water_polygons.append(WaterPolygon(id=f"w-{idx}", name="Naga River", ring=coords))

    now_iso = datetime.now(timezone.utc).replace(microsecond=0).isoformat()
    edges_list = list(edges_by_id.values())
    stats = NetworkStats(
        nodeCount=len(node_list),
        edgeCount=len(edges_list),
        contextRoadCount=len(context_roads),
        osmSignalCount=sum(1 for n in node_list if n.control == "signal" and n.controlSource == "osm"),
        estimatedSignalCount=sum(
            1 for n in node_list if n.control == "signal" and n.controlSource == "estimated"
        ),
        estimatedOnewayEdges=sum(1 for e in edges_list if e.onewaySource == "estimated"),
        estimatedLanesEdges=sum(1 for e in edges_list if e.lanesSource == "estimated"),
        estimatedSpeedEdges=sum(1 for e in edges_list if e.speedSource == "estimated"),
        poiCount=len(pois),
    )

    network_file = NetworkFile(
        districtId=cfg.district_id,
        districtName=cfg.district_name,
        generatedAt=now_iso,
        osmSource=cfg.osm_source,
        originLatLon=(cfg.origin_lat, cfg.origin_lon),
        outerBboxLonLat=cfg.outer_bbox,
        centroBboxLonLat=cfg.centro_bbox,
        bboxMeters=(min_x, min_y, max_x, max_y),
        stats=stats,
        nodes=node_list,
        edges=edges_list,
        contextRoads=context_roads,
        pois=pois,
        crossings=crossings,
    )

    buildings_file = BuildingsFile(
        districtId=cfg.district_id,
        generatedAt=now_iso,
        totalCount=len(buildings_list),
        osmHeightCount=osm_h_count,
        estimatedHeightCount=est_h_count,
        buildings=buildings_list,
    )

    water_file = WaterFile(
        districtId=cfg.district_id,
        generatedAt=now_iso,
        polygons=water_polygons,
    )

    return network_file, buildings_file, water_file
