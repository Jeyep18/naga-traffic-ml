import {
  isBusCorridorEdge,
  type NagaStandbyStation,
  type SignalRuntimeState,
  type VehicleInspectInfo,
} from "@naga/sim-core";
import { ArrowLeftRight, Ban, Car, Crosshair, Minus, Plus, X } from "lucide-react";
import type { ReactNode } from "react";

import { SIGNAL_CONTROL_LABELS } from "@/components/hud/labels";
import { ActionNotes } from "@/components/hud/explain";
import { Fact, SwitchRow } from "@/components/hud/parts";
import { useGuideRing } from "@/components/hud/Tutorial";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { EdgeData, NodeData } from "@/data/schemas";
import {
  CLOSE_ROAD_GUIDE,
  GREEN_TIME_GUIDE,
  ONE_WAY_GUIDE,
  SIGNAL_OFF_GUIDE,
  SMART_LIGHT_GUIDE,
} from "@/guide/ruleGuide";
import { cn } from "@/lib/utils";
import type { SignalControlChoice } from "@/store/useAppStore";

const ROAD_KIND: Readonly<Record<string, string>> = {
  primary: "Main highway",
  secondary: "Main road",
  tertiary: "Connecting road",
  residential: "Residential street",
};

function ProvenanceBadge({ source }: { source: "osm" | "estimated" }) {
  return source === "osm" ? (
    <Badge variant="secondary">OSM</Badge>
  ) : (
    <Badge
      variant="outline"
      className="border-[var(--warning-border)] bg-[var(--warning-bg)] text-[var(--warning-fg)]"
    >
      Estimated
    </Badge>
  );
}

export function FollowedVehicleCard({
  info,
  onStop,
}: {
  info: VehicleInspectInfo;
  onStop: () => void;
}) {
  const speedKph = Math.round(info.speedMps * 3.6);
  return (
    <section aria-label="Followed vehicle details" className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <Car className="size-4 shrink-0 text-primary" aria-hidden="true" />
            <p className="text-sm font-semibold tabular-nums">
              {info.typeLabel} #{info.id}
            </p>
            <Badge variant="default">{info.statusLabel}</Badge>
          </div>
          <p className="truncate text-xs text-muted-foreground">
            {info.inIntersection ? "Crossing intersection" : (info.roadName ?? "Unnamed street")} ·
            Lane {info.lane + 1}
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon"
          onClick={onStop}
          aria-label="Stop following vehicle (Esc)"
          title="Stop following (Esc)"
          className="size-11 shrink-0"
        >
          <X aria-hidden="true" />
        </Button>
      </div>
      <dl>
        <Fact label="Speed">{speedKph} km/h</Fact>
        <Fact label="Time on the road">{info.tripElapsedSec.toFixed(0)} s</Fact>
        <Fact label="Time spent stopped">{info.waitSec.toFixed(0)} s</Fact>
        <Fact label="Roads left">{info.remainingEdges}</Fact>
        <Fact label="Changed route">{info.rerouteCount}×</Fact>
      </dl>
    </section>
  );
}

export function SelectedStationCard({
  station,
  roadName,
  onFocus,
  onClear,
}: {
  station: NagaStandbyStation;
  roadName: string | null;
  onFocus: () => void;
  onClear: () => void;
}) {
  const isBus = station.kind === "bus_terminal";
  return (
    <section aria-label="Selected standby station details" className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-semibold leading-snug">{station.label}</p>
          <p className="truncate text-xs text-muted-foreground">
            {station.area} · {roadName ?? "Unnamed street"}
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon"
          onClick={onClear}
          aria-label="Close station selection"
          className="size-11 shrink-0"
        >
          <X aria-hidden="true" />
        </Button>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <Badge variant={isBus ? "default" : station.isOfficial ? "secondary" : "outline"}>
          {isBus
            ? "CBD Bus Terminal"
            : station.isOfficial
              ? "Official standby bay"
              : "Informal curb standby"}
        </Badge>
        <span className="tabular-nums text-muted-foreground">
          {isBus ? "Arterial bus origin/dest" : `Standby bay cap: ${station.standbyCapacity}`}
        </span>
      </div>
      <Button variant="outline" onClick={onFocus} className="min-h-11 w-full text-xs font-medium">
        <Crosshair data-icon="inline-start" aria-hidden="true" />
        Center camera on bay
      </Button>
    </section>
  );
}

