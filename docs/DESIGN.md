# DESIGN.md — Naga Traffic Sandbox

## Direction

Simple shapes, flat colors, and clear readability. The 3D viewport is an architectural maquette of Naga City (Centro, Panganiban Drive, Magsaysay Avenue, and Balatas) rather than a photorealistic game. Low-contrast ground and buildings let roads, traffic congestion, and vehicle types stand out immediately on both laptops and mid-range Android phones.

Default appearance is daylight architectural mode, with a full dark theme toggle. All UI surfaces use semantic CSS variables that flip once on `[data-theme="dark"]` (no per-component `dark:` color overrides).

---

## Color system

Neutrals are tinted slightly toward warm stone (light) and cool slate (dark) rather than pure gray. All UI text meets WCAG 2.2 AA contrast (`>= 4.5:1` normal text, `>= 3:1` UI controls and focus rings).

### UI surface and text tokens

| Token                             | Light (default)             | Dark                     | Role                                          |
| --------------------------------- | --------------------------- | ------------------------ | --------------------------------------------- |
| `--bg-canvas`                     | `#F4F2EC`                   | `#12161D`                | 3D sky / viewport backdrop                    |
| `--bg-surface`                    | `rgba(252, 251, 248, 0.94)` | `rgba(22, 27, 36, 0.94)` | Floating bars, drawers, sheets                |
| `--bg-subtle`                     | `#EAE6DC`                   | `#1E2532`                | Muted fills, active pills, badges             |
| `--border-subtle`                 | `#D7D1C5`                   | `#2F394A`                | Single 1px hairline border per card           |
| `--text-primary`                  | `#1A1D23`                   | `#F1F4F8`                | Primary labels and headings                   |
| `--text-secondary`                | `#4D5562`                   | `#A7B1C2`                | Secondary metadata, hints, units              |
| `--accent`                        | `#1D4ED8`                   | `#60A5FA`                | Selected camera mode, focus ring, primary CTA |
| `--accent-contrast`               | `#FFFFFF`                   | `#0E172A`                | Text on accent fill                           |
| `--warning-bg` / `--warning-text` | `#FEF3C7` / `#78350F`       | `#3B2908` / `#FCD34D`    | Estimated OSM tags, low-FPS banner            |
| `--danger-bg` / `--danger-text`   | `#FEE2E2` / `#991B1B`       | `#3F1519` / `#FCA5A5`    | Load errors, closed roads, WebGL fallback     |

### 3D world palette

| Element                              | Light                          | Dark                  | Notes                                        |
| ------------------------------------ | ------------------------------ | --------------------- | -------------------------------------------- |
| Ground plane                         | `#EDE9DF`                      | `#171C24`             | Matte flat plane                             |
| Naga River strip                     | `#93C5FD`                      | `#1E3A5F`             | Subtle landmark orientation strip            |
| Buildings                            | `#DDD7CA` (subtle height tint) | `#283140`             | Flat-shaded merged mesh, crisp silhouettes   |
| Context streets (outer subdivisions) | `#D2CCBF`                      | `#222A36`             | Visual backdrop only                         |
| Simulated roads                      | `#3E4654`                      | `#384354`             | High contrast against ground and vehicles    |
| Road centerlines / curbs             | `#6B7585`                      | `#556277`             | Subtle visual lane cues                      |
| Signal nodes (OSM / estimated)       | `#0F766E` / `#B45309`          | `#2DD4BF` / `#FBBF24` | Distinct marker for estimated vs OSM signals |

### Color-blind-safe congestion scale (M3+)

Never rely on red vs green alone. The congestion ramp follows a perceptually uniform blue-teal -> gold -> orange-red -> deep magenta progression (distinguishable under deuteranopia, protanopia, and tritanopia), paired with luminance contrast and a dashed/chevron speed cue on heavy queues:

| State     | Speed ratio   | Hex                      | Secondary cue                |
| --------- | ------------- | ------------------------ | ---------------------------- |
| Free flow | `>= 0.75`     | `#2B83BA` (cool blue)    | Solid road fill              |
| Moderate  | `0.45 - 0.74` | `#E6B800` (warm gold)    | Solid + medium brightness    |
| Heavy     | `0.20 - 0.44` | `#D95F02` (burnt orange) | Bright edge highlight        |
| Gridlock  | `< 0.20`      | `#8E0152` (deep magenta) | High-contrast hatched marker |

### Distinct vehicle colors (M2/M4, CVD-safe)

