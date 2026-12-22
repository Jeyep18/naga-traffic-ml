# M3 Independent Diff Review (Claude Opus 5.5)

Branch: `milestone/m3-sandbox`. Scope: the uncommitted working tree compared with `master`, plus the untracked M3 files (`packages/sim-core/src/sandboxEdits.test.ts`, `apps/web/src/components/ComparisonCard.tsx`, `docs/handoff/m3.md`, `docs/reviews/m3-qa.md`).

## Verdict: Changes requested

The core is in good shape. The sim-core code stays pure TypeScript, and the diff adds no `Math.random`, no transcendental `Math.*` calls, no `**` and no DOM use. In the probes I ran, vehicle conservation, OBB overlap and red-light invariants all held. Undo at tick 0 restored the exact hash for road, one-way, signal and jeepney edits. There are two problems with the Before/After comparison, and it is the main M3 deliverable. First, closing a road can count abandoned trips as arrivals, which makes closures look like improvements (H1). Second, two paths change the edited run without warning the user, so the comparison is no longer exact (M1, M2). There is also a 4 Hz render and geometry churn in the 3D scene (M3).

## What I verified

| Check                                                                                    | Result                                                                                                                                                                                                    |
| ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm test:sim`                                                                          | 26 / 26 pass                                                                                                                                                                                              |
| `pnpm test:web`                                                                          | 22 / 22 pass                                                                                                                                                                                              |
| `pnpm typecheck`, `pnpm lint`, `prettier --check apps packages docs`                     | Clean                                                                                                                                                                                                     |
| Forbidden APIs in the sim-core diff (`Math.random/pow/sin/cos/atan2/exp/log`, `**`, DOM) | None found (comments only)                                                                                                                                                                                |
| Probe: hash restored after an undo at tick 0                                             | Equal for `toggle_signal` and `set_oneway`. **Not equal for `set_curb_parking`** (see M1)                                                                                                                 |
| Probe: close the 6 busiest "next" edges at tick 600, then run 900 ticks                  | 0 invariant violations. 1 vehicle committed inside a movement entered a closed edge. **26 / 253 active vehicles were given routes that end away from their destination**; arrivals went up by 61 (see H1) |

I ran the probes as a temporary Vitest file, `packages/sim-core/src/zzOpusProbe.test.ts`, and deleted it afterwards. I did not run `pnpm build`, and I did no browser or device QA.

## Findings

### High

**H1. Rerouting at a dead end turns abandoned trips into "arrivals", which biases the Before/After card.** (`packages/sim-core/src/engine.ts:1554-1561`)

- **What happens:** When `findRoute` finds no route to the destination after a closure, the vehicle either gets one exit edge as its whole remaining route (`:1554-1557`) or keeps only its route so far (`:1560`). In both cases the trip ends at a node that is not its destination. The normal arrival path then adds it to `totalArrived` and `totalTravelTimeSec`.
- **Reproduced:** Closing the 6 busiest next-edges at tick 600 (seed `20260730`, 400 vehicles, 260 vehicles/min) left 26 of 253 active vehicles on routes that end away from their destination. Before the edit, that count was 0.
- **Impact:** `ComparisonCard` reads `totalArrived` and `avgTravelTimeSec` (`apps/web/src/components/ComparisonCard.tsx:250-300`). Closing roads therefore shows more "Trips arrived" and a shorter "Avg trip time", which is the opposite of reality. That is misleading simulation output, and it contradicts the handoff's claim of "zero teleports" (`docs/handoff/m3.md:11`).
- **Fix:** Count these trips separately, for example as `totalAbandoned` or `totalDiverted`. Leave them out of `totalArrived` and `avgTravelTimeSec`. Update the conservation invariant to `spawned === active + arrived + abandoned`. Show the abandoned count on the card. Add a test that closes edges and asserts that every arrival reached its own destination.

### Medium

**M1. Turning curb parking off and back on uses RNG. This breaks the tick-0 undo identity and silently spoils the A/B comparison.** (`packages/sim-core/src/engine.ts:1365-1376`, `:1469`, `:924`)

- **What happens:** `setCurbParkingEnabled(true)` calls `rebuildParkedCars()`, which draws from the main `rng`.
- **Reproduced:** Apply `set_curb_parking: false` at tick 0, then call `applyEdits([])`. The hash is no longer equal to the hash taken before the edit, and it still differs from a fresh sim with the same seed after 200 ticks.
- **Scenario:** The user resets and pauses at 00:00, turns curb parking off, turns it back on (the edit list is now `[]`), then closes a road. Because the tick is 0, `editedMidRun` stays `false` (`apps/web/src/worker/simWorker.ts:420`). The card then presents an "exact" comparison against a run whose RNG stream has drifted.
- **Docs:** The handoff's undo-determinism claim (`docs/handoff/m3.md:16`) leaves out this exception.
- **Fix:** Rebuild parked cars from a separate RNG seeded from `seed`, or cache the base parked layout and restore it. Add curb parking to the tick-0 undo test.

**M2. Changing settings mid-run rebuilds the baseline twin without marking the comparison as mid-run.** (`apps/web/src/worker/simWorker.ts:381-403`)

- **What happens:** `set_spawn_rate`, `set_max_vehicles` and `set_time_of_day` throw the baseline away and restart it from tick 0 with the new settings. The edited `sim` keeps a history that mixes the old and new settings. `editedMidRun` is not set, so the card shows no "Applied mid-run" warning even though the comparison is no longer like-for-like.
- **Fix:** Set `editedMidRun = true`, or a separate `configChangedMidRun` flag, whenever the settings change while `tick > 0` and edits exist.

**M3. Sandbox runtime arrays are replaced 4 times a second, so the scene rebuilds geometry 4 times a second.** (`apps/web/src/store/useAppStore.ts:717-724`, `apps/web/src/worker/useSimulationWorker.ts:88`, `apps/web/src/scene/NagaScene.tsx:202-230`)

- **What happens:** Every metrics message includes new `closedEdgeIds`, `oneWayOverrideEdgeIds`, `disabledSignalNodeIds` and `signalTimings` arrays, and `setSandboxRuntimeState` stores them without comparing to the current values. `SceneContent` re-renders on each one. While any closure or one-way edit is active, `effectiveRuleEdges` gets a new identity each time, which rebuilds the network-wide `buildOneWayArrowsGeometry`, rebuilds `buildClosedRoadsOverlayGeometry`, re-renders `RoadRulesLayer` and disposes the old geometries.
- **Also:** `frameState.signalVersion` is bumped on every message (`useSimulationWorker.ts:84`), so the signal lenses are recolored even when nothing changed.
- **Impact:** This is avoidable main-thread and GC load on the target mid-range Android phones.
- **Fix:** Compare arrays shallowly before calling `set`, or have the worker send the sandbox state only when an edit is applied (with a version counter).

**M4. Text in `ComparisonCard` is smaller than the DESIGN.md type scale.** (`apps/web/src/components/ComparisonCard.tsx:145-169`, `:245`, `:265`, `:281`, `:297`)

- **What happens:** The chart axis labels use `text-[9px]` and the "Before:" captions use `text-[10px]`. DESIGN.md sets 12 px as the smallest size, for chips and captions. In the 320 px drawer, 9 px SVG text is hard to read on phones.
- **Also:** DESIGN.md (`docs/DESIGN.md:88`) specifies a dual-line _travel-time_ chart, but the card draws a speed chart. Either follow the spec or update it.

### Low

**L1. Replaying after more than 20 minutes leaves gaps the baseline can't refill.** (`apps/web/src/worker/simWorker.ts:136-141`, `:441-446`)

- Samples past tick 12 000 are deleted once they fall 8 samples behind. Replay reuses the cache, but `baselineSim` only moves forward. A replayed run therefore shows the "Running unedited baseline twin..." skeleton from 20 minutes until it catches up with the old baseline position. Either rebuild the twin on replay when samples are missing, or keep the samples.

**L2. Vehicles already inside a movement can still enter a closed edge, and no test checks this.** (`packages/sim-core/src/engine.ts:1499`)

- This is reasonable by design, since the vehicle is committed, and the probe saw 1 such case. However, `checkInvariants()` has no closed-edge check, and `sandboxEdits.test.ts` never asserts the claim "zero vehicles crossing onto closed edges".
- Add a check of the form "no new entry onto a closed edge after closure unless committed at the time of the edit".

**L3. Mistakes in the handoff and QA docs.**

- `docs/handoff/m3.md:21` says "`<= 12` ticks per cycle ... up to 10 simulated minutes". The code uses 14 steps per cycle (`simWorker.ts:31`) and keeps a full 20-minute cache, then a sliding window (`:30`).
- `:11` says "zero teleports". That is untrue given H1.
- `:16` leaves out the curb parking exception (M1).
- `:37` says the tour can be reopened from the footer. The **Tour** button is `hidden ... sm:inline-flex` (`HudOverlay.tsx:1669`), so phones narrower than 640 px can't reopen it.
- `:42` and `:66` commit a LAN IP address. Prefer "your laptop's LAN IP".

**L4. Signal edit labels show raw OSM node IDs.** (`apps/web/src/components/HudOverlay.tsx:530`, `:532`)

- The labels read like `Signal n254710336 P1`. This is the same issue QA fixed for unnamed edges. Use the junction or road names and the phase name instead.

**L5. Delta badges give screen readers no "better" or "worse" meaning.** (`apps/web/src/components/ComparisonCard.tsx:48`)

- The meaning comes from color and `title` only, and screen readers do not reliably announce `title`. Add `sr-only` text such as "better than baseline".
- Also, `<dl>` groups contain a bare `<span>` next to `dt`/`dd` (`:233`). That is invalid content for a `dl`. Move the caption inside the `dd`.

**L6. Two buttons labelled "Reset" do different things.** (`apps/web/src/components/HudOverlay.tsx:1176`, `:878`)

- The edits-panel **Reset** clears the edits, while **Reset simulation** restarts the run. Rename the first to "Clear all".

**L7. Replaying the edit list can move a disabled signal on to yellow.** (`packages/sim-core/src/engine.ts:1395`, `:1446`, `packages/sim-core/src/signals.ts:178`)

- `resetAllOverrides()` re-enables every slot before the edits are replayed. If a `set_signal_timing` edit comes before the `toggle_signal(false)` edit for the same node, it runs while the slot is enabled. Any unrelated edit can then push the frozen signal into yellow.
- Fix: apply every `toggle_signal` first, or check the final enabled state.

**L8. Turning a signal back on resumes its frozen phase with no all-red clearance.** (`packages/sim-core/src/signals.ts`, `setSignalEnabled`)

- The box-clearance check prevents overlaps, but a short forced `all_red` on re-enable would be the safer and more realistic transition.

**L9. Code duplication and leftover code.**

- `HudOverlay.tsx:633-655` re-implements the engine's reverse-sibling heuristic (`engine.ts:445-470`), and the two can drift apart. Use `getReverseEdgeId` from the worker instead.
- The worker's `set_curb_parking` message case is now dead code, and would bypass the edit list if anything sent it.

**L10. The baseline catch-up budget counts steps, not time.** (`apps/web/src/worker/simWorker.ts:31`)

- After the cache is thrown away, 14 baseline steps per 20 ms cycle, plus the main sim's steps, can overrun a cycle on low-end phones. A wall-clock budget, for example ≤ 8 ms, would be safer.

## Things that looked correct

- `applyEdits` rebuilds state from the full edit list each time and is idempotent. Base flags (`closed`, bus-corridor `art.closed`) are restored correctly. Road, signal and policy edits use no RNG. Rerouting uses the deterministic `findRoute` jitter.
- Shortening a phase mid-green goes through yellow and then all-red, using the `>=` checks in `advanceSlot`. A disabled signal still uses the junction box-clearance guard, so red-light and overlap invariants hold.
- The worker handles `runId`. Replay with the same settings key reuses the baseline correctly. The tick-25 gate removes the 0 km/h spike at the left of the chart.
- Undo and redo stacks are capped at 50. Merging edits by target key keeps the list canonical. The Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y shortcuts are ignored while focus is in an input.
- Every new control has a ≥ 44 px target and an `aria-label` where needed. The color-blind-safe arrows and the theme tokens follow DESIGN.md, apart from M4.
