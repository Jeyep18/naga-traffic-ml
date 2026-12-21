# M2 1-junction realism check (HCM / Webster analytical reference)

Date: 2026-12-21
Branch: `milestone/m2-traffic`
Test suite: `packages/sim-core/src/sumoCheck.test.ts`

## Purpose

Validate that our pure TypeScript IDM car-following and fixed-time signal engine (`@naga/sim-core`) produces physically credible queue discharge and control delay at a single signalized intersection before adding M4 local Naga vehicle mixes or training M5 RL signal policies.

Per the approved M2 plan, this automated check compares `sim-core` against the Highway Capacity Manual (HCM 2010 Ch. 19) finite-period analytical extension of Webster's (1958) delay formula computed inside `sumoCheck.test.ts`. No external desktop SUMO binary was run in this milestone; references to SUMO defaults below are unverified literature context rather than live SUMO runs.

## Test scenario

- Geometry: symmetric 4-way intersection, 1 lane per approach, 250 m approach + 250 m exit (500 m total trip), 40 km/h (`11.11 m/s`) speed limit, 5 m stop-line setback.
- Signal plan: 2 protected phases (East-West straight, North-South straight), 30 s green, 3 s yellow, 1 s all-red (68 s cycle).
- Vehicle profile (M2 Car, Treiber & Kesting urban IDM baseline): length `4.4 m`, min gap `s0 = 2.0 m`, time headway `T = 1.15 s`, max acceleration `aMax = 2.0 m/s^2`, comfortable deceleration `bComf = 2.4 m/s^2`, exponent `delta = 4`.
- Demand runs: 10-minute (`600 s`, 6,000 fixed `0.1 s` ticks) seeded runs across 3 fixed seeds (`101`, `202`, `303`) with queued boundary arrivals on all 4 approaches. Invariants are verified periodically during every run and at run end.

## Catches during development & Codex rebaseline

1. Initial discharge check caught a stop-line restart bottleneck (`987 veh/hr/lane`) caused by treating moving leaders inside the same movement or exit lane as hard stop-line walls. Switching to continuous green-phase IDM following raised discharge to realistic urban rates.
2. Independent Codex review caught a `+lengthM` jump on movement exit (`High #3`). After restoring exact `0.000 m` continuous movement-exit distance and trailing body reservations, the benchmark was rebaselined below with fixed seeds `[101, 202, 303]`.

## Rebaselined measured results

- Free-flow travel time (500 m at 40 km/h): **44.90 s** (kinematic ideal `500 / 11.11 = 45.00 s`; vehicle spawns at `7.4 m` and arrives before the destination stop line).
- Measured steady-state saturation flow (cycles 3 to 10): **1,560 veh/hr/lane**
  - Analytical / literature context (unverified against a live SUMO binary): HCM urban single-lane saturation flow typically sits near `1,600-1,850 veh/hr/lane` depending on headway and acceleration defaults.

| Target arrival (veh/hr/lane) | Realized arrival (veh/hr/lane) | Degree of saturation (`v/c`) | `sim-core` control delay (mean +/- half-range, 3 seeds) | HCM finite-period delay (`d1 + d2`, `g_eff = 28 s`) | Difference |
| ---------------------------- | ------------------------------ | ---------------------------- | ------------------------------------------------------- | --------------------------------------------------- | ---------- |
| 300                          | 312                            | 0.48                         | 17.09 +/- 1.17 s                                        | 17.29 s (`14.70 + 2.59`)                            | -1.2%      |
| 450                          | 451                            | 0.70                         | 20.31 +/- 1.92 s                                        | 22.70 s (`16.54 + 6.16`)                            | -10.5%     |
| 600                          | 595                            | 0.93                         | 27.26 +/- 3.77 s                                        | 37.98 s (`19.02 + 18.96`)                           | -28.2%     |
| 700                          | 691                            | 1.08                         | 41.82 +/- 9.10 s                                        | 63.51 s (`20.00 + 43.51`)                           | -34.2%     |

All runs passed `checkInvariants()` with 0 overlaps, 0 red-light violations, and exact vehicle conservation.

## Documented limitations and differences vs HCM

1. **Completed-trip averaging & pre-spawn queue wait:** `sim-core`'s `avgTravelTimeSec` averages trips that complete within the 10-minute window and excludes any time an arrival waited in the test's boundary `pending` queue before fitting onto the 250 m approach. Under high saturation (`v/c >= 0.93`), vehicles still waiting in queue at `t = 600 s` are not folded into completed-trip delay, making reported delay lower than HCM's queue-inclusive `d2`.
2. **Strict zero-yellow-entry invariant:** `sim-core` forbids crossing `stopLineS` once yellow starts to preserve the hard zero-red-light-run invariant, slightly reducing effective green compared with models that allow yellow-phase clearance decisions.
3. **Conservative urban headway:** Our car profile (`T = 1.15 s`, `aMax = 2.0 m/s^2`) produces `1,560 veh/hr/lane`, slightly below typical 1,700-1,850 veh/hr/lane defaults used in faster highway/microsim benchmarks.

This is a single-junction analytical sanity check against queueing theory, not a live SUMO execution or calibration against real Naga City traffic counts.
