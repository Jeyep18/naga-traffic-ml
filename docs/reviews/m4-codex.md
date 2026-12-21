# M4 independent review

**Verdict — Changes requested.** The simulation can place two vehicles in the same space and report a successful arrival for a trip interrupted by deadlock relief.

Reviewed the working tree of `milestone/m4-local-traffic` against `master` (both at `e69d779`), including all seven untracked M4 files. Reproductions below use `data/naga-centro-magsaysay/network.json` and the options in `packages/sim-core/src/localNaga.test.ts:44-52` (seed 20260730, morning rush, 720/min, cap 1,000, local behaviors and parking enabled). Tick 1 is the first call to `step()`.

## Standards

### High — Collisions pass the invariant checker

`packages/sim-core/src/engine.ts:202-203,920-950,965-993,1917-1927,1995-2029,2308-2321,2497-2535,2927-2959`

The engine checks each lane and each movement separately. A filtering motorcycle can keep its offset on the approach trail while its center jumps onto the centered movement. On bends, two locally separated bands can also occupy the same physical space. The checker duplicates the simulation's partitioning and misses both cases.

I independently projected the two profile rectangles at their simulation poses onto each vehicle's forward and right axes. For each axis, subtract the absolute center separation from the sum of the projected half-extents. A positive minimum across all four axes means the footprints intersect. Each example returned an empty invariant list.

| Tick  | Vehicles and location                                                                   | Minimum penetration |
| ----- | --------------------------------------------------------------------------------------- | ------------------: |
| 369   | Motorcycle #110 entering movement 1507 with a +1.48 m trail on e888 beside car #8       |             0.408 m |
| 371   | Tricycle #264 passing parked car #81 on e513, already returning from −0.35 m to −0.13 m |             0.205 m |
| 676   | E-trike #423 on e331 with a tail in movement 675 and motorcycle #265 on e1419           |             0.629 m |
| 1,058 | Filtering motorcycle #1000 and car #60 in the same lane on e1090                        |             0.301 m |

Even in straightened edge coordinates, at tick 2,131 on e507, bus #312 in lane 0 and motorcycle #204 in lane 1 overlap by 1.450 m longitudinally and 0.005 m laterally after applying lane offsets. The checker also explicitly tolerates 0.02 m lateral and 0.01 m longitudinal penetration. Check neighboring lanes and the transition back to center before moving, retain clearance until the rear clears, and add independent footprint regressions for these ticks.

### High — Deadlock removals inflate completed trips and distort travel time

`packages/sim-core/src/engine.ts:795-808,832-845,1805-1821,2238-2246,2790-2796`, `apps/web/src/worker/simWorker.ts:43-52`, `apps/web/src/store/useAppStore.ts:453-458`

At tick 599 car #172 is waiting at a signal on e1011 with 27 edges remaining and 366 stuck ticks. At tick 600 it disappears, arrivals rise from 13 to 14, and mean trip time rises from 22.97 s to 24.59 s. A followed car gets a destination-arrival notice. A long red can accumulate enough ticks to trigger off-signal relief immediately when green returns. Both box and edge relief feed the success path. The arithmetic equality holds even when the trip never finished.

Keep vehicles active through recovery to preserve the specified conservation identity. If cancellation is intended, agree on a separate outcome, accounting identity, and UI before treating it as valid. Test destination completion and the follow notice as well as counts. The handoff's completed-trip figure includes this risk.

## Spec

### Medium — State hashes omit future behavior

`packages/sim-core/src/engine.ts:708-713,1805-1824,2220-2245,2650-2730`

Create two fresh runs and call `setTimeOfDay("late_night")` on just one. Both return hash 996977580 at tick zero. After one step the night run returns 2976587257 and the morning run 673261083. The Float64 encoding is consistent, but the hash omits the profile, effective demand settings, both relief counters and trail lateral offsets. Include future-affecting state and test sensitivity alongside repeatability.

### Medium — Fleet limits depend on the spawn entry point

`packages/sim-core/src/engine.ts:1048-1057,1286-1300`, `packages/sim-core/src/localNaga.test.ts:57-66`

