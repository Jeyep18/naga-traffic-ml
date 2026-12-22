import type { SimMetrics } from "@naga/sim-core";
import { ArrowDownRight, ArrowUpRight, GitCompareArrows, Minus, TimerReset } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { BaselineComparisonSnapshot, ComparisonSeriesPoint } from "@/worker/simProtocol";

interface ComparisonCardProps {
  metrics: SimMetrics | null;
  comparison: BaselineComparisonSnapshot | null;
  editCount: number;
  onReplayFromStart: () => void;
}

function DeltaIndicator({
  delta,
  unit,
  higherIsBetter,
  decimals = 1,
}: {
  delta: number;
  unit: string;
  higherIsBetter: boolean;
  decimals?: number;
}) {
  const abs = Math.abs(delta);
  const threshold = decimals === 0 ? 0.5 : 0.05;
  if (abs < threshold) {
    return (
      <span className="inline-flex items-center gap-0.5 text-xs font-medium text-muted-foreground">
        <Minus className="size-3" aria-hidden="true" />
        Same
      </span>
    );
  }
  const improved = higherIsBetter ? delta > 0 : delta < 0;
  const sign = delta > 0 ? "+" : "-";
  const formatted = `${sign}${abs.toFixed(decimals)}${unit}`;

  return (
    <span
      className={
        improved
          ? "inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-xs font-semibold tabular-nums bg-secondary text-primary"
          : "inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-xs font-semibold tabular-nums border border-[var(--warning-border)] bg-[var(--warning-bg)] text-[var(--warning-fg)]"
      }
      title={improved ? "Better than baseline" : "Worse than baseline"}
    >
      {delta > 0 ? (
        <ArrowUpRight className="size-3 shrink-0" aria-hidden="true" />
      ) : (
        <ArrowDownRight className="size-3 shrink-0" aria-hidden="true" />
      )}
      <span>{formatted}</span>
      <span className="sr-only">{improved ? "better than baseline" : "worse than baseline"}</span>
    </span>
  );
}

function SpeedTrendChart({ series }: { series: readonly ComparisonSeriesPoint[] }) {
  if (series.length < 2) return null;

  const width = 264;
  const height = 84;
  const padL = 26;
  const padR = 8;
  const padT = 8;
  const padB = 18;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  let minVal = Infinity;
  let maxVal = -Infinity;
  for (let i = 0; i < series.length; i++) {
    const pt = series[i];
    if (!pt) continue;
    if (pt.baselineSpeedKph < minVal) minVal = pt.baselineSpeedKph;
    if (pt.editedSpeedKph < minVal) minVal = pt.editedSpeedKph;
    if (pt.baselineSpeedKph > maxVal) maxVal = pt.baselineSpeedKph;
    if (pt.editedSpeedKph > maxVal) maxVal = pt.editedSpeedKph;
  }
  const lo = Math.max(0, Math.floor(minVal - 2));
  const hi = Math.max(lo + 5, Math.ceil(maxVal + 2));
  const spanY = hi - lo;

  const toX = (idx: number) => padL + (idx / Math.max(1, series.length - 1)) * plotW;
  const toY = (val: number) => padT + (1 - (val - lo) / spanY) * plotH;

  const basePath = series
    .map(
      (pt, i) =>
        `${i === 0 ? "M" : "L"}${toX(i).toFixed(1)},${toY(pt.baselineSpeedKph).toFixed(1)}`,
    )
    .join(" ");
  const editPath = series
    .map(
      (pt, i) => `${i === 0 ? "M" : "L"}${toX(i).toFixed(1)},${toY(pt.editedSpeedKph).toFixed(1)}`,
    )
    .join(" ");

  const firstSec = Math.round(series[0]?.simTimeSec ?? 0);
  const lastSec = Math.round(series[series.length - 1]?.simTimeSec ?? 0);

  return (
    <div className="flex flex-col gap-1 rounded-md border border-border bg-card p-2">
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>Avg speed (km/h)</span>
        <div className="flex items-center gap-2.5">
          <span className="inline-flex items-center gap-1">
            <span className="inline-block w-3 border-t-2 border-dashed border-muted-foreground" />
            Before
          </span>
          <span className="inline-flex items-center gap-1 text-foreground font-medium">
            <span className="inline-block w-3 border-t-2 border-primary" />
            After
          </span>
        </div>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-[84px] w-full overflow-visible"
        role="img"
        aria-label={`Average speed comparison from ${firstSec}s to ${lastSec}s`}
      >
        <line
          x1={padL}
          y1={padT}
          x2={width - padR}
          y2={padT}
          className="stroke-border"
          strokeWidth={1}
        />
        <line
          x1={padL}
          y1={padT + plotH}
          x2={width - padR}
          y2={padT + plotH}
          className="stroke-border"
          strokeWidth={1}
        />
        <text
          x={padL - 4}
          y={padT + 4}
          textAnchor="end"
          className="fill-muted-foreground text-[12px] tabular-nums"
        >
          {hi}
        </text>
        <text
          x={padL - 4}
          y={padT + plotH}
          textAnchor="end"
          className="fill-muted-foreground text-[12px] tabular-nums"
        >
          {lo}
        </text>
        <text
          x={padL}
          y={height - 2}
          textAnchor="start"
          className="fill-muted-foreground text-[12px] tabular-nums"
        >
          {firstSec}s
        </text>
        <text
          x={width - padR}
          y={height - 2}
          textAnchor="end"
          className="fill-muted-foreground text-[12px] tabular-nums"
        >
          {lastSec}s
        </text>
        <path
          d={basePath}
          fill="none"
          className="stroke-muted-foreground"
          strokeWidth={1.5}
          strokeDasharray="4 3"
        />
        <path d={editPath} fill="none" className="stroke-primary" strokeWidth={2} />
      </svg>
    </div>
  );
}

