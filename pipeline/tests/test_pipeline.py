"""End-to-end and regression tests for the offline OSM pipeline."""

from __future__ import annotations

import math
import struct
import zlib
from pathlib import Path

from naga_pipeline.builder import DistrictConfig, build_district_from_osm_xml
from naga_pipeline.extractor import clip_pbf_to_osm_xml
from naga_pipeline.schemas import BuildingsFile, NetworkFile, WaterFile

SYNTHETIC_OSM_XML = """<?xml version='1.0' encoding='UTF-8'?>
<osm version="0.6" generator="test-fixture">
  <!-- Inner Centro 2x2 grid nodes (~150 m spacing) -->
  <node id="1" lat="13.6230" lon="123.1870" version="1"/>
  <node id="2" lat="13.6230" lon="123.1885" version="1">
    <tag k="highway" v="traffic_signals"/>
  </node>
  <node id="3" lat="13.6245" lon="123.1870" version="1"/>
  <node id="4" lat="13.6245" lon="123.1885" version="1"/>

  <!-- Outer Magsaysay secondary extension -->
  <node id="5" lat="13.6350" lon="123.2020" version="1"/>
  <node id="6" lat="13.6365" lon="123.2040" version="1"/>

  <!-- Outer residential subdivision spur (contextRoads only) -->
  <node id="7" lat="13.6355" lon="123.2060" version="1"/>

  <!-- Building sharing node 1 and 2 with a road (must NOT enter drivable graph!) -->
  <node id="101" lat="13.6232" lon="123.1872" version="1"/>
  <node id="102" lat="13.6232" lon="123.1874" version="1"/>
  <node id="103" lat="13.6234" lon="123.1874" version="1"/>
  <node id="104" lat="13.6234" lon="123.1872" version="1"/>

  <node id="105" lat="13.6236" lon="123.1872" version="1"/>
  <node id="106" lat="13.6236" lon="123.1873" version="1"/>
  <node id="107" lat="13.6237" lon="123.1873" version="1"/>
  <node id="108" lat="13.6237" lon="123.1872" version="1"/>

  <node id="109" lat="13.6238" lon="123.1875" version="1"/>
  <node id="110" lat="13.6238" lon="123.1877" version="1"/>
  <node id="111" lat="13.6240" lon="123.1877" version="1"/>
  <node id="112" lat="13.6240" lon="123.1875" version="1"/>

  <!-- River -->
  <node id="201" lat="13.6225" lon="123.1865" version="1"/>
  <node id="202" lat="13.6225" lon="123.1895" version="1"/>

  <!-- POI -->
  <node id="401" lat="13.6232" lon="123.1880" version="1">
    <tag k="highway" v="crossing"/>
    <tag k="crossing" v="marked"/>
  </node>
  <node id="402" lat="13.6233" lon="123.1880" version="1">
    <tag k="highway" v="crossing"/>
    <tag k="crossing" v="unmarked"/>
  </node>
  <node id="301" lat="13.6238" lon="123.1878" version="1">
    <tag k="amenity" v="school"/>
    <tag k="name" v="Test Naga High School"/>
  </node>

  <!-- Panganiban Drive: missing lanes, maxspeed, oneway -> all estimated -->
  <way id="10" version="1">
    <nd ref="1"/><nd ref="2"/>
    <tag k="highway" v="secondary"/>
    <tag k="name" v="Panganiban Drive"/>
  </way>
  <!-- Elias Angeles Street: explicit lanes=4, maxspeed=30, oneway=no -> all osm -->
  <way id="11" version="1">
    <nd ref="2"/><nd ref="4"/>
    <tag k="highway" v="secondary"/>
    <tag k="name" v="Elias Angeles Street"/>
    <tag k="lanes" v="4"/>
    <tag k="maxspeed" v="30"/>
    <tag k="oneway" v="no"/>
  </way>
  <!-- Paired opposite oneway=yes ways between 4 and 3 (both must stay oneway=True, osm) -->
  <way id="12" version="1">
    <nd ref="4"/><nd ref="3"/>
    <tag k="highway" v="tertiary"/>
    <tag k="name" v="General Luna Westbound"/>
    <tag k="oneway" v="yes"/>
  </way>
  <way id="120" version="1">
    <nd ref="3"/><nd ref="4"/>
    <tag k="highway" v="tertiary"/>
    <tag k="name" v="General Luna Eastbound"/>
    <tag k="oneway" v="yes"/>
  </way>
  <!-- Reversed oneway=-1 street inside Centro -->
  <way id="13" version="1">
    <nd ref="1"/><nd ref="3"/>
    <tag k="highway" v="residential"/>
    <tag k="name" v="Centro Reversed OneWay"/>
    <tag k="oneway" v="-1"/>
  </way>
  <!-- Two-way residential street with lanes=1 (shared single-lane expanded -> estimated!) -->
  <way id="14" version="1">
    <nd ref="4"/><nd ref="5"/><nd ref="6"/>
    <tag k="highway" v="secondary"/>
    <tag k="name" v="Magsaysay Avenue"/>
    <tag k="width" v="11"/>
    <tag k="lanes" v="1"/>
  </way>
  <!-- Outer residential spur (outside Centro -> contextRoads only) -->
  <way id="15" version="1">
    <nd ref="5"/><nd ref="7"/>
    <tag k="highway" v="residential"/>
    <tag k="name" v="Balatas Subdivision Alley"/>
  </way>

  <!-- Building 1: explicit building:levels=3 -> heightSource estimated, levels=3.0 -->
  <way id="50" version="1">
    <nd ref="101"/><nd ref="102"/><nd ref="103"/><nd ref="104"/><nd ref="101"/>
    <tag k="building" v="commercial"/>
    <tag k="building:levels" v="3"/>
  </way>
  <!-- Building 2: no height/levels -> heightSource estimated -->
  <way id="51" version="1">
    <nd ref="105"/><nd ref="106"/><nd ref="107"/><nd ref="108"/><nd ref="105"/>
    <tag k="building" v="yes"/>
  </way>
  <!-- Building 3: explicit height=14 -> heightSource osm -->
  <way id="52" version="1">
    <nd ref="109"/><nd ref="110"/><nd ref="111"/><nd ref="112"/><nd ref="109"/>
    <tag k="building" v="office"/>
    <tag k="height" v="14"/>
  </way>
  <!-- Building attached to road node 1 (must NEVER enter drivable graph) -->
  <way id="53" version="1">
    <nd ref="1"/><nd ref="101"/><nd ref="104"/><nd ref="1"/>
    <tag k="building" v="yes"/>
  </way>

  <!-- River centerline -->
  <way id="60" version="1">
    <nd ref="201"/><nd ref="202"/>
    <tag k="waterway" v="river"/>
    <tag k="name" v="Naga River"/>
  </way>
</osm>
"""


