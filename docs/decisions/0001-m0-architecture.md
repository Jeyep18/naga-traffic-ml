# ADR 0001: M0 architecture and scope decisions

Date: 2026-12-21
Status: Accepted (approved by project owner after `/grill-me`)

## Context

We are building Naga Traffic Sandbox, a free static-hosted 3D browser sandbox for exploring traffic dynamics and offline-trained ML signal control on Naga City's real OpenStreetMap roads.

## Decisions

1. **District boundary and road scope:**
   - Outer bounding box: `[123.182, 13.618, 123.210, 13.642]` (west, south, east, north; roughly 3.0 km by 2.65 km), covering Centro, Plaza Quezon, Panganiban Drive, SM City Naga (CBD-2), Ateneo de Naga, UNC, Magsaysay Avenue, and Balatas.
   - Inner Centro core box: `[123.183, 13.619, 123.200, 13.632]`.
   - The drivable simulation graph keeps all strongly connected streets inside Centro plus arterials and collectors (`primary`, `secondary`, `tertiary`, `unclassified`, and link roads) across Magsaysay and Balatas. Outer residential subdivision streets are exported only as lightweight visual context roads so traffic density stays concentrated on real Naga corridors.

2. **Offline OSM source:**
   - Download Geofabrik `philippines-latest.osm.pbf` once into gitignored `.cache/osm/` and extract Naga offline with Python (`osmium` + `osmnx` 2.2 + `shapely` + `pyproj`).
   - Rationale: public Overpass API endpoints timed out / returned HTTP 502 during M0 validation; Geofabrik PBF is reproducible and avoids rate limits.

3. **Coordinate projection and determinism:**
   - Project WGS84 lat/lon offline to local meters `(x, y)` centered on Plaza Quezon (`13.6235 N, 123.1878 E`) using UTM Zone 51N (`EPSG:32651`), rounded to `0.01 m` (`0.1 m` for building rings).
   - Precompute polyline segment lengths and unit direction vectors `(ux, uy)` offline so `sim-core` never calls `Math.sin`, `Math.cos`, `Math.atan2`, `Math.pow`, `Math.exp`, or `Math.log`.
   - Use IEEE-754 basic arithmetic, `Math.sqrt`, fixed `dt = 0.1 s`, seeded PRNG, and deterministic sorted iteration.

4. **Detailed multi-lane intersections and sparse Naga signals:**
   - Keep all OSM `highway=traffic_signals` (`controlSource: "osm"`) and infer fixed-time signals at major secondary/tertiary junctions (`controlSource: "estimated"`), toggleable by users in M3.
   - Store explicit lane counts, lane widths, stop-line setbacks, lane-to-lane turn movements (`fromEdge, fromLane -> toEdge, toLane`), conflict pairs, yellow/all-red clearance phases, and pre-sampled piecewise-linear turn paths in `network.json`.

5. **Local-knowledge trial-and-error routing (M2/M3):**
   - Drivers start with baseline road travel times and no bird's-eye view of live congestion.
   - Vehicles discover road closures, one-way flips, and heavy queues only locally when approaching or waiting on an edge, storing discovered penalties in deterministic per-vehicle memory and rerouting by trial and error. If no alternative works, traffic queues up to `maxVehicles`.

6. **Before/after A vs B comparison (M3/M5):**
   - Run one live Web Worker compared against a cached same-seed Baseline A metrics series, with live delta readouts, dual-line chart, 1-click Reset to `t = 0`, and quick A/B view toggle.

7. **Local Filipino vehicle design (M4-ready):**
   - Jeepneys follow realistic Naga corridor loops (Panganiban, Magsaysay, Centro) stopping along the curb lane unless marked-stops-only is enabled.
   - Tricycles operate on rightmost/inner streets at lower top speed.
   - Motorcycles use compact length, tight IDM gaps, faster acceleration, and aggressive MOBIL lane changes inside standard lanes, preserving zero-overlap invariants.

8. **3D rendering, camera, and buildings:**
   - Use `@react-three/drei` `<CameraControls>` for overview orbit, click-to-follow vehicle tracking, street-level navigation, keyboard navigation, and mobile touch gestures.
   - Ship `buildings.json` extruded into merged `BufferGeometry` meshes on load; low-quality phone mode disables shadows, lowers DPR, and drops footprints below `60 m2`.
   - Include a flat Naga River water strip (`water.json`) for instant spatial orientation.
   - Default visual direction: daylight architectural-model look with dark theme toggle, framed over Panganiban Drive and the Centro/Magsaysay corridor (weekday 7:30 AM rush default in M3/M4).

9. **M5 RL traffic signals and browser inference** (browser inference superseded by [ADR 0002](0002-m5-signal-control.md))**:**
   - Train one shared decentralized PPO policy applied per junction (local queues, waiting times, active phase, downstream spillback; keep/switch every 5 s with safety min-green/yellow locks) via headless Node `sim-runner` over JSONL stdio.
   - Export to ONNX and run in the browser via `onnxruntime-web` bundling only `ort-wasm-simd-threaded.wasm` (14.16 MiB, single-threaded `numThreads = 1`, lazy-loaded), staying under Cloudflare Pages' 25 MiB single-file limit.

10. **Tooling:**
    - `pnpm` workspaces for TypeScript packages and web app; `uv` for Python pipeline and training.
