# Naga Traffic Sandbox

An interactive 3D browser sandbox for simulating traffic on Naga City's real OpenStreetMap roads (Centro, Panganiban Drive, Magsaysay Avenue, and Balatas), with traffic lights that can be run by a policy trained offline in the simulator.

> **Disclaimer:** This is a synthetic traffic simulation built for learning and exploration. Its outputs and ML features learn from simulated behavior only and are not a forecast of real-world Naga City traffic or urban planning advice.

## Current status

- **M1 (World):** Offline Python OSM pipeline (Geofabrik Philippines extract -> `network.json`, `buildings.json`, `water.json`), 3D architectural maquette in React Three Fiber + Three.js, Overview and Street camera modes with touch and keyboard controls, road/signal provenance inspector (`OSM` vs `Estimated`), FPS monitor, and Low-Quality phone mode.
- **M2 to M4:** Live traffic simulation in a Web Worker, sandbox edits with Undo and Before vs After, and the local Naga fleet.
- **M5 (Traffic lights):** Fixed, longest-queue and trained AI signal control. See [docs/handoff/m5.md](docs/handoff/m5.md) for results and limits.
- **M6 (Visuals):** Realistic citywide 3D scenery, landmarks, smooth traffic colors and a simpler interface. See [docs/handoff/m6.md](docs/handoff/m6.md).
- **M7 (People):** Pedestrians who cross, gather and catch rides, and vehicles that stop for them. See [docs/handoff/m7.md](docs/handoff/m7.md).
- **M8 (Guide):** Every rule and number explained in plain words with results measured in the simulator, and a hands-on tutorial. See [docs/handoff/m8.md](docs/handoff/m8.md).
- **M9 (AI suggestions):** Tours of the 8 worst traffic spots with changes found and tested by a search in the simulator, plus new lights, movable lights, crosswalks and smart lights. See [docs/handoff/m9.md](docs/handoff/m9.md).

## Local development

Prerequisites: Node `>= 22.12`, `pnpm` (via Corepack), Python `>= 3.12`, and `uv`.

```powershell
# 1. Install JS dependencies and start the 3D web app
pnpm install
pnpm dev

# 2. Run checks and tests
pnpm typecheck
pnpm lint
pnpm test:web
pnpm build

# 3. Run Python OSM pipeline tests (use python -m pytest on Windows App Control machines)
Set-Location pipeline
uv sync --all-groups
uv run python -m pytest -v
```

GitHub runs these checks on every push ([.github/workflows/checks.yml](.github/workflows/checks.yml)).

See [docs/hosting.md](docs/hosting.md) for how the site is published.

See [data/README.md](data/README.md) for regenerating the Naga City map data from Geofabrik's Philippines `.osm.pbf` extract, and [docs/DESIGN.md](docs/DESIGN.md) for visual tokens and accessibility rules.

## Attribution

Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), available under the Open Database License ([ODbL](https://opendatacommons.org/licenses/odbl/)).
