import {
  isBusCorridorEdge,
  type NagaStandbyStation,
  type SignalRuntimeState,
  TIME_OF_DAY_LIST,
  TIME_OF_DAY_PROFILES,
  type VehicleInspectInfo,
} from "@naga/sim-core";
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Car,
  Clock,
  Compass,
  Crosshair,
  Eye,
  Gauge,
  HelpCircle,
  Layers,
  MapPin,
  Moon,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  Play,
  RotateCcw,
  Sun,
  TimerReset,
  X,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import type { DistrictBundle, EdgeData, NodeData } from "@/data/schemas";
import { cn } from "@/lib/utils";
import { NAGA_LANDMARKS, SIM_SPEEDS, useAppStore } from "@/store/useAppStore";

interface HudOverlayProps {
  bundle: DistrictBundle;
  renderedBuildings: number;
}

function formatSimClock(simTimeSec: number): string {
  const totalSec = Math.max(0, Math.floor(simTimeSec));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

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

const TIME_SHORT_LABELS: Readonly<Record<string, string>> = {
  morning_rush: "7:30 AM",
  midday: "12:00 PM",
  evening_rush: "5:30 PM",
  late_night: "10:00 PM",
};

function FollowedVehicleCard({ info, onStop }: { info: VehicleInspectInfo; onStop: () => void }) {
  const speedKph = Math.round(info.speedMps * 3.6);
  return (
    <section
      aria-label="Followed vehicle details"
      className="flex flex-col gap-3 rounded-lg border border-border bg-secondary/40 p-3"
    >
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
      <dl className="grid grid-cols-2 gap-2 text-xs">
        <div className="flex flex-col gap-0.5 rounded-md border border-border bg-card p-2">
          <dt className="text-muted-foreground">Speed</dt>
          <dd className="tabular-nums font-semibold">{speedKph} km/h</dd>
        </div>
        <div className="flex flex-col gap-0.5 rounded-md border border-border bg-card p-2">
          <dt className="text-muted-foreground">Trip elapsed</dt>
          <dd className="tabular-nums font-semibold">{info.tripElapsedSec.toFixed(1)} s</dd>
        </div>
        <div className="flex flex-col gap-0.5 rounded-md border border-border bg-card p-2">
          <dt className="text-muted-foreground">Stopped wait</dt>
          <dd className="tabular-nums font-semibold">{info.waitSec.toFixed(1)} s</dd>
        </div>
        <div className="flex flex-col gap-0.5 rounded-md border border-border bg-card p-2">
          <dt className="text-muted-foreground">Links left / reroutes</dt>
          <dd className="tabular-nums font-semibold">
            {info.remainingEdges} / {info.rerouteCount}
          </dd>
        </div>
      </dl>
    </section>
  );
}

function SelectedStationCard({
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
    <section
      aria-label="Selected standby station details"
      className="flex flex-col gap-3 rounded-lg border border-border bg-secondary/40 p-3"
    >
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

function SelectedRoadCard({
  edge,
  hasStation,
  onClear,
}: {
  edge: EdgeData;
  hasStation: boolean;
  onClear: () => void;
}) {
  const speedKph = Math.round(edge.maxSpeedMps * 3.6);
  const busAllowed = isBusCorridorEdge(edge);
  return (
    <section
      aria-label="Selected road details"
      className="flex flex-col gap-3 rounded-lg border border-border bg-secondary/40 p-3"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold">{edge.name ?? "Unnamed street"}</p>
          <p className="text-xs text-muted-foreground">
            {edge.highway} · {Math.round(edge.lengthM)} m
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
        {edge.oneway && <Badge variant="default">One-way · No entry reverse</Badge>}
        <Badge variant={busAllowed ? "secondary" : "outline"}>
          {busAllowed ? "CBD Bus corridor" : "No CBD buses"}
        </Badge>
        {hasStation && <Badge variant="secondary">Standby bay road</Badge>}
      </div>
      <div className="grid grid-cols-2 gap-2 text-xs">
        <div className="flex flex-col gap-1 rounded-md border border-border bg-card p-2">
          <span className="text-muted-foreground">Lanes (this dir)</span>
          <div className="flex items-center justify-between gap-1">
            <span className="tabular-nums font-semibold">{edge.lanes}</span>
            <ProvenanceBadge source={edge.lanesSource} />
          </div>
        </div>
        <div className="flex flex-col gap-1 rounded-md border border-border bg-card p-2">
          <span className="text-muted-foreground">Speed limit</span>
          <div className="flex items-center justify-between gap-1">
            <span className="tabular-nums font-semibold">{speedKph} km/h</span>
            <ProvenanceBadge source={edge.speedSource} />
          </div>
        </div>
        <div className="flex flex-col gap-1 rounded-md border border-border bg-card p-2">
          <span className="text-muted-foreground">Direction</span>
          <div className="flex items-center justify-between gap-1">
            <span className="font-semibold">{edge.oneway ? "One-way" : "Two-way"}</span>
            <ProvenanceBadge source={edge.onewaySource} />
          </div>
        </div>
        <div className="flex flex-col gap-1 rounded-md border border-border bg-card p-2">
          <span className="text-muted-foreground">Lane width</span>
          <div className="flex items-center justify-between gap-1">
            <span className="tabular-nums font-semibold">{edge.laneWidthM.toFixed(1)} m</span>
            <ProvenanceBadge source={edge.laneWidthSource} />
          </div>
        </div>
      </div>
    </section>
  );
}

function SelectedSignalCard({
  node,
  liveState,
  onClear,
}: {
  node: NodeData;
  liveState: SignalRuntimeState | null;
  onClear: () => void;
}) {
  const phases = node.signalConfig?.phases ?? [];
  const activePhase = liveState ? phases[liveState.phaseIndex] : undefined;
  const lightLabel =
    liveState?.light === "green"
      ? "Green"
      : liveState?.light === "yellow"
        ? "Yellow"
        : liveState?.light === "all_red"
          ? "All-Red"
          : null;

  return (
    <section
      aria-label="Selected intersection details"
      className="flex flex-col gap-3 rounded-lg border border-border bg-secondary/40 p-3"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <p className="text-sm font-semibold">Traffic signal {node.id}</p>
            <ProvenanceBadge source={node.controlSource} />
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
        <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-card px-2.5 py-2 text-xs">
          <div className="min-w-0">
            <span className="block truncate font-semibold">{activePhase.name}</span>
            <span className="tabular-nums text-muted-foreground">
              {(liveState.remainingTicks * 0.1).toFixed(1)} s remaining
            </span>
          </div>
          <Badge variant={liveState.light === "green" ? "default" : "outline"}>{lightLabel}</Badge>
        </div>
      )}

      {phases.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>Phase timings</span>
            <ProvenanceBadge source={node.signalConfig?.timingSource ?? "estimated"} />
          </div>
          {phases.map((p, idx) => (
            <div
              key={p.id}
              className={cn(
                "flex items-center justify-between rounded-md border border-border bg-card px-2.5 py-1.5 text-xs",
                liveState?.phaseIndex === idx && "border-primary",
              )}
            >
              <span className="font-medium">{p.name}</span>
              <span className="tabular-nums text-muted-foreground">
                {p.greenSec}s green · {p.yellowSec}s yellow
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

export function HudOverlay({ bundle, renderedBuildings }: HudOverlayProps) {
  const theme = useAppStore((s) => s.theme);
  const toggleTheme = useAppStore((s) => s.toggleTheme);
  const quality = useAppStore((s) => s.quality);
  const toggleQuality = useAppStore((s) => s.toggleQuality);
  const setQuality = useAppStore((s) => s.setQuality);
  const cameraMode = useAppStore((s) => s.cameraMode);
  const setCameraMode = useAppStore((s) => s.setCameraMode);
  const fps = useAppStore((s) => s.fps);
  const suggestLowQuality = useAppStore((s) => s.suggestLowQuality);
  const dismissLowQualityPrompt = useAppStore((s) => s.dismissLowQualityPrompt);
  const inspectorOpen = useAppStore((s) => s.inspectorOpen);
  const toggleInspector = useAppStore((s) => s.toggleInspector);
  const showContextRoads = useAppStore((s) => s.showContextRoads);
  const setShowContextRoads = useAppStore((s) => s.setShowContextRoads);
  const showSignalMarkers = useAppStore((s) => s.showSignalMarkers);
  const setShowSignalMarkers = useAppStore((s) => s.setShowSignalMarkers);
  const showRoadRules = useAppStore((s) => s.showRoadRules);
  const setShowRoadRules = useAppStore((s) => s.setShowRoadRules);
  const showBusCorridor = useAppStore((s) => s.showBusCorridor);
  const setShowBusCorridor = useAppStore((s) => s.setShowBusCorridor);
  const showCongestionOverlay = useAppStore((s) => s.showCongestionOverlay);
  const setShowCongestionOverlay = useAppStore((s) => s.setShowCongestionOverlay);
  const showStationMarkers = useAppStore((s) => s.showStationMarkers);
  const setShowStationMarkers = useAppStore((s) => s.setShowStationMarkers);
  const showControlHints = useAppStore((s) => s.showControlHints);
  const setShowControlHints = useAppStore((s) => s.setShowControlHints);
  const selectedEdgeId = useAppStore((s) => s.selectedEdgeId);
  const selectedNodeId = useAppStore((s) => s.selectedNodeId);
  const selectedSignalState = useAppStore((s) => s.selectedSignalState);
  const stations = useAppStore((s) => s.stations);
  const selectedStationId = useAppStore((s) => s.selectedStationId);
  const selectEdge = useAppStore((s) => s.selectEdge);
  const selectNode = useAppStore((s) => s.selectNode);
  const selectStation = useAppStore((s) => s.selectStation);
  const focusPoint = useAppStore((s) => s.focusPoint);
  const jumpToPreset = useAppStore((s) => s.jumpToPreset);
  const resetCamera = useAppStore((s) => s.resetCamera);
  const stepStreetCamera = useAppStore((s) => s.stepStreetCamera);
  const setHeldMove = useAppStore((s) => s.setHeldMove);

  const simRunning = useAppStore((s) => s.simRunning);
  const toggleSimRunning = useAppStore((s) => s.toggleSimRunning);
  const simSpeed = useAppStore((s) => s.simSpeed);
  const setSimSpeed = useAppStore((s) => s.setSimSpeed);
  const cycleSimSpeed = useAppStore((s) => s.cycleSimSpeed);
  const maxVehicles = useAppStore((s) => s.maxVehicles);
  const spawnRatePerMin = useAppStore((s) => s.spawnRatePerMin);
  const setSpawnRatePerMin = useAppStore((s) => s.setSpawnRatePerMin);
  const timeOfDay = useAppStore((s) => s.timeOfDay);
  const setTimeOfDay = useAppStore((s) => s.setTimeOfDay);
  const enableCurbParking = useAppStore((s) => s.enableCurbParking);
  const setEnableCurbParking = useAppStore((s) => s.setEnableCurbParking);
  const startBenchmark = useAppStore((s) => s.startBenchmark);
  const resetSim = useAppStore((s) => s.resetSim);
  const simMetrics = useAppStore((s) => s.simMetrics);
  const workerError = useAppStore((s) => s.workerError);
  const followedVehicleId = useAppStore((s) => s.followedVehicleId);
  const followedVehicleInfo = useAppStore((s) => s.followedVehicleInfo);
  const stopFollowing = useAppStore((s) => s.stopFollowing);
  const followedNotice = useAppStore((s) => s.followedNotice);
  const dismissFollowedNotice = useAppStore((s) => s.dismissFollowedNotice);

  const { network, buildings } = bundle;
  const stats = network.stats;
  const selectedEdge = selectedEdgeId
    ? (network.edges.find((e) => e.id === selectedEdgeId) ?? null)
    : null;
  const selectedNode = selectedNodeId
    ? (network.nodes.find((n) => n.id === selectedNodeId) ?? null)
    : null;
  const selectedStation = selectedStationId
    ? (stations.find((st) => st.id === selectedStationId) ?? null)
    : null;
  const selectedStationRoad = selectedStation
    ? (network.edges.find((e) => e.id === selectedStation.edgeId)?.name ?? null)
    : null;

  const avgSpeedKph = simMetrics ? simMetrics.avgSpeedMps * 3.6 : 0;
  const activeProfile = TIME_OF_DAY_PROFILES[timeOfDay];
  const lightSpawnRate = Math.max(40, Math.round(activeProfile.defaultSpawnRatePerMin * 0.5));
  const benchmarkSpawnRate = quality === "low" ? 600 : 1800;

  return (
    <div className="safe-hud-padding pointer-events-none fixed inset-0 z-20 flex flex-col justify-between sm:p-4">
      {/* Top Floating Bar */}
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div className="pointer-events-auto flex items-center gap-2 rounded-xl border border-border bg-card px-3 py-1.5 shadow-sm backdrop-blur-sm">
          <div className="flex flex-col">
            <h1 className="text-sm font-semibold leading-tight text-foreground">
              Naga Traffic Sandbox
            </h1>
            <span className="hidden text-xs text-muted-foreground sm:inline">
              M4 Local Traffic · Centro, Panganiban &amp; Magsaysay
            </span>
          </div>
          <Separator orientation="vertical" className="mx-1 h-7" />
          <div role="group" aria-label="Camera mode" className="flex items-center gap-1">
            <Button
              variant={cameraMode === "overview" ? "default" : "ghost"}
              aria-pressed={cameraMode === "overview"}
              onClick={() => setCameraMode("overview")}
              className="min-h-11 px-3 text-xs sm:text-sm"
            >
              <Compass data-icon="inline-start" aria-hidden="true" />
              Overview
            </Button>
            <Button
              variant={cameraMode === "street" ? "default" : "ghost"}
              aria-pressed={cameraMode === "street"}
              onClick={() => setCameraMode("street")}
              className="min-h-11 px-3 text-xs sm:text-sm"
            >
              <Eye data-icon="inline-start" aria-hidden="true" />
              Street
            </Button>
            {cameraMode === "follow" && followedVehicleId !== null && (
              <Button
                variant="secondary"
                onClick={stopFollowing}
                aria-label={`Following ${followedVehicleInfo?.typeLabel ?? "Vehicle"} #${followedVehicleId}, click to exit follow mode`}
                className="min-h-11 px-2.5 text-xs tabular-nums"
              >
                <Car data-icon="inline-start" aria-hidden="true" />
                <span className="hidden sm:inline">
                  {followedVehicleInfo ? `${followedVehicleInfo.typeLabel} ` : ""}
                </span>
                #{followedVehicleId}
                <X data-icon="inline-end" aria-hidden="true" />
              </Button>
            )}
          </div>
        </div>

        <div className="pointer-events-auto flex flex-wrap items-center gap-0.5 rounded-xl border border-border bg-card p-1 shadow-sm backdrop-blur-sm sm:gap-1 sm:p-1.5">
          <Button
            variant={simRunning ? "secondary" : "default"}
            size="icon"
            onClick={toggleSimRunning}
            aria-label={simRunning ? "Pause simulation (Space)" : "Play simulation (Space)"}
            title={simRunning ? "Pause (Space)" : "Play (Space)"}
            className="size-11"
          >
            {simRunning ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
          </Button>

          <Button
            variant="ghost"
            onClick={cycleSimSpeed}
            aria-label={`Simulation speed ${simSpeed}x, click to cycle`}
            title="Cycle simulation speed"
            className="min-h-11 min-w-11 px-1.5 text-xs font-medium tabular-nums sm:px-2"
          >
            {simSpeed}x
          </Button>

          <Button
            variant="ghost"
            size="icon"
            onClick={resetSim}
            aria-label="Reset simulation to 00:00"
            title="Reset traffic to t = 0"
            className="size-11"
          >
            <TimerReset aria-hidden="true" />
          </Button>

          <Separator orientation="vertical" className="mx-0.5 hidden h-6 sm:block" />

          <div
            aria-label="Frames per second"
            className="tabular-nums hidden min-h-11 items-center gap-1.5 rounded-md bg-secondary px-2.5 text-xs font-medium text-foreground sm:flex"
          >
            <Gauge className="size-3.5 text-muted-foreground" aria-hidden="true" />
            <span>{fps > 0 ? `${fps} FPS` : "-- FPS"}</span>
          </div>

          <Button
            variant="ghost"
            size="icon"
            onClick={() => resetCamera()}
            aria-label="Reset camera view (R)"
            title="Reset camera (R)"
            className="size-11"
          >
            <RotateCcw aria-hidden="true" />
          </Button>

          <Button
            variant={quality === "low" ? "secondary" : "ghost"}
            onClick={toggleQuality}
            aria-label={
              quality === "low" ? "Switch to normal quality" : "Switch to low quality phone mode"
            }
            className="min-h-11 px-1.5 text-xs sm:px-2.5"
          >
            <span className="sm:hidden">{quality === "low" ? "Low Q" : "Norm Q"}</span>
            <span className="hidden sm:inline">{quality === "low" ? "Low Q" : "Normal Q"}</span>
          </Button>

          <Button
            variant="ghost"
            size="icon"
            onClick={toggleTheme}
            aria-label={theme === "light" ? "Switch to dark theme" : "Switch to light theme"}
            title={theme === "light" ? "Dark theme" : "Light theme"}
            className="size-11"
          >
            {theme === "light" ? <Moon aria-hidden="true" /> : <Sun aria-hidden="true" />}
          </Button>

          <Button
            variant="ghost"
            size="icon"
            onClick={toggleInspector}
            aria-label={inspectorOpen ? "Hide inspector panel" : "Show inspector panel"}
            aria-expanded={inspectorOpen}
            className="size-11"
          >
            {inspectorOpen ? (
              <PanelRightClose aria-hidden="true" />
            ) : (
              <PanelRightOpen aria-hidden="true" />
            )}
          </Button>
        </div>
      </header>

      {/* Worker error banner */}
      {workerError && (
        <div className="pointer-events-auto mx-auto mt-1.5 w-full max-w-xl">
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--danger-border)] bg-[var(--danger-bg)] px-3 py-1.5 text-xs text-[var(--danger-fg)] shadow-sm"
          >
            <span className="flex items-center gap-1.5 font-medium">
              <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
              Traffic engine error: {workerError}
            </span>
            <Button size="sm" onClick={resetSim} className="min-h-11 px-3 text-xs">
              Reset simulation
            </Button>
          </div>
        </div>
      )}

      {/* Slow-phone automatic Low-Quality suggestion banner */}
      {suggestLowQuality && (
        <div className="pointer-events-auto mx-auto mt-1.5 w-full max-w-xl">
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--warning-border)] bg-[var(--warning-bg)] px-3 py-1.5 text-xs text-[var(--warning-fg)] shadow-sm"
          >
            <span className="font-medium">
              Low frame rate (&lt;20 FPS). Switch to Low Quality (300-car cap, shadows off, small
              buildings hidden).
            </span>
            <div className="flex items-center gap-1.5">
              <Button size="sm" onClick={() => setQuality("low")} className="min-h-11 px-3 text-xs">
                Enable Low Quality
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={dismissLowQualityPrompt}
                className="min-h-11 px-2.5 text-xs text-[var(--warning-fg)]"
              >
                Dismiss
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Middle area: Desktop side drawer OR Mobile collapsible bottom sheet */}
      <div className="relative flex flex-1 items-end justify-between gap-2 overflow-hidden py-2 md:items-start md:justify-end">
        {/* Street-level directional pan pad */}
        {cameraMode === "street" && (
          <div
            aria-label="Street view movement controls"
            className={cn(
              "pointer-events-auto grid select-none touch-none grid-cols-3 gap-1 self-end rounded-xl border border-border bg-card p-1.5 shadow-sm backdrop-blur-sm md:mr-auto",
              inspectorOpen && "hidden md:grid",
            )}
          >
            <div />
            <Button
              variant="secondary"
              size="icon"
              onPointerDown={(e) => {
                e.preventDefault();
                e.currentTarget.setPointerCapture(e.pointerId);
                setHeldMove(1, 0);
              }}
              onPointerUp={() => setHeldMove(0, 0)}
              onPointerLeave={() => setHeldMove(0, 0)}
              onPointerCancel={() => setHeldMove(0, 0)}
              onLostPointerCapture={() => setHeldMove(0, 0)}
              onClick={(e) => {
                if (e.detail === 0) stepStreetCamera(12, 0);
              }}
              aria-label="Move forward"
              className="size-11"
            >
              <ArrowUp aria-hidden="true" />
            </Button>
            <div />
            <Button
              variant="secondary"
              size="icon"
              onPointerDown={(e) => {
                e.preventDefault();
                e.currentTarget.setPointerCapture(e.pointerId);
                setHeldMove(0, -1);
              }}
              onPointerUp={() => setHeldMove(0, 0)}
              onPointerLeave={() => setHeldMove(0, 0)}
              onPointerCancel={() => setHeldMove(0, 0)}
              onLostPointerCapture={() => setHeldMove(0, 0)}
              onClick={(e) => {
                if (e.detail === 0) stepStreetCamera(0, -12);
              }}
              aria-label="Pan left"
              className="size-11"
            >
              <ArrowLeft aria-hidden="true" />
            </Button>
            <Button
              variant="secondary"
              size="icon"
              onPointerDown={(e) => {
                e.preventDefault();
                e.currentTarget.setPointerCapture(e.pointerId);
                setHeldMove(-1, 0);
              }}
              onPointerUp={() => setHeldMove(0, 0)}
              onPointerLeave={() => setHeldMove(0, 0)}
              onPointerCancel={() => setHeldMove(0, 0)}
              onLostPointerCapture={() => setHeldMove(0, 0)}
              onClick={(e) => {
                if (e.detail === 0) stepStreetCamera(-12, 0);
              }}
              aria-label="Move backward"
              className="size-11"
            >
              <ArrowDown aria-hidden="true" />
            </Button>
            <Button
              variant="secondary"
              size="icon"
              onPointerDown={(e) => {
                e.preventDefault();
                e.currentTarget.setPointerCapture(e.pointerId);
                setHeldMove(0, 1);
              }}
              onPointerUp={() => setHeldMove(0, 0)}
              onPointerLeave={() => setHeldMove(0, 0)}
              onPointerCancel={() => setHeldMove(0, 0)}
              onLostPointerCapture={() => setHeldMove(0, 0)}
              onClick={(e) => {
                if (e.detail === 0) stepStreetCamera(0, 12);
              }}
              aria-label="Pan right"
              className="size-11"
            >
              <ArrowRight aria-hidden="true" />
            </Button>
          </div>
        )}

        {inspectorOpen && (
          <aside
            aria-label="Traffic simulation telemetry and inspector"
            className={cn(
              "inspector-scroll pointer-events-auto flex max-h-[42vh] w-full flex-col gap-2.5 overflow-y-auto rounded-xl border border-border bg-card p-3 shadow-sm backdrop-blur-sm",
              "md:max-h-[calc(100vh-8.5rem)] md:w-80",
            )}
          >
            {followedNotice && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-secondary/60 px-2.5 py-1.5 text-xs">
                <span>{followedNotice}</span>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={dismissFollowedNotice}
                  aria-label="Dismiss arrival notice"
                  className="size-11 shrink-0"
                >
                  <X aria-hidden="true" />
                </Button>
              </div>
            )}

            {followedVehicleInfo && (
              <FollowedVehicleCard info={followedVehicleInfo} onStop={stopFollowing} />
            )}
            {selectedStation && (
              <SelectedStationCard
                station={selectedStation}
                roadName={selectedStationRoad}
                onFocus={() => focusPoint(selectedStation.x, selectedStation.y)}
                onClear={() => selectStation(null)}
              />
            )}
            {selectedEdge && (
              <SelectedRoadCard
                edge={selectedEdge}
                hasStation={stations.some((st) => st.edgeId === selectedEdge.id)}
                onClear={() => selectEdge(null)}
              />
            )}
            {selectedNode && (
              <SelectedSignalCard
                node={selectedNode}
                liveState={selectedSignalState}
                onClear={() => selectNode(null)}
              />
            )}

            {/* Live Traffic Telemetry & Playback */}
            <section className="flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  <Activity className="size-3.5" aria-hidden="true" />
                  Live traffic
                </div>
                <span className="tabular-nums text-xs text-muted-foreground sm:hidden">
                  {fps > 0 ? `${fps} FPS` : "-- FPS"}
                </span>
              </div>

              <dl className="grid grid-cols-2 gap-2 text-xs">
                <div className="rounded-md border border-border bg-secondary/40 p-2">
                  <dt className="text-muted-foreground">Sim clock</dt>
                  <dd className="tabular-nums font-semibold">
                    {simMetrics ? formatSimClock(simMetrics.simTimeSec) : "00:00"}{" "}
                    <span className="font-normal text-muted-foreground">
                      · {simRunning ? `${simSpeed}x` : "Paused"}
                    </span>
                  </dd>
                </div>
                <div className="rounded-md border border-border bg-secondary/40 p-2">
                  <dt className="text-muted-foreground">Active / cap</dt>
                  <dd className="tabular-nums font-semibold">
                    {simMetrics ? simMetrics.activeCount : 0} / {maxVehicles}
                    {simMetrics && simMetrics.activeCount > maxVehicles && (
                      <span className="block font-normal text-[var(--warning-fg)]">
                        Draining to {maxVehicles} cap
                      </span>
                    )}
                    {simMetrics && simMetrics.queuedDemand > 0 && (
                      <span className="block font-normal text-muted-foreground">
                        +{simMetrics.queuedDemand} queued
                      </span>
                    )}
                  </dd>
                </div>
                <div className="rounded-md border border-border bg-secondary/40 p-2">
                  <dt className="text-muted-foreground">Avg speed</dt>
                  <dd className="tabular-nums font-semibold">{avgSpeedKph.toFixed(1)} km/h</dd>
                </div>
                <div className="rounded-md border border-border bg-secondary/40 p-2">
                  <dt className="text-muted-foreground">Arrived / stopped</dt>
                  <dd className="tabular-nums font-semibold">
                    {simMetrics ? simMetrics.totalArrived : 0}{" "}
                    <span className="font-normal text-muted-foreground">
                      / {simMetrics ? simMetrics.stoppedCount : 0}
                    </span>
                  </dd>
                </div>
              </dl>

              <div role="group" aria-label="Playback speed" className="grid grid-cols-5 gap-1">
                {SIM_SPEEDS.map((spd) => (
                  <Button
                    key={spd}
                    variant={simSpeed === spd ? "default" : "outline"}
                    aria-pressed={simSpeed === spd}
                    onClick={() => setSimSpeed(spd)}
                    className="min-h-11 px-1 text-xs font-medium tabular-nums"
                  >
                    {spd}x
                  </Button>
                ))}
              </div>

              {/* Time-of-day POI demand & fleet profile */}
              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span className="inline-flex items-center gap-1 font-medium">
                    <Clock className="size-3.5" aria-hidden="true" />
                    Time of day
                  </span>
                  <span className="truncate">{activeProfile.clockHint}</span>
                </div>
                <div
                  role="group"
                  aria-label="Time of day profile"
                  className="grid grid-cols-4 gap-1"
                >
                  {TIME_OF_DAY_LIST.map((prof) => (
                    <Button
                      key={prof.id}
                      variant={timeOfDay === prof.id ? "default" : "outline"}
                      aria-pressed={timeOfDay === prof.id}
                      onClick={() => setTimeOfDay(prof.id)}
                      className="min-h-11 px-1 text-xs font-medium tabular-nums"
                      title={`${prof.label} (${prof.clockHint})`}
                    >
                      {TIME_SHORT_LABELS[prof.id] ?? prof.label}
                    </Button>
                  ))}
                </div>
              </div>

              <div
                role="group"
                aria-label="Traffic demand preset"
                className="grid grid-cols-3 gap-1"
              >
                <Button
                  variant={spawnRatePerMin === lightSpawnRate ? "secondary" : "outline"}
                  aria-pressed={spawnRatePerMin === lightSpawnRate}
                  onClick={() => setSpawnRatePerMin(lightSpawnRate)}
                  className="min-h-11 px-2 text-xs font-medium"
                >
                  Light
                </Button>
                <Button
                  variant={
                    spawnRatePerMin === activeProfile.defaultSpawnRatePerMin
                      ? "secondary"
                      : "outline"
                  }
                  aria-pressed={spawnRatePerMin === activeProfile.defaultSpawnRatePerMin}
                  onClick={() => setSpawnRatePerMin(activeProfile.defaultSpawnRatePerMin)}
                  className="min-h-11 px-2 text-xs font-medium"
                >
                  Default
                </Button>
                <Button
                  variant={spawnRatePerMin >= 600 ? "secondary" : "outline"}
                  aria-pressed={spawnRatePerMin >= 600}
                  onClick={() => startBenchmark(benchmarkSpawnRate)}
                  className="min-h-11 px-2 text-xs font-medium"
                >
                  {quality === "low" ? "300 Bench" : "1k Bench"}
                </Button>
              </div>

              {/* Live 6-class Naga fleet breakdown */}
              <div className="flex flex-col gap-1.5 rounded-md border border-border bg-secondary/30 p-2 text-xs">
                <div className="grid grid-cols-3 gap-x-2 gap-y-1">
                  <span className="inline-flex items-center justify-between gap-1">
                    <span className="inline-flex items-center gap-1 text-muted-foreground">
                      <span className="size-2 rounded-full bg-[#2563eb]" /> Cars
                    </span>
                    <span className="tabular-nums font-medium">
                      {simMetrics?.fleetCounts.car ?? 0}
                    </span>
                  </span>
                  <span className="inline-flex items-center justify-between gap-1">
                    <span className="inline-flex items-center gap-1 text-muted-foreground">
                      <span className="size-2 rounded-full bg-[#f59e0b]" /> Moto
                    </span>
                    <span className="tabular-nums font-medium">
                      {simMetrics?.fleetCounts.motorcycle ?? 0}
                    </span>
                  </span>
                  <span className="inline-flex items-center justify-between gap-1">
                    <span className="inline-flex items-center gap-1 text-muted-foreground">
                      <span className="size-2 rounded-full bg-[#dc2626] ring-1 ring-[#facc15]" />{" "}
                      Jeep
                    </span>
                    <span className="tabular-nums font-medium">
                      {simMetrics?.fleetCounts.jeepney ?? 0}
                    </span>
                  </span>
                  <span className="inline-flex items-center justify-between gap-1">
                    <span className="inline-flex items-center gap-1 text-muted-foreground">
                      <span className="size-2 rounded-full bg-[#eab308]" /> Trike
                    </span>
                    <span className="tabular-nums font-medium">
                      {simMetrics?.fleetCounts.tricycle ?? 0}
                    </span>
                  </span>
                  <span className="inline-flex items-center justify-between gap-1">
                    <span className="inline-flex items-center gap-1 text-muted-foreground">
                      <span className="size-2 rounded-full bg-[#16a34a]" /> E-Trike
                    </span>
                    <span className="tabular-nums font-medium">
                      {simMetrics?.fleetCounts.etrike ?? 0}
                    </span>
                  </span>
                  <span className="inline-flex items-center justify-between gap-1">
                    <span className="inline-flex items-center gap-1 text-muted-foreground">
                      <span className="size-2 rounded-full bg-[#991b1b]" /> Bus
                    </span>
                    <span className="tabular-nums font-medium">
                      {simMetrics?.fleetCounts.bus ?? 0}
                    </span>
                  </span>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-1 border-t border-border/60 pt-1 text-[11px] tabular-nums text-muted-foreground">
                  <span>Filtering: {simMetrics?.filteringCount ?? 0}</span>
                  <span>Boarding: {simMetrics?.loadingCount ?? 0}</span>
                  <span>Curb stops: {simMetrics?.parkedObstacleCount ?? 0}</span>
                </div>
              </div>

              {/* Live traffic congestion color filter + color-blind-safe legend */}
              <div className="flex flex-col gap-1.5 rounded-md border border-border bg-secondary/30 p-2 text-xs">
                <Button
                  variant={showCongestionOverlay ? "secondary" : "outline"}
                  aria-pressed={showCongestionOverlay}
                  onClick={() => setShowCongestionOverlay(!showCongestionOverlay)}
                  className="min-h-11 justify-between px-2.5 text-xs font-medium"
                >
                  <span>Live road traffic colors</span>
                  <Badge variant={showCongestionOverlay ? "default" : "outline"}>
                    {showCongestionOverlay ? "On" : "Off"}
                  </Badge>
                </Button>
                <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-muted-foreground">
                  <span className="inline-flex items-center gap-1">
                    <span className="size-2 rounded-full bg-[#14b8a6]" /> Free
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="size-2 rounded-full bg-[#f59e0b]" /> Moderate
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="size-2 rounded-full bg-[#fb923c]" /> Heavy
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="size-2 rounded-full bg-[#f43f5e]" /> Jam
                  </span>
                </div>
              </div>

              {!followedVehicleInfo && !selectedStation && !selectedEdge && !selectedNode && (
                <p className="text-xs text-muted-foreground">
                  Click any vehicle to follow it, or click a road, traffic light, or station bay to
                  inspect details.
                </p>
              )}
            </section>

            <Separator />

            {/* Landmarks */}
            <section className="flex flex-col gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                <MapPin className="size-3.5" aria-hidden="true" />
                Naga landmarks
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {NAGA_LANDMARKS.map((lm) => (
                  <Button
                    key={lm.id}
                    variant="outline"
                    onClick={() => jumpToPreset(lm)}
                    className="min-h-11 justify-start truncate px-2.5 text-left text-xs"
                    title={lm.description}
                  >
                    <span className="truncate">{lm.label}</span>
                  </Button>
                ))}
              </div>
            </section>

            <Separator />

            {/* Layers */}
            <section className="flex flex-col gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                <Layers className="size-3.5" aria-hidden="true" />
                Map layers
              </div>
              <div className="flex flex-col gap-1.5">
                <Button
                  variant={showRoadRules ? "secondary" : "outline"}
                  aria-pressed={showRoadRules}
                  onClick={() => setShowRoadRules(!showRoadRules)}
                  className="min-h-11 justify-between px-3 text-xs"
                >
                  <span>One-way arrows &amp; road signs</span>
                  <Badge variant={showRoadRules ? "default" : "outline"}>
                    {showRoadRules ? "On" : "Off"}
                  </Badge>
                </Button>
                <Button
                  variant={showBusCorridor ? "secondary" : "outline"}
                  aria-pressed={showBusCorridor}
                  onClick={() => setShowBusCorridor(!showBusCorridor)}
                  className="min-h-11 justify-between px-3 text-xs"
                >
                  <span>CBD Bus corridor overlay</span>
                  <Badge variant={showBusCorridor ? "default" : "outline"}>
                    {showBusCorridor ? "On" : "Off"}
                  </Badge>
                </Button>
                <Button
                  variant={enableCurbParking ? "secondary" : "outline"}
                  aria-pressed={enableCurbParking}
                  onClick={() => setEnableCurbParking(!enableCurbParking)}
                  className="min-h-11 justify-between px-3 text-xs"
                >
                  <span>Curbside parked cars</span>
                  <Badge variant={enableCurbParking ? "default" : "outline"}>
                    {enableCurbParking ? "On" : "Off"}
                  </Badge>
                </Button>
                <Button
                  variant={showStationMarkers ? "secondary" : "outline"}
                  aria-pressed={showStationMarkers}
                  onClick={() => setShowStationMarkers(!showStationMarkers)}
                  className="min-h-11 justify-between px-3 text-xs"
                >
                  <span>Standby bays ({Math.max(0, stations.length - 1)} + CBD)</span>
                  <Badge variant={showStationMarkers ? "default" : "outline"}>
                    {showStationMarkers ? "On" : "Off"}
                  </Badge>
                </Button>
                <Button
                  variant={showSignalMarkers ? "secondary" : "outline"}
                  aria-pressed={showSignalMarkers}
                  onClick={() => setShowSignalMarkers(!showSignalMarkers)}
                  className="min-h-11 justify-between px-3 text-xs"
                >
                  <span>
                    Traffic signals ({stats.osmSignalCount} OSM · {stats.estimatedSignalCount} est.)
                  </span>
                  <Badge variant={showSignalMarkers ? "default" : "outline"}>
                    {showSignalMarkers ? "On" : "Off"}
                  </Badge>
                </Button>
                <Button
                  variant={showContextRoads ? "secondary" : "outline"}
                  aria-pressed={showContextRoads}
                  onClick={() => setShowContextRoads(!showContextRoads)}
                  className="min-h-11 justify-between px-3 text-xs"
                >
                  <span>Outer backdrop streets ({stats.contextRoadCount})</span>
                  <Badge variant={showContextRoads ? "default" : "outline"}>
                    {showContextRoads ? "On" : "Off"}
                  </Badge>
                </Button>
              </div>
            </section>

            <Separator />

            {/* Data transparency summary */}
            <section className="flex flex-col gap-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                OSM coverage &amp; defaults
              </p>
              <dl className="grid grid-cols-2 gap-2 text-xs">
                <div className="rounded-md border border-border bg-secondary/40 p-2">
                  <dt className="text-muted-foreground">Sim road links</dt>
                  <dd className="tabular-nums font-semibold">{stats.edgeCount}</dd>
                </div>
                <div className="rounded-md border border-border bg-secondary/40 p-2">
                  <dt className="text-muted-foreground">Buildings shown</dt>
                  <dd className="tabular-nums font-semibold">
                    {renderedBuildings.toLocaleString()} / {buildings.totalCount.toLocaleString()}
                  </dd>
                </div>
                <div className="rounded-md border border-border bg-secondary/40 p-2">
                  <dt className="text-muted-foreground">Estimated lanes</dt>
                  <dd className="tabular-nums font-semibold">
                    {Math.round((100 * stats.estimatedLanesEdges) / Math.max(1, stats.edgeCount))}%
                  </dd>
                </div>
                <div className="rounded-md border border-border bg-secondary/40 p-2">
                  <dt className="text-muted-foreground">Trip POIs</dt>
                  <dd className="tabular-nums font-semibold">{stats.poiCount}</dd>
                </div>
              </dl>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-1">
                  <span className="inline-block size-2.5 rounded-full bg-[#10b981]" /> Green P1
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="inline-block size-2.5 rounded-full bg-[#06b6d4]" /> Green P2
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="inline-block size-2.5 rounded-full bg-[#f59e0b]" /> Yellow
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="inline-block size-2.5 rounded-full bg-[#ef4444]" /> All-red
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="inline-block size-2.5 rounded-sm bg-[#38bdf8]" /> One-way arrow
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="inline-block size-2.5 rounded-full bg-[#dc2626] ring-1 ring-white" />{" "}
                  No-entry
                </span>
              </div>
            </section>
          </aside>
        )}
      </div>

      {/* Bottom Footer: Camera hints left, OSM ODbL attribution + disclaimer right */}
      <footer className="flex flex-wrap items-end justify-between gap-2">
        <div className="pointer-events-auto flex items-center gap-1.5">
          {showControlHints ? (
            <div className="flex items-center gap-1 rounded-lg border border-border bg-card py-0.5 pl-2.5 pr-0.5 text-xs text-muted-foreground shadow-sm backdrop-blur-sm">
              <span className="hidden sm:inline">
                {cameraMode === "street"
                  ? "Drag to look · WASD/arrows pan & strafe · Space play/pause · R reset"
                  : cameraMode === "follow"
                    ? "Drag to orbit car · WASD or Esc stop following · Space play/pause"
                    : "Drag orbit · WASD pan · Click car to follow · Space play/pause · R reset"}
              </span>
              <span className="sm:hidden">
                {cameraMode === "street"
                  ? "Drag to look · Hold arrows to move"
                  : cameraMode === "follow"
                    ? "Drag to orbit car · Tap #Car to exit"
                    : "1-finger orbit · Tap car to follow"}
              </span>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => setShowControlHints(false)}
                aria-label="Hide camera control hints"
                className="size-11 shrink-0"
              >
                <X aria-hidden="true" />
              </Button>
            </div>
          ) : (
            <Button
              variant="outline"
              size="icon"
              onClick={() => setShowControlHints(true)}
              aria-label="Show camera control hints"
              className="size-11 bg-card shadow-sm"
            >
              <HelpCircle aria-hidden="true" />
            </Button>
          )}
        </div>

        <div className="pointer-events-auto flex flex-wrap items-center gap-x-2.5 gap-y-1 rounded-lg border border-border bg-card px-3 py-1.5 text-xs text-muted-foreground shadow-sm backdrop-blur-sm">
          <span>Learning simulation only, not a real-world traffic forecast.</span>
          <span aria-hidden="true">·</span>
          <a
            href="https://www.openstreetmap.org/copyright"
            target="_blank"
            rel="noreferrer"
            className="font-medium text-foreground underline underline-offset-2 hover:text-primary"
          >
            © OpenStreetMap contributors (ODbL)
          </a>
        </div>
      </footer>
    </div>
  );
}
