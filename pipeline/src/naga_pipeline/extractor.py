"""Pure-Python OSM PBF clipper and OSM XML feature extractor (zero native C extensions)."""

from __future__ import annotations

import os
import re
import struct
import time
import xml.etree.ElementTree as ET
import zlib
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path
from xml.sax.saxutils import quoteattr

from shapely.geometry import LineString, box


def _xml_attr(val: str) -> str:
    cleaned = "".join(ch for ch in val if ord(ch) >= 0x20 or ch in "\t\n\r")
    return quoteattr(cleaned)


DRIVABLE_HIGHWAYS = frozenset(
    {
        "motorway",
        "trunk",
        "primary",
        "secondary",
        "tertiary",
        "unclassified",
        "residential",
        "living_street",
        "motorway_link",
        "trunk_link",
        "primary_link",
        "secondary_link",
        "tertiary_link",
    }
)

POI_AMENITIES = frozenset(
    {
        "school",
        "university",
        "college",
        "marketplace",
        "hospital",
        "clinic",
        "bank",
        "townhall",
        "bus_station",
        "place_of_worship",
    }
)
POI_SHOPS = frozenset({"mall", "supermarket"})


@dataclass
class RawWay:
    osm_id: int
    tags: dict[str, str]
    coords: list[tuple[float, float]]  # (lon, lat)


@dataclass
class RawPoi:
    osm_id: str
    category: str
    name: str | None
    lon: float
    lat: float


@dataclass
class ExtractedOsmData:
    signal_coords: list[tuple[int, float, float]] = field(default_factory=list)
    road_ways: list[RawWay] = field(default_factory=list)
    buildings: list[RawWay] = field(default_factory=list)
    water_polygons: list[RawWay] = field(default_factory=list)
    water_lines: list[RawWay] = field(default_factory=list)
    pois: list[RawPoi] = field(default_factory=list)
    crossings: list[tuple[int, float, float]] = field(default_factory=list)


def parse_width(tags: dict[str, str]) -> float:
    m = re.search(r"\d+(?:\.\d+)?", tags.get("width", ""))
    return min(30.0, float(m.group(0))) if m else 0.0


def _in_bbox(lon: float, lat: float, bbox: tuple[float, float, float, float], pad: float = 0.0) -> bool:
    west, south, east, north = bbox
    return (west - pad) <= lon <= (east + pad) and (south - pad) <= lat <= (north + pad)


def _classify_poi(tags: dict[str, str]) -> str | None:
    amenity = tags.get("amenity")
    if amenity in POI_AMENITIES:
        return amenity
    shop = tags.get("shop")
    if shop in POI_SHOPS:
        return shop
    if "office" in tags:
        return "office"
    return None


# --- Fast pure-Python OSM PBF protobuf clipper with missing-ref resolution ---


def _read_varint(buf: bytes, pos: int) -> tuple[int, int]:
    b = buf[pos]
    pos += 1
    if b < 0x80:
        return b, pos
    result = b & 0x7F
    shift = 7
    while True:
        b = buf[pos]
        pos += 1
        result |= (b & 0x7F) << shift
        if b < 0x80:
            return result, pos
        shift += 7


def _decode_packed_zigzag_deltas(buf: bytes) -> list[int]:
    """Decode packed sint64 delta-encoded varints into cumulative integers."""
    out: list[int] = []
    pos = 0
    end = len(buf)
    acc = 0
    while pos < end:
        b = buf[pos]
        pos += 1
        if b < 0x80:
            v = b
        else:
            v = b & 0x7F
            shift = 7
            while True:
                b = buf[pos]
                pos += 1
                v |= (b & 0x7F) << shift
                if b < 0x80:
                    break
                shift += 7
        acc += (v >> 1) ^ -(v & 1)
        out.append(acc)
    return out


