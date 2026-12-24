import { Component, type ReactNode, useCallback, useEffect, useState } from "react";

import { HudOverlay } from "@/components/HudOverlay";
import { ErrorScreen, LoadingScreen, WebGLFallbackScreen } from "@/components/StatusScreens";
import { type DistrictBundle, loadDistrictBundle, loadScenery } from "@/data/schemas";
import { NagaScene } from "@/scene/NagaScene";
import { isWebGL2Available } from "@/scene/webglSupport";
import { useAppStore } from "@/store/useAppStore";
import { useSimulationWorker } from "@/worker/useSimulationWorker";

const DISTRICT_PATH = "/data/naga-centro-magsaysay";

type LoadState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; bundle: DistrictBundle };

interface BoundaryProps {
  onWebGLError: () => void;
  children: ReactNode;
}

interface BoundaryState {
  hasError: boolean;
}

class SceneErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  override state: BoundaryState = { hasError: false };

  static getDerivedStateFromError(): BoundaryState {
    return { hasError: true };
  }

  override componentDidCatch(): void {
    this.props.onWebGLError();
  }

  override render(): ReactNode {
    if (this.state.hasError) return null;
    return this.props.children;
  }
}

export function App() {
  const theme = useAppStore((s) => s.theme);
  const [webglStatus, setWebglStatus] = useState<"ok" | "unavailable" | "context_lost">(() =>
    isWebGL2Available() ? "ok" : "unavailable",
  );
  const [loadState, setLoadState] = useState<LoadState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [renderedBuildings, setRenderedBuildings] = useState(0);
  // Terminate the simulation worker immediately if WebGL becomes unavailable or loses context (Medium #13)
  const readyBundle =
    webglStatus === "ok" && loadState.status === "ready" ? loadState.bundle : null;
  const simFrameRef = useSimulationWorker(readyBundle);

  // Flip CSS custom properties once at root when theme changes
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    if (webglStatus !== "ok") return;
    const controller = new AbortController();

    loadDistrictBundle(DISTRICT_PATH, controller.signal)
      .then(async (base) => {
        setRenderedBuildings(base.buildings.totalCount);
        setLoadState({ status: "ready", bundle: base });
        const detailed = await loadScenery(base, DISTRICT_PATH, controller.signal);
        if (!controller.signal.aborted) setLoadState({ status: "ready", bundle: detailed });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        const message = err instanceof Error ? err.message : "Unknown error loading district map.";
        setLoadState({ status: "error", message });
      });

    return () => controller.abort();
  }, [attempt, webglStatus]);

  const handleRetry = useCallback(() => {
    setLoadState({ status: "loading" });
    setAttempt((a) => a + 1);
  }, []);
  const handleReload = useCallback(() => window.location.reload(), []);
  const handleContextLost = useCallback(() => setWebglStatus("context_lost"), []);
  const handleWebGLError = useCallback(() => setWebglStatus("unavailable"), []);

  if (webglStatus !== "ok") {
    return <WebGLFallbackScreen reason={webglStatus} onReload={handleReload} />;
  }

  if (loadState.status === "loading") {
    return <LoadingScreen />;
  }

  if (loadState.status === "error") {
    return <ErrorScreen message={loadState.message} onRetry={handleRetry} />;
  }

  return (
    <main className="relative h-full w-full overflow-hidden bg-background">
      <SceneErrorBoundary onWebGLError={handleWebGLError}>
        <NagaScene
          bundle={loadState.bundle}
          simFrameRef={simFrameRef}
          onWebGLContextLost={handleContextLost}
          onBuildingsCountChange={setRenderedBuildings}
        />
      </SceneErrorBoundary>
      <HudOverlay bundle={loadState.bundle} renderedBuildings={renderedBuildings} />
    </main>
  );
}
