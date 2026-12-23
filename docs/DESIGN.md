# DESIGN.md — Naga Traffic Sandbox

## Direction

A realistic miniature of Naga City: true sizes, real footprints, textured materials and daylight, seen from above or from the street. Ground and buildings stay lower in contrast than roads and vehicles, so traffic remains the first thing you see. Everything inferred is labelled as an estimate.

The time of day sets the light: day for the first three periods, night at 10:00 PM. Settings can override it. UI surfaces use semantic CSS variables that flip once on `[data-theme="dark"]` (no per-component `dark:` color overrides).

---

## Color system

Neutrals are tinted slightly toward warm stone (light) and cool slate (dark) rather than pure gray. All UI text meets WCAG 2.2 AA contrast (`>= 4.5:1` normal text, `>= 3:1` UI controls and focus rings).

### UI surface and text tokens

Values live in `apps/web/src/index.css`.

| Token                          | Light                | Dark                 | Role                                  |
| ------------------------------ | -------------------- | -------------------- | ------------------------------------- |
| `--background`                 | `#F4F2EC`            | `#12161D`            | Loading and error screens             |
| `--card`, `--popover`          | `#FCFBF8`            | `#161B24`            | Bars, panels and menus, always opaque |
| `--muted`                      | `#EAE6DC`            | `#1E2532`            | Choice backgrounds, badges            |
| `--border`                     | `#D7D1C5`            | `#2F394A`            | Row dividers                          |
| `--foreground`                 | `#1A1D23`            | `#F1F4F8`            | Labels and headings                   |
| `--muted-foreground`           | `#4D5562`            | `#A7B1C2`            | Hints and units                       |
| `--primary`                    | `#1D4ED8`            | `#60A5FA`            | Main action, switches, focus ring     |
| `--warning-bg`, `--warning-fg` | `#FEF3C7`, `#78350F` | `#3B2908`, `#FCD34D` | Estimated values, notices             |
| `--danger-bg`, `--danger-fg`   | `#FEE2E2`, `#991B1B` | `#3F1519`, `#FCA5A5` | Closed roads, errors                  |

Floating surfaces use one depth cue, `--shadow-raised` or `--shadow-overlay`, and no border.

### 3D world

- **Materials:** CC0 photo textures for asphalt, concrete, grass and soil, blended with noise so they do not repeat. Buildings use painted walls, metal roofs and window grids sized by floor.
- **Levels of detail:** building shapes are always drawn. Facade detail appears within 520 m and full trees within 360 m. Signals and stations gain larger caps and pins as the camera rises.
- **Night:** windows, street lamps, signals and vehicle lights glow. Roads stay readable.
- **Models:** built in code at real dimensions, see `vehicleModels.ts`, `buildingModels.ts`, `landmarks.ts` and `streetProps.ts` in `apps/web/src/scene`.

### Traffic colors

A smooth ramp that changes in both hue and lightness, so it does not rely on red against green. Colors fade between levels and never jump. The stops live in `trafficColors.ts` and the legend uses the same ones.

| Level | Hex       |
| ----- | --------- |
| Free  | `#2A9DA8` |
| Slow  | `#F2C230` |
| Heavy | `#E4641E` |
| Jam   | `#A3195B` |

---

## Typography and layout

- **Font stack:** System geometric sans (`Inter`, `ui-sans-serif`, `system-ui`, `-apple-system`, `sans-serif`) and `ui-monospace` for numeric telemetry. Zero web-font blocking on first paint.
- **Type scale:**
  - `12px` / `1.35` — chips, ODbL credit, legend captions
  - `14px` / `1.45` — panel body, button labels, inspector rows
  - `16px` / `1.4` — all form inputs and sliders (prevents iOS auto-zoom)
  - `18px` / `1.3` — panel headers
  - `22px` / `1.2` — error and welcome titles
