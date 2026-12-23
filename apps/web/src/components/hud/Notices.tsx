import { AlertTriangle, ArrowDown, ArrowLeft, ArrowRight, ArrowUp } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useAppStore } from "@/store/useAppStore";

export function Alerts() {
  const workerError = useAppStore((s) => s.workerError);
  const resetSim = useAppStore((s) => s.resetSim);
  const suggestLow = useAppStore((s) => s.suggestLowQuality);
  const setQuality = useAppStore((s) => s.setQuality);
  const dismiss = useAppStore((s) => s.dismissLowQualityPrompt);
  return (
    <>
      {workerError && (
        <div
          role="alert"
          className="pointer-events-auto mx-auto flex w-full max-w-xl flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--danger-border)] bg-[var(--danger-bg)] py-1 pr-1 pl-3 text-sm text-[var(--danger-fg)]"
        >
          <span className="flex items-center gap-2">
            <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
            The simulation stopped: {workerError}
          </span>
          <Button onClick={resetSim} className="min-h-11">
            Restart it
          </Button>
        </div>
      )}
      {suggestLow && (
        <div
          role="status"
          className="pointer-events-auto mx-auto flex w-full max-w-xl flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--warning-border)] bg-[var(--warning-bg)] py-1 pr-1 pl-3 text-sm text-[var(--warning-fg)]"
        >
          <span>The map is running slowly on this device.</span>
          <span className="flex gap-1">
            <Button onClick={() => setQuality("low")} className="min-h-11">
              Use low graphics
            </Button>
            <Button variant="ghost" onClick={dismiss} className="min-h-11">
              Not now
            </Button>
          </span>
        </div>
      )}
    </>
  );
}

const PAD = [
  { label: "Move forward", Icon: ArrowUp, forward: 1, right: 0, cell: "col-start-2" },
  { label: "Move left", Icon: ArrowLeft, forward: 0, right: -1, cell: "col-start-1" },
  { label: "Move back", Icon: ArrowDown, forward: -1, right: 0, cell: "col-start-2" },
  { label: "Move right", Icon: ArrowRight, forward: 0, right: 1, cell: "col-start-3" },
] as const;

/** Hold-to-move buttons for street view, mainly for touch. */
export function WalkPad() {
  const mode = useAppStore((s) => s.cameraMode);
  const setHeldMove = useAppStore((s) => s.setHeldMove);
  const step = useAppStore((s) => s.stepStreetCamera);
  if (mode !== "street") return null;
  const stop = () => setHeldMove(0, 0);
  return (
    <div
      role="group"
      aria-label="Move through the street"
      className="pointer-events-auto grid touch-none grid-cols-3 gap-1 rounded-xl bg-card p-1 shadow-raised select-none"
    >
      {PAD.map(({ label, Icon, forward, right, cell }) => (
        <Button
          key={label}
          variant="secondary"
          size="icon"
          aria-label={label}
          onPointerDown={(e) => {
            e.preventDefault();
            e.currentTarget.setPointerCapture(e.pointerId);
            setHeldMove(forward, right);
          }}
          onPointerUp={stop}
          onPointerCancel={stop}
          onLostPointerCapture={stop}
          onClick={(e) => {
            // Keyboard activation has no pointer to hold.
            if (e.detail === 0) step(forward * 12, right * 12);
          }}
          className={`size-11 rounded-lg ${cell}`}
        >
          <Icon aria-hidden="true" />
        </Button>
      ))}
    </div>
  );
}