def test_build_district_validates_connectivity_provenance_and_no_nonroad_edges(tmp_path: Path) -> None:
    osm_file = tmp_path / "mini_naga.osm"
    osm_file.write_text(SYNTHETIC_OSM_XML, encoding="utf-8")

    cfg = DistrictConfig(
        district_id="naga-test-v1",
        outer_bbox=(123.182, 13.618, 123.210, 13.642),
        centro_bbox=(123.183, 13.619, 123.200, 13.632),
        origin_lat=13.6235,
        origin_lon=123.1878,
    )

    network, buildings, water = build_district_from_osm_xml(osm_file, cfg)

    assert isinstance(network, NetworkFile)
    assert isinstance(buildings, BuildingsFile)
    assert isinstance(water, WaterFile)

    # Non-road ways (buildings 50..53, river 60) must NEVER enter simulation edges
    drivable_way_ids = {10, 11, 12, 120, 13, 14}
    for e in network.edges:
        assert e.osmWayId in drivable_way_ids, f"Non-road way {e.osmWayId} entered sim graph"
        assert e.lengthM >= 1.0
        assert len(e.segLengths) == len(e.points) - 1
        assert len(e.segUnits) == len(e.points) - 1
        for ux, uy in e.segUnits:
            assert math.isclose(math.hypot(ux, uy), 1.0, abs_tol=1e-3)

    # Strong connectivity across final exported graph
    adj: dict[str, list[str]] = {n.id: [] for n in network.nodes}
    for e in network.edges:
        adj[e.fromNode].append(e.toNode)
    for start in adj:
        seen: set[str] = set()
        stack = [start]
        while stack:
            cur = stack.pop()
            if cur in seen:
                continue
            seen.add(cur)
            stack.extend(adj[cur])
        assert seen == set(adj.keys())

    # Honest provenance on missing vs explicit oneway, lanes, speed
    by_name = {e.name: e for e in network.edges if e.name}
    assert by_name["Panganiban Drive"].onewaySource == "estimated"
    assert by_name["Panganiban Drive"].lanesSource == "estimated"
    assert by_name["Panganiban Drive"].speedSource == "estimated"
    assert by_name["Panganiban Drive"].laneWidthSource == "estimated"

    assert by_name["Elias Angeles Street"].oneway is False
    assert by_name["Elias Angeles Street"].onewaySource == "osm"
    assert by_name["Elias Angeles Street"].lanes == 2
    assert by_name["Elias Angeles Street"].lanesSource == "osm"
    assert by_name["Elias Angeles Street"].speedSource == "osm"

    # Paired opposite oneway=yes roads stay oneway=True independently of each other
    assert by_name["General Luna Westbound"].oneway is True
    assert by_name["General Luna Westbound"].onewaySource == "osm"
    assert by_name["General Luna Eastbound"].oneway is True
    assert by_name["General Luna Eastbound"].onewaySource == "osm"

    # Reversed oneway=-1 goes 3 -> 1 only
    rev_edges = [e for e in network.edges if e.name == "Centro Reversed OneWay"]
    assert len(rev_edges) == 1
    assert rev_edges[0].fromNode == "n3" and rev_edges[0].toNode == "n1"
    assert rev_edges[0].oneway is True and rev_edges[0].onewaySource == "osm"

    # Two-way lanes=1 expanded to 1 per dir must be marked estimated
    assert by_name["Magsaysay Avenue"].lanes == 1
    assert by_name["Magsaysay Avenue"].lanesSource == "estimated"

    # Outer residential spur excluded from sim graph, kept in contextRoads
    assert "Balatas Subdivision Alley" not in by_name
    assert any(c.name == "Balatas Subdivision Alley" for c in network.contextRoads)

    # Buildings: only explicit height=14 is 'osm'; levels=3 is 'estimated' with raw levels preserved
    assert buildings.osmHeightCount == 1
    lvl_b = next(b for b in buildings.buildings if b.levels == 3.0)
    assert lvl_b.heightSource == "estimated"
    assert math.isclose(lvl_b.heightM, 9.6, rel_tol=1e-2)
    h_b = next(b for b in buildings.buildings if b.heightSource == "osm")
    assert math.isclose(h_b.heightM, 14.0, rel_tol=1e-2)

    assert len(water.polygons) >= 1
    # Painted crossings are kept for the walkers; unmarked ones are not
    assert [c.osmId for c in network.crossings] == [401]

    # A mapped street width beyond the lanes becomes a shoulder on both sides
    avenue = by_name["Magsaysay Avenue"]
    assert math.isclose(avenue.shoulderM, 5.5 - avenue.lanes * avenue.laneWidthM, abs_tol=0.01)
    assert avenue.shoulderSource == "osm"
    # Without a mapped width the zero is a guess, and the file says so
    assert by_name["Panganiban Drive"].shoulderM == 0
    assert by_name["Panganiban Drive"].shoulderSource == "estimated"

    assert len(network.pois) == 1


