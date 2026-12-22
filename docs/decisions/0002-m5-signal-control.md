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

## Development measurements

Means over all four times of day, seeds 205 to 210 (24 runs of 30 simulated minutes per control), with towing. No overlap or red-light violations were found. These seeds helped choose the policy, so they are not the final test.

| Control                               | Time in network | Average trip | Arrived |
| ------------------------------------- | --------------- | ------------ | ------- |
| Fixed                                 | 274.5 s         | 285.6 s      | 1358    |
| Longest queue, no waiting bonus       | 254.5 s         | 245.5 s      | 1379    |
| Longest queue, with bonus (in use)    | 240.6 s         | 251.0 s      | 1417    |
| Trained policy (`signal-policy.json`) | 237.6 s         | 245.1 s      | 1416    |

Against the rule in use, the trained policy's difference is -3.0 s ±3.1 in the network and -5.9 s ±3.1 per trip (95% intervals on paired seeds). The final test must use seeds from 1001 up.

## Training

PPO with one policy shared by all 39 signals (`pipeline/src/naga_training`), started from the longest-queue rule with bonus. The saved policy comes from a 50-minute run with 12 parallel simulators:

```
pnpm --filter @naga/sim-runner build
cd pipeline
uv run --group train python -m naga_training.train --out ../.cache/rl/run2 --minutes 50 --validate-every 20 --seed 2
```

Training stops on wall-clock time, so a rerun gives a similar policy, not an identical one.
