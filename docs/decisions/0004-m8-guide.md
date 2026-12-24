# ADR 0004: M8 explanations and tutorial

Date: 2026-12-23
Status: Accepted (plan approved by project owner)

## Decisions

1. **Every claim about a rule is measured here.** `packages/sim-runner/src/measureRules.ts` compares each rule with the same traffic left unchanged and writes `apps/web/src/guide/ruleEffects.json`. The app text quotes that file, so the words cannot drift from the numbers. If a rule shows no clear effect, the app says so.
2. **Results are judged by time on the road, not average trip.** Average trip counts finished trips only, so a jam that lets only short trips finish can look like an improvement. `avgTimeOnRoadSec` counts every vehicle that entered.
3. **Before and after are read at the same tick.** They could be up to 2.5 s apart before, which made numbers that grow over time look slightly worse after every change.
4. **Small differences get no color.** One second of green at the quietest light moved a 20-minute result by up to 1.7% in 95% of 20 runs, by chance alone. Anything within that is called "about the same". Early in a run chance has had less time to show, so the same limit is used throughout.
5. **Good and bad are relative to this simulator.** Speed and stopped vehicles are rated against light, normal and heavy traffic on this map, not against real Naga.
6. **"Close road" is now "Close this side" on two-way streets.** It always closed one direction only. Making a street one-way is the same change on the other side.

## What each rule did

20 simulated minutes per run. City rules: 6 seeds at each of the 4 times of day. Local changes: 4 seeds at each of the 8 busiest roads or lights in the morning rush. No overlap, red-light or pedestrian violations were found; the rules were checked every 5 simulated seconds, not on every tick.

| Change                        | Before | After | Time on the road | Better in |
| ----------------------------- | ------ | ----- | ---------------- | --------- |
| Longest queue                 | 243 s  | 221 s | -9.2% ±0.8       | 24 of 24  |
| AI                            | 243 s  | 219 s | -10.1% ±1.1      | 24 of 24  |
| Marked stops only             | 243 s  | 242 s | -0.4% ±1.1       | 17 of 24  |
| No parked cars                | 243 s  | 244 s | +0.4% ±0.7       | 11 of 24  |
| Close one side of a busy road | 247 s  | 255 s | +3.3% ±1.3       | 4 of 32   |
| Up to 15 s more green         | 247 s  | 249 s | +0.9% ±0.6       | 9 of 32   |
| One busy light switched off   | 247 s  | 246 s | -0.5% ±0.5       | 24 of 32  |

Marked stops cost riders something too: 61 people were picked up per run instead of 71. Clearing parked cars had no clear effect, which may say more about how parking is modelled than about Naga.

| Traffic (minutes 10 to 20) | Average speed | Standing still |
| -------------------------- | ------------- | -------------- |
| Light                      | 21.5 km/h     | 17.6%          |
| Normal                     | 18.7 km/h     | 23.5%          |
| Heavy                      | 11.9 km/h     | 44.1%          |

## Tutorial

It always uses the same traffic (the default seed, 7:30 AM, 60 trips per minute) for 8 simulated minutes. Closing 280 m of Magsaysay Avenue gave +3.8% time on the road and 21 fewer finished trips. The longest-queue rule gave -5.2%.

The road was chosen because its effect is easy to see in that traffic, so it is a lesson and not typical evidence. On three other seeds the same closure gave +2.4%, -0.1% and +2.4%.

## Run the measurement again

Needed after any change to the simulation. It takes about 45 minutes with 12 threads.

```sh
pnpm --filter @naga/sim-runner build
node packages/sim-runner/dist/measureRules.mjs data/naga-centro-magsaysay/network.json apps/web/src/guide/ruleEffects.json .cache/rules/detail.json 12
```

Finished runs are kept in `.cache/rules/detail.runs.jsonl`. Delete that file first if the simulation changed.
