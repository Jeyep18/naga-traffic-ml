import { TIME_OF_DAY_LIST, TIME_OF_DAY_PROFILES } from "@naga/sim-core";
import {
  Check,
  ChartNoAxesColumn,
  Clock,
  GitCompareArrows,
  Pause,
  Play,
  SlidersHorizontal,
  TimerReset,
} from "lucide-react";

import { MetricRow, RuleNote } from "@/components/hud/explain";
import { SIGNAL_CONTROL_LABELS } from "@/components/hud/labels";
import { Bar, Choice, Fact, MenuHeading, SwitchRow } from "@/components/hud/parts";
import { useGuideRing } from "@/components/hud/Tutorial";
import { Button } from "@/components/ui/button";
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { readSpeed, readStopped } from "@/guide/metricGuide";
import { JEEPNEY_GUIDE, PARKING_GUIDE, SIGNAL_CONTROL_GUIDE } from "@/guide/ruleGuide";
import { cn } from "@/lib/utils";
import { deriveSignalControlFromEdits, SIM_SPEEDS, useAppStore } from "@/store/useAppStore";

const HEAVY_SPAWN_RATE = 100;

const FLEET = [
  ["car", "Cars"],
  ["motorcycle", "Motorcycles"],
  ["jeepney", "Jeepneys"],
  ["tricycle", "Tricycles"],
  ["etrike", "E-trikes"],
  ["bus", "Buses"],
] as const;

function formatClock(simTimeSec: number): string {
  const total = Math.max(0, Math.floor(simTimeSec));
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

function SpeedMenu() {
  const speed = useAppStore((s) => s.simSpeed);
  const setSpeed = useAppStore((s) => s.setSimSpeed);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          aria-label={`Simulation speed, now ${speed}x`}
          className="min-h-11 min-w-11 px-2 tabular-nums"
        >
          {speed}x
        </Button>
      </PopoverTrigger>
      <PopoverContent side="top" className="w-72">
        <Choice
          label="Simulation speed"
          value={speed}
          onChange={setSpeed}
          options={SIM_SPEEDS.map((v) => ({ value: v, label: `${v}x` }))}
        />
      </PopoverContent>
    </Popover>
  );
}

