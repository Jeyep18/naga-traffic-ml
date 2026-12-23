import type { SimMetrics } from "@naga/sim-core";
import { ArrowDownRight, ArrowUpRight, Minus, TimerReset } from "lucide-react";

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
      title={improved ? "Better than before" : "Worse than before"}
    >
      {delta > 0 ? (
        <ArrowUpRight className="size-3 shrink-0" aria-hidden="true" />
      ) : (
        <ArrowDownRight className="size-3 shrink-0" aria-hidden="true" />
      )}
      <span>{formatted}</span>
      <span className="sr-only">{improved ? "better than before" : "worse than before"}</span>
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
    <div className="flex flex-col gap-1">
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>Average speed (km/h)</span>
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

  const rows =
    ready && metrics && base
      ? [
          {
            label: "Average speed",
            before: `${baseSpeedKph.toFixed(1)} km/h`,
            after: `${curSpeedKph.toFixed(1)} km/h`,
            delta: curSpeedKph - baseSpeedKph,
            higherIsBetter: true,
            decimals: 1,
          },
          {
            label: "Average trip",
            before: hasTravel ? `${base.avgTravelTimeSec.toFixed(0)} s` : "",
            after: hasTravel ? `${metrics.avgTravelTimeSec.toFixed(0)} s` : "",
            delta: hasTravel ? metrics.avgTravelTimeSec - base.avgTravelTimeSec : null,
            higherIsBetter: false,
            decimals: 1,
          },
          {
            label: "Stopped now",
            before: String(base.stoppedCount),
            after: String(metrics.stoppedCount),
            delta: metrics.stoppedCount - base.stoppedCount,
            higherIsBetter: false,
            decimals: 0,
          },
          {
            label: "Trips finished",
            before: String(base.totalArrived),
            after: String(metrics.totalArrived),
            delta: metrics.totalArrived - base.totalArrived,
            higherIsBetter: true,
            decimals: 0,
          },
        ]
      : null;

  return (
    <section aria-label="Before and after comparison" className="flex flex-col gap-3">
      {comparison?.editedMidRun && (
        <p className="rounded-lg bg-[var(--warning-bg)] px-3 py-2 text-xs text-pretty text-[var(--warning-fg)]">
          You changed something partway through. Replay from 00:00 for a fair comparison.
        </p>
      )}

      {!rows ? (
        <div role="status" className="flex flex-col gap-2">
          <span className="text-sm text-muted-foreground">
            Running the same traffic without your changes
          </span>
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-4 w-1/2" />
        </div>
      ) : (
        <>
          <table className="w-full text-sm tabular-nums">
            <thead className="text-xs text-muted-foreground">
              <tr>
                <th className="py-1 text-left font-normal">
                  <span className="sr-only">Measure</span>
                </th>
                <th className="py-1 text-right font-normal">Before</th>
                <th className="py-1 text-right font-normal">After</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.label} className="border-t border-border/60 align-top">
                  <th className="py-1.5 text-left font-normal text-muted-foreground">{r.label}</th>
                  <td className="py-1.5 pl-2 text-right">{r.before || "None yet"}</td>
                  <td className="py-1.5 pl-2 text-right font-medium">
                    {r.after || "None yet"}
                    {r.delta !== null && (
                      <span className="block">
                        <DeltaIndicator
                          delta={r.delta}
                          unit=""
                          higherIsBetter={r.higherIsBetter}
                          decimals={r.decimals}
                        />
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {metrics &&
            base &&
            (metrics.totalAbandoned > 0 || metrics.totalTowed + base.totalTowed > 0) && (
              <p className="text-xs tabular-nums text-muted-foreground">
                {metrics.totalAbandoned > 0 &&
                  `${metrics.totalAbandoned} trips cut short by closures. `}
                {metrics.totalTowed + base.totalTowed > 0 &&
                  `Towed: ${metrics.totalTowed}, before ${base.totalTowed}.`}
              </p>
            )}
          {comparison && <SpeedTrendChart series={comparison.series} />}
        </>
      )}

      <Button onClick={onReplayFromStart} className="min-h-11 w-full">
        <TimerReset aria-hidden="true" />
        Replay from 00:00
      </Button>
    </section>
  );
}
