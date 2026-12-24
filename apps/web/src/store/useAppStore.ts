import {
  buildKey,
  type JeepneyStopPolicy,
  type NagaStandbyStation,
  type StreetPaint,
  type ScenarioEdit,
  type SignalRuntimeState,
  type SimMetrics,
  TIME_OF_DAY_PROFILES,
  type TimeOfDayId,
  type VehicleInspectInfo,
} from "@naga/sim-core";
import { create } from "zustand";

import { type Tour, tourArea, TOUR_RUN_SEC } from "@/guide/suggestions";
import { TUTORIAL_PLACE } from "@/guide/tutorialPlace";
import { followTutorial, TUTORIAL_STEPS, type TutorialStep } from "@/guide/tutorial";
import type { BaselineComparisonSnapshot, SimSpeed } from "@/worker/simProtocol";

export type ThemeMode = "light" | "dark";
export type QualityMode = "normal" | "low";
export type CameraMode = "overview" | "street" | "follow";

export const SIM_SPEEDS: readonly SimSpeed[] = [0.5, 1, 2, 4, 8] as const;
export const DEFAULT_SIM_SEED = 20260730;
export const DEFAULT_TIME_OF_DAY: TimeOfDayId = "morning_rush";
export const DEFAULT_SPAWN_RATE_PER_MIN =
  TIME_OF_DAY_PROFILES[DEFAULT_TIME_OF_DAY].defaultSpawnRatePerMin;

const MAX_UNDO_HISTORY = 50;

export interface LandmarkPreset {
  id: string;
  label: string;
  description: string;
  /** Local map meters [x, y] (converted to 3D [x, 0, -y]) */
  targetXY: [number, number];
  /** Camera position in 3D [x, height, z] */
  cameraXYZ: [number, number, number];
}

export const DEFAULT_LANDMARK: LandmarkPreset = {
  id: "corridor",
  label: "Panganiban Core",
  description: "Panganiban Drive from Plaza Quezon to SM City Naga",
  targetXY: [280, -80],
  cameraXYZ: [160, 740, 720],
};

export const NAGA_LANDMARKS: readonly LandmarkPreset[] = [
  DEFAULT_LANDMARK,
  {
    id: "plaza-quezon",
    label: "Plaza Quezon",
    description: "Historic downtown grid, Elias Angeles St, General Luna St & People's Mall",
    targetXY: [-180, -30],
    cameraXYZ: [-460, 310, 340],
  },
  {
    id: "sm-panganiban",
    label: "SM City Naga",
    description: "Panganiban Drive & Ninoy and Cory Aquino Ave commercial corridor",
    targetXY: [260, -240],
    cameraXYZ: [150, 290, 560],
  },
  {
    id: "magsaysay-junction",
    label: "Magsaysay Jct",
    description: "Panganiban Drive meeting Magsaysay Avenue",
    targetXY: [1080, -60],
    cameraXYZ: [860, 360, 420],
  },
  {
    id: "adnu",
    label: "Ateneo de Naga",
    description: "Ateneo Avenue, Bagumbayan & UNC school corridor",
    targetXY: [-280, 700],
    cameraXYZ: [-540, 340, -360],
  },
  {
    id: "balatas",
    label: "Balatas Road",
    description: "Basilica Minore de Peñafrancia, upper Magsaysay Ave & Balatas Road",
    targetXY: [1320, 920],
    cameraXYZ: [980, 480, -340],
  },
] as const;

export interface CameraMoveCommand {
  kind: "preset" | "street" | "step" | "focus_point";
  tick: number;
  instant?: boolean;
  preset?: LandmarkPreset;
  stepForwardM?: number;
  stepRightM?: number;
  pointXY?: [number, number];
}

export interface HeldMoveVector {
  forward: -1 | 0 | 1;
  right: -1 | 0 | 1;
}

/**
 * Keeps the current reference when the worker resends identical state (4x per second), so the
 * scene does not rebuild road geometry. Payloads are small lists of IDs and green times.
 */
function keepIfEqual<T>(current: T, next: T | undefined): T {
  if (next === undefined || JSON.stringify(next) === JSON.stringify(current)) return current;
  return next;
}

export interface SandboxRuntimePayload {
  closedEdgeIds?: string[];
  oneWayOverrideEdgeIds?: string[];
  disabledSignalNodeIds?: string[];
  signalTimings?: Record<string, number[]>;
  comparison?: BaselineComparisonSnapshot | null;
}

function editTargetKey(edit: ScenarioEdit): string {
  switch (edit.type) {
    case "close_edge":
      return `close_edge:${edit.edgeId}`;
    case "set_oneway":
      return `set_oneway:${edit.edgeId}`;
    case "set_lanes":
      return `set_lanes:${edit.edgeId}`;
    case "set_signal_timing":
      return `set_signal_timing:${edit.nodeId}:${edit.phaseIndex}`;
    case "toggle_signal":
      return `toggle_signal:${edit.nodeId}`;
    case "set_smart_light":
      return `set_smart_light:${edit.nodeId}`;
    case "add_signal":
      return `add_signal:${edit.nodeId}`;
    case "set_crosswalk":
      return `set_crosswalk:${edit.siteId}`;
    case "set_signal_control":
      return "set_signal_control";
    case "set_jeepney_stops":
      return "set_jeepney_stops";
    case "set_curb_parking":
      return "set_curb_parking";
  }
}

