# ADR 0003: M7 pedestrians

Date: 2026-12-23
Status: Accepted (approved by project owner)

## Decisions

1. **People are part of the simulation, not decoration.** They run in the same 0.1 s step, with their own random stream, so a seed always gives the same people. Nobody may be touched by a vehicle; the automatic checks fail if anyone is.
2. **Crossings come from OSM first.** 89 crossings are mapped in the area; 66 match a place on a simulated road, and 65 crosswalks are painted from them. The arms of signal junctions with room get a crosswalk too, labelled estimated (70). Some junctions sit on blocks too short for one.
3. **Drivers do not always give way.** 60% stop for someone waiting at a painted crosswalk without a light. Everyone brakes for a person already on the road. People judge the gap before they step out; 30% also cross away from crosswalks. These shares are estimates, not counts.
4. **Rides are real stops.** Jeepneys, tricycles, e-trikes and cars pull over for someone waiting at the curb. After 6 minutes without a ride, a person walks instead.
5. **Default demand is lower: 60, 55, 60 and 25 trips per minute** (morning, midday, evening, late night; before 70, 60, 70, 25). With people on the streets, rush hour at 70 never settled in 30-minute runs.
6. **The curb follows the mapped street width.** Where OSM gives a width, `network.json` now holds `shoulderM`, so people stand on the drawn sidewalk.

## Retraining the traffic light policy

Pass mark, set before the final run and unchanged from ADR 0002: lower time in the network than the longest-queue rule, with a 95% interval that excludes zero, on seeds never used before (2001 to 2030, all four times of day, 30 simulated minutes). Candidates are chosen on seeds 301 to 306 first.

### Final test

Run once, on 120 runs per control. No overlap, red-light or pedestrian violations were found; the rules were checked once per simulated second, not on every tick.

| Control             | Time in network | Average trip | Arrived | Longest red with a queue (mean per run) |
| ------------------- | --------------- | ------------ | ------- | --------------------------------------- |
| Fixed               | 266.8 s         | 277.4 s      | 1231    | 71 s                                    |
| Longest queue       | 236.8 s         | 245.8 s      | 1266    | 59 s                                    |
| M5 policy           | 232.0 s         | 240.5 s      | 1272    | 117 s                                   |
| New policy (in use) | 231.0 s         | 240.6 s      | 1274    | 61 s                                    |

**Result: the new policy passes.** Against the longest-queue rule it saves 5.8 s ±1.9 in the network (2.4%) and was better in 102 of 120 runs. Against fixed timing it saves 36 s (13%) and was better in all 120. It is about as fast as the M5 policy, but its longest reds are about half as long.

What this does not show: that long training helps. The policy in use is the first validation checkpoint (iteration 1) of a 50-minute run that started from the longest-queue rule. Every later checkpoint validated worse and left some vehicles on red for longer. It is best described as the longest-queue rule, slightly tuned by training.

The run used `--out ../.cache/rl/run3 --minutes 50 --validate-every 20 --seed 3`.
