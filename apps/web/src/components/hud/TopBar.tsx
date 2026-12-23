import { Car, Compass, Eye, Layers, Lightbulb, MapPin, RotateCcw, Settings, X } from "lucide-react";

import { Bar, Choice, Fact, MenuHeading, SwitchRow } from "@/components/hud/parts";
import { Button } from "@/components/ui/button";
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { DistrictBundle } from "@/data/schemas";
import { TRAFFIC_RAMP } from "@/scene/trafficColors";
import { NAGA_LANDMARKS, useAppStore } from "@/store/useAppStore";

const LEGEND_STYLE = {
  background: `linear-gradient(to right, ${TRAFFIC_RAMP.map((s) => s.hex).join(", ")})`,
};

const SHORTCUTS = [
  ["Drag", "Turn the view"],
  ["Right-drag", "Move the map"],
  ["W A S D or arrows", "Move"],
  ["Q and E", "Rotate"],
  ["+ and -", "Zoom"],
  ["1 and 2", "City or street view"],
  ["Space", "Play or pause"],
  ["R", "Reset the view"],
  ["Esc", "Stop following"],
  ["Ctrl+Z", "Undo"],
] as const;

function PlacesMenu() {
  const jumpTo = useAppStore((s) => s.jumpToPreset);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" aria-label="Places" className="min-h-11 min-w-11 px-2 sm:px-3">
          <MapPin aria-hidden="true" />
          <span className="hidden sm:inline">Places</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 p-1.5">
        <ul>
          {NAGA_LANDMARKS.map((lm) => (
            <li key={lm.id}>
              <PopoverClose asChild>
                <Button
                  variant="ghost"
                  onClick={() => jumpTo(lm)}
                  className="h-auto min-h-12 w-full justify-start px-2.5 py-1.5 text-left whitespace-normal"
                >
                  <span className="flex flex-col">
                    <span>{lm.label}</span>
                    <span className="text-xs font-normal text-muted-foreground">
                      {lm.description}
                    </span>
                  </span>
                </Button>
              </PopoverClose>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

function LayersMenu({ bundle }: { bundle: DistrictBundle }) {
  const s = useAppStore();
  const { stats } = bundle.network;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" aria-label="Map layers" className="min-h-11 min-w-11 px-2 sm:px-3">
          <Layers aria-hidden="true" />
          <span className="hidden sm:inline">Layers</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end">
        <MenuHeading>Map layers</MenuHeading>
        <SwitchRow
          label="Traffic colors"
          checked={s.showCongestionOverlay}
          onChange={s.setShowCongestionOverlay}
        />
        <div className="mb-2">
          <div aria-hidden="true" className="h-2 rounded-full" style={LEGEND_STYLE} />
          <div className="mt-1 flex justify-between text-xs text-muted-foreground">
            {TRAFFIC_RAMP.map((stop) => (
              <span key={stop.label}>{stop.label}</span>
            ))}
          </div>
        </div>
        <SwitchRow
          label="Traffic lights"
          hint={`${stats.osmSignalCount} mapped, ${stats.estimatedSignalCount} estimated`}
          checked={s.showSignalMarkers}
          onChange={s.setShowSignalMarkers}
        />
        <SwitchRow
          label="One-way arrows and signs"
          checked={s.showRoadRules}
          onChange={s.setShowRoadRules}
        />
        <SwitchRow
          label="Tricycle stations and bus terminal"
          hint="Yellow official, teal informal, red bus"
          checked={s.showStationMarkers}
          onChange={s.setShowStationMarkers}
        />
        <SwitchRow label="Bus route" checked={s.showBusCorridor} onChange={s.setShowBusCorridor} />
      </PopoverContent>
    </Popover>
  );
}

function SuggestionsButton() {
  const open = useAppStore((s) => s.tour !== null);
  const openSuggestions = useAppStore((s) => s.openSuggestions);
  const closeTour = useAppStore((s) => s.closeTour);
  return (
    <Button
      variant={open ? "secondary" : "ghost"}
      aria-pressed={open}
      aria-label="AI suggestions"
      onClick={open ? closeTour : openSuggestions}
      className="min-h-11 min-w-11 px-2 sm:px-3"
    >
      <Lightbulb aria-hidden="true" />
      <span className="hidden sm:inline">AI suggestions</span>
    </Button>
  );
}

function SettingsMenu({
  bundle,
  renderedBuildings,
}: {
  bundle: DistrictBundle;
  renderedBuildings: number;
}) {
  const theme = useAppStore((s) => s.theme);
  const setTheme = useAppStore((s) => s.setTheme);
  const quality = useAppStore((s) => s.quality);
  const setQuality = useAppStore((s) => s.setQuality);
  const fps = useAppStore((s) => s.fps);
  const openTutorial = useAppStore((s) => s.openTutorial);
  const { stats } = bundle.network;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Settings"
          title="Settings"
          className="size-11"
        >
          <Settings aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="flex flex-col gap-3">
        <MenuHeading>Light</MenuHeading>
        <Choice
          label="Day or night"
          value={theme}
          onChange={setTheme}
          options={[
            { value: "light", label: "Day" },
            { value: "dark", label: "Night" },
          ]}
        />
        <div className="flex items-baseline justify-between">
          <MenuHeading>Graphics</MenuHeading>
          <span className="text-xs tabular-nums text-muted-foreground">
            {fps > 0 ? `${fps} frames per second` : "Measuring"}
          </span>
        </div>
        <Choice
          label="Graphics quality"
          value={quality}
          onChange={setQuality}
          options={[
            { value: "normal", label: "Normal" },
            { value: "low", label: "Low, for phones" },
          ]}
        />
        <MenuHeading>Controls</MenuHeading>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
          {SHORTCUTS.map(([keys, what]) => (
            <div key={keys} className="contents">
              <dt className="font-medium">{keys}</dt>
              <dd className="text-muted-foreground">{what}</dd>
            </div>
          ))}
        </dl>
        <PopoverClose asChild>
          <Button variant="outline" onClick={openTutorial} className="min-h-11">
            Start the tutorial
          </Button>
        </PopoverClose>
        <MenuHeading>About the map</MenuHeading>
        <dl>
          <Fact label="Roads with traffic">{stats.edgeCount.toLocaleString()}</Fact>
          <Fact label="Buildings drawn">
            {renderedBuildings.toLocaleString()} of {bundle.buildings.totalCount.toLocaleString()}
          </Fact>
          <Fact label="Lane counts estimated">
            {Math.round((100 * stats.estimatedLanesEdges) / Math.max(1, stats.edgeCount))}%
          </Fact>
          <Fact label="Trip destinations">{stats.poiCount}</Fact>
        </dl>
        <p className="text-xs text-pretty text-muted-foreground">
          Building outlines come from OpenStreetMap. Facades, most heights, trees, sidewalks and
          landmark shapes are estimates.
        </p>
      </PopoverContent>
    </Popover>
  );
}

export function TopBar({
  bundle,
  renderedBuildings,
}: {
  bundle: DistrictBundle;
  renderedBuildings: number;
}) {
  const mode = useAppStore((s) => s.cameraMode);
  const setMode = useAppStore((s) => s.setCameraMode);
  const resetCamera = useAppStore((s) => s.resetCamera);
  const vehicleId = useAppStore((s) => s.followedVehicleId);
  const vehicle = useAppStore((s) => s.followedVehicleInfo);
  const stopFollowing = useAppStore((s) => s.stopFollowing);

  return (
    <header className="flex items-start justify-between gap-2">
      <Bar>
        <h1 className="hidden px-2.5 text-sm font-semibold md:block">Naga Traffic Sandbox</h1>
        <h1 className="sr-only md:hidden">Naga Traffic Sandbox</h1>
        <PlacesMenu />
        <SuggestionsButton />
        {mode === "follow" && vehicleId !== null && (
          <Button
            variant="secondary"
            onClick={stopFollowing}
            aria-label={`Stop following ${vehicle?.typeLabel ?? "vehicle"} ${vehicleId}`}
            className="min-h-11 px-2.5 tabular-nums"
          >
            <Car aria-hidden="true" />
            <span className="hidden sm:inline">{vehicle?.typeLabel ?? "Vehicle"}</span>
            <X aria-hidden="true" />
          </Button>
        )}
      </Bar>
      <Bar>
        <div role="group" aria-label="View" className="flex gap-1">
          <Button
            variant={mode === "overview" ? "secondary" : "ghost"}
            aria-pressed={mode === "overview"}
            aria-label="City view (1)"
            title="City view (1)"
            onClick={() => setMode("overview")}
            className="min-h-11 min-w-11 px-2 sm:px-3"
          >
            <Compass aria-hidden="true" />
            <span className="hidden sm:inline">City</span>
          </Button>
          <Button
            variant={mode === "street" ? "secondary" : "ghost"}
            aria-pressed={mode === "street"}
            aria-label="Street view (2)"
            title="Street view (2)"
            onClick={() => setMode("street")}
            className="min-h-11 min-w-11 px-2 sm:px-3"
          >
            <Eye aria-hidden="true" />
            <span className="hidden sm:inline">Street</span>
          </Button>
        </div>
        <Button
          variant="ghost"
          size="icon"
          onClick={() => resetCamera()}
          aria-label="Reset the view (R)"
          title="Reset the view (R)"
          className="size-11"
        >
          <RotateCcw aria-hidden="true" />
        </Button>
        <span aria-hidden="true" className="mx-1 hidden h-6 w-px bg-border sm:block" />
        <LayersMenu bundle={bundle} />
        <SettingsMenu bundle={bundle} renderedBuildings={renderedBuildings} />
      </Bar>
    </header>
  );
}