export function mergeSandboxEdit(
  current: readonly ScenarioEdit[],
  nextEdit: ScenarioEdit,
  dropIfMatches = false,
): ScenarioEdit[] {
  const key = editTargetKey(nextEdit);
  const filtered = current.filter((item) => editTargetKey(item) !== key);
  if (dropIfMatches) return filtered;
  return [...filtered, nextEdit];
}

export function deriveCurbParkingFromEdits(edits: readonly ScenarioEdit[]): boolean {
  let enabled = true;
  for (let i = 0; i < edits.length; i++) {
    const e = edits[i];
    if (e?.type === "set_curb_parking") enabled = e.enabled;
  }
  return enabled;
}

export type SignalControlChoice = Extract<ScenarioEdit, { type: "set_signal_control" }>["control"];

export function deriveSignalControlFromEdits(edits: readonly ScenarioEdit[]): SignalControlChoice {
  return edits.find((e) => e.type === "set_signal_control")?.control ?? "fixed";
}

export function deriveJeepneyStopPolicyFromEdits(
  edits: readonly ScenarioEdit[],
): JeepneyStopPolicy {
  let policy: JeepneyStopPolicy = "anywhere";
  for (let i = 0; i < edits.length; i++) {
    const e = edits[i];
    if (e?.type === "set_jeepney_stops") policy = e.policy;
  }
  return policy;
}

function pushUndoHistory(
  stack: readonly ScenarioEdit[][],
  snapshot: readonly ScenarioEdit[],
): ScenarioEdit[][] {
  const next = [...stack, [...snapshot]];
  if (next.length > MAX_UNDO_HISTORY) {
    next.shift();
  }
  return next;
}

interface AppState {
  theme: ThemeMode;
  quality: QualityMode;
  cameraMode: CameraMode;
  fps: number;
  suggestLowQuality: boolean;
  lowQualityPromptDismissed: boolean;
  inspectorOpen: boolean;
  showSignalMarkers: boolean;
  showRoadRules: boolean;
  showBusCorridor: boolean;
  showCongestionOverlay: boolean;
  selectedEdgeId: string | null;
  selectedNodeId: string | null;
  selectedSignalState: SignalRuntimeState | null;
  cameraCommand: CameraMoveCommand;
  heldMove: HeldMoveVector;

  // M2 & M4 traffic simulation state
  simRunning: boolean;
  simSpeed: SimSpeed;
  simSeed: number;
  simResetNonce: number;
  maxVehicles: number;
  spawnRatePerMin: number;
  timeOfDay: TimeOfDayId;
  enableCurbParking: boolean;
  jeepneyStopPolicy: JeepneyStopPolicy;
  showStationMarkers: boolean;
  stations: readonly NagaStandbyStation[];
  streetPaint: StreetPaint | null;
  selectedStationId: string | null;
  simMetrics: SimMetrics | null;
  workerError: string | null;
  followedVehicleId: number | null;
  followedVehicleInfo: VehicleInspectInfo | null;
  followedNotice: string | null;

  // M3 Sandbox edit tools, Undo/Redo, Before/After comparison, & newcomer tutorial
  sandboxEdits: ScenarioEdit[];
  undoStack: ScenarioEdit[][];
  redoStack: ScenarioEdit[][];
  closedEdgeIds: string[];
  oneWayOverrideEdgeIds: string[];
  disabledSignalNodeIds: string[];
  signalTimings: Record<string, number[]>;
  baselineComparison: BaselineComparisonSnapshot | null;
  /** Null when the newcomer tutorial is closed. */
  tutorialStep: TutorialStep | null;
  /** Null when the AI suggestions are closed. */
  tour: Tour | null;

  setTheme: (theme: ThemeMode) => void;
  setQuality: (quality: QualityMode) => void;
  setCameraMode: (mode: Exclude<CameraMode, "follow">, instant?: boolean) => void;
  setFps: (fps: number) => void;
  triggerLowQualitySuggestion: () => void;
  dismissLowQualityPrompt: () => void;
  setInspectorOpen: (open: boolean) => void;
  toggleInspector: () => void;
  setShowSignalMarkers: (show: boolean) => void;
  setShowRoadRules: (show: boolean) => void;
  setShowBusCorridor: (show: boolean) => void;
  setShowCongestionOverlay: (show: boolean) => void;
  selectEdge: (edgeId: string | null) => void;
  selectNode: (nodeId: string | null) => void;
  setSelectedSignalState: (state: SignalRuntimeState | null) => void;
  jumpToPreset: (preset: LandmarkPreset) => void;
  resetCamera: (instant?: boolean) => void;
  stepStreetCamera: (stepForwardM: number, stepRightM?: number) => void;
  setHeldMove: (forward: -1 | 0 | 1, right: -1 | 0 | 1) => void;
  focusPoint: (x: number, y: number) => void;

