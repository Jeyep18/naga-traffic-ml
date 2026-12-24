# Generated Naga City map data

This directory holds preprocessed map data for **Naga City (Centro, Panganiban Drive, Magsaysay Avenue & Balatas)** derived from OpenStreetMap via Geofabrik's Philippines extract.

- **License & Attribution:** Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), available under the Open Database License ([ODbL](https://opendatacommons.org/licenses/odbl/)).
- **Files in `naga-centro-magsaysay/`:**
  - `network.json` — simplified strongly-connected simulation road graph (local projected meters centered at Plaza Quezon, `EPSG:32651`), precomputed polyline unit vectors, explicit lane-to-lane turn movements, conflict pairs, OSM and estimated signal phases, outer backdrop subdivision roads, snapped POIs, and pedestrian crossings mapped in OSM. `shoulderM` is the paved width beyond the lanes on each side, where OSM gives the street's width; `shoulderSource` is `osm` then, and `estimated` for a 0 that only means no width is mapped.
  - `buildings.json` — simplified building footprints in local meters with OSM or estimated heights and footprint areas (used by low-quality mode culling).
  - `water.json` — flat Naga River landmark polygons.
  - `scenery.json` — looks only, never read by the simulation: road surface, sidewalks, building types and heights, trees, poles and car parks. It covers the whole map, including the river banks and bridges. It also holds `trims`: building footprints cut back to the curb where the drawn road is wider than the gap mapped in OSM (`buildings.json` keeps the original shapes). Trees, poles, sidewalks, building types, banks, bridges and the mall car park are estimates.
- **Building heights:** [Google Open Buildings 2.5D Temporal](https://sites.research.google/gr/open-buildings/temporal/) (2023), offered under CC BY 4.0 or ODbL; the combined files here use it under ODbL. These are estimates from satellite images. OpenStreetMap heights and floor counts are used first.
- **Textures in `apps/web/src/assets/textures/`:** [ambientCG](https://ambientcg.com/) Asphalt031, Concrete034, Grass004 and Ground037, CC0.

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

3. Rebuild the street scenery. This reads the files above and does not change them. The height download is needed once:

   ```powershell
   uv run --with numpy --with rasterio python -m naga_pipeline.heights
   uv run --with numpy python -m naga_pipeline.scenery
   ```
