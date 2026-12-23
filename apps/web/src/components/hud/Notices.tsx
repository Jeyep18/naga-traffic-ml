import { AlertTriangle, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useAppStore } from "@/store/useAppStore";

const TOUR_STEPS = [
  {
    title: "Watch the 7:30 AM rush",
    body: "Drag to look around. Click any jeepney, bus, tricycle or car to follow it. Road colors show where traffic slows down.",
  },
  {
    title: "Change a road or a traffic light",
    body: "Click a road to close it or make it one-way. Click a traffic light to change its green times. Rules, in the bottom bar, change the whole city.",
  },
  {
    title: "Compare before and after",
    body: "Each change is compared with an unchanged copy of the same traffic. Undo any time with Ctrl+Z.",
  },
] as const;

export function Tour() {
  const step = useAppStore((s) => s.tourStep);
  const next = useAppStore((s) => s.advanceTour);
  const dismiss = useAppStore((s) => s.dismissTour);
  const current = step === null ? undefined : TOUR_STEPS[step];
  if (step === null || !current) return null;
  return (
    <section
      aria-label="Quick tour"
      className="panel-motion pointer-events-auto flex w-full max-w-xs flex-col gap-2 rounded-xl bg-card p-3 shadow-raised"
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-xs tabular-nums text-muted-foreground">
            Step {step + 1} of {TOUR_STEPS.length}
          </p>
          <h2 className="text-sm font-semibold">{current.title}</h2>
        </div>
        <Button
          variant="ghost"
          size="icon"
          onClick={dismiss}
          aria-label="Close the quick tour"
          className="-mt-2 -mr-2 size-11"
        >
          <X aria-hidden="true" />
        </Button>
      </div>
      <p className="text-sm text-pretty text-muted-foreground">{current.body}</p>
      <Button onClick={next} className="min-h-11 self-end px-4">
        {step >= TOUR_STEPS.length - 1 ? "Start exploring" : "Next"}
      </Button>
    </section>
  );
}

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
