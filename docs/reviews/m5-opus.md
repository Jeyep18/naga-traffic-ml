# M5 Diff Review and Browser QA (Claude Opus 5.6)

Branch: `milestone/m5-rl-signals`, compared with `master`. This is a self-review by the same agent that wrote the code, not an independent review.

## Verdict: No blocking findings

## What I verified

| Check                                                                                                | Result                                                                                          |
| ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Forbidden math and DOM use in the new `sim-core` code                                                | None (lint rule and search)                                                                     |
| AI control chosen as a sandbox edit gives the same results as the runner path used in the final test | Same metrics after 3,000 ticks (unit test)                                                      |
| Undo of the control edit at tick 0                                                                   | Restores the exact state hash (unit test)                                                       |
| AI at 100 trips/min in the evening, with 3 roads closed and 3 signals off after 2.5 minutes          | 0 violations in 15 simulated minutes; 893 arrived, 3 cut short by closures, 0 towed (one seed)  |
| Browser, 1280x860: control picker, Heavy, 8x, Replay, Before vs After, Redo, Ctrl+Z                  | Works, no console errors                                                                        |
| Browser: selected signal under AI                                                                    | Green-time buttons are off with a reason for 2 phases, and still work for a signal with 1 phase |
| Browser, 360x740, dark theme                                                                         | No clipped buttons and no sideways scroll                                                       |

## Limits

- Not tested on a physical phone.
- The policy was trained and tested on the unedited map only. With closed roads or changed signals it stays safe, but its benefit there has not been measured.
- "Avg trip time" on the Before vs After card covers finished trips only, so it can look worse or better than the whole picture, most of all in the first minutes.
- A followed vehicle that is towed shows "ended its trip", the same text as an arrival.
- Stop lines are not painted on the map. Vehicles now wait up to 12 m before the junction where turning buses and jeepneys need the space.
