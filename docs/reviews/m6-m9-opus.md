# M6 to M9 Review (Claude Opus 5.6)

Date: 2026-12-24. Range: `9b63bb3..3294957`, with the focus on the M7 and M9 simulation changes. Earlier milestones were also built with Claude, so this is not an independent review. The review itself changed no code; all six findings were fixed afterwards.

## Verdict: no safety bug found, one bug to fix before release (now fixed)

## Findings

### 1. Medium: a tour can score your changes as the AI's (confirmed)

- **Where:** `watchAiFix` and `syncTour` in `apps/web/src/store/useAppStore.ts`.
- **What happens:** while "Watch the AI's fix" runs, adding a crosswalk or light restarts the day with the AI's changes plus yours. The tour stays marked as the AI's, so the score is saved under "The AI's changes". The same can follow any other edit after pressing "Replay from 00:00".
- **Reproduced:** in the store, by painting one crosswalk during the AI run with made-up comparison numbers. Not clicked through in a browser.
- **Fixed:** a run counts as the AI's only while its changes are exactly the AI's. Covered by a test in `suggestionsFlow.test.tsx`.

### 2. Low: a replay with other traffic is still scored in the tour (confirmed)

Changing the demand during a tour run and pressing "Replay from 00:00" keeps the new demand (60 to 100 trips per minute in the check). Each score still compares equal traffic before and after, but "Your changes" and "The AI's changes" can then come from different traffic. **Fixed:** a tour test always starts again with the tour's own traffic. Covered by a test.

### 3. Low: "no violations" was checked on a sample of ticks

`suggest.ts` and `measureRules.ts` check the safety rules on 1 tick in 50, and `runner.ts` on 1 in 10. ADR 0003, 0004 and 0005 do not say so. A brief contact between checks would be missed. The run below checked every tick and found none. **Fixed:** the ADRs now state the sampling.

### 4. Low: curb width has no source label

`shoulderM` has no `Source` field, unlike lanes, lane width and speed. 745 of 1,486 edges have 0, either because OSM gives no width or because its width fits inside the lanes, and the file does not say which. `AGENTS.md` asks for an `"estimated"` label on every inferred default. **Fixed:** `shoulderSource` is `osm` on 1,342 edges and `estimated` on 144.

### 5. Low: intervals from few runs are slightly too narrow

`interval` in `pool.ts` uses 1.96 for every sample size. The right factor is about 9% larger for 16 runs and 21% larger for 8. No area result changes. The Magsaysay city result (+1.3% ±1.1) becomes about ±1.2, so its "moves the jam" verdict is close to the limit. **Fixed:** `interval` now uses Student's t.

### 6. Medium: two weak spots in boarding (rated Low at first)

- Boarding takes 3 s plus 1.2 s per rider, but a rider gives up after 20 s. With 15 or more riders at one stop, passengers could be counted who never got on. The most seen was 5.
- `beginCurbStop` takes a passenger off the count even when `alight` finds no safe place for them to step out.

**Correction and fix:** this review first said neither was seen in practice. That was wrong for the second one, which had not been counted. In 24 runs of 10 minutes, 641 of 3,875 passengers who got off (17%) vanished this way. They now stay aboard until a later stop, and riders keep boarding for as long as the vehicle is loading. This changes the simulation, so the M8 and M9 measurements were done again.

## What was verified

| Check                                                                                                                                    | Result                                                 |
| ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| 140 runs on fresh seeds, 780,000 ticks (21.7 simulated hours), rules checked on every tick                                               | 0 overlaps, red-light runs, walkers touched or lost    |
| Edits in those runs: up to 8 new lights, 25 changed crosswalks, 6 smart lights, 4 closures, 1 light off, all controls, marked stops only | Changed 3 times during each run                        |
| Boardings in those runs                                                                                                                  | 2,476, every counted rider was really there            |
| Stop rule switched while people were boarding, 37 times                                                                                  | No one counted wrongly or picked up from afar          |
| Forbidden math, randomness, clock or page access in `sim-core`                                                                           | None found by search; lint passes                      |
| OpenStreetMap and Google Open Buildings credits                                                                                          | Present in the app code                                |
| Tests, types, lint, formatting and build                                                                                                 | All pass (59 simulation, 59 web and 10 pipeline tests) |

## Not covered

- The M6 drawing code, scenery pipeline and interface looks were not reviewed line by line.
- The suggestion search and rule measurements were read, not run again.
- Frame rate, load time, accessibility and different browsers were not tested.