def _decode_packed_uints(buf: bytes) -> list[int]:
    out: list[int] = []
    pos = 0
    end = len(buf)
    while pos < end:
        b = buf[pos]
        pos += 1
        if b < 0x80:
            out.append(b)
        else:
            v = b & 0x7F
            shift = 7
            while True:
                b = buf[pos]
                pos += 1
                v |= (b & 0x7F) << shift
                if b < 0x80:
                    break
                shift += 7
            out.append(v)
    return out


def _iter_fields(buf: bytes):
    pos = 0
    end = len(buf)
    while pos < end:
        tag, pos = _read_varint(buf, pos)
        field_num = tag >> 3
        wire_type = tag & 0x07
        if wire_type == 0:
            val, pos = _read_varint(buf, pos)
            yield field_num, wire_type, val
        elif wire_type == 2:
            length, pos = _read_varint(buf, pos)
            yield field_num, wire_type, buf[pos : pos + length]
            pos += length
        elif wire_type == 1:
            yield field_num, wire_type, buf[pos : pos + 8]
            pos += 8
        elif wire_type == 5:
            yield field_num, wire_type, buf[pos : pos + 4]
            pos += 4
        else:
            raise ValueError(f"Unsupported protobuf wire type {wire_type}")


def _decompress_blob(blob_bytes: bytes) -> bytes:
    raw = None
    zlib_data = None
    for fnum, wtype, val in _iter_fields(blob_bytes):
        if fnum == 1 and wtype == 2:
            raw = val
        elif fnum == 3 and wtype == 2:
            zlib_data = val
    if raw is not None:
        return raw
    if zlib_data is not None:
        return zlib.decompress(zlib_data)
    raise ValueError("Unsupported PBF blob compression")


def _decode_string_table(st_bytes: bytes) -> list[str]:
    strings: list[str] = []
    for fnum, wtype, val in _iter_fields(st_bytes):
        if fnum == 1 and wtype == 2:
            strings.append(val.decode("utf-8", errors="replace"))
    return strings


def _is_relevant_way(tags: dict[str, str]) -> bool:
    hw = tags.get("highway")
    return (
        (hw in DRIVABLE_HIGHWAYS)
        or ("building" in tags)
        or (tags.get("waterway") in ("river", "riverbank", "canal", "stream"))
        or (tags.get("natural") == "water")
        or (tags.get("amenity") in POI_AMENITIES)
        or (tags.get("shop") in POI_SHOPS)
        or ("office" in tags)
    )


