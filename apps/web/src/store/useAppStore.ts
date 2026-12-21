import {
  type NagaStandbyStation,
  type SignalRuntimeState,
  type SimMetrics,
  TIME_OF_DAY_PROFILES,
  type TimeOfDayId,
  type VehicleInspectInfo,
} from "@naga/sim-core";
import { create } from "zustand";

import type { SimSpeed } from "@/worker/simProtocol";

export type ThemeMode = "light" | "dark";
export type QualityMode = "normal" | "low";
export type CameraMode = "overview" | "street" | "follow";

export const SIM_SPEEDS: readonly SimSpeed[] = [0.5, 1, 2, 4, 8] as const;
export const DEFAULT_SIM_SEED = 20260730;
export const DEFAULT_TIME_OF_DAY: TimeOfDayId = "morning_rush";
export const DEFAULT_SPAWN_RATE_PER_MIN =
  TIME_OF_DAY_PROFILES[DEFAULT_TIME_OF_DAY].defaultSpawnRatePerMin;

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
  description: "Default 7:30 AM rush framing over Plaza Quezon, SM City Naga, and Panganiban Drive",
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

interface AppState {
  theme: ThemeMode;
  quality: QualityMode;
  cameraMode: CameraMode;
  fps: number;
  suggestLowQuality: boolean;
  lowQualityPromptDismissed: boolean;
  inspectorOpen: boolean;
  showContextRoads: boolean;
  showSignalMarkers: boolean;
  showRoadRules: boolean;
  showBusCorridor: boolean;
  showCongestionOverlay: boolean;
  showControlHints: boolean;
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
  showStationMarkers: boolean;
  stations: readonly NagaStandbyStation[];
  selectedStationId: string | null;
  simMetrics: SimMetrics | null;
  workerError: string | null;
  followedVehicleId: number | null;
  followedVehicleInfo: VehicleInspectInfo | null;
  followedNotice: string | null;

  setTheme: (theme: ThemeMode) => void;
  toggleTheme: () => void;
  setQuality: (quality: QualityMode) => void;
  toggleQuality: () => void;
  setCameraMode: (mode: Exclude<CameraMode, "follow">, instant?: boolean) => void;
  setFps: (fps: number) => void;
  triggerLowQualitySuggestion: () => void;
  dismissLowQualityPrompt: () => void;
  setInspectorOpen: (open: boolean) => void;
  toggleInspector: () => void;
  setShowContextRoads: (show: boolean) => void;
  setShowSignalMarkers: (show: boolean) => void;
  setShowRoadRules: (show: boolean) => void;
  setShowBusCorridor: (show: boolean) => void;
  setShowCongestionOverlay: (show: boolean) => void;
  setShowControlHints: (show: boolean) => void;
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
  cycleSimSpeed: () => void;
  setSpawnRatePerMin: (rate: number) => void;
  setTimeOfDay: (timeOfDay: TimeOfDayId) => void;
  setEnableCurbParking: (enabled: boolean) => void;
  setShowStationMarkers: (show: boolean) => void;
  setStations: (stations: readonly NagaStandbyStation[]) => void;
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

function detectInitialTheme(): ThemeMode {
  const saved = readStorage("naga-theme");
  if (saved === "light" || saved === "dark") return saved;
  return "light";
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

const DEFAULT_PRESET = DEFAULT_LANDMARK;
const initialQuality = detectInitialQuality();

export const useAppStore = create<AppState>((set) => ({
  theme: detectInitialTheme(),
  quality: initialQuality,
  cameraMode: "overview",
  fps: 0,
  suggestLowQuality: false,
  lowQualityPromptDismissed: false,
  inspectorOpen: detectInitialInspectorOpen(),
  showContextRoads: true,
  showSignalMarkers: true,
  showRoadRules: true,
  showBusCorridor: false,
  showCongestionOverlay: true,
  showControlHints: detectInitialInspectorOpen(),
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
  showStationMarkers: true,
  stations: [],
  selectedStationId: null,
  simMetrics: null,
  workerError: null,
  followedVehicleId: null,
  followedVehicleInfo: null,
  followedNotice: null,

  setTheme: (theme) => {
    writeStorage("naga-theme", theme);
    set({ theme });
  },
  toggleTheme: () =>
    set((s) => {
      const next: ThemeMode = s.theme === "light" ? "dark" : "light";
      writeStorage("naga-theme", next);
      return { theme: next };
    }),
  setQuality: (quality) => {
    writeStorage("naga-quality", quality);
    set({
      quality,
      maxVehicles: quality === "low" ? 300 : 1000,
      suggestLowQuality: false,
    });
  },
  toggleQuality: () =>
    set((s) => {
      const next: QualityMode = s.quality === "normal" ? "low" : "normal";
      writeStorage("naga-quality", next);
      return {
        quality: next,
        maxVehicles: next === "low" ? 300 : 1000,
        suggestLowQuality: false,
      };
    }),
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
  setShowContextRoads: (show) => set({ showContextRoads: show }),
  setShowSignalMarkers: (show) => set({ showSignalMarkers: show }),
  setShowRoadRules: (show) => set({ showRoadRules: show }),
  setShowBusCorridor: (show) => set({ showBusCorridor: show }),
  setShowCongestionOverlay: (show) => set({ showCongestionOverlay: show }),
  setShowControlHints: (show) => set({ showControlHints: show }),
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
      // Always clear prior node's signal countdown so paused switches never inherit stale timing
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
  cycleSimSpeed: () =>
    set((s) => {
      const idx = SIM_SPEEDS.indexOf(s.simSpeed);
      const next = SIM_SPEEDS[(idx + 1) % SIM_SPEEDS.length] ?? 1;
      return { simSpeed: next };
    }),
  setSpawnRatePerMin: (rate) => set({ spawnRatePerMin: Math.max(0, Math.min(3000, rate)) }),
  setTimeOfDay: (timeOfDay) =>
    set((s) => ({
      timeOfDay,
      spawnRatePerMin:
        s.spawnRatePerMin >= 600
          ? s.spawnRatePerMin
          : TIME_OF_DAY_PROFILES[timeOfDay].defaultSpawnRatePerMin,
    })),
  setEnableCurbParking: (enabled) => set({ enableCurbParking: enabled }),
  setShowStationMarkers: (show) => set({ showStationMarkers: show }),
  setStations: (stations) => set({ stations }),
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
  resetSim: () =>
    set((s) => ({
      simResetNonce: s.simResetNonce + 1,
      simMetrics: null,
      workerError: null,
      followedVehicleId: null,
      followedVehicleInfo: null,
      followedNotice: null,
      cameraMode: s.cameraMode === "follow" ? "overview" : s.cameraMode,
    })),
  setSimMetrics: (metrics) => set({ simMetrics: metrics }),
  setWorkerError: (message) => set({ workerError: message }),
  followVehicle: (vehicleId) =>
    set((s) => ({
      cameraMode: "follow",
      followedVehicleId: vehicleId,
      // Clear previous vehicle's details immediately so stale info never flashes on newly picked vehicle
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
        followedNotice: `${label} #${arrivedVehicleId} arrived at its destination.`,
        followedVehicleId: null,
        followedVehicleInfo: null,
        cameraMode: s.cameraMode === "follow" ? "overview" : s.cameraMode,
      };
    }),
  dismissFollowedNotice: () => set({ followedNotice: null }),
}));
