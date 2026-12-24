# ADR 0005: M9 AI suggestions and new street edits

Date: 2026-12-24
Status: Accepted (plan approved by project owner)

## Decisions

1. **The AI is a search in the simulator, not a chatbot.** `packages/sim-runner/src/suggest.ts` tries random mixes of changes at the 8 worst spots, learns by regression what each change does, tries the promising ones more often, compares the best mixes, and tests one winner per spot on traffic it has never seen.
2. **The pass mark was set before the first run.** Waiting within 250 m must drop with a 95% interval that excludes zero, and the city's time on the road must not clearly rise. If the city clearly loses, the app says the fix only moves the jam.
3. **New lights and crosswalks restart the day.** They move stop lines and turn paths, so `applyBuildEdits` makes a new network and both runs start again from 00:00. New lights follow the same rules as the map pipeline; a test reproduces all 47 existing plans.
4. **Crosswalks go only where people already cross.** This keeps everyone's walking routes the same with and without the change. The search never removes a crosswalk unless another is within 80 m.
5. **One light can be smart.** Between 28% and 59% of green time at the seven worst junctions with lights served nobody while others waited, and fixed times cannot fix that. `set_smart_light` lets a single light follow its longest queue. This was not in the original plan.
6. **Causes come from the front of each queue.** `getDelayCauses` gives everyone in a queue the reason of the vehicle at its front. It is a rule of thumb, not a proof.

## The first search was thrown away

It scored only the waiting near each junction and could switch lights off. Nearly every winner switched lights off, and 4 of 8 made the city clearly slower. Nobody crashes in this simulator, so dark junctions look better than they are.

The second search never switches a light off, and 1% of city time counts as much as 10% of waiting near a junction. The pass mark did not change. The winners were tested on new seeds, not the ones used to judge the first search.

## The search was done again after a fix

On 2026-12-24 a review found that passengers with no safe place to get off vanished instead of staying aboard. Fixing that changes the traffic slightly, so the whole search ran a third time with the same settings. Seven of the 8 spots are the same. Leon Sa Aureus Street and Magsaysay Avenue replaced Kayangga Street and Kayanga Road, and most fixes changed in detail. Magsaysay Avenue near Dayangdang Street went from "moves the jam" to "helps", but only just: its city result sits right at the limit.

The ranges also use the right factor for 8 and 16 runs now, which makes them a little wider.

## Results

678 runs in the third search, no safety violations found; the rules were checked every 5 simulated seconds, not on every tick. Tests: 16 morning runs and 8 evening runs of 20 minutes per spot, each compared with the same traffic left alone. Negative is better.

| Spot                                       | Near it, morning | Near it, evening | City, morning | Verdict       |
| ------------------------------------------ | ---------------- | ---------------- | ------------- | ------------- |
| Peñafrancia Avenue and Santonja Street     | -8.0% ±6.6       | -11.7% ±16.3     | -0.2% ±1.4    | Helps         |
| Elias Angeles Street and P. Burgos Street  | -26.5% ±6.4      | -31.8% ±11.8     | -1.3% ±1.0    | Helps         |
| Blumentritt Street and Panganiban Drive    | -54.9% ±3.9      | -54.9% ±8.2      | +1.3% ±1.1    | Moves the jam |
| Panganiban Drive and Ninoy and Cory Avenue | -52.8% ±4.0      | -57.8% ±5.4      | +4.2% ±1.3    | Moves the jam |
| Magsaysay Avenue near Dayangdang Street    | -43.1% ±10.3     | -47.1% ±7.5      | +1.2% ±1.2    | Helps         |
| Leon Sa Aureus Street and Magsaysay Avenue | -53.7% ±3.7      | -58.6% ±5.1      | +0.5% ±1.2    | Helps         |
| Mayon Avenue and Panganiban Drive          | -33.3% ±3.9      | -33.6% ±7.9      | +0.1% ±1.4    | Helps         |
| Isarog Street and Panganiban Drive         | -30.0% ±7.9      | -24.8% ±13.7     | +0.0% ±1.0    | Helps         |

"Helps" is about the area. Only Elias Angeles and P. Burgos also showed a clear gain for the whole city. Part of a local gain can be traffic that takes another street.

Single changes, 4 seeds at each of 8 places, time on the road across the city: smart light +1.4% ±1.6 and new crosswalk +1.4% ±1.6 (no clear difference), new light +2.7% ±1.3, crosswalk removed +1.5% ±1.2.

## Safety bugs found on the way

The searches ran far more unusual streets than any test before and hit two old bugs, one event each. Both are fixed and replayed in `buildEdits.test.ts`.

- A bus rerouted by closures made a U-turn and its end swung into someone on the sidewalk. Vehicles now check people within 6 m, not 2 m.
- An e-trike edging past an obstacle rolled 2.6 cm over the stop line.

Runs checked before and after the fixes were identical, so the M8 measurements still held at the time. The one affected run in the second search was redone, and the results did not change.

## Run the search again

Needed after any change to the simulation. It takes about 40 minutes with 6 threads.

```sh
pnpm --filter @naga/sim-runner build
node packages/sim-runner/dist/suggest.mjs data/naga-centro-magsaysay/network.json apps/web/src/guide/suggestions.json .cache/suggest/runs.jsonl 6
```

Delete `.cache/suggest/runs.jsonl` first if the simulation changed. For the rule notes, see ADR 0004.
