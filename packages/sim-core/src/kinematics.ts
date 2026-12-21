/**
 * Zero-trig polyline sampling and lateral lane offsetting using precomputed segLengths and segUnits.
 * Strictly IEEE-754 basic arithmetic (+, -, *, /) only.
 */

import type { Point2D } from "./types";

export interface SampledPose {
  x: number;
  y: number;
  ux: number;
  uy: number;
}

/**
 * Computes the right-hand traffic lateral offset from centerline (lane 0 = rightmost/curb lane).
 * Matches `pipeline/src/naga_pipeline/builder.py` and `apps/web/src/scene/geometryBuilders.ts`.
 */
export function laneRightOffset(
  laneIndex: number,
  totalLanes: number,
  laneWidthM: number,
  oneway: boolean,
): number {
  if (oneway) {
    return ((totalLanes - 1) * 0.5 - laneIndex) * laneWidthM;
  }
  return (totalLanes - 1 - laneIndex + 0.5) * laneWidthM;
}

/**
 * Samples `(x, y, ux, uy)` at distance `distanceM` along a polyline with optional right-hand lateral offset.
 * Writes directly into `out` to avoid per-vehicle allocations in the hot tick loop.
 */
export function samplePolylinePose(
  points: readonly Point2D[],
  segLengths: readonly number[],
  segUnits: readonly Point2D[],
  distanceM: number,
  rightOffsetM: number,
  out: SampledPose,
): void {
  const segCount = segLengths.length;
  if (segCount === 0) {
    const p0 = points[0];
    out.x = p0 ? p0[0] : 0;
    out.y = p0 ? p0[1] : 0;
    out.ux = 1;
    out.uy = 0;
    return;
  }

  let segIdx: number;
  let localDist = distanceM;

  if (localDist <= 0) {
    segIdx = 0;
    localDist = 0;
  } else {
    let acc = 0;
    segIdx = segCount - 1;
    for (let i = 0; i < segCount; i++) {
      const len = segLengths[i] ?? 0;
      if (acc + len >= distanceM || i === segCount - 1) {
        segIdx = i;
        localDist = distanceM - acc;
        if (localDist < 0) localDist = 0;
        if (localDist > len) localDist = len;
        break;
      }
      acc += len;
    }
  }

  const base = points[segIdx];
  const unit = segUnits[segIdx];
  const bx = base ? base[0] : 0;
  const by = base ? base[1] : 0;
  const ux = unit ? unit[0] : 1;
  const uy = unit ? unit[1] : 0;

  // Right normal of (ux, uy) in (+X East, +Y North) is (uy, -ux)
  out.x = bx + ux * localDist + uy * rightOffsetM;
  out.y = by + uy * localDist - ux * rightOffsetM;
  out.ux = ux;
  out.uy = uy;
}