export function SelectedRoadCard({
  edge,
  hasStation,
  reverseEdgeId,
  isExplicitClosed,
  isClosedByReverseOneWay,
  isOneWayOverride,
  onToggleClose,
  onToggleOneWay,
  onRestoreReverseOneWay,
  onClear,
  children,
}: {
  edge: EdgeData;
  hasStation: boolean;
  reverseEdgeId: string | null;
  isExplicitClosed: boolean;
  isClosedByReverseOneWay: boolean;
  isOneWayOverride: boolean;
  onToggleClose: () => void;
  onToggleOneWay: () => void;
  onRestoreReverseOneWay: () => void;
  onClear: () => void;
  /** Lights and crosswalks. */
  children?: ReactNode;
}) {
  const speedKph = Math.round(edge.maxSpeedMps * 3.6);
  const busAllowed = isBusCorridorEdge(edge);
  const isEdited = isExplicitClosed || isClosedByReverseOneWay || isOneWayOverride;
  const effectiveOneWay = edge.oneway || isOneWayOverride;
  const twoSided = !edge.oneway && reverseEdgeId !== null;
  const closeLabel = twoSided ? "Close this side" : "Close road";
  const ring = useGuideRing("close_road");

  return (
    <section aria-label="Selected road details" className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <p className="truncate text-sm font-semibold">{edge.name ?? "Unnamed street"}</p>
            {isEdited && <Badge variant="default">Edited</Badge>}
          </div>
          <p className="text-xs text-muted-foreground">
            {ROAD_KIND[edge.highway.split("_")[0] ?? ""] ?? "Street"} · {Math.round(edge.lengthM)} m
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon"
          onClick={onClear}
          aria-label="Close road selection"
          className="size-11 shrink-0"
        >
          <X aria-hidden="true" />
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        {isExplicitClosed && (
          <Badge
            variant="outline"
            className="border-[var(--danger-border)] bg-[var(--danger-bg)] text-[var(--danger-fg)]"
          >
            Road closed
          </Badge>
        )}
        {isClosedByReverseOneWay && (
          <Badge
            variant="outline"
            className="border-[var(--warning-border)] bg-[var(--warning-bg)] text-[var(--warning-fg)]"
          >
            Blocked by one-way edit
          </Badge>
        )}
        {effectiveOneWay && <Badge variant="default">One-way</Badge>}
        <Badge variant={busAllowed ? "secondary" : "outline"}>
          {busAllowed ? "CBD Bus corridor" : "No CBD buses"}
        </Badge>
        {hasStation && <Badge variant="secondary">Standby bay road</Badge>}
      </div>

      <div className="flex flex-col gap-1.5">
        {isClosedByReverseOneWay ? (
          <Button
            variant="secondary"
            onClick={onRestoreReverseOneWay}
            className="min-h-11 w-full text-xs font-medium"
          >
            <ArrowLeftRight data-icon="inline-start" aria-hidden="true" />
            Restore two-way street
          </Button>
        ) : (
          <div className="grid grid-cols-2 gap-1.5">
            <Button
              variant={isExplicitClosed ? "default" : "outline"}
              onClick={onToggleClose}
              className={cn("min-h-11 w-full px-2.5 text-xs font-medium", ring)}
            >
              <Ban data-icon="inline-start" aria-hidden="true" />
              {isExplicitClosed ? "Reopen" : closeLabel}
            </Button>
            {twoSided && (
              <Button
                variant={isOneWayOverride ? "default" : "outline"}
                onClick={onToggleOneWay}
                className="min-h-11 w-full px-2.5 text-xs font-medium"
              >
                <ArrowLeftRight data-icon="inline-start" aria-hidden="true" />
                {isOneWayOverride ? "Restore two-way" : "Make one-way"}
              </Button>
            )}
          </div>
        )}
        <ActionNotes
          notes={
            twoSided
              ? [
                  [closeLabel, CLOSE_ROAD_GUIDE],
                  ["Make one-way", ONE_WAY_GUIDE],
                ]
              : [[closeLabel, CLOSE_ROAD_GUIDE]]
          }
        />
      </div>
      {children}

      <dl>
        <Fact
          label="Direction"
          note={
            isOneWayOverride ? (
              <Badge variant="default">Edited</Badge>
            ) : (
              <ProvenanceBadge source={edge.onewaySource} />
            )
          }
        >
          {effectiveOneWay ? "One-way" : "Two-way"}
        </Fact>
        <Fact label="Lanes each way" note={<ProvenanceBadge source={edge.lanesSource} />}>
          {edge.lanes}
        </Fact>
        <Fact label="Lane width" note={<ProvenanceBadge source={edge.laneWidthSource} />}>
          {edge.laneWidthM.toFixed(1)} m
        </Fact>
        <Fact label="Speed limit" note={<ProvenanceBadge source={edge.speedSource} />}>
          {speedKph} km/h
        </Fact>
      </dl>
    </section>
  );
}

