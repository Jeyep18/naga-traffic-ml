/**
 * Small trained signal policy. It scores each phase from what the detectors see, and the signal
 * serves the phase with the highest score. Trained offline (`pipeline/src/naga_training`); the same
 * feature function feeds training and the browser, so both always see identical inputs.
 */

import trainedPolicy from "./signalPolicy.json" with { type: "json" };
import type { SignalObservation } from "./types";

export const SIGNAL_FEATURE_COUNT = 10;

/** One dense layer: `weights[out][in]`. */
export interface PolicyLayer {
  readonly weights: readonly (readonly number[])[];
  readonly bias: readonly number[];
}

/** Phase score = `linear(x) + layers(x)`, with ReLU between the layers. */
export interface SignalPolicy {
  readonly v: 1;
  readonly linear: readonly number[];
  readonly layers: readonly PolicyLayer[];
}

/** The policy shipped with the app. See docs/decisions/0002-m5-signal-control.md. */
export const TRAINED_SIGNAL_POLICY = trainedPolicy as SignalPolicy;

/** Features of each phase: its own detectors, the signal's timing, and its strongest rival. */
export function signalFeatures(obs: SignalObservation): number[][] {
  return obs.phases.map((phase, p) => {
    let rivalQueued = 0;
    let rivalDetected = 0;
    let rivalRedSec = 0;
    let rivalExit = 1;
    obs.phases.forEach((other, i) => {
      if (i === p) return;
      rivalQueued = Math.max(rivalQueued, other.queued);
      rivalDetected = Math.max(rivalDetected, other.detected);
      rivalRedSec = Math.max(rivalRedSec, other.redSec);
      rivalExit = Math.min(rivalExit, other.exitOccupancy);
    });
    return [
      phase.queued / 10,
      phase.detected / 10,
      Math.min(2, phase.redSec / 60),
      phase.exitOccupancy,
      p === obs.phaseIndex ? 1 : 0,
      obs.greenSec / 60,
      rivalQueued / 10,
      rivalDetected / 10,
      Math.min(2, rivalRedSec / 60),
      rivalExit,
    ];
  });
}

/** Score of one phase from its features. Exported to check it against the training code. */
export function scorePhase(policy: SignalPolicy, x: readonly number[]): number {
  let score = 0;
  for (let i = 0; i < x.length; i++) score += (policy.linear[i] ?? 0) * (x[i] ?? 0);
  let h = x;
  policy.layers.forEach((layer, k) => {
    const isLast = k === policy.layers.length - 1;
    h = layer.weights.map((row, o) => {
      let sum = layer.bias[o] ?? 0;
      for (let i = 0; i < row.length; i++) sum += (row[i] ?? 0) * (h[i] ?? 0);
      return isLast ? sum : Math.max(0, sum);
    });
  });
  return score + (h[0] ?? 0);
}

/** The phase the policy wants next. Keeps the current phase on a tie. */
export function policyPhase(policy: SignalPolicy, obs: SignalObservation): number {
  const scores = signalFeatures(obs).map((x) => scorePhase(policy, x));
  let best = obs.phaseIndex;
  for (let p = 0; p < scores.length; p++) {
    if ((scores[p] ?? 0) > (scores[best] ?? 0)) best = p;
  }
  return best;
}