| Vehicle    | Shape (simple box proportions) | Color                                          |
| ---------- | ------------------------------ | ---------------------------------------------- |
| Car        | `4.4 x 1.8 x 1.5 m`            | `#2563EB` (cobalt blue)                        |
| Motorcycle | `2.0 x 0.8 x 1.1 m`            | `#F59E0B` (amber yellow)                       |
| Jeepney    | `6.8 x 2.0 x 2.3 m`            | `#DC2626` (crimson with `#F8FAFC` roof stripe) |
| Tricycle   | `2.6 x 1.3 x 1.6 m`            | `#0D9488` (deep teal)                          |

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
- **Fixed z-index scale:** `0` 3D canvas, `10` subtle corner HUD (OSM attribution, FPS chip), `20` top toolbar, `30` side drawer / mobile bottom sheet, `40` banners (low-FPS warning), `50` full-screen loading/error overlays and modal dialogs.
- **Panel layout:**
  - **Desktop (`>= 768px`):** Slim floating top bar (title, camera mode segmented control, quality/theme buttons, FPS chip) + collapsible right inspector/controls drawer (`320px` wide) + bottom-left camera hint chip + bottom-right ODbL attribution and disclaimer badge.
  - **Mobile (`< 768px`):** Compact top bar with icon+label mode switcher and collapsible bottom sheet so at least 65% of the screen stays open for touch orbiting.

---

## Controls and interaction

- **Camera modes (`<CameraControls>`):**
  - **Overview (Orbit):** 1-finger / left-drag rotates, 2-finger pinch / wheel zooms, 2-finger drag / right-drag pans, `WASD` / Arrow keys pan, `+`/`-` zoom, `R` resets to Panganiban Drive & Centro framing.
  - **Street view:** Low camera height (`2.8 m`) tilted near eye level along Panganiban Drive, look-around drag + forward/back movement (`W`/`S` or on-screen step buttons on phones).
  - **Follow vehicle (M2+):** Click or tap a vehicle to track smoothly; drag orbits around the followed car, while `WASD`/Arrows, `Esc`, or tapping the `#Car` chip exits follow cleanly.
- **Simulation playback (M2+):** Play/Pause (`Space`), speed selector (`0.5x`, `1x`, `2x`, `4x`, `8x`), and 1-click Reset to `t = 0`.
- **Before/after comparison (M3+):** Live delta pills against cached Baseline A (same seed), dual-line average-speed chart (trip time is a run-long average, so it hides recent changes), and quick A/B toggle.
- **Motion discipline:** UI drawer and banner transitions use `transform` and `opacity` only (`180ms cubic-bezier(0.2, 0.8, 0.2, 1)`), never `transition: all`. Keyboard-triggered mode switches apply immediately. Under `prefers-reduced-motion: reduce`, camera transitions snap cleanly and UI animations disable.

---

## Accessibility and touch floor

- Minimum `44px x 44px` tap target for every interactive button, toggle, and sheet handle.
- Gate hover states behind `@media (hover: hover) and (pointer: fine)` so touch devices never get stuck hover styles.
- Every icon-only button has an explicit `aria-label` and visible focus-visible outline (`2px solid var(--accent)` with `2px` offset).
- Canvas container sets `touch-action: none` to prevent browser pull-to-refresh or page zoom while orbiting.
- Non-obvious 3D controls show a concise toggleable control-hint legend ("Drag to orbit · Pinch/scroll to zoom · R to reset").

---

## States and first-run experience

1. **Loading:** Centered matte panel showing map fetch/geometry progress while `network.json`, `buildings.json`, and `water.json` load.
2. **Error (map load / schema fail / broken share link):** Calm diagnostic card stating what failed, never a blank screen, with a "Retry" button (or "Load default Naga scenario" for a broken share link).
3. **WebGL unavailable / context lost:** Clean explanatory fallback explaining WebGL is required and offering a reload button once hardware acceleration is enabled.
4. **Slow phone detection:** Rolling FPS monitor checks after warm-up; if FPS stays `< 20` for 3 consecutive seconds in normal quality, show a non-blocking banner offering one-tap switch to Low-Quality Mode (DPR capped at `1.25`, shadows off, small buildings `< 60 m2` hidden).
5. **First-run tour (M3+):** Compact 3-step dismissible overlay over the weekday 7:30 AM default jam scenario: (1) Orbit and inspect a jammed junction, (2) Edit Panganiban Drive or a traffic light, (3) Compare travel time and share your link.