  // M2 & M4 traffic actions
  setSimRunning: (running: boolean) => void;
  toggleSimRunning: () => void;
  setSimSpeed: (speed: SimSpeed) => void;
  setSpawnRatePerMin: (rate: number) => void;
  setTimeOfDay: (timeOfDay: TimeOfDayId) => void;
  setEnableCurbParking: (enabled: boolean) => void;
  setShowStationMarkers: (show: boolean) => void;
  setStations: (stations: readonly NagaStandbyStation[]) => void;
  setStreetPaint: (streetPaint: StreetPaint) => void;
  selectStation: (stationId: string | null) => void;
  startBenchmark: (rate: number) => void;
  resetSim: () => void;
  setSimMetrics: (metrics: SimMetrics) => void;
  setWorkerError: (message: string | null) => void;
  followVehicle: (vehicleId: number) => void;
  stopFollowing: () => void;
  setFollowedVehicleInfo: (info: VehicleInspectInfo | null) => void;
  handleFollowedVehicleArrived: (arrivedVehicleId: number) => void;
  dismissFollowedNotice: () => void;

  // M3 Sandbox edit & tour actions
  toggleCloseEdge: (edgeId: string) => void;
  toggleOneWayEdge: (edgeId: string) => void;
  setSignalPhaseGreen: (
    nodeId: string,
    phaseIndex: number,
    greenSec: number,
    defaultGreenSec: number,
  ) => void;
  toggleSignalEnabled: (nodeId: string) => void;
  toggleSmartLight: (nodeId: string) => void;
  /** Adds a light, or removes one that was added here. */
  toggleNewSignal: (nodeId: string) => void;
  moveSignal: (fromNodeId: string, toNodeId: string) => void;
  setCrosswalk: (siteId: string, marked: boolean) => void;
  setSignalControl: (control: SignalControlChoice) => void;
  setJeepneyStopPolicy: (policy: JeepneyStopPolicy) => void;
  removeSandboxEditAt: (index: number) => void;
  undoSandboxEdit: () => void;
  redoSandboxEdit: () => void;
  clearAllSandboxEdits: () => void;
  replayFromStart: () => void;
  setSandboxRuntimeState: (payload: SandboxRuntimePayload) => void;
  openTutorial: () => void;
  nextTutorialStep: () => void;
  /** Moves the tutorial along after the person did, or undid, what a step asks for. */
  syncTutorial: (trafficMenuOpened?: boolean) => void;
  closeTutorial: () => void;
  openSuggestions: () => void;
  startTour: (nodeId: string) => void;
  /** Applies the AI's changes and replays the same traffic with them. */
  watchAiFix: () => void;
  tryOwnFix: () => void;
  testOwnFix: () => void;
  /** Moves a tour on to its result once the test has run long enough. */
  syncTour: () => void;
  closeTour: () => void;
}

function readStorage(key: string): string | null {
  try {
    return typeof window !== "undefined" ? window.localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    if (typeof window !== "undefined") window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota or private mode restrictions
  }
}

function detectInitialQuality(): QualityMode {
  const saved = readStorage("naga-quality");
  if (saved === "normal" || saved === "low") return saved;
  if (typeof window === "undefined") return "normal";
  const narrow = window.innerWidth < 768;
  const lowCores =
    typeof navigator !== "undefined" &&
    navigator.hardwareConcurrency > 0 &&
    navigator.hardwareConcurrency <= 4;
  return narrow && lowCores ? "low" : "normal";
}

function detectInitialInspectorOpen(): boolean {
  if (typeof window === "undefined") return true;
  return window.innerWidth >= 900;
}

const TUTORIAL_KEY = "naga-tutorial-v1";

function detectInitialTutorialStep(): TutorialStep | null {
  if (typeof window === "undefined") return null;
  return readStorage(TUTORIAL_KEY) === "closed" ? null : "welcome";
}

/** Replays need every number from 00:00. */
function restartFields(s: AppState): Partial<AppState> {
  return {
    simResetNonce: s.simResetNonce + 1,
    simRunning: true,
    simMetrics: null,
    baselineComparison: null,
    workerError: null,
    followedVehicleId: null,
    followedVehicleInfo: null,
    followedNotice: null,
    cameraMode: s.cameraMode === "follow" ? "overview" : s.cameraMode,
  };
}

const CLEAR_SELECTION: Partial<AppState> = {
  selectedEdgeId: null,
  selectedNodeId: null,
  selectedSignalState: null,
  selectedStationId: null,
};