def _pass1_nodes_chunk(
    args: tuple[str, list[tuple[int, int]], tuple[float, float, float, float], float]
) -> tuple[
    dict[int, tuple[float, float, dict[str, str]]],
    list[tuple[int, int]],
    list[tuple[int, int]],
]:
    """Pass 1: collect nodes inside padded bbox, and index node blobs vs way blobs."""
    pbf_str, offsets, bbox, pad = args
    west, south, east, north = bbox
    min_lon_p, min_lat_p = west - pad, south - pad
    max_lon_p, max_lat_p = east + pad, north + pad

    nodes_found: dict[int, tuple[float, float, dict[str, str]]] = {}
    node_blobs: list[tuple[int, int]] = []
    way_blobs: list[tuple[int, int]] = []

    with open(pbf_str, "rb") as fh:
        for offset, size in offsets:
            fh.seek(offset)
            raw_block = _decompress_blob(fh.read(size))

            st_bytes: bytes | None = None
            granularity = 100
            lat_offset = 0
            lon_offset = 0
            groups: list[bytes] = []

            for fnum, wtype, val in _iter_fields(raw_block):
                if fnum == 1 and wtype == 2:
                    st_bytes = val
                elif fnum == 2 and wtype == 2:
                    groups.append(val)
                elif fnum == 17 and wtype == 0:
                    granularity = val
                elif fnum == 19 and wtype == 0:
                    lat_offset = val
                elif fnum == 20 and wtype == 0:
                    lon_offset = val

            scale = 1e-9 * granularity
            lat_base = 1e-9 * lat_offset
            lon_base = 1e-9 * lon_offset
            min_lat_i = int((min_lat_p - lat_base) / scale) - 1
            max_lat_i = int((max_lat_p - lat_base) / scale) + 1
            min_lon_i = int((min_lon_p - lon_base) / scale) - 1
            max_lon_i = int((max_lon_p - lon_base) / scale) + 1

            has_nodes = False
            has_ways = False
            for grp in groups:
                for gfnum, gwtype, gval in _iter_fields(grp):
                    if gfnum == 3 and gwtype == 2:
                        has_ways = True
                        continue
                    if gfnum != 2 or gwtype != 2:
                        continue
                    has_nodes = True

                    ids_b = lats_b = lons_b = kvs_b = b""
                    for df, dw, dv in _iter_fields(gval):
                        if df == 1 and dw == 2:
                            ids_b = dv
                        elif df == 8 and dw == 2:
                            lats_b = dv
                        elif df == 9 and dw == 2:
                            lons_b = dv
                        elif df == 10 and dw == 2:
                            kvs_b = dv

                    lats = _decode_packed_zigzag_deltas(lats_b)
                    lat_hits = [i for i, la in enumerate(lats) if min_lat_i <= la <= max_lat_i]
                    if not lat_hits:
                        continue

                    lons = _decode_packed_zigzag_deltas(lons_b)
                    hits = [i for i in lat_hits if min_lon_i <= lons[i] <= max_lon_i]
                    if not hits:
                        continue

                    ids = _decode_packed_zigzag_deltas(ids_b)
                    string_table = _decode_string_table(st_bytes) if st_bytes else []
                    kvs = _decode_packed_uints(kvs_b) if kvs_b else []

                    hit_set = set(hits)
                    max_hit = hits[-1]
                    kv_idx = 0
                    kv_len = len(kvs)
                    tags_by_idx: dict[int, dict[str, str]] = {}
                    if kv_len > 0:
                        for idx in range(max_hit + 1):
                            if kv_idx >= kv_len:
                                break
                            if idx in hit_set:
                                t: dict[str, str] = {}
                                while kv_idx < kv_len:
                                    k_id = kvs[kv_idx]
                                    kv_idx += 1
                                    if k_id == 0:
                                        break
                                    v_id = kvs[kv_idx]
                                    kv_idx += 1
                                    t[string_table[k_id]] = string_table[v_id]
                                tags_by_idx[idx] = t
                            else:
                                while kv_idx < kv_len:
                                    k_id = kvs[kv_idx]
                                    kv_idx += 1
                                    if k_id == 0:
                                        break
                                    kv_idx += 1

                    for idx in hits:
                        lon = lon_base + scale * lons[idx]
                        lat = lat_base + scale * lats[idx]
                        if min_lon_p <= lon <= max_lon_p and min_lat_p <= lat <= max_lat_p:
                            nodes_found[ids[idx]] = (lon, lat, tags_by_idx.get(idx, {}))

            if has_nodes:
                node_blobs.append((offset, size))
            if has_ways:
                way_blobs.append((offset, size))

    return nodes_found, node_blobs, way_blobs


def _pass2_ways_chunk(
    args: tuple[str, list[tuple[int, int]], set[int]]
) -> list[tuple[int, list[int], dict[str, str]]]:
    """Pass 2: collect all relevant ways touching any node inside the padded bbox."""
    pbf_str, offsets, padded_nodes = args
    kept_ways: list[tuple[int, list[int], dict[str, str]]] = []

    with open(pbf_str, "rb") as fh:
        for offset, size in offsets:
            fh.seek(offset)
            raw_block = _decompress_blob(fh.read(size))

            st_bytes: bytes | None = None
            groups: list[bytes] = []
            for fnum, wtype, val in _iter_fields(raw_block):
                if fnum == 1 and wtype == 2:
                    st_bytes = val
                elif fnum == 2 and wtype == 2:
                    groups.append(val)

            string_table: list[str] | None = None

            for grp in groups:
                for gfnum, gwtype, gval in _iter_fields(grp):
                    if gfnum != 3 or gwtype != 2:
                        continue
                    wid = 0
                    keys_b = vals_b = refs_b = b""
                    for wf, ww, wv in _iter_fields(gval):
                        if wf == 1 and ww == 0:
                            wid = wv
                        elif wf == 2 and ww == 2:
                            keys_b = wv
                        elif wf == 3 and ww == 2:
                            vals_b = wv
                        elif wf == 8 and ww == 2:
                            refs_b = wv
                    if not refs_b:
                        continue
                    refs = _decode_packed_zigzag_deltas(refs_b)
                    # Keep any way touching the padded zone (catches ways crossing bbox without an interior vertex)
                    if not any(r in padded_nodes for r in refs):
                        continue

                    if string_table is None:
                        string_table = _decode_string_table(st_bytes) if st_bytes else []
                    keys = _decode_packed_uints(keys_b)
                    vals = _decode_packed_uints(vals_b)
                    wtags = {string_table[k]: string_table[v] for k, v in zip(keys, vals)}
                    if _is_relevant_way(wtags):
                        kept_ways.append((wid, refs, wtags))

    return kept_ways


