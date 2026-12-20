import { create } from "zustand";

export type ThemeMode = "light" | "dark";
export type QualityMode = "normal" | "low";
export type CameraMode = "overview" | "street";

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
  showControlHints: boolean;
  selectedEdgeId: string | null;
  selectedNodeId: string | null;
  cameraCommand: CameraMoveCommand;
  heldMove: HeldMoveVector;

  setTheme: (theme: ThemeMode) => void;
  toggleTheme: () => void;
  setQuality: (quality: QualityMode) => void;
  toggleQuality: () => void;
  setCameraMode: (mode: CameraMode, instant?: boolean) => void;
  setFps: (fps: number) => void;
  triggerLowQualitySuggestion: () => void;
  dismissLowQualityPrompt: () => void;
  setInspectorOpen: (open: boolean) => void;
  toggleInspector: () => void;
  setShowContextRoads: (show: boolean) => void;
  setShowSignalMarkers: (show: boolean) => void;
  setShowControlHints: (show: boolean) => void;
  selectEdge: (edgeId: string | null) => void;
  selectNode: (nodeId: string | null) => void;
  jumpToPreset: (preset: LandmarkPreset) => void;
  resetCamera: (instant?: boolean) => void;
  stepStreetCamera: (stepForwardM: number, stepRightM?: number) => void;
  setHeldMove: (forward: -1 | 0 | 1, right: -1 | 0 | 1) => void;
  focusPoint: (x: number, y: number) => void;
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

export const useAppStore = create<AppState>((set) => ({
  theme: detectInitialTheme(),
  quality: detectInitialQuality(),
  cameraMode: "overview",
  fps: 0,
  suggestLowQuality: false,
  lowQualityPromptDismissed: false,
  inspectorOpen: detectInitialInspectorOpen(),
  showContextRoads: true,
  showSignalMarkers: true,
  showControlHints: detectInitialInspectorOpen(),
  selectedEdgeId: null,
  selectedNodeId: null,
  cameraCommand: { kind: "preset", preset: DEFAULT_PRESET, tick: 0 },
  heldMove: { forward: 0, right: 0 },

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
      suggestLowQuality: false,
    });
  },
  toggleQuality: () =>
    set((s) => {
      const next: QualityMode = s.quality === "normal" ? "low" : "normal";
      writeStorage("naga-quality", next);
      return {
        quality: next,
        suggestLowQuality: false,
      };
    }),
  setCameraMode: (mode, instant = false) =>
    set((s) => ({
      cameraMode: mode,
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
  setShowControlHints: (show) => set({ showControlHints: show }),
  selectEdge: (edgeId) =>
    set((s) => ({
      selectedEdgeId: edgeId,
      selectedNodeId: null,
      inspectorOpen: edgeId !== null ? true : s.inspectorOpen,
    })),
  selectNode: (nodeId) =>
    set((s) => ({
      selectedNodeId: nodeId,
      selectedEdgeId: null,
      inspectorOpen: nodeId !== null ? true : s.inspectorOpen,
    })),
  jumpToPreset: (preset) =>
    set((s) => ({
      cameraMode: "overview",
      heldMove: { forward: 0, right: 0 },
      cameraCommand: { kind: "preset", preset, tick: s.cameraCommand.tick + 1 },
    })),
  resetCamera: (instant = false) =>
    set((s) => ({
      cameraMode: "overview",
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
      cameraCommand: {
        kind: "focus_point",
        pointXY: [x, y],
        tick: s.cameraCommand.tick + 1,
      },
    })),
}));
