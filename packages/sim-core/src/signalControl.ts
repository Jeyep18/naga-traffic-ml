/** Signal control rules that decide every few seconds whether each junction keeps or changes phase. */

import type { SignalObservation } from "./types";

/** Adaptive signals decide every 5 s. */
export const SIGNAL_DECISION_TICKS = 50;

/** How far (m) before the stop line the simulated detectors see vehicles. */
export const SIGNAL_SENSOR_RANGE_M = 80;

/**
 * Benchmark rule: serve the phase with the longest queue, and keep the current phase on a tie.
 * The queue includes cars still rolling up to it, which gave shorter trips than stopped cars alone.
 * Every 30 s of red counts as one more vehicle, so a short queue is not left waiting for minutes.
 */
export function longestQueuePhase(obs: SignalObservation): number {
  const claim = (p: number): number => {
    const phase = obs.phases[p];
    return phase ? phase.detected + phase.redSec / 30 : 0;
  };
  let best = obs.phaseIndex;
  for (let p = 0; p < obs.phases.length; p++) {
    if (claim(p) > claim(best)) best = p;
  }
  return best;
}
