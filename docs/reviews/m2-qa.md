# M2 Browser QA Report

Date: 2026-12-21
Branch: `milestone/m2-traffic`
Environment: Headless Chromium via T3 preview browser against `http://localhost:5173/` (software WebGL / SwiftShader; FPS figures below are software-emulated and not real GPU device numbers).

## Viewports tested

1. **Desktop (`1280x800`):**
   - Canvas renders full viewport (`1280x800`) with cobalt-blue maquette cars moving along Panganiban Drive, Ninoy & Cory Aquino Ave, and Naga Centro immediately on load (15 s warm-up).
   - Cantilever traffic lights at SM City Naga and surrounding junctions render cleanly on sidewalk corners with amber/teal base provenance collars, dark mast arms, 3-lens vertical Red / Yellow / Green heads, and top status caps.
   - All 28 visible buttons pass the `>= 44x44 px` tap target floor (`0` undersized controls).
   - Playback controls verified live:
     - Pause freezes `Sim clock` cleanly (`01:15 · Paused` across 600 ms check); Play resumes.
     - `Space` toggles Play/Pause cleanly outside focused buttons; `e.repeat` ignored on held key.
     - `4x` and `8x` playback advance the simulation clock smoothly (`Active / cap` climbed past `605 / 1000` under benchmark demand, `Avg speed` `18.8-27.3 km/h`).
     - `Reset` returns cleanly to `00:01` with fresh run generation (`runId`).
     - Low-FPS auto-suggestion banner triggered accurately under software WebGL (`5 FPS < 20 FPS`) with working `Enable Low Quality` and `Dismiss` actions.
     - Light/dark theme toggle flips `document.documentElement.dataset.theme` cleanly; Street mode renders the directional touch D-pad.
   - Visible `© OpenStreetMap contributors (ODbL)` attribution and non-forecast disclaimer confirmed present.

2. **Mobile (`390x844`):**
   - **Finding caught during initial QA pass:** On `390x844`, the 7-control playback/utility pill wrapped its 7th button (Inspector toggle) onto a 3rd header row (`headerH = 171 px`), lowering unobstructed canvas height to `64%` (`< 65%` target in `docs/DESIGN.md`).
   - **Fix applied & re-verified:** Hid the vertical `<Separator>` below `sm`, tightened mobile pill padding/gap (`gap-0.5 p-1`), and used `Norm Q` below `sm` while preserving `>= 44x44 px` on every button.
   - **Re-check result (`390x844`):** `headerH = 119 px` (all 7 buttons fit on 1 row inside the second pill), `footerH = 107 px`, **`openCanvasPct = 70%`** (`>= 65%`), `overflowX = false`, `smallButtons = []`, ODbL attribution and disclaimer visible.

## Remaining human/device verification

- Physical laptop GPU FPS at `1,000` cars (`Normal Q` + `1k Bench`) and physical Android phone FPS at `300` cars (`Low Q` + `300 Bench`) still need to be recorded on real hardware (user already verified M2 desktop flow interactively prior to the cantilever traffic light upgrade).

**Verdict: Pass (after mobile top-bar wrap fix).**