def _pass3_resolve_missing_nodes_chunk(
    args: tuple[str, list[tuple[int, int]], set[int]]
) -> dict[int, tuple[float, float, dict[str, str]]]:
    """Pass 3: fetch exact coordinates for any distant endpoints referenced by clipped ways."""
    pbf_str, offsets, missing_ids = args
    found: dict[int, tuple[float, float, dict[str, str]]] = {}

    with open(pbf_str, "rb") as fh:
        for offset, size in offsets:
            fh.seek(offset)
            raw_block = _decompress_blob(fh.read(size))

            granularity = 100
            lat_offset = 0
            lon_offset = 0
            groups: list[bytes] = []

            for fnum, wtype, val in _iter_fields(raw_block):
                if fnum == 2 and wtype == 2:
                    groups.append(val)
                elif fnum == 17 and wtype == 0:
                    granularity = val
                elif fnum == 19 and wtype == 0:
                    lat_offset = val
                elif fnum == 20 and wtype == 0:
                    lon_offset = val

            scale = 1e-9 * granularity
            lat_base = 1e-9 * lat_offset
            lon_base = 1e-9 * lon_offset

            for grp in groups:
                for gfnum, gwtype, gval in _iter_fields(grp):
                    if gfnum != 2 or gwtype != 2:
                        continue
                    ids_b = lats_b = lons_b = b""
                    for df, dw, dv in _iter_fields(gval):
                        if df == 1 and dw == 2:
                            ids_b = dv
                        elif df == 8 and dw == 2:
                            lats_b = dv
                        elif df == 9 and dw == 2:
                            lons_b = dv
                    ids = _decode_packed_zigzag_deltas(ids_b)
                    hits = [i for i, nid in enumerate(ids) if nid in missing_ids]
                    if not hits:
                        continue
                    lats = _decode_packed_zigzag_deltas(lats_b)
                    lons = _decode_packed_zigzag_deltas(lons_b)
                    for idx in hits:
                        found[ids[idx]] = (
                            lon_base + scale * lons[idx],
                            lat_base + scale * lats[idx],
                            {},
                        )

    return found