/** What each step sets up when it begins. The person does the rest. */
function enterTutorialStep(s: AppState, step: TutorialStep): Partial<AppState> {
  const undone = (): Partial<AppState> =>
    s.sandboxEdits.length > 0 ? commitSandboxEdits(s, []) : {};
  switch (step) {
    case "colors":
      // Always the same traffic, so everyone sees the same lesson
      return {
        ...undone(),
        ...restartFields(s),
        ...CLEAR_SELECTION,
        tutorialStep: step,
        simSpeed: 2,
        timeOfDay: DEFAULT_TIME_OF_DAY,
        theme: "light",
        spawnRatePerMin: DEFAULT_SPAWN_RATE_PER_MIN,
        showCongestionOverlay: true,
        cameraMode: "overview",
        cameraCommand: {
          kind: "preset",
          preset: DEFAULT_LANDMARK,
          tick: s.cameraCommand.tick + 1,
        },
      };
    case "close_road":
      return {
        ...CLEAR_SELECTION,
        tutorialStep: step,
        cameraMode: "overview",
        followedVehicleId: null,
        followedVehicleInfo: null,
        cameraCommand: {
          kind: "focus_point",
          pointXY: TUTORIAL_PLACE.pointXY,
          tick: s.cameraCommand.tick + 1,
        },
      };
    case "replay_road":
    case "replay_lights":
      return { tutorialStep: step, inspectorOpen: true };
    case "read_road":
    case "read_lights":
      // Hold still while the person reads
      return { tutorialStep: step, simRunning: false, inspectorOpen: true };
    case "lights":
      return { ...undone(), ...CLEAR_SELECTION, tutorialStep: step };
    case "done":
      return { tutorialStep: step, simRunning: true, simSpeed: 1 };
    default:
      return { tutorialStep: step };
  }
}

/** New lights and crosswalks change the streets themselves, so the day starts again. */
function rebuildFields(s: AppState, nextEdits: readonly ScenarioEdit[]): Partial<AppState> {
  if (buildKey(nextEdits) === buildKey(s.sandboxEdits)) return {};
  return { ...replayFields(s), simRunning: s.simRunning };
}

/** Same traffic every time, so the AI's result and the person's can be compared. */
function tourTraffic(s: AppState): Partial<AppState> {
  return {
    ...restartFields(s),
    timeOfDay: DEFAULT_TIME_OF_DAY,
    theme: "light",
    spawnRatePerMin: DEFAULT_SPAWN_RATE_PER_MIN,
  };
}

/** A tour test always starts again with the tour's traffic, so its scores can be compared. */
function replayFields(s: AppState): Partial<AppState> {
  return s.tour?.step === "run" ? tourTraffic(s) : restartFields(s);
}

/** Whether two edit lists make the same changes, in any order. */
function sameEdits(a: readonly ScenarioEdit[], b: readonly ScenarioEdit[]): boolean {
  const key = (edits: readonly ScenarioEdit[]) =>
    edits
      .map((e) => JSON.stringify(e))
      .sort()
      .join();
  return key(a) === key(b);
}

const DEFAULT_PRESET = DEFAULT_LANDMARK;
const initialQuality = detectInitialQuality();

function commitSandboxEdits(s: AppState, nextEdits: ScenarioEdit[]): Partial<AppState> {
  return {
    sandboxEdits: nextEdits,
    undoStack: pushUndoHistory(s.undoStack, s.sandboxEdits),
    redoStack: [],
    enableCurbParking: deriveCurbParkingFromEdits(nextEdits),
    jeepneyStopPolicy: deriveJeepneyStopPolicyFromEdits(nextEdits),
    ...(nextEdits.length === 0 ? { baselineComparison: null } : {}),
    ...rebuildFields(s, nextEdits),
  };
}