Iterate corridor edges in network order and call public `spawnTrip(fromNodeIdx, toNodeIdx, type)` until 11 buses and then 56 jeepneys have spawned. All are active at tick zero. Only automatic demand applies the caps. Its jeepney limit also scales beyond 55 above 1,000 capacity. Apply the agreed limits at shared admission and test both paths. The test currently allows 60 jeepneys and samples every 20 ticks.

### Medium — Boarding can happen in an inner lane or far from the bay

`packages/sim-core/src/engine.ts:1161-1191,1449-1451,1647-1649,2078-2099,2813-2817`

Jeepney #924 on e203 reports “Curbside boarding” at tick 862 while in lane 1 with zero lateral offset. A lane change can retain a stop planned in lane 0. Station pickups use 55% of the usable span regardless of the resolved bay. On e250 that places the target about 56 m from the Bagumbayan station at 156.68 m. Validate the lane and curb position before dwell, and use the station's resolved distance.

### Medium — Live station queues and curb meshes can be stale

`packages/sim-core/src/engine.ts:527-544,675-698,708-725`, `apps/web/src/worker/simWorker.ts:14,56-59,73,160-165,180-187`

Switching from morning to late night keeps 54 standby vehicles, while a fresh night run has 18. Toggling parking off and back on unexpectedly rebuilds the queues. Separately, after reset at normal speed, the obstacle count falls from 100 to 99 at tick 195. The worker can retain the tick-175 list until tick 200. Pausing at 195 forces metrics only, leaving the expired car visible indefinitely. Update queues when the profile changes, preserve unrelated parking, and publish changed obstacle lists with the corresponding frame.

### Medium — Road signs convey the wrong direction

`apps/web/src/scene/RoadRulesLayer.tsx:155-170,182-191`

The No Entry plate has a white bar on both faces, so legal outbound traffic sees the prohibition too. The Yield triangle points up. Applying the actual Three.js rotations to the outer triangle gives local vertex heights −0.31, +0.62, −0.31 m before translation. Leave the rear face blank and invert both triangles. Check orientation in tests alongside geometry counts.

### Low — Congestion drops an occupied approach to empty

`packages/sim-core/src/engine.ts:2603-2619,2624-2635`, `apps/web/src/scene/geometryBuilders.ts:178-185`

At tick 20 motorcycle #18 is 0.087 m into its movement with about 1.91 m still on e1453, yet that edge scores zero. A head on the next edge likewise contributes the entire vehicle length immediately. Use clipped occupied spans for density, or explicitly label the metric as head-based. Add an edge-transition test alongside empty, free-flow and stopped-queue cases.

### Low — Night demand labels and verification records need correction

`apps/web/src/components/HudOverlay.tsx:862-881`, `packages/sim-core/src/nagaLocalData.ts:108-116`. At 10 PM “Naga Rush” selects 80/min and “Light” increases it to 120/min. Use a profile-default label and make light demand relative to the profile.

`docs/handoff/m4.md:9,17,30,60-69`, `docs/reviews/m4-qa.md:26`. The current predicate accepts 406 of 1,486 edges, versus 411 documented. Twelve of 86 one-way edges are below the 12 m arrow cutoff in `apps/web/src/scene/geometryBuilders.ts:466`. QA reports 16 buses, and the handoff benchmarks report 12 and 48 buses under earlier settings. Label historical measurements and rerun acceptance against current limits. The current invariant test cannot establish physical separation.

## Verification and limits

- Two fresh Node runs matched hashes at 500-tick intervals through tick 2,500 (final 938911159). Checked every tick for reported violations and every active bus route for off-corridor edges. No reported red crossings, arithmetic conservation failures or off-corridor routes. Final counts were 1,423 spawned, 999 active and 424 recorded arrivals.
- Source scan found no executable forbidden math, exponentiation, randomness or DOM use in the core. Construction enforces 0.1 s. Reviewed worker generation filtering, transfers and reset, six-class slot mapping and raycast bounds, station selection, geometry disposal, color ranges, HUD controls, attribution, disclaimer and Vite exclusion. No live browser, GPU profiling, physical-device measurements or full 18-minute benchmark performed.
- Lint and typecheck completed without diagnostics. Default `pnpm test` passed 19 of 20 core tests before stopping on the 5 s timeout at `packages/sim-core/src/engine.test.ts:425`. The isolated test passed with `--testTimeout 30000`. Separate `pnpm test:web` passed 21 of 21.
