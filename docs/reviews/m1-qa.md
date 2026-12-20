# M1 Browser QA Report — Naga Traffic Sandbox

Date: 2026-12-21
Branch: `milestone/m1-world`
Target tested: Production build (`pnpm --filter @naga/web preview -- --port 4173`, bundle `index-C9e198XY.js`)

## Test environment (honest hardware vs emulation notes)

- **Desktop:** T3 Code embedded Chromium preview at `1280x800` on `NVIDIA GeForce RTX 4050 Laptop GPU` (ANGLE D3D11) when active/visible; software WebGL (`SwiftShader`) observed when tab was initially hidden in background.
- **Phone viewport:** `390x844` portrait emulation in desktop Chromium (CSS viewport resize only; **not** a physical Android phone — real physical Android GPU FPS and finger-touch feel remain to be measured on your handset).

## Pass 1 findings and fixes verified in Pass 2

| #   | Severity | Finding in Pass 1                                                                                                                                                                                      | Fix applied                                                                                                                                                                     | Pass 2 status                                                                               |
| --- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| 1   | High     | On `390x844` mobile in Street View, the `fixed bottom-20` touch D-pad overlapped both the mobile bottom sheet ("Outer backdrop streets") and the bottom-left control hints pill.                       | Moved D-pad into normal flex layout above the footer, hid it on `< md` when the drawer is opened, and auto-collapsed the mobile drawer when switching to Street mode.           | **Verified fixed** (`overlapsFooter: false`, zero visual overlap at `390x844`).             |
| 2   | High     | Shadow map re-rendered all 9,266 static buildings every frame (`autoUpdate = true`) at DPR up to `2.0`, causing heavy load on software/mobile GPUs and timeouts in Street View.                        | Baked static shadows once on geometry/quality change (`gl.shadowMap.autoUpdate = false`), capped Normal DPR to `[1, 1.5]` and Low DPR to `1`.                                   | **Verified fixed** (`144 FPS` in both Overview and Street View on RTX 4050).                |
| 3   | Medium   | `FpsMonitor` counted frames while `document.hidden === true`, which could trigger false `< 20 FPS` banners when switching browser tabs.                                                                | Added early return in `useFrame` when `document.hidden` is true.                                                                                                                | **Verified fixed**.                                                                         |
| 4   | Medium   | 5 of 6 Naga landmark buttons in the 320px right drawer truncated with `...` (`Panganiban & Cen...`, `Plaza Quezon (CB...`, etc.), and the bottom two OSM stats cards clipped vertically on `1280x800`. | Shortened button labels (`Panganiban Core`, `Plaza Quezon`, `SM City Naga`, `Magsaysay Jct`, `Ateneo de Naga`, `Balatas Road`) and tightened drawer padding.                    | **Verified fixed** (0/6 truncated, `asideClipped: false` on `1280x800`).                    |
| 5   | Medium   | Bottom-left camera hint dismiss button had a `32x32` bounding box instead of the 44px touch target floor; slow-FPS alert card was tall and blocked the center intersection.                            | Replaced with `size-11` (`44x44`) shadcn `Button`, added concise phone touch copy, and made the slow-FPS warning a slim single-row bar.                                         | **Verified fixed** (`smallButtons: []` on both desktop and `390x844`).                      |
| 6   | Low      | Non-interactive road lane markings (`markingsGeo`) and water/context meshes could intercept pointer raycasts over roads; Dark Mode Street View buildings read very dark near the horizon.              | Set `raycast={() => null}` on markings, highlight, water, and context roads; raised dark-mode building tone and street-view camera height (`5.0 m` offset right of centerline). | **Verified fixed** (road & signal clicking reliable, dark street view silhouettes legible). |

## Verified checks (Pass 2)

- **3D rendering & geography:** Confirmed Naga City maquette loads cleanly with Plaza Quezon/Centro grid, Naga River bend, SM City Naga, Naga City Coliseum, Panganiban Drive, Magsaysay Avenue, lane dividers, 9,266 flat-shaded buildings, and 59 instanced signal pillars (18 teal OSM, 41 amber estimated).
- **Measured desktop FPS (active tab, RTX 4050 Laptop GPU):** **144 FPS** in Overview (Normal Q, 9,266 buildings) and **144 FPS** in Dark Street View.
- **Slow-FPS banner & Low-Quality mode:** Triggered automatically during Pass 1 software WebGL run (`4 FPS`), clicking **Enable Low Quality** cleanly dropped rendered buildings from `9,266 / 9,266` to `5,943 / 9,266` and disabled shadows.
- **Click-to-inspect provenance:** Clicking a road beside SM City Naga opened **"Ninoy and Cory Avenue"** (`secondary · 95 m`, `2 lanes [Estimated]`, `35 km/h [Estimated]`, `Two-way [OSM]`). Clicking an amber signal pillar opened **"Traffic signal n254710336 [Estimated]"** (`14 turn movements · 2 phases`, `East-West 22s`, `North-South 30s`).
- **Camera modes & landmarks:** Verified Overview, Street View (with touch D-pad Forward step), and SM City Naga landmark jump switching cleanly back to Overview.
- **Theme & persistence:** Verified Light/Dark theme switch updates `[data-theme]` and persists in `localStorage`.
- **Phone layout (`390x844` emulation):** `70%` open canvas height on first visit (exceeds `65%` goal), `0` buttons under `44x44`, `touch-action: none` on canvas container, `0` horizontal/vertical overflow, inspector auto-collapses on Street mode, ODbL attribution + disclaimer remain visible.
- **Attribution & disclaimer:** `© OpenStreetMap contributors (ODbL)` link (`https://www.openstreetmap.org/copyright`) and `"Learning simulation only, not a real-world traffic forecast."` visible at both `1280x800` and `390x844`.
- **Automated suite after fixes:** `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test:web` (5/5), `pnpm build` (2.41s), and `pipeline` pytest (2/2) all pass.

## Owner physical-device verification (2026-12-21)

- **Desktop laptop (RTX 4050):** Stable **144 FPS**.
- **Physical Android phone (LAN `192.168.0.163:4173`):** **60 to 100 FPS** on both Normal Q and Low Q. Touch orbit/zoom, landmark jumps, and light/dark ODbL attribution all worked cleanly.
- **Finding reported by owner:** Left/Right (`A`/`D` and Arrow/D-pad buttons) in Street mode rotated around the camera's forward axis instead of panning/strafing left and right relative to facing direction, and desktop WASD/Arrows needed smoother movement.
- **Fix applied and verified:** Moved Street View look target to `1.5 m` in front of the eye for natural drag look-around, switched all `A`/`D` and Left/Right arrow/D-pad controls to true directional horizontal strafe (`controls.truck`), and moved WASD/Arrow + press-and-hold D-pad movement into a continuous `useFrame` loop with altitude-scaled speed and diagonal normalization (`Q`/`E` for optional keyboard yaw). Owner re-tested on desktop and phone and confirmed fixed.

## Remaining checks before closing M1

- Run Codex diff review on `milestone/m1-world` (`docs/reviews/m1-codex.md`) if desired before committing.
