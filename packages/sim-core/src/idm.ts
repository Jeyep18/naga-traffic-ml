/**
 * Pure IEEE-754 IDM (Intelligent Driver Model) car-following and MOBIL lane-changing.
 * Uses only +, -, *, / and Math.sqrt (no Math.pow or transcendental calls).
 */

export interface IdmParams {
  readonly v0: number;
  readonly aMax: number;
  readonly bComf: number;
  readonly s0: number;
  readonly T: number;
  readonly bEmergency: number;
}

/**
 * Computes longitudinal IDM acceleration (m/s^2) using standard exponent delta = 4
 * evaluated strictly by multiplication (`r2 = r * r; r4 = r2 * r2`).
 *
 * Pass `gap = null` when the lane ahead is clear (free-flow).
 */
export function computeIdmAcceleration(
  v: number,
  params: IdmParams,
  gap: number | null,
  leaderSpeed: number,
): number {
  const safeV = v > 0 ? v : 0;
  const safeV0 = params.v0 > 0.1 ? params.v0 : 0.1;
  const r = safeV / safeV0;
  const r2 = r * r;
  const freeTerm = 1 - r2 * r2;

  if (gap === null) {
    const acc = params.aMax * freeTerm;
    return acc < -params.bEmergency ? -params.bEmergency : acc;
  }

  const deltaV = safeV - leaderSpeed;
  const dynamicTerm =
    safeV * params.T + (safeV * deltaV) / (2 * Math.sqrt(params.aMax * params.bComf));
  const sStar = params.s0 + (dynamicTerm > 0 ? dynamicTerm : 0);
  const safeGap = gap > 0.05 ? gap : 0.05;
  const intRatio = sStar / safeGap;
  const acc = params.aMax * (freeTerm - intRatio * intRatio);

  if (acc < -params.bEmergency) return -params.bEmergency;
  if (acc > params.aMax) return params.aMax;
  return acc;
}

export interface MobilInput {
  readonly aMeBefore: number;
  readonly aMeAfter: number;
  readonly aOldFollowerBefore: number;
  readonly aOldFollowerAfter: number;
  readonly aNewFollowerBefore: number;
  readonly aNewFollowerAfter: number;
  readonly newGapAhead: number;
  readonly newGapBehind: number;
  readonly minSafeGap: number;
  readonly politeness: number;
  readonly bSafe: number;
  readonly deltaAThreshold: number;
  readonly mandatoryBonus: number;
}

/**
 * Evaluates MOBIL safety and incentive criteria.
 * Always rejects physically overlapping gaps or any change causing the new follower
 * to decelerate harder than `-bSafe`, even when `mandatoryBonus > 0`.
 */
export function evaluateMobilLaneChange(input: MobilInput): boolean {
  if (input.newGapAhead < input.minSafeGap || input.newGapBehind < input.minSafeGap) {
    return false;
  }
  if (input.aNewFollowerAfter < -input.bSafe) {
    return false;
  }

  const meGain = input.aMeAfter - input.aMeBefore + input.mandatoryBonus;
  const followerDelta =
    input.aNewFollowerAfter -
    input.aNewFollowerBefore +
    (input.aOldFollowerAfter - input.aOldFollowerBefore);
  const incentive = meGain + input.politeness * followerDelta;

  return incentive > input.deltaAThreshold;
}