def clip_pbf_to_osm_xml(
    pbf_path: Path,
    out_xml_path: Path,
    bbox: tuple[float, float, float, float],
    pad_deg: float = 0.012,
    use_multiprocessing: bool = True,
) -> dict[str, int]:
    """Clip a Geofabrik .osm.pbf into a self-contained .osm.xml preserving crossing ways."""
    t0 = time.perf_counter()
    data_blobs: list[tuple[int, int]] = []
    with open(pbf_path, "rb") as fh:
        while True:
            len_bytes = fh.read(4)
            if not len_bytes:
                break
            hdr_len = struct.unpack(">I", len_bytes)[0]
            hdr_bytes = fh.read(hdr_len)
            blob_type = ""
            data_size = 0
            for fnum, wtype, val in _iter_fields(hdr_bytes):
                if fnum == 1 and wtype == 2:
                    blob_type = val.decode("ascii", errors="ignore")
                elif fnum == 3 and wtype == 0:
                    data_size = val
            blob_offset = fh.tell()
            if blob_type == "OSMData":
                data_blobs.append((blob_offset, data_size))
            fh.seek(blob_offset + data_size)

    workers = min(8, max(2, os.cpu_count() or 4)) if use_multiprocessing and len(data_blobs) >= 4 else 1

    def run_map(fn, items):
        if workers == 1:
            return [fn(item) for item in items]
        with ProcessPoolExecutor(max_workers=workers) as ex:
            return list(ex.map(fn, items))

    chunk_size = max(1, (len(data_blobs) + workers - 1) // workers)
    p1_chunks = [
        (str(pbf_path), data_blobs[i : i + chunk_size], bbox, pad_deg)
        for i in range(0, len(data_blobs), chunk_size)
    ]

    all_nodes: dict[int, tuple[float, float, dict[str, str]]] = {}
    node_blobs: list[tuple[int, int]] = []
    way_blobs: list[tuple[int, int]] = []
    for n_part, nb_part, wb_part in run_map(_pass1_nodes_chunk, p1_chunks):
        all_nodes.update(n_part)
        node_blobs.extend(nb_part)
        way_blobs.extend(wb_part)

    t1 = time.perf_counter()
    padded_node_ids = set(all_nodes.keys())
    print(
        f"  Pass 1 ({t1 - t0:.1f}s): found {len(all_nodes)} padded nodes, "
        f"{len(way_blobs)} way blobs to scan."
    )

    wb_chunk_size = max(1, (len(way_blobs) + workers - 1) // workers)
    p2_chunks = [
        (str(pbf_path), way_blobs[i : i + wb_chunk_size], padded_node_ids)
        for i in range(0, len(way_blobs), wb_chunk_size)
    ]

    candidate_ways: list[tuple[int, list[int], dict[str, str]]] = []
    for w_part in run_map(_pass2_ways_chunk, p2_chunks):
        candidate_ways.extend(w_part)

    t2 = time.perf_counter()
    # Resolve any distant endpoints referenced by candidate ways so long roads/rivers aren't dropped
    missing_refs: set[int] = set()
    for _wid, refs, _wtags in candidate_ways:
        for r in refs:
            if r not in all_nodes:
                missing_refs.add(r)

    if missing_refs and node_blobs:
        nb_chunk_size = max(1, (len(node_blobs) + workers - 1) // workers)
        p3_chunks = [
            (str(pbf_path), node_blobs[i : i + nb_chunk_size], missing_refs)
            for i in range(0, len(node_blobs), nb_chunk_size)
        ]
        for extra_nodes in run_map(_pass3_resolve_missing_nodes_chunk, p3_chunks):
            all_nodes.update(extra_nodes)
        t3 = time.perf_counter()
        print(f"  Pass 2 ({t2 - t1:.1f}s) + Pass 3 ({t3 - t2:.1f}s): resolved {len(missing_refs)} distant endpoints.")
    else:
        print(f"  Pass 2 ({t2 - t1:.1f}s): matched {len(candidate_ways)} candidate ways.")

    # Filter ways geometrically against the target bbox (catches crossings with both endpoints outside!)
    west, south, east, north = bbox
    bbox_poly = box(west, south, east, north)

    kept_ways: list[tuple[int, list[int], dict[str, str]]] = []
    needed_nodes: set[int] = {
        nid
        for nid, (lon, lat, tags) in all_nodes.items()
        if tags and west <= lon <= east and south <= lat <= north
    }

    for wid, refs, wtags in candidate_ways:
        if not all(r in all_nodes for r in refs):
            continue
        coords = [(all_nodes[r][0], all_nodes[r][1]) for r in refs]
        if len(coords) < 2:
            continue
        if LineString(coords).intersects(bbox_poly):
            kept_ways.append((wid, refs, wtags))
            needed_nodes.update(refs)

    out_xml_path.parent.mkdir(parents=True, exist_ok=True)
    with open(out_xml_path, "w", encoding="utf-8") as out:
        out.write("<?xml version='1.0' encoding='UTF-8'?>\n")
        out.write('<osm version="0.6" generator="naga-pipeline">\n')
        for nid in sorted(needed_nodes):
            lon, lat, tags = all_nodes[nid]
            if tags:
                out.write(f'  <node id="{nid}" lat="{lat:.7f}" lon="{lon:.7f}" version="1">\n')
                for k, v in tags.items():
                    out.write(f"    <tag k={_xml_attr(k)} v={_xml_attr(v)}/>\n")
                out.write("  </node>\n")
            else:
                out.write(f'  <node id="{nid}" lat="{lat:.7f}" lon="{lon:.7f}" version="1"/>\n')
        for wid, refs, wtags in kept_ways:
            out.write(f'  <way id="{wid}" version="1">\n')
            for r in refs:
                out.write(f'    <nd ref="{r}"/>\n')
            for k, v in wtags.items():
                out.write(f"    <tag k={_xml_attr(k)} v={_xml_attr(v)}/>\n")
            out.write("  </way>\n")
        out.write("</osm>\n")

    return {"nodes": len(needed_nodes), "ways": len(kept_ways)}


def extract_osm_features(
    osm_xml_path: Path,
    outer_bbox: tuple[float, float, float, float],
) -> ExtractedOsmData:
    """Stream-parse signals, road ways, buildings, water, and POIs from an OSM XML file."""
    data = ExtractedOsmData()
    node_coords: dict[int, tuple[float, float]] = {}
    bbox_poly = box(*outer_bbox)

    for _event, elem in ET.iterparse(str(osm_xml_path), events=("end",)):
        tag = elem.tag
        if tag == "node":
            nid = int(elem.attrib["id"])
            lat = float(elem.attrib["lat"])
            lon = float(elem.attrib["lon"])
            node_coords[nid] = (lon, lat)
            tags = {t.attrib["k"]: t.attrib["v"] for t in elem.findall("tag")}
            if tags and _in_bbox(lon, lat, outer_bbox, pad=0.001):
                if tags.get("highway") == "traffic_signals":
                    data.signal_coords.append((nid, lon, lat))
                if tags.get("highway") == "crossing" and tags.get("crossing") != "unmarked":
                    data.crossings.append((nid, lon, lat))
                cat = _classify_poi(tags)
                if cat is not None:
                    data.pois.append(RawPoi(f"node-{nid}", cat, tags.get("name"), lon, lat))
            elem.clear()

        elif tag == "way":
            wid = int(elem.attrib["id"])
            refs = [int(nd.attrib["ref"]) for nd in elem.findall("nd")]
            coords = [node_coords[r] for r in refs if r in node_coords]
            tags = {t.attrib["k"]: t.attrib["v"] for t in elem.findall("tag")}
            elem.clear()

            if len(coords) < 2:
                continue
            way_line = LineString(coords)
            if not way_line.intersects(bbox_poly):
                continue

            if tags.get("highway") in DRIVABLE_HIGHWAYS:
                data.road_ways.append(RawWay(wid, tags, coords))

            if "building" in tags and len(coords) >= 4 and coords[0] == coords[-1]:
                data.buildings.append(RawWay(wid, tags, coords))

            if (
                tags.get("natural") == "water" or tags.get("waterway") == "riverbank"
            ) and len(coords) >= 4 and coords[0] == coords[-1]:
                data.water_polygons.append(RawWay(wid, tags, coords))
            elif tags.get("waterway") in ("river", "canal"):
                data.water_lines.append(RawWay(wid, tags, coords))

            cat = _classify_poi(tags)
            if cat is not None:
                avg_lon = sum(c[0] for c in coords) / len(coords)
                avg_lat = sum(c[1] for c in coords) / len(coords)
                if _in_bbox(avg_lon, avg_lat, outer_bbox):
                    data.pois.append(RawPoi(f"way-{wid}", cat, tags.get("name"), avg_lon, avg_lat))

    return data
