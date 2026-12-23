import type { DelayCause, ScenarioEdit } from "@naga/sim-core";

import data from "@/guide/suggestions.json";

/** Change in percent, compared with the same traffic left alone. Negative is less. */
export interface Change {
  readonly pct: number;
  readonly plusMinus: number;
}

export interface TestResult {
  readonly runs: number;
  /** Runs with less waiting near the junction. */
  readonly betterRuns: number;
  readonly area: Change;
  readonly city: Change;
  readonly peopleWait: Change;
}

/** A traffic spot and the best change the search found for it, see `sim-runner/src/suggest.ts`. */
export interface Suggestion {
  readonly nodeId: string;
  readonly name: string;
  readonly x: number;
  readonly y: number;
  /** Junctions that count as "near" when the waiting is measured. */
  readonly zoneNodeIds: readonly string[];
  /** Share of all waiting in the city that happens on the way to this junction. */
  readonly delaySharePct: number;
  readonly causesPct: Readonly<Record<DelayCause, number>>;
  /** Share of green time that nobody used while others waited. Null without a light. */
  readonly emptyGreenPct: number | null;
  readonly verdict: "helps" | "jam_moves" | "nothing_found";
  readonly edits: readonly ScenarioEdit[];
  readonly morning: TestResult;
  readonly evening: TestResult;
}

export const SUGGESTIONS = data as unknown as {
  readonly runs: number;
  readonly mixesTried: number;
  readonly testMinutes: number;
  readonly areas: readonly Suggestion[];
};

export type TourStep = "list" | "problem" | "try" | "run" | "result";

export interface Tour {
  readonly step: TourStep;
  readonly nodeId: string | null;
  /** Whose changes are being tested. */
  readonly by: "ai" | "you";
  /** Change in waiting near the junction, in percent, once tested. */
  readonly scores: { readonly ai?: number; readonly you?: number };
}

/** Simulated time a tour watches, on the same traffic for both. */
export const TOUR_RUN_SEC = 10 * 60;

export function tourArea(tour: Tour | null): Suggestion | undefined {
  return tour ? SUGGESTIONS.areas.find((a) => a.nodeId === tour.nodeId) : undefined;
}

const CAUSE_LABELS: Readonly<Record<DelayCause, string>> = {
  red_light: "Waiting at red",
  people: "Letting people cross",
  pickup: "Behind a pickup or drop-off",
  road_ahead_full: "The road ahead is full",
  giving_way: "Waiting for a gap",
  slow_moving: "Rolling slowly",
};

/** What holds vehicles up, biggest first. Causes under 3% are left out. */
export function mainCauses(area: Suggestion): { label: string; pct: number }[] {
  return (Object.keys(CAUSE_LABELS) as DelayCause[])
    .map((c) => ({ label: CAUSE_LABELS[c], pct: area.causesPct[c] }))
    .filter((c) => c.pct >= 3)
    .sort((a, b) => b.pct - a.pct);
}

/** Names the problem in one or two plain sentences, from what was measured. */
export function describeProblem(area: Suggestion): string {
  const { red_light, road_ahead_full, giving_way, people } = area.causesPct;
  if (area.emptyGreenPct !== null && area.emptyGreenPct >= 20) {
    return `Light timing: for ${area.emptyGreenPct}% of the green time nobody was coming, while others waited at red.`;
  }
  if (red_light >= 40) return "Light timing: most of the waiting is at red.";
  if (road_ahead_full >= 20) {
    return "Road layout: the road ahead fills up, so vehicles cannot leave even when it is their turn.";
  }
  if (people >= 20) return "Crossing place: vehicles keep stopping for people who cross here.";
  if (giving_way >= 35) return "No clear turn order: vehicles wait for a gap that rarely comes.";
  return "Several small causes add up, with no single one to blame.";
}

const signed = (pct: number) => `${Math.abs(pct).toFixed(1)}% ${pct < 0 ? "less" : "more"}`;

const clear = (c: Change) => Math.abs(c.pct) > c.plusMinus;

/** What the tests on new traffic showed, including when the answer is no. */
export function describeTest(area: Suggestion): string {
  const { morning, evening } = area;
  if (area.edits.length === 0) {
    return "The search found no change worth testing here.";
  }
  const near = clear(morning.area)
    ? `${signed(morning.area.pct)} waiting near this junction, in ${morning.area.pct < 0 ? morning.betterRuns : morning.runs - morning.betterRuns} of ${morning.runs} morning runs`
    : `no clear difference near this junction over ${morning.runs} morning runs`;
  const city = clear(morning.city)
    ? `Across the city, vehicles spent ${signed(morning.city.pct)} time on the road.`
    : "Across the city there was no clear difference.";
  const night = clear(evening.area)
    ? `In the evening rush it was ${signed(evening.area.pct)}.`
    : "In the evening rush there was no clear difference.";
  const people =
    clear(morning.peopleWait) && morning.peopleWait.pct > 0
      ? ` People on foot waited ${signed(morning.peopleWait.pct)} to cross.`
      : "";
  return `On new traffic: ${near}. ${city} ${night}${people}`;
}

export const VERDICT_LABELS: Readonly<Record<Suggestion["verdict"], string>> = {
  helps: "Fix found",
  jam_moves: "Fix only moves the jam",
  nothing_found: "No fix found",
};
