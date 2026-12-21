# M4 Browser QA Review - Local Naga Traffic

Branch: `milestone/m4-local-traffic`
Tested URL: `http://localhost:5173/` (Vite dev server with HMR)
Viewports verified: Desktop `1280x800`, Mobile `390x844`

## Verdict: Pass (3 issues caught and fixed during QA)

## Issues caught & fixed during QA

1. **High - Blank page from stale Vite pre-bundled `@naga/sim-core` cache (Fixed):**
   - **Symptom:** Opening `http://localhost:5173/` on the long-running Vite dev server from M2 threw `SyntaxError: The requested module '.../packages/sim-core/src/index.ts' does not provide an export named 'TIME_OF_DAY_PROFILES'`, leaving `#root` blank.
   - **Fix:** Added `optimizeDeps: { exclude: ["@naga/sim-core"] }` in `apps/web/vite.config.ts` and restarted Vite with `--force --host` so workspace edits to `@naga/sim-core` never serve stale pre-bundled exports.
2. **Low - Floating station shelter canopies in 3D view (Fixed):**
   - **Symptom:** In the SM City Naga close-up, the station marker canopy box at `y = 3.2 m` floated above the curb bay pad with no vertical support posts.
   - **Fix:** Merged two slender vertical waiting-shed posts into `canopyGeo` inside `apps/web/src/scene/StationMarkers.tsx` (zero extra draw calls; still 2 `InstancedMesh` draw calls for all 19 stations).
3. **Low - Indistinguishable red legend dots for Jeepney vs CBD Bus in HUD (Fixed):**
   - **Symptom:** Both `Jeep` (`#dc2626`) and `Bus` (`#b91c1c`) rendered as plain red 8 px dots in the fleet breakdown.
   - **Fix:** Added a golden-yellow visor ring (`bg-[#dc2626] ring-1 ring-[#facc15]`) on the `Jeep` swatch and darkened `Bus` to `#991b1b` in `apps/web/src/components/HudOverlay.tsx`.

## Verified checks

| Check                                           | Result | Measured / Observed                                                                                                                                                                                                                                                                                                                        |
| ----------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Initial load & Web Worker init                  | Pass   | 0 console errors, 0 failed data requests (`network.json`, `buildings.json`, `water.json`, `simWorker.ts` all HTTP 200), `<canvas>` mounted in ~1 s                                                                                                                                                                                         |
| 6 Naga vehicle classes rendered                 | Pass   | Live desktop snapshot showed `Cars 78`, `Moto 103`, `Jeep 39`, `Trike 56`, `E-Trike 35`, `Bus 16` (`327 / 1000` active), with close-up visual verification of crimson/yellow-visor jeepney, red CBD coach at SM City Naga / Bicol Central Station corridor, blue sedan, and red/amber-helmet motorcycle side-filtering on Panganiban Drive |
| 18 standby stations + Bicol Central Station     | Pass   | HUD displays `Standby bays (18 + CBD): On`; yellow official bay pad + parked tricycle verified right at SM City Naga / Crescenciana Anciano St                                                                                                                                                                                             |
| Curbside parked cars toggle                     | Pass   | `Curb stops` dropped from `96` -> `54` (exact 18 station standby queues x 3) when toggled Off and returned to `100` when toggled On                                                                                                                                                                                                        |
| Time-of-day selector                            | Pass   | Switching `7:30 AM` -> `10:00 PM` -> `7:30 AM` updated profile hint (`School & office inflow` <-> `Light flow & provincial buses`) cleanly                                                                                                                                                                                                 |
| Dark / Light theme & ODbL attribution           | Pass   | `© OpenStreetMap contributors (ODbL)` and non-forecast disclaimer stayed visible in both light and dark modes                                                                                                                                                                                                                              |
| Desktop `1280x800` layout & tap targets         | Pass   | `headerH: 58 px`, `footerH: 50 px`, `alerts: []`, `smallButtons: []` (100% `>= 44x44 px`), `138 FPS` in Street view on laptop GPU                                                                                                                                                                                                          |
| Mobile `390x844` emulation layout & tap targets | Pass   | Default (inspector closed): `headerH: 119 px`, `footerH: 107 px`, **`openCanvasPct: 73%`** (`>= 65%` target), `overflowX: false`, `smallButtons: []`; inspector bottom sheet `asideH: 354 px` (`141 FPS` at `559 / 1000` active on laptop-emulated viewport; physical Android phone FPS still pending user check)                          |

## Remaining human checks

- Physical laptop GPU FPS at full `1,000` mixed vehicles (`1k Bench`) and physical Android phone FPS at `300` mixed vehicles (`Low Q` + `300 Bench`).
- Resident visual inspection of all 18 standby station pin positions on Naga roads to confirm none need coordinate nudges.
