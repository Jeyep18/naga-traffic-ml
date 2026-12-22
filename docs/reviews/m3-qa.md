# M3 Browser QA Review - Sandbox Edit Tools, Undo/Redo & Before/After Comparison

Branch: `milestone/m3-sandbox`
Tested URL: `http://localhost:5173/` (Vite dev server with HMR)
Viewports verified: Desktop `1280x800`, Mobile `390x844`

## Verdict: Pass (3 issues caught and fixed during QA)

## Issues caught & fixed during QA

1. **Medium - Before/After baseline flatlined past 10 simulated minutes and spiked from `0 km/h` at `t = 2 s` (Fixed):**
   - **Symptom 1 (false left-edge spike):** At `t = 2.0 s` (`tick = 20`), `bucketTick = Math.floor(20 / 25) * 25 = 0` paired Edited traffic (`24 km/h`) against Baseline at `tick = 0` (`0 km/h`, zero vehicles spawned yet), producing a vertical `0 -> 28 km/h` spike on the left edge of the SVG speed chart.
   - **Symptom 2 (baseline freeze past `t = 600 s`):** At `8x` speed beyond 10 simulated minutes (`t = 1165 s .. 1340 s`), `BASELINE_MAX_TICKS = 6000` froze the baseline twin at `t = 600 s` while the edited run kept advancing, distorting cumulative metrics (`Trips arrived: 601 vs 341`, flat horizontal dashed line).
   - **Fix (`apps/web/src/worker/simWorker.ts`):** Removed the artificial `6,000`-tick stop so `baselineSim` stays lockstep with `sim.tick` at any simulation duration (retaining the full `0..20 min` replay cache while pruning only older post-20-min tail entries), and deferred `baselineReady` + chart points until `tick >= 25` (`>= 2.5 s`) / `seriesBucket >= 50` (`>= 5.0 s`). Verified live after fix: chart starts at `6s` with Y-range `22..29 km/h` (zero `0 km/h` spike).
2. **Low - Mid-unit text wrapping inside SelectedRoadCard 2x2 grid (Fixed):**
   - **Symptom:** Inside the desktop `w-80` (`320 px`) drawer, `22 km/h`, `2.8 m`, and `One-way` wrapped onto two lines (`22\nkm/h`, `2.8\nm`, `One-\nway`) beside the `Estimated` badge.
   - **Fix (`apps/web/src/components/HudOverlay.tsx`):** Added `whitespace-nowrap` on metric values and `flex-wrap` on the value/badge row. Verified live after fix: all value spans render strictly single-line (`h = 16 px`).
3. **Low - Raw internal edge IDs shown for unnamed streets in Sandbox Edits list (Fixed):**
   - **Symptom:** Editing an unnamed residential road displayed `"One-way: e1045"` / `"Closed: e1045"`.
   - **Fix (`apps/web/src/components/HudOverlay.tsx`):** Added `formatEdgeName()` so unnamed links display `"Unnamed street (e1045)"`. Verified live after fix.

## Verified checks

| Check                                           | Result | Measured / Observed                                                                                                                                                                                                                                                                      |
| ----------------------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Initial load, WebGL & Web Worker init           | Pass   | 0 `[role="alert"]` errors, `<canvas>` mounted immediately, `M3 Sandbox` HUD + live 6-class Naga fleet streaming (`136 FPS` at `8x` speed in visible desktop preview tab on laptop GPU)                                                                                                   |
| 3-step First-Run Tour                           | Pass   | Stepped cleanly `Step 1 -> Step 2 -> Step 3 -> Start exploring`, persisted `naga-tour-v1 = "dismissed"`, reopened cleanly via footer **Tour** button, dismissed cleanly via **Skip**                                                                                                     |
| Road edits (`Make 1-way`, `Close / Reopen`)     | Pass   | Clicking a two-way street opens `SelectedRoadCard` with `Close road` + `Make 1-way`; `Make 1-way` paints the crimson barricade ribbon on the reverse carriageway and flips the card to `Edited` + `Restore 2-way`; `Close road` / `Reopen road` toggle cleanly in both list and 3D       |
| Signal edits (`+5s` / `-5s`, `Yield only`)      | Pass   | Clicked cantilever signal `n254710336` at SM City Naga junction; `+5s` raised East-West `22s -> 27s` (`Base 22s`, `Edited` badge); `Disable signal (Yield only)` switched live readout to `Signal turned off · Drivers yield on box clearance`; `Restore` + `-5s` restored `22s` cleanly |
| Jeepney stop policy + Before/After A/B          | Pass   | Switching to `Marked stops only` triggered mid-run warning banner (`Applied mid-run`), then **Replay from 00:00 (exact A/B)** cleared the banner and rendered live deltas + dual-line SVG speed chart (at `t = 516 s` morning rush: `+1.2 km/h`, `-10.3 s` trip time, `-76` stopped)     |
| Undo (`Ctrl+Z`) & Redo (`Ctrl+Shift+Z`)         | Pass   | Real `KeyboardEvent` `Ctrl+Z` popped edit (`1 -> 0` active) and `Ctrl+Shift+Z` restored it (`0 -> 1` active) cleanly                                                                                                                                                                     |
| Dark & Light themes + ODbL attribution          | Pass   | Verified both Light and Dark themes visually; `© OpenStreetMap contributors (ODbL)` and non-forecast disclaimer stayed readable with high contrast in both modes                                                                                                                         |
| Desktop `1280x800` layout & tap targets         | Pass   | `headerH: 58 px`, `footerH: 50 px`, `asideH: 664 px`, `overflowX: false`, `smallButtons: []` (100% of buttons including `-5s`/`+5s`, Undo/Redo/Reset, and Replay `>= 44x44 px`)                                                                                                          |
| Mobile `390x844` emulation layout & tap targets | Pass   | Default (drawer closed): `headerH: 119 px`, `footerH: 107 px`, **`openCanvasPct: 73%`** (`>= 65%` target), `overflowX: false`, `smallButtons: []`, collapsed Inspector toggle shows active edit count badge (`2`); open drawer `asideH: 354 px` with `0` tap-target violations           |

## Remaining human checks

- Interactive feel and frame rate on a physical Android phone (laptop LAN IP, port 5173) while applying mid-run edits and running **Replay from 00:00 (exact A/B)** in Low Quality mode.
- Codex diff review (`docs/reviews/m3-codex.md`) before committing `milestone/m3-sandbox`.
