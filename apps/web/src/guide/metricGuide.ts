import type { SimMetrics } from "@naga/sim-core";

import { RULE_EFFECTS } from "@/guide/ruleEffects";

export type Level = "good" | "fair" | "poor";

export interface Reading {
  readonly level: Level;
  readonly word: string;
}

export type MetricId =
  | "avgSpeed"
  | "stopped"
  | "timeOnRoad"
  | "tripsFinished"
  | "waitingToEnter"
  | "towed"
  | "crossingWait"
  | "gaveUp";

export interface MetricGuide {
  readonly label: string;
  /** What the number is, in one or two sentences. */
  readonly what: string;
  /** Which way is better, and what to compare it with. */
  readonly read: string;
}

const { light, normal, heavy } = RULE_EFFECTS.levels;

/** Halfway points between the measured amounts of traffic. */
const SPEED_GOOD = (light.speedKph + normal.speedKph) / 2;
const SPEED_FAIR = (normal.speedKph + heavy.speedKph) / 2;
const STOPPED_GOOD = (light.stoppedPct + normal.stoppedPct) / 2;
const STOPPED_FAIR = (normal.stoppedPct + heavy.stoppedPct) / 2;

const LEVELS_NOTE = "In our morning runs of this map";

export const METRIC_GUIDE: Readonly<Record<MetricId, MetricGuide>> = {
  avgSpeed: {
    label: "Average speed",
    what: "How fast vehicles move right now, counting the ones that stand still.",
    read: `Higher is better. ${LEVELS_NOTE} it was ${light.speedKph} km/h with light traffic, ${normal.speedKph} with normal and ${heavy.speedKph} with heavy.`,
  },
  stopped: {
    label: "Stopped now",
    what: "Vehicles standing still at a light, in a queue or picking up passengers.",
    read: `Lower is better. Some stops are normal: ${light.stoppedPct}% stood still with light traffic, ${normal.stoppedPct}% with normal and ${heavy.stoppedPct}% with heavy.`,
  },
  timeOnRoad: {
    label: "Time on the road",
    what: "How long each vehicle has been driving so far, on average. It includes trips that are not finished yet.",
    read: "Lower is better. It grows while the clock runs, so only compare it at the same time on the clock.",
  },
  tripsFinished: {
    label: "Trips finished",
    what: "Vehicles that reached their destination since 00:00.",
    read: "Higher is better. It always grows, so compare it at the same time on the clock.",
  },
  waitingToEnter: {
    label: "Waiting to enter",
    what: "Vehicles that want to start a trip, but the street they start on is full.",
    read: "Near 0 is good. If it keeps growing, the roads cannot take this much traffic.",
  },
  towed: {
    label: "Towed after blocking 60 s",
    what: "Vehicles stuck inside a junction for a minute with no way out. The simulation removes them so the city does not lock up.",
    read: "0 is good. More means junctions are blocking each other.",
  },
  crossingWait: {
    label: "Average wait to cross",
    what: "How long people on foot stand at the curb before they can cross.",
    read: `Lower is better. It was about ${normal.crossWaitSec} s with normal traffic, because most people can cross at once.`,
  },
  gaveUp: {
    label: "Gave up waiting",
    what: "People who waited 6 minutes for a ride and walked instead.",
    read: "Lower is better. Compare it with Picked up.",
  },
};

export function readSpeed(kph: number): Reading {
  if (kph >= SPEED_GOOD) return { level: "good", word: "Flowing" };
  if (kph >= SPEED_FAIR) return { level: "fair", word: "Busy" };
  return { level: "poor", word: "Jammed" };
}

export function readStopped(stopped: number, active: number): Reading {
  const pct = (100 * stopped) / Math.max(1, active);
  if (pct <= STOPPED_GOOD) return { level: "good", word: "Few" };
  if (pct <= STOPPED_FAIR) return { level: "fair", word: "Normal" };
  return { level: "poor", word: "Many" };
}

/** The part of the metrics that a before and after comparison uses. */
export type ResultSample = Pick<
  SimMetrics,
  "simTimeSec" | "avgTimeOnRoadSec" | "totalArrived" | "avgSpeedMps" | "stoppedCount"
>;

export type Verdict = "too_early" | "better" | "worse" | "same";

export interface ResultReading {
  readonly verdict: Verdict;
  /** Change in time on the road, in percent. Negative is faster. */
  readonly changePct: number;
}

/** Before this, too few trips have finished to say anything. */
export const MIN_READING_SEC = 180;

export function readResult(after: ResultSample, before: ResultSample): ResultReading {
  const changePct =
    before.avgTimeOnRoadSec > 0 ? 100 * (after.avgTimeOnRoadSec / before.avgTimeOnRoadSec - 1) : 0;
  if (after.simTimeSec < MIN_READING_SEC) return { verdict: "too_early", changePct };
  if (Math.abs(changePct) <= RULE_EFFECTS.luckPct) return { verdict: "same", changePct };
  return { verdict: changePct < 0 ? "better" : "worse", changePct };
}

export function describeResult({ verdict, changePct }: ResultReading): string {
  const pct = Math.abs(changePct).toFixed(Math.abs(changePct) < 10 ? 1 : 0);
  switch (verdict) {
    case "too_early":
      return `Too early to tell. Let it run until 0${MIN_READING_SEC / 60}:00 at least.`;
    case "same":
      return "About the same. A difference this small can be luck.";
    case "better":
      return `Better: vehicles spend ${pct}% less time on the road.`;
    case "worse":
      return `Worse: vehicles spend ${pct}% more time on the road.`;
  }
}
