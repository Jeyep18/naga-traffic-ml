import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Compass,
  Eye,
  Gauge,
  HelpCircle,
  Layers,
  MapPin,
  Moon,
  PanelRightClose,
  PanelRightOpen,
  RotateCcw,
  Sun,
  X,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import type { DistrictBundle, EdgeData, NodeData } from "@/data/schemas";
import { cn } from "@/lib/utils";
import { NAGA_LANDMARKS, useAppStore } from "@/store/useAppStore";

interface HudOverlayProps {
  bundle: DistrictBundle;
  renderedBuildings: number;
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

function SelectedRoadCard({ edge, onClear }: { edge: EdgeData; onClear: () => void }) {
  const speedKph = Math.round(edge.maxSpeedMps * 3.6);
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

function SelectedSignalCard({ node, onClear }: { node: NodeData; onClear: () => void }) {
  const phases = node.signalConfig?.phases ?? [];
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
      {phases.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>Phase timings</span>
            <ProvenanceBadge source={node.signalConfig?.timingSource ?? "estimated"} />
          </div>
          {phases.map((p) => (
            <div
              key={p.id}
              className="flex items-center justify-between rounded-md border border-border bg-card px-2.5 py-1.5 text-xs"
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
  const showControlHints = useAppStore((s) => s.showControlHints);
  const setShowControlHints = useAppStore((s) => s.setShowControlHints);
  const selectedEdgeId = useAppStore((s) => s.selectedEdgeId);
  const selectedNodeId = useAppStore((s) => s.selectedNodeId);
  const selectEdge = useAppStore((s) => s.selectEdge);
  const selectNode = useAppStore((s) => s.selectNode);
  const jumpToPreset = useAppStore((s) => s.jumpToPreset);
  const resetCamera = useAppStore((s) => s.resetCamera);
  const stepStreetCamera = useAppStore((s) => s.stepStreetCamera);
  const setHeldMove = useAppStore((s) => s.setHeldMove);

  const { network, buildings } = bundle;
  const stats = network.stats;
  const selectedEdge = selectedEdgeId
    ? (network.edges.find((e) => e.id === selectedEdgeId) ?? null)
    : null;
  const selectedNode = selectedNodeId
    ? (network.nodes.find((n) => n.id === selectedNodeId) ?? null)
    : null;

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
              M1 World · Centro, Panganiban &amp; Magsaysay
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
          </div>
        </div>

        <div className="pointer-events-auto flex items-center gap-1.5 rounded-xl border border-border bg-card p-1.5 shadow-sm backdrop-blur-sm">
          <div
            aria-label="Frames per second"
            className="tabular-nums flex min-h-11 items-center gap-1.5 rounded-md bg-secondary px-2.5 text-xs font-medium text-foreground"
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
            className="min-h-11 px-2.5 text-xs"
          >
            {quality === "low" ? "Low Q" : "Normal Q"}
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

      {/* Slow-phone automatic Low-Quality suggestion banner (compact 1-row bar) */}
      {suggestLowQuality && (
        <div className="pointer-events-auto mx-auto mt-1.5 w-full max-w-xl">
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--warning-border)] bg-[var(--warning-bg)] px-3 py-1.5 text-xs text-[var(--warning-fg)] shadow-sm"
          >
            <span className="font-medium">
              Low frame rate (&lt;20 FPS). Switch to Low Quality to hide small buildings and
              shadows.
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
        {/* Street-level directional pan pad (tap or press-and-hold; left/right strafe relative to view) */}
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
            aria-label="District inspector and navigation"
            className={cn(
              "inspector-scroll pointer-events-auto flex max-h-[42vh] w-full flex-col gap-2.5 overflow-y-auto rounded-xl border border-border bg-card p-3 shadow-sm backdrop-blur-sm",
              "md:max-h-[calc(100vh-8.5rem)] md:w-80",
            )}
          >
            {selectedEdge && (
              <SelectedRoadCard edge={selectedEdge} onClear={() => selectEdge(null)} />
            )}
            {selectedNode && (
              <SelectedSignalCard node={selectedNode} onClear={() => selectNode(null)} />
            )}
            {!selectedEdge && !selectedNode && (
              <p className="text-xs text-muted-foreground">
                Click or tap any simulated road or signal pillar to inspect its OSM tags vs
                estimated defaults.
              </p>
            )}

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
                  variant={showSignalMarkers ? "secondary" : "outline"}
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
                  <dt className="text-muted-foreground">POIs (for M4)</dt>
                  <dd className="tabular-nums font-semibold">{stats.poiCount}</dd>
                </div>
              </dl>
              <div className="flex items-center gap-3 text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-1">
                  <span className="inline-block size-2.5 rounded-full bg-[#0f766e]" /> OSM signal
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="inline-block size-2.5 rounded-full bg-[#b45309]" /> Estimated
                  signal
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
                  ? "Drag to look · WASD/arrows pan & strafe · Q/E turn · R reset"
                  : "Drag to orbit · WASD/arrows pan · Q/E turn · Scroll zoom · R reset"}
              </span>
              <span className="sm:hidden">
                {cameraMode === "street"
                  ? "Drag to look · Hold arrows to pan & strafe"
                  : "1-finger orbit · 2-finger pan & zoom"}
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