function TimeOfDayMenu() {
  const timeOfDay = useAppStore((s) => s.timeOfDay);
  const setTimeOfDay = useAppStore((s) => s.setTimeOfDay);
  // Labels read "7:30 AM Rush"; phones only have room for the clock part.
  const [hour, half, ...name] = TIME_OF_DAY_PROFILES[timeOfDay].label.split(" ");
  const clock = `${hour} ${half}`;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" className="min-h-11 px-1 sm:px-3">
          <Clock aria-hidden="true" className="hidden sm:block" />
          <span className="sr-only">Time of day: </span>
          {clock} <span className="hidden sm:inline">{name.join(" ")}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent side="top" className="w-72 p-1.5">
        <div role="group" aria-label="Time of day" className="flex flex-col">
          {TIME_OF_DAY_LIST.map((p) => (
            <PopoverClose asChild key={p.id}>
              <Button
                variant="ghost"
                aria-pressed={p.id === timeOfDay}
                onClick={() => setTimeOfDay(p.id)}
                className="h-auto min-h-12 justify-between px-2.5 text-left"
              >
                <span className="flex flex-col">
                  <span>{p.label}</span>
                  <span className="text-xs font-normal text-muted-foreground">{p.clockHint}</span>
                </span>
                {p.id === timeOfDay && <Check aria-hidden="true" className="text-primary" />}
              </Button>
            </PopoverClose>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function TrafficMenu() {
  const metrics = useAppStore((s) => s.simMetrics);
  const people = metrics?.pedestrians;
  const maxVehicles = useAppStore((s) => s.maxVehicles);
  const rate = useAppStore((s) => s.spawnRatePerMin);
  const setRate = useAppStore((s) => s.setSpawnRatePerMin);
  const startBenchmark = useAppStore((s) => s.startBenchmark);
  const quality = useAppStore((s) => s.quality);
  const normal = useAppStore((s) => TIME_OF_DAY_PROFILES[s.timeOfDay].defaultSpawnRatePerMin);
  const light = Math.round(normal * 0.5);
  const active = metrics?.activeCount ?? 0;
  const speedKph = (metrics?.avgSpeedMps ?? 0) * 3.6;
  const stopped = metrics?.stoppedCount ?? 0;
  const syncTutorial = useAppStore((s) => s.syncTutorial);
  const ring = useGuideRing("traffic_menu");

  return (
    <Popover onOpenChange={(open) => open && syncTutorial(true)}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          aria-label={`Traffic: ${active} vehicles on the road`}
          className={cn("min-h-11 min-w-11 px-2 tabular-nums sm:px-3", ring)}
        >
          <ChartNoAxesColumn aria-hidden="true" />
          <span className="hidden sm:inline">{active} vehicles</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent side="top" className="flex flex-col gap-3">
        <MenuHeading>Traffic</MenuHeading>
        <Choice
          label="Amount of traffic"
          value={rate >= 600 ? -1 : rate}
          onChange={(v) => (v < 0 ? startBenchmark(quality === "low" ? 600 : 1800) : setRate(v))}
          options={[
            { value: light, label: "Light" },
            { value: normal, label: "Normal" },
            {
              value: HEAVY_SPAWN_RATE,
              label: "Heavy",
              title: `${HEAVY_SPAWN_RATE} trips per minute, more than these roads can clear`,
            },
            { value: -1, label: "Fill", title: `Fill the roads up to ${maxVehicles} vehicles` },
          ]}
        />
        <p className="text-xs text-pretty text-muted-foreground">
          How many vehicles start a trip each minute, now {rate}. Click a number below to see what
          it means.
        </p>
        <div>
          <MetricRow metric="avgSpeed" {...(active > 0 && { reading: readSpeed(speedKph) })}>
            {speedKph.toFixed(1)} km/h
          </MetricRow>
          <MetricRow
            metric="stopped"
            {...(active > 0 && { reading: readStopped(stopped, active) })}
          >
            {stopped} of {active}
          </MetricRow>
          <MetricRow metric="timeOnRoad">{(metrics?.avgTimeOnRoadSec ?? 0).toFixed(0)} s</MetricRow>
          <MetricRow metric="tripsFinished">{metrics?.totalArrived ?? 0}</MetricRow>
          {(metrics?.queuedDemand ?? 0) > 0 && (
            <MetricRow metric="waitingToEnter">{metrics?.queuedDemand}</MetricRow>
          )}
          <MetricRow metric="towed">{metrics?.totalTowed ?? 0}</MetricRow>
        </div>
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
          {FLEET.map(([key, label]) => (
            <div key={key} className="flex justify-between gap-2">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="font-medium tabular-nums">{metrics?.fleetCounts[key] ?? 0}</dd>
            </div>
          ))}
        </dl>
        <p className="text-xs tabular-nums text-muted-foreground">
          Up to {maxVehicles} fit at once. {metrics?.loadingCount ?? 0} loading passengers,{" "}
          {metrics?.filteringCount ?? 0} passing between lanes, {metrics?.parkedObstacleCount ?? 0}{" "}
          parked at the curb.
        </p>
        {people && (
          <>
            <MenuHeading>People on foot</MenuHeading>
            <dl>
              <Fact label="Outside now">{people.people}</Fact>
              <Fact label="Crossing a road">{people.crossing}</Fact>
              <Fact label="Waiting for a ride">{people.waitingForRide}</Fact>
              <Fact label="Picked up">{people.totalPickedUp}</Fact>
            </dl>
            <div>
              <MetricRow metric="crossingWait">{people.avgCrossingWaitSec.toFixed(1)} s</MetricRow>
              <MetricRow metric="gaveUp">{people.totalGaveUp}</MetricRow>
            </div>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

function RulesMenu() {
  const edits = useAppStore((s) => s.sandboxEdits);
  const setSignalControl = useAppStore((s) => s.setSignalControl);
  const jeepneys = useAppStore((s) => s.jeepneyStopPolicy);
  const setJeepneys = useAppStore((s) => s.setJeepneyStopPolicy);
  const curbParking = useAppStore((s) => s.enableCurbParking);
  const setCurbParking = useAppStore((s) => s.setEnableCurbParking);
  const control = deriveSignalControlFromEdits(edits);
  const ring = useGuideRing("lights");

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          aria-label="Traffic rules"
          className={cn("min-h-11 min-w-11 px-2 sm:px-3", ring)}
        >
          <SlidersHorizontal aria-hidden="true" />
          <span className="hidden sm:inline">Rules</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent side="top" className="flex flex-col gap-3">
        <MenuHeading>Traffic lights</MenuHeading>
        <Choice
          label="Traffic light control"
          describedBy="signal-control-hint"
          value={control}
          onChange={setSignalControl}
          options={(["fixed", "longest_queue", "ai"] as const).map((v) => ({
            value: v,
            label: SIGNAL_CONTROL_LABELS[v],
          }))}
        />
        <RuleNote
          id="signal-control-hint"
          about={SIGNAL_CONTROL_LABELS[control]}
          guide={SIGNAL_CONTROL_GUIDE[control]}
        />
        <MenuHeading>Jeepneys may stop</MenuHeading>
        <Choice
          label="Where jeepneys may stop"
          describedBy="jeepney-hint"
          value={jeepneys}
          onChange={setJeepneys}
          options={[
            { value: "anywhere", label: "Anywhere" },
            { value: "marked_stops_only", label: "Marked stops only" },
          ]}
        />
        <RuleNote
          id="jeepney-hint"
          about={jeepneys === "anywhere" ? "Anywhere" : "Marked stops"}
          guide={JEEPNEY_GUIDE[jeepneys]}
        />
        <div>
          <SwitchRow
            label="Cars parked at the curb"
            checked={curbParking}
            onChange={setCurbParking}
          />
          <RuleNote about="Curb parking" guide={PARKING_GUIDE} />
        </div>
        <p className="text-xs text-pretty text-muted-foreground">
          To close a road or change one traffic light, click it on the map.
        </p>
      </PopoverContent>
    </Popover>
  );
}

export function BottomBar() {
  const running = useAppStore((s) => s.simRunning);
  const toggleRunning = useAppStore((s) => s.toggleSimRunning);
  const resetSim = useAppStore((s) => s.resetSim);
  const simTime = useAppStore((s) => s.simMetrics?.simTimeSec ?? 0);
  const editCount = useAppStore((s) => s.sandboxEdits.length);
  const open = useAppStore((s) => s.inspectorOpen);
  const toggleOpen = useAppStore((s) => s.toggleInspector);

  return (
    <Bar className="w-full justify-between gap-0 sm:gap-1 sm:w-auto sm:justify-center">
      <Button
        size="icon"
        onClick={toggleRunning}
        aria-label={running ? "Pause (Space)" : "Play (Space)"}
        title={running ? "Pause (Space)" : "Play (Space)"}
        className="size-11 rounded-lg"
      >
        {running ? <Pause aria-hidden="true" /> : <Play aria-hidden="true" />}
      </Button>
      <span
        aria-label="Time simulated"
        className={cn(
          "min-w-12 text-center text-sm font-medium tabular-nums",
          !running && "text-muted-foreground",
        )}
      >
        {formatClock(simTime)}
      </span>
      <SpeedMenu />
      <Button
        variant="ghost"
        size="icon"
        onClick={resetSim}
        aria-label="Restart from 00:00"
        title="Restart from 00:00"
        className="hidden size-11 min-[400px]:inline-flex"
      >
        <TimerReset aria-hidden="true" />
      </Button>
      <span aria-hidden="true" className="mx-1 hidden h-6 w-px bg-border sm:block" />
      <TimeOfDayMenu />
      <TrafficMenu />
      <RulesMenu />
      {editCount > 0 && (
        <Button
          variant={open ? "secondary" : "default"}
          onClick={toggleOpen}
          aria-expanded={open}
          aria-label={`Your changes: ${editCount}`}
          className="min-h-11 min-w-11 px-2 tabular-nums sm:px-3"
        >
          <GitCompareArrows aria-hidden="true" className="hidden sm:block" />
          {editCount}
        </Button>
      )}
    </Bar>
  );
}
