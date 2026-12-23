import data from "@/guide/ruleEffects.json";

/**
 * What each rule did in this simulator, measured by `packages/sim-runner/src/measureRules.ts`.
 * The app text quotes these numbers, so run that script again after changing the simulation.
 */
export interface RuleEffect {
  readonly runs: number;
  /** Change in time on the road, in percent. Negative is faster. */
  readonly timeOnRoadPct: number;
  readonly plusMinusPct: number;
  readonly betterRuns: number;
  readonly timeOnRoadSec: { readonly before: number; readonly after: number };
}

function level(name: keyof typeof data.levels) {
  const { byMinute, crossWaitSec } = data.levels[name];
  const last = byMinute[byMinute.length - 1];
  if (!last) throw new Error("ruleEffects.json has no levels");
  return {
    speedKph: Math.round(last.speedKph),
    stoppedPct: Math.round(last.stoppedPct),
    crossWaitSec: Math.round(crossWaitSec),
  };
}

export const RULE_EFFECTS = {
  minutes: data.minutes,
  city: data.city,
  close: data.close,
  green: data.green,
  off: data.off,
  smartLight: data.smartLight,
  newLight: data.newLight,
  addCrosswalk: data.addCrosswalk,
  removeCrosswalk: data.removeCrosswalk,
  levels: { light: level("light"), normal: level("normal"), heavy: level("heavy") },
  /**
   * How far a change too small to matter moves the result (95% of runs), in percent. It takes a
   * while to show, so the largest value measured in a run counts for the whole run.
   */
  luckPct: Math.max(...data.luck.map((l) => l.pct)),
} as const;
