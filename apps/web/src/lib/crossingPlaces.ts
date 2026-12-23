import type { CrossingPlace } from "@naga/sim-core";

/** Places with room for a crosswalk on a road, on either side of a two-way street. */
export function crossingPlacesOn(
  edgeId: string,
  places: readonly CrossingPlace[],
): CrossingPlace[] {
  return places
    .filter((p) => p.edgeId === edgeId || p.reverseEdgeId === edgeId)
    .sort((a, b) => (a.edgeId === edgeId ? a.s - b.s : b.s - a.s));
}
