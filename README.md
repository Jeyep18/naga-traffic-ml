# Naga Traffic Sandbox

A 3D traffic simulation you can change, built on the real streets of Naga City, Philippines. Close a road, add a traffic light or let an AI run the signals, then replay the same traffic and see whether it helped.

**[Open the live demo](https://naga-traffic-sandbox.jeyep.workers.dev)** (no sign-up; works on a laptop or phone)

[![The simulated city seen from above, with roads colored by how freely traffic is moving](apps/web/public/social-preview.jpg)](https://naga-traffic-sandbox.jeyep.workers.dev)

> **Everything here is simulated.** The streets come from OpenStreetMap, but the traffic is generated and was never compared with real traffic counts. Nothing in this project is a forecast or planning advice for Naga City.

## What you can do

- Watch cars, jeepneys, tricycles, e-trikes, motorcycles, buses and people on foot, from above or from the street.
- Close roads, make streets one-way, and add or move traffic lights and crosswalks.
- Choose how the lights are run: fixed times, a simple longest-queue rule, or a small trained AI policy.
- Compare before and after on exactly the same traffic.
- Take guided tours of the 8 worst spots in the simulation, with changes found by a computer search. The tours say so when a fix only moves the jam.

## How it works

1. **Map.** A Python pipeline turns an OpenStreetMap extract into a road network with lanes, turns and signals. Anything OpenStreetMap does not say is filled in and labelled "estimated".
2. **Simulation.** A TypeScript engine moves every vehicle and person in fixed steps of 0.1 seconds. It runs in a Web Worker, so slow drawing never changes a result, and the same seed always gives the same traffic.
3. **3D view.** React and three.js draw the positions the worker sends.
4. **AI traffic lights.** A small neural network (1,451 numbers) was trained offline with PPO, a reinforcement learning method. Every 5 seconds it sees what roadside detectors could see and picks which direction gets green.
5. **AI suggestions.** An offline search tried many mixes of changes in the simulator and tested the winners on traffic it had not seen. It is not a chatbot, and nothing is sent to an AI service.

There is no server: the site is static files, and everything runs in your browser.

## Simulated results

Time on the road per vehicle, compared with fixed-time lights on the same traffic. Each row is 24 paired runs of 20 simulated minutes.

| Traffic lights     | Time on the road | Change      | Better in |
| ------------------ | ---------------- | ----------- | --------- |
| Fixed times        | 243 s            | -           | -         |
| Longest-queue rule | 222 s            | -8.8% ±0.8  | 24 of 24  |
| Trained AI policy  | 218 s            | -10.5% ±1.0 | 24 of 24  |

The ± is a 95% interval.

**What these numbers do not show**

- **The AI is only slightly better than the simple rule.** In a separate final test on unseen traffic it saved 2.4% over that rule. Training started from the rule, and the best version came very early, so it is fairest to call it a tuned longest-queue rule.
- That final test was run before a later fix to how passengers get off. The table above was measured after it.
- The fixed times are estimates, not Naga's real signal timings. A better fixed plan would narrow the gap.
- Of the 8 suggested fixes, 6 cut waiting near the spot and 2 only move the jam elsewhere. Only 1 clearly helped the whole city.

Methods and full tables: [signal control](docs/decisions/0002-m5-signal-control.md), [final policy test](docs/decisions/0003-m7-pedestrians.md), [rule effects](docs/decisions/0004-m8-guide.md), [suggestions](docs/decisions/0005-m9-suggestions.md).

## Built with

TypeScript, React, three.js (React Three Fiber), Vite, Tailwind CSS and Zustand for the app. Python, OSMnx, Shapely and PyTorch for the map and training. Vitest and pytest for tests, GitHub Actions for checks, Cloudflare Workers for free static hosting.

| Folder                | Contents                                          |
| --------------------- | ------------------------------------------------- |
| `apps/web`            | The website and 3D view                           |
| `packages/sim-core`   | The simulation engine                             |
| `packages/sim-runner` | Runs the simulation without a screen, for testing |
| `pipeline`            | Map processing and AI training                    |
| `data`                | The processed map                                 |
| `docs`                | Decisions, reviews and milestone notes            |

## Run it

You need Node 22.12 or newer and pnpm.

```sh
pnpm install
pnpm dev
```

Then open <http://localhost:5173>.

## Test it

```sh
pnpm format:check
pnpm lint
pnpm typecheck
pnpm build
pnpm test:web
pnpm test:sim
pnpm --filter @naga/sim-runner test
```

The map and training tests need Python 3.12 and [uv](https://docs.astral.sh/uv/). They also use Node:

```sh
cd pipeline
uv sync --all-groups
uv run python -m pytest -v
```

GitHub runs all of these on every push. To rebuild the map, see [data/README.md](data/README.md). For publishing, see [docs/hosting.md](docs/hosting.md).

## How AI was used

I built this as a learning project with AI coding assistants, mainly Claude Code. **AI wrote most of the code, tests and documentation.** I set the goals, supplied local knowledge such as where tricycles wait, approved the plans, tested the app and made the release decisions.

Some reviews in [docs/reviews](docs/reviews) were also done by AI, so they are not independent human reviews.

## License and credits

- **Code and trained policy:** [MIT](LICENSE).
- **Map data in `data/`:** © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), under the [Open Database License](https://opendatacommons.org/licenses/odbl/1-0/) (ODbL). MIT does not cover it.
- **Building heights:** [Google Open Buildings 2.5D Temporal](https://sites.research.google/gr/open-buildings/temporal/).
- **Textures:** [ambientCG](https://ambientcg.com/), CC0.

You can reuse the code freely if you keep the MIT notice. If you share the map data or a changed version of it, credit OpenStreetMap and keep it under ODbL. Details are in [THIRD_PARTY.md](THIRD_PARTY.md).
