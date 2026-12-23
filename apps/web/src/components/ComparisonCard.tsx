import { ArrowDownRight, ArrowUpRight, Minus, TimerReset } from "lucide-react";

import { Disclosure } from "@/components/hud/explain";
import { useGuideRing } from "@/components/hud/Tutorial";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { describeResult, METRIC_GUIDE, type MetricId, readResult } from "@/guide/metricGuide";
import { cn } from "@/lib/utils";
import type { BaselineComparisonSnapshot, ComparisonSeriesPoint } from "@/worker/simProtocol";

interface ComparisonCardProps {
  comparison: BaselineComparisonSnapshot | null;
  editCount: number;
  onReplayFromStart: () => void;
}

function DeltaIndicator({
  delta,
  unit,
  higherIsBetter,
  isClear,
  decimals = 1,
}: {
  delta: number;
  unit: string;
  higherIsBetter: boolean;
  /** False while the overall result is still within luck; the change then gets no color. */
  isClear: boolean;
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
  if (!isClear) {
    return <span className="text-xs text-muted-foreground tabular-nums">{formatted}</span>;
  }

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

const EXPLAINED: readonly MetricId[] = ["timeOnRoad", "tripsFinished", "avgSpeed", "stopped"];

export function ComparisonCard({ comparison, editCount, onReplayFromStart }: ComparisonCardProps) {
  const ring = useGuideRing("replay_road", "replay_lights");
  if (editCount === 0) return null;

  const before = comparison?.baselineSample;
  const after = comparison?.editedSample;
  const result = before && after ? readResult(after, before) : null;
  const isClear = result?.verdict === "better" || result?.verdict === "worse";

  const rows =
    before && after
      ? [
          {
            metric: "timeOnRoad" as const,
            before: before.avgTimeOnRoadSec,
            after: after.avgTimeOnRoadSec,
            unit: " s",
            higherIsBetter: false,
          },
          {
            metric: "tripsFinished" as const,
            before: before.totalArrived,
            after: after.totalArrived,
            unit: "",
            higherIsBetter: true,
          },
          {
            metric: "avgSpeed" as const,
            before: before.avgSpeedMps * 3.6,
            after: after.avgSpeedMps * 3.6,
            unit: " km/h",
            higherIsBetter: true,
            decimals: 1,
          },
          {
            metric: "stopped" as const,
            before: before.stoppedCount,
            after: after.stoppedCount,
            unit: "",
            higherIsBetter: false,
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

      {!rows || !before || !after ? (
        <div role="status" className="flex flex-col gap-2">
          <span className="text-sm text-muted-foreground">
            Running the same traffic without your changes
          </span>
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-4 w-1/2" />
        </div>
      ) : (
        <>
          {result && !comparison.editedMidRun && (
            <p className="text-sm font-medium text-pretty">{describeResult(result)}</p>
          )}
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
              {rows.map((r) => {
                const { decimals = 0 } = r;
                return (
                  <tr key={r.metric} className="border-t border-border/60 align-top">
                    <th className="py-1.5 text-left font-normal text-muted-foreground">
                      {METRIC_GUIDE[r.metric].label}
                    </th>
                    <td className="py-1.5 pl-2 text-right">
                      {r.before.toFixed(decimals)}
                      {r.unit}
                    </td>
                    <td className="py-1.5 pl-2 text-right font-medium">
                      {r.after.toFixed(decimals)}
                      {r.unit}
                      <span className="block">
                        <DeltaIndicator
                          delta={r.after - r.before}
                          unit=""
                          higherIsBetter={r.higherIsBetter}
                          isClear={isClear && !comparison.editedMidRun}
                          decimals={decimals}
                        />
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {(after.totalAbandoned > 0 || after.totalTowed + before.totalTowed > 0) && (
            <p className="text-xs tabular-nums text-muted-foreground">
              {after.totalAbandoned > 0 && `${after.totalAbandoned} trips cut short by closures. `}
              {after.totalTowed + before.totalTowed > 0 &&
                `Towed: ${after.totalTowed}, before ${before.totalTowed}.`}
            </p>
          )}
          <SpeedTrendChart series={comparison.series} />
          <Disclosure label="How to read these numbers">
            <dl className="flex flex-col gap-2 text-xs text-pretty">
              <div>
                <dt className="font-semibold">Before and After</dt>
                <dd className="text-muted-foreground">
                  The same drivers and trips at the same time on the clock, without and with your
                  changes. Small differences can be luck, so they get no color.
                </dd>
              </div>
              {EXPLAINED.map((id) => (
                <div key={id}>
                  <dt className="font-semibold">{METRIC_GUIDE[id].label}</dt>
                  <dd className="text-muted-foreground">
                    {METRIC_GUIDE[id].what} {METRIC_GUIDE[id].read}
                  </dd>
                </div>
              ))}
            </dl>
          </Disclosure>
        </>
      )}

      <Button onClick={onReplayFromStart} className={cn("min-h-11 w-full", ring)}>
        <TimerReset aria-hidden="true" />
        Replay from 00:00
      </Button>
    </section>
  );
}