def test_signal_dedup_lane_merge_conflicts_and_submeter_bridge(tmp_path: Path) -> None:
    """Verify:
    1. Two nearby junctions (<18 m apart) with 1 OSM signal produce only 1 OSM signal.
    2. A 2-lane road feeding a 1-lane road creates symmetric merge conflicts.
    3. A sub-meter degenerate bridge does not corrupt final strong connectivity.
    """
    xml = """<?xml version='1.0' encoding='UTF-8'?>
<osm version="0.6" generator="test-fixture">
  <!-- Two junctions 10 m apart; only node 10 has OSM traffic_signals -->
  <node id="10" lat="13.62500" lon="123.19000" version="1">
    <tag k="highway" v="traffic_signals"/>
  </node>
  <node id="11" lat="13.62500" lon="123.19009" version="1"/>
  <node id="12" lat="13.62500" lon="123.18850" version="1"/>
  <node id="13" lat="13.62500" lon="123.19150" version="1"/>
  <node id="14" lat="13.62620" lon="123.19000" version="1"/>
  <node id="15" lat="13.62380" lon="123.19000" version="1"/>
  <!-- Sub-meter degenerate bridge 11 <-> 16 (0.2 m) leading to an island (16, 17, 18) -->
  <node id="16" lat="13.625000" lon="123.190092" version="1"/>
  <node id="17" lat="13.626000" lon="123.191200" version="1"/>
  <node id="18" lat="13.626000" lon="123.190500" version="1"/>

  <!-- 2-lane eastbound into node 10, narrowing to 1-lane eastbound out of node 10 -->
  <way id="100" version="1">
    <nd ref="12"/><nd ref="10"/>
    <tag k="highway" v="secondary"/>
    <tag k="lanes" v="4"/>
  </way>
  <way id="101" version="1">
    <nd ref="10"/><nd ref="11"/><nd ref="13"/>
    <tag k="highway" v="tertiary"/>
    <tag k="lanes" v="2"/>
  </way>
  <way id="102" version="1">
    <nd ref="15"/><nd ref="10"/><nd ref="14"/>
    <tag k="highway" v="secondary"/>
  </way>
  <!-- Degenerate 0.2 m bridge between degree-3 nodes 11 and 16 -->
  <way id="103" version="1">
    <nd ref="11"/><nd ref="16"/>
    <tag k="highway" v="secondary"/>
  </way>
  <way id="104" version="1">
    <nd ref="16"/><nd ref="17"/><nd ref="18"/><nd ref="16"/>
    <tag k="highway" v="secondary"/>
  </way>
</osm>
"""
    osm_file = tmp_path / "merge_signal.osm"
    osm_file.write_text(xml, encoding="utf-8")
    cfg = DistrictConfig(
        district_id="naga-merge-test",
        outer_bbox=(123.182, 13.618, 123.210, 13.642),
        centro_bbox=(123.183, 13.619, 123.200, 13.632),
    )
    network, _, _ = build_district_from_osm_xml(osm_file, cfg)

    # Exactly 1 OSM signal (node 10), never duplicated onto node 11
    osm_sigs = [n for n in network.nodes if n.control == "signal" and n.controlSource == "osm"]
    assert [n.osmId for n in osm_sigs] == [10]

    # Node 16/17 island separated by sub-meter edge must be excluded so final graph stays strongly connected
    node_ids = {n.osmId for n in network.nodes}
    assert 17 not in node_ids

    # Check symmetric 2-lane -> 1-lane merge conflict at node 10
    n10 = next(n for n in network.nodes if n.osmId == 10)
    e_in_2lane = next(e for e in network.edges if e.osmWayId == 100 and e.toNode == "n10")
    e_out_1lane = next(e for e in network.edges if e.osmWayId == 101 and e.fromNode == "n10")
    merge_movs = [
        m for m in n10.movements if m.fromEdge == e_in_2lane.id and m.toEdge == e_out_1lane.id
    ]
    assert len(merge_movs) == 2
    assert merge_movs[1].id in merge_movs[0].conflictsWith
    assert merge_movs[0].id in merge_movs[1].conflictsWith

    # Straight lanes stay straight through the junction, not pinched toward the node center
    way_edges = {e.id for e in network.edges if e.osmWayId == 102}
    through = [m for m in n10.movements if m.fromEdge in way_edges and m.toEdge in way_edges]
    assert len(through) == 4
    for m in through:
        (x0, y0), (x1, y1) = m.points[0], m.points[-1]
        chord = math.hypot(x1 - x0, y1 - y0)
        for x, y in m.points:
            assert abs((x - x0) * (y1 - y0) - (y - y0) * (x1 - x0)) / chord < 0.1


