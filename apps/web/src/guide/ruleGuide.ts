import { RULE_EFFECTS, type RuleEffect } from "@/guide/ruleEffects";

export interface RuleGuide {
  /** What the rule does, always shown. */
  readonly what: string;
  readonly helps: string;
  readonly costs: string;
  /** What happened in this simulator. */
  readonly tested: string;
}

const CITY = "all four times of day";

/** Says plainly when a rule did not clearly help. */
export function describeEffect(e: RuleEffect, where: string): string {
  const { before, after } = e.timeOnRoadSec;
  const times = `${Math.round(before)} s to ${Math.round(after)} s`;
  const pct = `${Math.abs(e.timeOnRoadPct).toFixed(1)}%`;
  const runs = `${e.runs} runs of ${RULE_EFFECTS.minutes} minutes, ${where}`;
  if (Math.abs(e.timeOnRoadPct) <= e.plusMinusPct) {
    return `No clear difference in time on the road (${times}) over ${runs}.`;
  }
  const better = e.timeOnRoadPct < 0;
  const count = better ? e.betterRuns : e.runs - e.betterRuns;
  return `Time on the road went ${better ? "down" : "up"} ${pct}, from ${times}. It was ${better ? "better" : "worse"} in ${count} of ${runs}.`;
}

const { city, close, green, off, smartLight, newLight, addCrosswalk, removeCrosswalk } =
  RULE_EFFECTS;

function longestRed({ longestRedSec: { before, after } }: typeof city.ai): string {
  return `The longest red with someone waiting went from ${Math.round(before)} s to ${Math.round(after)} s.`;
}

export const SIGNAL_CONTROL_GUIDE: Readonly<Record<"fixed" | "longest_queue" | "ai", RuleGuide>> = {
  fixed: {
    what: "Each light runs its set green times, however many vehicles are waiting.",
    helps: "Easy to predict, and you can tune each light yourself by clicking it.",
    costs: "A light can stay green for an empty street while the other side waits.",
    tested: "This is the starting point that the other two are compared with.",
  },
  longest_queue: {
    what: "Every 5 seconds, each light picks the side with the most vehicles close to it. Time spent on red counts too.",
    helps: "Green time goes where the queue is, so fewer vehicles wait at an empty junction.",
    costs:
      "Real streets would need sensors at every light, and nobody can predict when the next green comes.",
    tested: `${describeEffect(city.longest_queue, CITY)} ${longestRed(city.longest_queue)}`,
  },
  ai: {
    what: "A small AI trained in this simulator picks the next green every 5 seconds.",
    helps: "It weighs the queue, the time spent on red and whether the road ahead has room.",
    costs:
      "It learned from this simulator, not from real Naga traffic. It is close to Longest queue, only slightly tuned.",
    tested: `${describeEffect(city.ai, CITY)} ${longestRed(city.ai)}`,
  },
};

export const JEEPNEY_GUIDE: Readonly<Record<"anywhere" | "marked_stops_only", RuleGuide>> = {
  anywhere: {
    what: "Jeepneys and tricycles pull over wherever someone waits along the street.",
    helps: "Short walk for passengers.",
    costs: "A stopped jeepney blocks its lane, and everyone behind it waits.",
    tested: "This is the starting point that marked stops are compared with.",
  },
  marked_stops_only: {
    what: "Passengers walk to a marked stop, and jeepneys and tricycles pick them up there.",
    helps: "Fewer surprise stops in the middle of a block.",
    costs: "Passengers walk further, and stops bunch up at the same places.",
    tested: `${describeEffect(city.marked_stops_only, CITY)} Fewer people got a ride: ${Math.round(city.marked_stops_only.pickedUp.after)} per run instead of ${Math.round(city.marked_stops_only.pickedUp.before)}.`,
  },
};

export const PARKING_GUIDE: RuleGuide = {
  what: "Cars parked at the curb take road space. Switch off to clear them all.",
  helps: "Without them, vehicles have the full width of the street and need not squeeze past.",
  costs: "Drivers and shops lose the parking spaces. Where those cars would go is not simulated.",
  tested: `With no parked cars: ${describeEffect(city.no_curb_parking, CITY)}`,
};

const ROADS = "at the busiest two-way roads in the morning rush";
const WALKS = "on the busiest roads in the morning rush";
const LIGHTS = "at the busiest lights in the morning rush";

export const CLOSE_ROAD_GUIDE: RuleGuide = {
  what: "Nobody can drive into this side of the road. On a two-way street the other side stays open.",
  helps: "It can calm a street, or remove a turn that holds everyone up.",
  costs: "Its traffic moves to nearby streets, which can jam instead.",
  tested: describeEffect(close, ROADS),
};

export const ONE_WAY_GUIDE: RuleGuide = {
  what: "Closes the opposite side, so vehicles only drive the way of the side you selected.",
  helps: "Fewer vehicles cross paths at the next junction.",
  costs: "Some trips need a detour around the block.",
  tested: `Closing one side is the same change. ${describeEffect(close, ROADS)}`,
};

export const GREEN_TIME_GUIDE: RuleGuide = {
  what: "How long each direction keeps green before the light changes.",
  helps: "A longer green empties a long queue.",
  costs: "Every extra second of green is a second of red for the other side.",
  tested: `Up to 15 seconds more for the first direction: ${describeEffect(green, LIGHTS)}`,
};

export const SMART_LIGHT_GUIDE: RuleGuide = {
  what: "Every 5 seconds, this one light picks the side with the most vehicles close to it.",
  helps: "It stops giving green to an empty street while others wait.",
  costs: "It needs sensors at this junction, and nobody can predict when the next green comes.",
  tested: `Across the city: ${describeEffect(smartLight, LIGHTS)} AI suggestions shows what it did near each junction.`,
};

export const NEW_LIGHT_GUIDE: RuleGuide = {
  what: "Directions take turns on green, with crosswalks at the corners.",
  helps: "A side street that never finds a gap gets its turn, and people cross safely.",
  costs: "Everyone now stops at red, even when nobody comes the other way.",
  tested: describeEffect(newLight, "at the busiest junctions without a light in the morning rush"),
};

export const CROSSWALK_GUIDE: RuleGuide = {
  what: "Drivers stop for people on a crosswalk. Without one, people wait for a gap to cross.",
  helps: "People cross sooner and in one place.",
  costs: "Vehicles stop more often, and a crosswalk close to a junction can back traffic into it.",
  tested: `A new one: ${describeEffect(addCrosswalk, WALKS)} Taking one away: ${describeEffect(removeCrosswalk, WALKS)}`,
};

export const SIGNAL_OFF_GUIDE: RuleGuide = {
  what: "The light goes dark and drivers give way to each other.",
  helps: "On a quiet corner nobody waits at red for an empty street.",
  costs:
    "At a busy corner a steady stream can keep the side street waiting. Nobody crashes in this simulation, so it cannot show that danger.",
  tested: describeEffect(off, LIGHTS),
};