export const useAppStore = create<AppState>((set) => ({
  theme: "light",
  quality: initialQuality,
  cameraMode: "overview",
  fps: 0,
  suggestLowQuality: false,
  lowQualityPromptDismissed: false,
  inspectorOpen: detectInitialInspectorOpen(),
  showSignalMarkers: true,
  showRoadRules: true,
  showBusCorridor: false,
  showCongestionOverlay: true,
  selectedEdgeId: null,
  selectedNodeId: null,
  selectedSignalState: null,
  cameraCommand: { kind: "preset", preset: DEFAULT_PRESET, tick: 0 },
  heldMove: { forward: 0, right: 0 },

  simRunning: true,
  simSpeed: 1,
  simSeed: DEFAULT_SIM_SEED,
  simResetNonce: 0,
  maxVehicles: initialQuality === "low" ? 300 : 1000,
  spawnRatePerMin: DEFAULT_SPAWN_RATE_PER_MIN,
  timeOfDay: DEFAULT_TIME_OF_DAY,
  enableCurbParking: true,
  jeepneyStopPolicy: "anywhere",
  showStationMarkers: true,
  stations: [],
  streetPaint: null,
  selectedStationId: null,
  simMetrics: null,
  workerError: null,
  followedVehicleId: null,
  followedVehicleInfo: null,
  followedNotice: null,

  sandboxEdits: [],
  undoStack: [],
  redoStack: [],
  closedEdgeIds: [],
  oneWayOverrideEdgeIds: [],
  disabledSignalNodeIds: [],
  signalTimings: {},
  baselineComparison: null,
  tutorialStep: detectInitialTutorialStep(),
  tour: null,

  setTheme: (theme) => set({ theme }),
  setQuality: (quality) => {
    writeStorage("naga-quality", quality);
    set({
      quality,
      maxVehicles: quality === "low" ? 300 : 1000,
      suggestLowQuality: false,
    });
  },
  setCameraMode: (mode, instant = false) =>
    set((s) => ({
      cameraMode: mode,
      followedVehicleId: null,
      followedVehicleInfo: null,
      heldMove: { forward: 0, right: 0 },
      inspectorOpen:
        mode === "street" && typeof window !== "undefined" && window.innerWidth < 768
          ? false
          : s.inspectorOpen,
      cameraCommand:
        mode === "street"
          ? { kind: "street", instant, tick: s.cameraCommand.tick + 1 }
          : { kind: "preset", preset: DEFAULT_PRESET, instant, tick: s.cameraCommand.tick + 1 },
    })),
  setFps: (fps) => set({ fps }),
  triggerLowQualitySuggestion: () =>
    set((s) =>
      s.quality === "normal" && !s.lowQualityPromptDismissed ? { suggestLowQuality: true } : s,
    ),
  dismissLowQualityPrompt: () => set({ suggestLowQuality: false, lowQualityPromptDismissed: true }),
  setInspectorOpen: (open) => set({ inspectorOpen: open }),
  toggleInspector: () => set((s) => ({ inspectorOpen: !s.inspectorOpen })),
  setShowSignalMarkers: (show) => set({ showSignalMarkers: show }),
  setShowRoadRules: (show) => set({ showRoadRules: show }),
  setShowBusCorridor: (show) => set({ showBusCorridor: show }),
  setShowCongestionOverlay: (show) => set({ showCongestionOverlay: show }),
  selectEdge: (edgeId) =>
    set((s) => ({
      selectedEdgeId: edgeId,
      selectedNodeId: null,
      selectedSignalState: null,
      selectedStationId: null,
      inspectorOpen: edgeId !== null ? true : s.inspectorOpen,
    })),
  selectNode: (nodeId) =>
    set((s) => ({
      selectedNodeId: nodeId,
      selectedEdgeId: null,
      selectedStationId: null,
      selectedSignalState: s.selectedNodeId === nodeId ? s.selectedSignalState : null,
      inspectorOpen: nodeId !== null ? true : s.inspectorOpen,
    })),
  selectStation: (stationId) =>
    set((s) => ({
      selectedStationId: stationId,
      selectedEdgeId: null,
      selectedNodeId: null,
      selectedSignalState: null,
      inspectorOpen: stationId !== null ? true : s.inspectorOpen,
    })),
  setSelectedSignalState: (state) => set({ selectedSignalState: state }),
  jumpToPreset: (preset) =>
    set((s) => ({
      cameraMode: "overview",
      followedVehicleId: null,
      followedVehicleInfo: null,
      heldMove: { forward: 0, right: 0 },
      cameraCommand: { kind: "preset", preset, tick: s.cameraCommand.tick + 1 },
    })),
  resetCamera: (instant = false) =>
    set((s) => ({
      cameraMode: "overview",
      followedVehicleId: null,
      followedVehicleInfo: null,
      heldMove: { forward: 0, right: 0 },
      cameraCommand: {
        kind: "preset",
        preset: DEFAULT_PRESET,
        instant,
        tick: s.cameraCommand.tick + 1,
      },
    })),
  stepStreetCamera: (stepForwardM, stepRightM = 0) =>
    set((s) => ({
      cameraCommand: {
        kind: "step",
        stepForwardM,
        stepRightM,
        tick: s.cameraCommand.tick + 1,
      },
    })),
  setHeldMove: (forward, right) => set({ heldMove: { forward, right } }),
  focusPoint: (x, y) =>
    set((s) => ({
      cameraMode: "overview",
      followedVehicleId: null,
      followedVehicleInfo: null,
      cameraCommand: {
        kind: "focus_point",
        pointXY: [x, y],
        tick: s.cameraCommand.tick + 1,
      },
    })),

  setSimRunning: (running) => set({ simRunning: running }),
  toggleSimRunning: () => set((s) => ({ simRunning: !s.simRunning })),
  setSimSpeed: (speed) => set({ simSpeed: speed }),
  setSpawnRatePerMin: (rate) => set({ spawnRatePerMin: Math.max(0, Math.min(3000, rate)) }),
  setTimeOfDay: (timeOfDay) =>
    set((s) => ({
      timeOfDay,
      theme: timeOfDay === "late_night" ? "dark" : "light",
      spawnRatePerMin:
        s.spawnRatePerMin >= 600
          ? s.spawnRatePerMin
          : TIME_OF_DAY_PROFILES[timeOfDay].defaultSpawnRatePerMin,
    })),
  setEnableCurbParking: (enabled) =>
    set((s) => {
      if (s.enableCurbParking === enabled) return s;
      const nextEdits = mergeSandboxEdit(
        s.sandboxEdits,
        { type: "set_curb_parking", enabled },
        enabled,
      );
      return commitSandboxEdits(s, nextEdits);
    }),
  setShowStationMarkers: (show) => set({ showStationMarkers: show }),
  setStations: (stations) => set({ stations }),
  setStreetPaint: (streetPaint) => set({ streetPaint }),
  startBenchmark: (rate) =>
    set((s) => {
      const clamped = Math.max(0, Math.min(3000, rate));
      const needsCleanReset = (s.simMetrics?.activeCount ?? 0) > s.maxVehicles;
      return {
        spawnRatePerMin: clamped,
        simRunning: true,
        simResetNonce: needsCleanReset ? s.simResetNonce + 1 : s.simResetNonce,
        followedVehicleId: needsCleanReset ? null : s.followedVehicleId,
        followedVehicleInfo: needsCleanReset ? null : s.followedVehicleInfo,
        cameraMode: needsCleanReset && s.cameraMode === "follow" ? "overview" : s.cameraMode,
      };
    }),
  resetSim: () => set((s) => ({ ...replayFields(s), simRunning: s.simRunning })),
  setSimMetrics: (metrics) => set({ simMetrics: metrics }),
  setWorkerError: (message) => set({ workerError: message }),
  followVehicle: (vehicleId) =>
    set((s) => ({
      cameraMode: "follow",
      followedVehicleId: vehicleId,
      followedVehicleInfo: s.followedVehicleId === vehicleId ? s.followedVehicleInfo : null,
      followedNotice: null,
      selectedEdgeId: null,
      selectedNodeId: null,
      selectedSignalState: null,
      selectedStationId: null,
      heldMove: { forward: 0, right: 0 },
      inspectorOpen:
        typeof window !== "undefined" && window.innerWidth >= 768 ? true : s.inspectorOpen,
    })),
  stopFollowing: () =>
    set((s) => ({
      followedVehicleId: null,
      followedVehicleInfo: null,
      cameraMode: s.cameraMode === "follow" ? "overview" : s.cameraMode,
    })),
  setFollowedVehicleInfo: (info) => set({ followedVehicleInfo: info }),
  handleFollowedVehicleArrived: (arrivedVehicleId) =>
    set((s) => {
      if (s.followedVehicleId !== arrivedVehicleId) return s;
      const label = s.followedVehicleInfo?.typeLabel ?? "Vehicle";
      return {
        followedNotice: `${label} #${arrivedVehicleId} ended its trip.`,
        followedVehicleId: null,
        followedVehicleInfo: null,
        cameraMode: s.cameraMode === "follow" ? "overview" : s.cameraMode,
      };
    }),
  dismissFollowedNotice: () => set({ followedNotice: null }),

  // M3 Sandbox edit actions
  toggleCloseEdge: (edgeId) =>
    set((s) => {
      const alreadyClosed = s.sandboxEdits.some(
        (e) => e.type === "close_edge" && e.edgeId === edgeId,
      );
      const nextEdits = mergeSandboxEdit(
        s.sandboxEdits,
        { type: "close_edge", edgeId },
        alreadyClosed,
      );
      return commitSandboxEdits(s, nextEdits);
    }),
  toggleOneWayEdge: (edgeId) =>
    set((s) => {
      const alreadyOneWay = s.sandboxEdits.some(
        (e) => e.type === "set_oneway" && e.edgeId === edgeId && e.oneway,
      );
      const nextEdits = mergeSandboxEdit(
        s.sandboxEdits,
        { type: "set_oneway", edgeId, oneway: !alreadyOneWay },
        alreadyOneWay,
      );
      return commitSandboxEdits(s, nextEdits);
    }),
  setSignalPhaseGreen: (nodeId, phaseIndex, greenSec, defaultGreenSec) =>
    set((s) => {
      const clamped = Math.max(5, Math.min(120, Math.round(greenSec)));
      const nextEdits = mergeSandboxEdit(
        s.sandboxEdits,
        { type: "set_signal_timing", nodeId, phaseIndex, greenSec: clamped },
        clamped === Math.round(defaultGreenSec),
      );
      return commitSandboxEdits(s, nextEdits);
    }),
  toggleSignalEnabled: (nodeId) =>
    set((s) => {
      const alreadyDisabled = s.sandboxEdits.some(
        (e) => e.type === "toggle_signal" && e.nodeId === nodeId && !e.enabled,
      );
      const nextEdits = mergeSandboxEdit(
        s.sandboxEdits,
        { type: "toggle_signal", nodeId, enabled: alreadyDisabled },
        alreadyDisabled,
      );
      return commitSandboxEdits(s, nextEdits);
    }),
  toggleSmartLight: (nodeId) =>
    set((s) => {
      const isSmart = s.sandboxEdits.some(
        (e) => e.type === "set_smart_light" && e.nodeId === nodeId,
      );
      return commitSandboxEdits(
        s,
        mergeSandboxEdit(s.sandboxEdits, { type: "set_smart_light", nodeId }, isSmart),
      );
    }),
  toggleNewSignal: (nodeId) =>
    set((s) => {
      const added = s.sandboxEdits.some((e) => e.type === "add_signal" && e.nodeId === nodeId);
      const others = s.sandboxEdits.filter((e) => !("nodeId" in e && e.nodeId === nodeId));
      return commitSandboxEdits(s, added ? others : [...others, { type: "add_signal", nodeId }]);
    }),
  moveSignal: (fromNodeId, toNodeId) =>
    set((s) => {
      const added = s.sandboxEdits.some((e) => e.type === "add_signal" && e.nodeId === fromNodeId);
      const others = s.sandboxEdits.filter((e) => !("nodeId" in e && e.nodeId === fromNodeId));
      return {
        ...commitSandboxEdits(s, [
          ...others,
          // A light from the map stays standing but dark
          ...(added
            ? []
            : [{ type: "toggle_signal" as const, nodeId: fromNodeId, enabled: false }]),
          { type: "add_signal", nodeId: toNodeId },
        ]),
        selectedNodeId: toNodeId,
        selectedSignalState: null,
      };
    }),
  setCrosswalk: (siteId, marked) =>
    set((s) => {
      const changed = s.sandboxEdits.some((e) => e.type === "set_crosswalk" && e.siteId === siteId);
      return commitSandboxEdits(
        s,
        // Changing it a second time brings back what the map had
        mergeSandboxEdit(s.sandboxEdits, { type: "set_crosswalk", siteId, marked }, changed),
      );
    }),
  setSignalControl: (control) =>
    set((s) => {
      if (deriveSignalControlFromEdits(s.sandboxEdits) === control) return s;
      const nextEdits = mergeSandboxEdit(
        s.sandboxEdits,
        { type: "set_signal_control", control },
        control === "fixed",
      );
      return commitSandboxEdits(s, nextEdits);
    }),
  setJeepneyStopPolicy: (policy) =>
    set((s) => {
      if (s.jeepneyStopPolicy === policy) return s;
      const nextEdits = mergeSandboxEdit(
        s.sandboxEdits,
        { type: "set_jeepney_stops", policy },
        policy === "anywhere",
      );
      return commitSandboxEdits(s, nextEdits);
    }),
  removeSandboxEditAt: (index) =>
    set((s) => {
      if (index < 0 || index >= s.sandboxEdits.length) return s;
      const nextEdits = s.sandboxEdits.filter((_, idx) => idx !== index);
      return commitSandboxEdits(s, nextEdits);
    }),
  undoSandboxEdit: () =>
    set((s) => {
      if (s.undoStack.length === 0) return s;
      const prev = s.undoStack[s.undoStack.length - 1] ?? [];
      const nextUndo = s.undoStack.slice(0, -1);
      const nextRedo = pushUndoHistory(s.redoStack, s.sandboxEdits);
      return {
        sandboxEdits: prev,
        undoStack: nextUndo,
        redoStack: nextRedo,
        enableCurbParking: deriveCurbParkingFromEdits(prev),
        jeepneyStopPolicy: deriveJeepneyStopPolicyFromEdits(prev),
        ...(prev.length === 0 ? { baselineComparison: null } : {}),
        ...rebuildFields(s, prev),
      };
    }),
  redoSandboxEdit: () =>
    set((s) => {
      if (s.redoStack.length === 0) return s;
      const next = s.redoStack[s.redoStack.length - 1] ?? [];
      const nextRedo = s.redoStack.slice(0, -1);
      const nextUndo = pushUndoHistory(s.undoStack, s.sandboxEdits);
      return {
        sandboxEdits: next,
        undoStack: nextUndo,
        redoStack: nextRedo,
        enableCurbParking: deriveCurbParkingFromEdits(next),
        jeepneyStopPolicy: deriveJeepneyStopPolicyFromEdits(next),
        ...(next.length === 0 ? { baselineComparison: null } : {}),
        ...rebuildFields(s, next),
      };
    }),
  clearAllSandboxEdits: () =>
    set((s) => {
      if (s.sandboxEdits.length === 0) return s;
      return commitSandboxEdits(s, []);
    }),
  replayFromStart: () =>
    set((s) => ({
      ...replayFields(s),
      // The tutorial waits for several simulated minutes, so it plays them fast
      ...(s.tutorialStep === "replay_road" || s.tutorialStep === "replay_lights"
        ? { simSpeed: 8 as const }
        : {}),
    })),
  setSandboxRuntimeState: (payload) =>
    set((s) => ({
      closedEdgeIds: keepIfEqual(s.closedEdgeIds, payload.closedEdgeIds),
      oneWayOverrideEdgeIds: keepIfEqual(s.oneWayOverrideEdgeIds, payload.oneWayOverrideEdgeIds),
      disabledSignalNodeIds: keepIfEqual(s.disabledSignalNodeIds, payload.disabledSignalNodeIds),
      signalTimings: keepIfEqual(s.signalTimings, payload.signalTimings),
      baselineComparison:
        payload.comparison !== undefined ? payload.comparison : s.baselineComparison,
    })),
  openTutorial: () => set({ tutorialStep: "welcome", tour: null }),
  nextTutorialStep: () =>
    set((s) => {
      if (s.tutorialStep === null) return s;
      const next = TUTORIAL_STEPS[TUTORIAL_STEPS.indexOf(s.tutorialStep) + 1];
      return next ? enterTutorialStep(s, next) : s;
    }),
  syncTutorial: (trafficMenuOpened = false) =>
    set((s) => {
      if (s.tutorialStep === null) return s;
      const comparison = s.baselineComparison;
      const next = followTutorial(s.tutorialStep, {
        edits: s.sandboxEdits,
        trafficMenuOpened,
        fairComparison: Boolean(comparison?.baselineReady && !comparison.editedMidRun),
        simTimeSec: comparison?.editedSample?.simTimeSec ?? 0,
      });
      return next === s.tutorialStep ? s : enterTutorialStep(s, next);
    }),
  closeTutorial: () => {
    writeStorage(TUTORIAL_KEY, "closed");
    set((s) => ({
      tutorialStep: null,
      ...(s.tutorialStep === "welcome" ? {} : { simSpeed: 1 as const, simRunning: true }),
    }));
  },
  openSuggestions: () => {
    writeStorage(TUTORIAL_KEY, "closed");
    set({ tutorialStep: null, tour: { step: "list", nodeId: null, by: "ai", scores: {} } });
  },
  startTour: (nodeId) =>
    set((s) => {
      const tour: Tour = { step: "problem", nodeId, by: "ai", scores: {} };
      const area = tourArea(tour);
      if (!area) return s;
      return {
        ...(s.sandboxEdits.length > 0 ? commitSandboxEdits(s, []) : {}),
        ...tourTraffic(s),
        ...CLEAR_SELECTION,
        tour,
        simSpeed: 4,
        showCongestionOverlay: true,
        cameraMode: "overview",
        cameraCommand: {
          kind: "focus_point",
          pointXY: [area.x, area.y],
          tick: s.cameraCommand.tick + 1,
        },
      };
    }),
  watchAiFix: () =>
    set((s) => {
      const area = tourArea(s.tour);
      if (!s.tour || !area || area.edits.length === 0) return s;
      return {
        ...commitSandboxEdits(s, [...area.edits]),
        ...tourTraffic(s),
        ...CLEAR_SELECTION,
        simSpeed: 8,
        inspectorOpen: false,
        tour: { ...s.tour, step: "run", by: "ai" },
      };
    }),
  tryOwnFix: () =>
    set((s) => {
      if (!s.tour) return s;
      return {
        // Keep the person's own changes when they come back to improve them
        ...(s.tour.by === "ai" && s.sandboxEdits.length > 0 ? commitSandboxEdits(s, []) : {}),
        tour: { ...s.tour, step: "try", by: "you" },
        simRunning: true,
        simSpeed: 1,
      };
    }),
  testOwnFix: () =>
    set((s) => {
      if (!s.tour || s.sandboxEdits.length === 0) return s;
      return {
        ...tourTraffic(s),
        simSpeed: 8,
        inspectorOpen: false,
        tour: { ...s.tour, step: "run", by: "you" },
      };
    }),
  syncTour: () =>
    set((s) => {
      if (s.tour?.step !== "run") return s;
      if (s.sandboxEdits.length === 0) return { tour: { ...s.tour, step: "problem" } };
      // Someone may change the AI's fix while it plays, or undo back to it
      const by = sameEdits(s.sandboxEdits, tourArea(s.tour)?.edits ?? []) ? "ai" : "you";
      const tour: Tour = by === s.tour.by ? s.tour : { ...s.tour, by };
      const c = s.baselineComparison;
      const before = c?.baselineSample?.areaDelay;
      const after = c?.editedSample?.areaDelay;
      const seconds = c?.editedSample?.simTimeSec ?? 0;
      if (c?.editedMidRun || !before || after == null || seconds < TOUR_RUN_SEC) return { tour };
      return {
        simRunning: false,
        tour: {
          ...tour,
          step: "result",
          scores: { ...tour.scores, [by]: 100 * (after / before - 1) },
        },
      };
    }),
  closeTour: () =>
    set((s) => ({
      tour: null,
      ...(s.tour === null || s.tour.step === "list" ? {} : { simSpeed: 1, simRunning: true }),
    })),
}));
