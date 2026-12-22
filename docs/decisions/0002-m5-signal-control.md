# ADR 0002: M5 signal control, demand, and towing

Date: 2026-12-22
Status: Accepted (approved by project owner)

## Decisions

1. **The trained policy runs as plain TypeScript, not ONNX.** This replaces the browser inference part of ADR 0001 decision 9. The policy is a few small layers, so a 14 MiB WebAssembly runtime is not worth the download. It must follow the `sim-core` math rules (basic arithmetic and `Math.sqrt` only).

2. **Adaptive signals decide every 5 s.** Each signal with at least two phases (39 of them) keeps its phase or asks for another one. Minimum green, yellow, and all-red always run. A green ends by itself at its maximum (60 s). Signals with one phase, and signals switched off by the user, are not controlled.

3. **Controllers see only what roadside detectors could.** For each phase: vehicles within 80 m of the stop line in the lanes it serves (all, and slow or stopped), time since its last green, and how full its exit roads are. Planned turns and destinations are not visible.

4. **A longest-queue rule is the benchmark the trained policy must beat.** It counts every vehicle within 80 m, plus one more for every 30 s of red. Without the waiting bonus, small queues were sometimes left on red for minutes, and the first trained policy looked better than it was.

5. **Wedged vehicles are towed after 60 s.** Vehicles cannot reverse, so a few can block each other in a junction for good. A vehicle stuck in a junction, or with its tail still in one, for 60 s is removed and counted as `totalTowed`, apart from arrivals and from trips cut short by closures.

6. **Default demand is what the network can sustain.** Trips per minute: morning 70, midday 60, evening 70, late night 25 (previously 260, 190, 280, 80). These are simulation settings, not measurements of real Naga traffic.

7. **Controls are compared on time in the network per vehicle, with average trip time next to it.** Average trip time covers finished trips only, so it hides vehicles left waiting.

## Final test

Run once, on seeds never used for training or choices, with the pass mark set beforehand: the policy wins only if its time in the network is lower than the longest-queue rule's and the 95% interval excludes zero. Each run is 30 simulated minutes. No overlap or red-light violations were found.

Default demand, seeds 1001 to 1030, all four times of day (120 runs per control):

| Control        | Time in network | Average trip | Arrived | Longest red with a queue (mean per run) |
| -------------- | --------------- | ------------ | ------- | --------------------------------------- |
| Fixed          | 272.8 s         | 283.5 s      | 1357    | 71 s                                    |
| Longest queue  | 240.7 s         | 250.0 s      | 1410    | 58 s                                    |
| Trained policy | 238.4 s         | 244.4 s      | 1412    | 119 s                                   |

**Result: the policy passes, by a small margin.** Against the longest-queue rule it saves 2.4 s ±1.5 in the network (1.0%; ±1.8 when the four runs of a seed are grouped) and 5.6 s ±1.4 per trip. It was better in 70 of 120 runs. Against fixed timing it saves 34 s (13%) and was better in all 120 runs.

- By time of day, the gain in network time is clear in the evening (-6.6 s ±3.1) and late at night (-1.7 s ±1.1), but not in the morning (-0.9 s ±3.9) or at midday (-0.2 s ±2.9).
- At 30% more traffic (seeds 1031 to 1040, 40 runs per control) there is no clear gain over the rule: -1.6 s ±4.5. Against fixed timing it still saves 39 s (12%).
- The cost: someone waits longer. The longest red with a queue is about twice the rule's.

The app must not claim more than this: much better than fixed timing, and about level with a good simple rule.

## Development measurements

Means over all four times of day, seeds 205 to 210 (24 runs of 30 simulated minutes per control), with towing. No overlap or red-light violations were found. These seeds helped choose the policy, so they are not the final test.

| Control                              | Time in network | Average trip | Arrived |
| ------------------------------------ | --------------- | ------------ | ------- |
| Fixed                                | 274.5 s         | 285.6 s      | 1358    |
| Longest queue, no waiting bonus      | 254.5 s         | 245.5 s      | 1379    |
| Longest queue, with bonus (in use)   | 240.6 s         | 251.0 s      | 1417    |
| Trained policy (`signalPolicy.json`) | 237.6 s         | 245.1 s      | 1416    |

Against the rule in use, the trained policy's difference is -3.0 s ±3.1 in the network and -5.9 s ±3.1 per trip (95% intervals on paired seeds).

## Training

PPO with one policy shared by all 39 signals (`pipeline/src/naga_training`), started from the longest-queue rule with bonus. The saved policy comes from a 50-minute run with 12 parallel simulators:

```
pnpm --filter @naga/sim-runner build
cd pipeline
uv run --group train python -m naga_training.train --out ../.cache/rl/run2 --minutes 50 --validate-every 20 --seed 2
```

Training stops on wall-clock time, so a rerun gives a similar policy, not an identical one.
