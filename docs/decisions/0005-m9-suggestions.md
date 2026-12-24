# ADR 0005: M9 AI suggestions and new street edits

Date: 2026-12-24
Status: Accepted (plan approved by project owner)

## Decisions

1. **The AI is a search in the simulator, not a chatbot.** `packages/sim-runner/src/suggest.ts` tries random mixes of changes at the 8 worst spots, learns by regression what each change does, tries the promising ones more often, compares the best mixes, and tests one winner per spot on traffic it has never seen.
2. **The pass mark was set before the first run.** Waiting within 250 m must drop with a 95% interval that excludes zero, and the city's time on the road must not clearly rise. If the city clearly loses, the app says the fix only moves the jam.
3. **New lights and crosswalks restart the day.** They move stop lines and turn paths, so `applyBuildEdits` makes a new network and both runs start again from 00:00. New lights follow the same rules as the map pipeline; a test reproduces all 47 existing plans.
4. **Crosswalks go only where people already cross.** This keeps everyone's walking routes the same with and without the change. The search never removes a crosswalk unless another is within 80 m.
5. **One light can be smart.** Between 21% and 42% of green time at the seven worst junctions with lights served nobody while others waited, and fixed times cannot fix that. `set_smart_light` lets a single light follow its longest queue. This was not in the original plan.
6. **Causes come from the front of each queue.** `getDelayCauses` gives everyone in a queue the reason of the vehicle at its front. It is a rule of thumb, not a proof.

## The first search was thrown away

It scored only the waiting near each junction and could switch lights off. Nearly every winner switched lights off, and 4 of 8 made the city clearly slower. Nobody crashes in this simulator, so dark junctions look better than they are.

The second search never switches a light off, and 1% of city time counts as much as 10% of waiting near a junction. The pass mark did not change. The winners were tested on new seeds, not the ones used to judge the first search.

## Results

678 runs in the second search, no safety violations found; the rules were checked every 5 simulated seconds, not on every tick. Tests: 16 morning runs and 8 evening runs of 20 minutes per spot, each compared with the same traffic left alone. Negative is better.

| Spot                                       | Near it, morning | Near it, evening | City, morning | Verdict       |
| ------------------------------------------ | ---------------- | ---------------- | ------------- | ------------- |
| Peñafrancia Avenue and Santonja Street     | -13.5% ±6.8      | -1.2% ±15.1      | -0.6% ±1.1    | Helps         |
| Elias Angeles Street and P. Burgos Street  | -21.0% ±6.9      | -45.6% ±8.3      | -1.0% ±0.8    | Helps         |
| Blumentritt Street and Panganiban Drive    | -52.7% ±3.3      | -54.9% ±3.4      | +4.0% ±1.1    | Moves the jam |
| Panganiban Drive and Ninoy and Cory Avenue | -56.3% ±3.1      | -60.4% ±4.2      | +2.5% ±1.0    | Moves the jam |
| Magsaysay Avenue near Dayangdang Street    | -37.9% ±6.7      | -46.0% ±9.1      | +1.3% ±1.1    | Moves the jam |
| Mayon Avenue and Panganiban Drive          | -27.8% ±3.5      | -24.2% ±8.1      | -0.3% ±0.8    | Helps         |
| Isarog Street and Panganiban Drive         | -48.5% ±5.1      | -51.0% ±5.4      | +0.1% ±0.7    | Helps         |
| Kayangga Street and Kayanga Road           | -20.1% ±8.5      | -19.3% ±5.3      | +0.8% ±2.0    | Helps         |

"Helps" is about the area. Only P. Burgos also showed a clear gain for the whole city. Part of a local gain can be traffic that takes another street.

Single changes, 4 seeds at each of 8 places, time on the road across the city: smart light +0.2% ±0.8 (no clear difference), new light +2.2% ±0.9, new crosswalk +0.4% ±0.3, crosswalk removed +0.8% ±0.5.

## Safety bugs found on the way

The searches ran far more unusual streets than any test before and hit two old bugs, one event each. Both are fixed and replayed in `buildEdits.test.ts`.

- A bus rerouted by closures made a U-turn and its end swung into someone on the sidewalk. Vehicles now check people within 6 m, not 2 m.
- An e-trike edging past an obstacle rolled 2.6 cm over the stop line.

Runs checked before and after the fixes were identical, so the M8 measurements still hold. The one affected run in the second search was redone, and the results did not change.

## Run the search again

Needed after any change to the simulation. It takes about 40 minutes with 6 threads.

```sh
pnpm --filter @naga/sim-runner build
node packages/sim-runner/dist/suggest.mjs data/naga-centro-magsaysay/network.json apps/web/src/guide/suggestions.json .cache/suggest/runs.jsonl 6
```

Delete `.cache/suggest/runs.jsonl` first if the simulation changed. For the rule notes, see ADR 0004.