# --- Minimal protobuf writer helpers to test PBF clipping directly ---

def _varint(n: int) -> bytes:
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        if n:
            out.append(b | 0x80)
        else:
            out.append(b)
            return bytes(out)


def _zigzag_enc(n: int) -> int:
    return (n << 1) ^ (n >> 63)


def _pb_bytes(field_num: int, data: bytes) -> bytes:
    return _varint((field_num << 3) | 2) + _varint(len(data)) + data


def _pb_varint(field_num: int, val: int) -> bytes:
    return _varint((field_num << 3) | 0) + _varint(val)


def _packed_deltas(vals: list[int]) -> bytes:
    out = bytearray()
    prev = 0
    for v in vals:
        out.extend(_varint(_zigzag_enc(v - prev)))
        prev = v
    return bytes(out)


def _write_pbf_blob(fh, blob_type: str, raw_payload: bytes) -> None:
    z = zlib.compress(raw_payload)
    blob = _pb_varint(2, len(raw_payload)) + _pb_bytes(3, z)
    hdr = _pb_bytes(1, blob_type.encode("ascii")) + _pb_varint(3, len(blob))
    fh.write(struct.pack(">I", len(hdr)))
    fh.write(hdr)
    fh.write(blob)


def test_pbf_clipper_preserves_distant_endpoints_and_box_crossings(tmp_path: Path) -> None:
    """Verify PBF clipper resolves distant endpoints and keeps ways crossing bbox without interior vertices."""
    pbf_path = tmp_path / "mini.osm.pbf"
    out_xml = tmp_path / "clipped.osm.xml"
    bbox = (123.182, 13.618, 123.210, 13.642)

    # Node 1: inside bbox; Node 2: very distant (outside pad_deg=0.012);
    # Nodes 3 & 4: both outside bbox (within pad_deg) whose straight segment crosses bbox!
    nodes = [
        (1, 13.625, 123.195),
        (2, 13.700, 123.260),  # far outside pad
        (3, 13.615, 123.190),  # south of bbox, inside pad
        (4, 13.645, 123.190),  # north of bbox, inside pad (segment 3->4 crosses bbox)
    ]

    strings = ["", "waterway", "river", "highway", "primary"]
    st = b"".join(_pb_bytes(1, s.encode("utf-8")) for s in strings)

    # Blob 1: DenseNodes
    dense = (
        _pb_bytes(1, _packed_deltas([n[0] for n in nodes]))
        + _pb_bytes(8, _packed_deltas([int(round(n[1] * 1e7)) for n in nodes]))
        + _pb_bytes(9, _packed_deltas([int(round(n[2] * 1e7)) for n in nodes]))
    )
    node_block = _pb_bytes(1, st) + _pb_bytes(2, _pb_bytes(2, dense))

    # Blob 2: Ways (way 500: 1->2 distant endpoint river; way 501: 3->4 crossing primary highway)
    w500 = (
        _pb_varint(1, 500)
        + _pb_bytes(2, _varint(1))
        + _pb_bytes(3, _varint(2))
        + _pb_bytes(8, _packed_deltas([1, 2]))
    )
    w501 = (
        _pb_varint(1, 501)
        + _pb_bytes(2, _varint(3))
        + _pb_bytes(3, _varint(4))
        + _pb_bytes(8, _packed_deltas([3, 4]))
    )
    way_block = _pb_bytes(1, st) + _pb_bytes(2, _pb_bytes(3, w500) + _pb_bytes(3, w501))

    with open(pbf_path, "wb") as fh:
        _write_pbf_blob(fh, "OSMData", node_block)
        _write_pbf_blob(fh, "OSMData", way_block)

    res = clip_pbf_to_osm_xml(pbf_path, out_xml, bbox, pad_deg=0.012, use_multiprocessing=False)
    assert res["ways"] == 2
    assert res["nodes"] == 4
    text = out_xml.read_text(encoding="utf-8")
    assert 'way id="500"' in text
    assert 'way id="501"' in text
    assert 'node id="2"' in text