export function SelectedSignalCard({
  node,
  liveState,
  effectiveGreenSecs,
  signalControl,
  isDisabled,
  isNew,
  isSmart,
  onSetPhaseGreen,
  onToggleEnabled,
  onToggleSmart,
  onClear,
  children,
}: {
  node: NodeData;
  liveState: SignalRuntimeState | null;
  effectiveGreenSecs: readonly number[];
  signalControl: SignalControlChoice;
  isDisabled: boolean;
  /** Added here, not on the map. */
  isNew: boolean;
  isSmart: boolean;
  onSetPhaseGreen: (phaseIndex: number, nextGreenSec: number, defaultGreenSec: number) => void;
  onToggleEnabled: () => void;
  onToggleSmart: () => void;
  onClear: () => void;
  /** Moving the light. */
  children?: ReactNode;
}) {
  const phases = node.signalConfig?.phases ?? [];
  const activePhase = liveState ? phases[liveState.phaseIndex] : undefined;
  const lightLabel = isDisabled
    ? "Yield only"
    : liveState?.light === "green"
      ? "Green"
      : liveState?.light === "yellow"
        ? "Yellow"
        : liveState?.light === "all_red"
          ? "All-Red"
          : null;
  // Signals with one phase have nothing to choose, so they always run their set times
  const cityAdaptive = signalControl !== "fixed" && phases.length > 1;
  const isAdaptive = cityAdaptive || isSmart;
  const hasTimingEdit = phases.some(
    (p, idx) => (effectiveGreenSecs[idx] ?? p.greenSec) !== p.greenSec,
  );

  return (
    <section aria-label="Selected intersection details" className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <p className="text-sm font-semibold">Traffic signal {node.id}</p>
            <ProvenanceBadge source={node.controlSource} />
            {(isNew || isSmart || isDisabled || hasTimingEdit) && (
              <Badge variant="default">Edited</Badge>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            {node.movements.length} turn movements · {phases.length} phases
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon"
          onClick={onClear}
          aria-label="Close signal selection"
          className="size-11 shrink-0"
        >
          <X aria-hidden="true" />
        </Button>
      </div>

      {liveState && activePhase && lightLabel && (
        <div className="flex items-center justify-between gap-2 rounded-lg bg-secondary px-3 py-2 text-xs">
          <div className="min-w-0">
            <span className="block truncate font-semibold">
              {isDisabled ? "Signal turned off" : activePhase.name}
            </span>
            <span className="tabular-nums text-muted-foreground">
              {isDisabled
                ? "Drivers give way"
                : `${isAdaptive && liveState.light === "green" ? "Up to " : ""}${(liveState.remainingTicks * 0.1).toFixed(1)} s remaining`}
            </span>
          </div>
          <Badge variant={!isDisabled && liveState.light === "green" ? "default" : "outline"}>
            {lightLabel}
          </Badge>
        </div>
      )}

      {phases.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>Green duration (live edit)</span>
            <ProvenanceBadge source={node.signalConfig?.timingSource ?? "estimated"} />
          </div>
          {cityAdaptive && (
            <p className="text-xs text-muted-foreground">
              {SIGNAL_CONTROL_LABELS[signalControl]} sets the green time now. These times apply
              again with Fixed.
            </p>
          )}
          {phases.map((p, idx) => {
            const curGreen = effectiveGreenSecs[idx] ?? p.greenSec;
            const minG = Math.max(5, p.minGreenSec);
            const maxG = Math.min(120, Math.max(minG, p.maxGreenSec));
            const phaseEdited = curGreen !== p.greenSec;
            return (
              <div
                key={p.id}
                className={cn(
                  "flex items-center justify-between gap-2 rounded-lg px-2 py-1 text-xs transition-colors duration-150",
                  !isDisabled && liveState?.phaseIndex === idx && "bg-secondary",
                )}
              >
                <div className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{p.name}</span>
                  <span className="tabular-nums text-xs text-muted-foreground">
                    {phaseEdited ? `Base ${p.greenSec}s · ` : ""}
                    {p.yellowSec}s yellow
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  <Button
                    variant="outline"
                    size="icon"
                    disabled={isDisabled || isAdaptive || curGreen <= minG}
                    onClick={() => onSetPhaseGreen(idx, Math.max(minG, curGreen - 5), p.greenSec)}
                    aria-label={`Decrease ${p.name} green time by 5 seconds`}
                    className="size-11"
                  >
                    <Minus aria-hidden="true" />
                  </Button>
                  <span
                    className={cn(
                      "min-w-9 text-center font-semibold tabular-nums",
                      phaseEdited && "text-primary",
                    )}
                  >
                    {curGreen}s
                  </span>
                  <Button
                    variant="outline"
                    size="icon"
                    disabled={isDisabled || isAdaptive || curGreen >= maxG}
                    onClick={() => onSetPhaseGreen(idx, Math.min(maxG, curGreen + 5), p.greenSec)}
                    aria-label={`Increase ${p.name} green time by 5 seconds`}
                    className="size-11"
                  >
                    <Plus aria-hidden="true" />
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {phases.length > 1 && !cityAdaptive && !isDisabled && (
        <SwitchRow
          label="Smart light"
          hint="Follows the longest queue instead of set times"
          checked={isSmart}
          onChange={onToggleSmart}
        />
      )}
      <Button
        variant={isDisabled ? "default" : "outline"}
        onClick={onToggleEnabled}
        className="min-h-11 w-full text-xs font-medium"
      >
        <Ban data-icon="inline-start" aria-hidden="true" />
        {isNew
          ? "Remove this light"
          : isDisabled
            ? "Turn signal back on"
            : "Turn off signal (drivers yield)"}
      </Button>
      {children}
      <ActionNotes
        notes={[
          ["Green time", GREEN_TIME_GUIDE],
          ["Smart light", SMART_LIGHT_GUIDE],
          ["Turn off signal", SIGNAL_OFF_GUIDE],
        ]}
      />
    </section>
  );
}