export function ComparisonCard({
  metrics,
  comparison,
  editCount,
  onReplayFromStart,
}: ComparisonCardProps) {
  if (editCount === 0) return null;

  const base = comparison?.baselineSample ?? null;
  const ready = Boolean(comparison?.baselineReady && base && metrics);

  const curSpeedKph = metrics ? metrics.avgSpeedMps * 3.6 : 0;
  const baseSpeedKph = base ? base.avgSpeedMps * 3.6 : 0;
  const hasTravel = Boolean(metrics && base && metrics.totalArrived > 0 && base.totalArrived > 0);

  return (
    <section
      aria-label="Before and after baseline comparison"
      className="flex flex-col gap-2 rounded-lg border border-primary/40 bg-secondary/40 p-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-foreground">
          <GitCompareArrows className="size-3.5 text-primary" aria-hidden="true" />
          Before vs After
        </div>
        <Badge variant="secondary" className="tabular-nums">
          {editCount} {editCount === 1 ? "edit" : "edits"}
        </Badge>
      </div>

      {comparison?.editedMidRun && (
        <p className="rounded-md border border-[var(--warning-border)] bg-[var(--warning-bg)] px-2 py-1 text-xs leading-snug text-[var(--warning-fg)]">
          Edits or settings changed mid-run. Click Replay from 00:00 for an exact apples-to-apples
          comparison on the same seed.
        </p>
      )}

      {!ready || !metrics || !base ? (
        <div className="flex flex-col gap-1.5 rounded-md border border-border bg-card p-2">
          <span className="text-xs text-muted-foreground">
            Running unedited baseline twin on same seed...
          </span>
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-4 w-1/2" />
        </div>
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-1.5 text-xs">
            <div className="flex flex-col gap-1 rounded-md border border-border bg-card p-2">
              <dt className="text-xs text-muted-foreground">Avg speed</dt>
              <dd className="flex flex-wrap items-baseline justify-between gap-1">
                <span className="tabular-nums font-semibold">{curSpeedKph.toFixed(1)} km/h</span>
                <DeltaIndicator
                  delta={curSpeedKph - baseSpeedKph}
                  unit=""
                  higherIsBetter={true}
                  decimals={1}
                />
              </dd>
              <dd className="tabular-nums text-xs text-muted-foreground">
                Before: {baseSpeedKph.toFixed(1)} km/h
              </dd>
            </div>

            <div className="flex flex-col gap-1 rounded-md border border-border bg-card p-2">
              <dt className="text-xs text-muted-foreground">Avg trip time</dt>
              <dd className="flex flex-wrap items-baseline justify-between gap-1">
                <span className="tabular-nums font-semibold">
                  {hasTravel ? `${metrics.avgTravelTimeSec.toFixed(1)} s` : "--"}
                </span>
                {hasTravel && (
                  <DeltaIndicator
                    delta={metrics.avgTravelTimeSec - base.avgTravelTimeSec}
                    unit="s"
                    higherIsBetter={false}
                    decimals={1}
                  />
                )}
              </dd>
              <dd className="tabular-nums text-xs text-muted-foreground">
                Before: {hasTravel ? `${base.avgTravelTimeSec.toFixed(1)} s` : "warming up"}
              </dd>
            </div>

            <div className="flex flex-col gap-1 rounded-md border border-border bg-card p-2">
              <dt className="text-xs text-muted-foreground">Stopped queue</dt>
              <dd className="flex flex-wrap items-baseline justify-between gap-1">
                <span className="tabular-nums font-semibold">{metrics.stoppedCount}</span>
                <DeltaIndicator
                  delta={metrics.stoppedCount - base.stoppedCount}
                  unit=""
                  higherIsBetter={false}
                  decimals={0}
                />
              </dd>
              <dd className="tabular-nums text-xs text-muted-foreground">
                Before: {base.stoppedCount}
              </dd>
            </div>

            <div className="flex flex-col gap-1 rounded-md border border-border bg-card p-2">
              <dt className="text-xs text-muted-foreground">Trips arrived</dt>
              <dd className="flex flex-wrap items-baseline justify-between gap-1">
                <span className="tabular-nums font-semibold">{metrics.totalArrived}</span>
                <DeltaIndicator
                  delta={metrics.totalArrived - base.totalArrived}
                  unit=""
                  higherIsBetter={true}
                  decimals={0}
                />
              </dd>
              <dd className="tabular-nums text-xs text-muted-foreground">
                Before: {base.totalArrived}
                {metrics.totalAbandoned > 0 && ` · ${metrics.totalAbandoned} cut short by closures`}
                {metrics.totalTowed + base.totalTowed > 0 &&
                  ` · Towed: ${metrics.totalTowed} (before: ${base.totalTowed})`}
              </dd>
            </div>
          </dl>

          {comparison && <SpeedTrendChart series={comparison.series} />}
        </>
      )}

      <Button
        variant="default"
        onClick={onReplayFromStart}
        className="min-h-11 w-full text-xs font-medium"
      >
        <TimerReset data-icon="inline-start" aria-hidden="true" />
        Replay from 00:00 (exact A/B)
      </Button>
    </section>
  );
}
