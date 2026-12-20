# Generated Naga City map data

This directory holds preprocessed map data for **Naga City (Centro, Panganiban Drive, Magsaysay Avenue & Balatas)** derived from OpenStreetMap via Geofabrik's Philippines extract.

- **License & Attribution:** Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), available under the Open Database License ([ODbL](https://opendatacommons.org/licenses/odbl/)).
- **Files in `naga-centro-magsaysay/`:**
  - `network.json` — simplified strongly-connected simulation road graph (local projected meters centered at Plaza Quezon, `EPSG:32651`), precomputed polyline unit vectors, explicit lane-to-lane turn movements, conflict pairs, OSM and estimated signal phases, outer backdrop subdivision roads, and snapped POIs.
  - `buildings.json` — simplified building footprints in local meters with OSM or estimated heights and footprint areas (used by low-quality mode culling).
  - `water.json` — flat Naga River landmark polygons.

## How to regenerate

1. Download the daily Geofabrik Philippines extract (about 589 MiB) into the gitignored cache folder:

   ```powershell
   New-Item -ItemType Directory -Force -Path ".cache/osm" | Out-Null
   curl.exe -fL -A "naga-traffic-ml/0.1" -o ".cache/osm/philippines-latest.osm.pbf" "https://download.geofabrik.de/asia/philippines-latest.osm.pbf"
   ```

2. Run the Python pipeline inside `pipeline/`:

   ```powershell
   Set-Location pipeline
   uv sync --all-groups
   uv run python -m pytest -v
   uv run python -m naga_pipeline.cli --pbf ../.cache/osm/philippines-latest.osm.pbf --osm-xml ../.cache/osm/naga-centro-magsaysay.osm.xml --out ../data/naga-centro-magsaysay --reclip
   ```

To rebuild JSON files without re-clipping the PBF, omit `--reclip`.