- **Numeric stability:** Apply `font-variant-numeric: tabular-nums` to FPS readouts, vehicle counts, travel times, and queue counters so live numbers never jitter horizontally.
- **Layout, same on every size:**
  - Top left: title and **Places**. Top right: view, reset, **Layers** and **Settings**.
  - Bottom center: play, clock, speed, restart, time of day, traffic, **Rules** and your changes. Phones shorten the labels.
  - Side panel, `320px` wide, only while something is selected or changes are open. On phones it sits above the bottom bar.
  - Map credit and disclaimer stay visible below the bottom bar.

---

## Controls and interaction

- **Camera modes (`<CameraControls>`):**
  - **Overview (Orbit):** 1-finger / left-drag rotates, 2-finger pinch / wheel zooms, 2-finger drag / right-drag pans, `WASD` / Arrow keys pan, `+`/`-` zoom, `R` resets to Panganiban Drive & Centro framing.
  - **Street view:** Low camera height (`2.8 m`) tilted near eye level along Panganiban Drive, look-around drag + forward/back movement (`W`/`S` or on-screen step buttons on phones).
  - **Follow vehicle (M2+):** Click or tap a vehicle to track smoothly; drag orbits around the followed car, while `WASD`/Arrows, `Esc`, or tapping the `#Car` chip exits follow cleanly.
- **Simulation playback (M2+):** Play/Pause (`Space`), speed selector (`0.5x`, `1x`, `2x`, `4x`, `8x`), and 1-click Reset to `t = 0`.
- **Before/after comparison (M3+):** Live delta pills against cached Baseline A (same seed), dual-line average-speed chart (trip time is a run-long average, so it hides recent changes), and quick A/B toggle.
- **Explanations (M8):** What a rule does is always visible under it. How it helps, what it costs and the measured result open on click. Every number in the traffic menu opens its own explanation. A rating always has a word next to its color. A before and after difference gets a color only when it is larger than luck.
- **Motion discipline:** UI transitions use `transform` and `opacity` only, 150 to 250 ms ease-out, never `transition: all`. Keyboard-triggered mode switches apply immediately. Under `prefers-reduced-motion: reduce`, camera transitions snap, UI animations stop and the water stands still.

---

## Accessibility and touch floor

- Minimum `44px x 44px` tap target for every interactive button, toggle, and sheet handle.
- Gate hover states behind `@media (hover: hover) and (pointer: fine)` so touch devices never get stuck hover styles.
- Every icon-only button has an explicit `aria-label` and visible focus-visible outline (`2px solid var(--accent)` with `2px` offset).
- Canvas container sets `touch-action: none` to prevent browser pull-to-refresh or page zoom while orbiting.
- Camera controls and shortcuts are listed in **Settings**.

---

## States and first-run experience

1. **Loading:** Centered matte panel showing map fetch/geometry progress while `network.json`, `buildings.json`, and `water.json` load.
2. **Error (map load / schema fail / broken share link):** Calm diagnostic card stating what failed, never a blank screen, with a "Retry" button (or "Load default Naga scenario" for a broken share link).
3. **WebGL unavailable / context lost:** Clean explanatory fallback explaining WebGL is required and offering a reload button once hardware acceleration is enabled.
4. **Slow phone detection:** Rolling FPS monitor checks after warm-up; if FPS stays `< 20` for 3 consecutive seconds in normal quality, show a non-blocking banner offering one-tap switch to Low-Quality Mode (DPR capped at `1.25`, shadows off, small buildings `< 60 m2` hidden).
5. **Newcomer tutorial (M8):** A small card at the top left, never a full-screen overlay. People use the real controls, and the card moves on once they have. A pulsing ring marks the control it is about. It can be skipped, closed and replayed from **Settings**.
6. **AI suggestions (M9):** The same card position as the tutorial, so only one of them is open at a time. A list of spots, then one card per tour step. Labels on the map mark each change. One run and the average of many tests are always shown apart.
