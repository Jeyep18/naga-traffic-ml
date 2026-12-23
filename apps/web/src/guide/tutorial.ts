import type { ScenarioEdit } from "@naga/sim-core";

/**
 * The newcomer tutorial. People do each step themselves with the real controls; a step that asks
 * for something moves on once it has happened.
 */
export const TUTORIAL_STEPS = [
  "welcome",
  "colors",
  "traffic_menu",
  "close_road",
  "replay_road",
  "read_road",
  "lights",
  "replay_lights",
  "read_lights",
  "done",
] as const;

export type TutorialStep = (typeof TUTORIAL_STEPS)[number];

/** Simulated minutes to watch before reading a result. */
export const TUTORIAL_RUN_SEC = 8 * 60;

export interface TutorialView {
  readonly edits: readonly ScenarioEdit[];
  readonly trafficMenuOpened: boolean;
  /** True when both runs started at 00:00 with the change in place and can be compared. */
  readonly fairComparison: boolean;
  readonly simTimeSec: number;
}

const closesRoad = (edits: readonly ScenarioEdit[]) =>
  edits.some((e) => e.type === "close_edge" || (e.type === "set_oneway" && e.oneway));

const changesLights = (edits: readonly ScenarioEdit[]) =>
  edits.some((e) => e.type === "set_signal_control" && e.control === "longest_queue");

/**
 * The step that fits what has been done so far. Doing a step's task moves on to the next one, and
 * undoing the change goes back to where it is made. Steps that only need reading stay put.
 */
export function followTutorial(step: TutorialStep, view: TutorialView): TutorialStep {
  const ranLongEnough = view.fairComparison && view.simTimeSec >= TUTORIAL_RUN_SEC;
  switch (step) {
    case "traffic_menu":
      return view.trafficMenuOpened ? "close_road" : step;
    case "close_road":
      return closesRoad(view.edits) ? "replay_road" : step;
    case "replay_road":
      if (!closesRoad(view.edits)) return "close_road";
      return ranLongEnough ? "read_road" : step;
    case "read_road":
      return closesRoad(view.edits) ? step : "close_road";
    case "lights":
      return changesLights(view.edits) ? "replay_lights" : step;
    case "replay_lights":
      if (!changesLights(view.edits)) return "lights";
      return ranLongEnough ? "read_lights" : step;
    case "read_lights":
      return changesLights(view.edits) ? step : "lights";
    default:
      return step;
  }
}
