/**
 * The road the tutorial asks people to close: the 280 m of Magsaysay Avenue towards the center.
 * Of 25 busy roads tried, closing it had one of the clearest effects on the tutorial's traffic. With
 * other traffic the effect is often smaller, see docs/decisions/0004-m8-guide.md.
 */
export const TUTORIAL_PLACE: {
  readonly edgeId: string;
  readonly road: string;
  readonly pointXY: [number, number];
} = {
  edgeId: "e1354",
  road: "Magsaysay Avenue",
  pointXY: [865.9, 972.1],
};
