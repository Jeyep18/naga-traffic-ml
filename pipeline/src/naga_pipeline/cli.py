"""CLI entry point to clip Geofabrik PBF and emit Naga map data JSON files."""

from __future__ import annotations

import argparse
from pathlib import Path

from naga_pipeline.builder import DistrictConfig, build_district_from_osm_xml
from naga_pipeline.extractor import clip_pbf_to_osm_xml


def main() -> None:
    parser = argparse.ArgumentParser(description="Build Naga Traffic Sandbox map data from OSM PBF/XML")
    parser.add_argument("--pbf", type=Path, help="Path to Geofabrik philippines-latest.osm.pbf")
    parser.add_argument(
        "--osm-xml",
        type=Path,
        default=Path("../.cache/osm/naga-centro-magsaysay.osm.xml"),
        help="Path to clipped OSM XML (written if --pbf is supplied and file missing or --reclip)",
    )
    parser.add_argument("--reclip", action="store_true", help="Force re-clipping from PBF")
    parser.add_argument(
        "--out",
        type=Path,
        default=Path("../data/naga-centro-magsaysay"),
        help="Output directory for network.json, buildings.json, and water.json",
    )
    args = parser.parse_args()

    cfg = DistrictConfig()

    if args.pbf is not None and (args.reclip or not args.osm_xml.exists()):
        print(f"Clipping {args.pbf} -> {args.osm_xml} for bbox {cfg.outer_bbox}...")
        written = clip_pbf_to_osm_xml(args.pbf, args.osm_xml, cfg.outer_bbox)
        print(f"Clipped {written['nodes']} nodes and {written['ways']} ways.")

    if not args.osm_xml.exists():
        raise SystemExit(f"OSM XML not found at {args.osm_xml}. Pass --pbf <path> to clip it.")

    print(f"Building district data from {args.osm_xml}...")
    network, buildings, water = build_district_from_osm_xml(args.osm_xml, cfg)

    args.out.mkdir(parents=True, exist_ok=True)
    net_path = args.out / "network.json"
    bld_path = args.out / "buildings.json"
    wat_path = args.out / "water.json"

    net_path.write_text(network.model_dump_json(), encoding="utf-8")
    bld_path.write_text(buildings.model_dump_json(), encoding="utf-8")
    wat_path.write_text(water.model_dump_json(), encoding="utf-8")

    s = network.stats
    print("\n=== District Build Summary ===")
    print(f"District:       {network.districtId}")
    print(f"Sim nodes:      {s.nodeCount} (signals: {s.osmSignalCount} OSM, {s.estimatedSignalCount} estimated)")
    print(f"Sim edges:      {s.edgeCount} (estimated lanes: {s.estimatedLanesEdges}, estimated speed: {s.estimatedSpeedEdges})")
    print(f"Context roads:  {s.contextRoadCount}")
    print(f"POIs:           {s.poiCount}")
    print(f"Buildings:      {buildings.totalCount} ({buildings.osmHeightCount} OSM height, {buildings.estimatedHeightCount} estimated)")
    print(f"Water polygons: {len(water.polygons)}")
    print(f"File sizes:     network={net_path.stat().st_size / 1024:.1f} KiB, "
          f"buildings={bld_path.stat().st_size / 1024:.1f} KiB, "
          f"water={wat_path.stat().st_size / 1024:.1f} KiB")


if __name__ == "__main__":
    main()
