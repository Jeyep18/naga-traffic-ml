import { TimerReset, X } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { describeResult, readResult, type Verdict } from "@/guide/metricGuide";
import { TUTORIAL_RUN_SEC, TUTORIAL_STEPS, type TutorialStep } from "@/guide/tutorial";
import { TUTORIAL_PLACE } from "@/guide/tutorialPlace";
import { TRAFFIC_RAMP } from "@/scene/trafficColors";
import { useAppStore } from "@/store/useAppStore";

const LAST = TUTORIAL_STEPS.length - 1;

/** Marks the control that the current step is about. */
export function useGuideRing(...steps: TutorialStep[]): string {
  return useAppStore((s) =>
    s.tutorialStep !== null && steps.includes(s.tutorialStep) ? "guide-ring" : "",
  );
}

/** Keeps the tutorial in step with what the person does anywhere in the app. */
function useTutorialSync() {
  const step = useAppStore((s) => s.tutorialStep);
  const edits = useAppStore((s) => s.sandboxEdits);
  const comparison = useAppStore((s) => s.baselineComparison);
  const sync = useAppStore((s) => s.syncTutorial);
  useEffect(() => {
    if (step !== null) sync();
  }, [step, edits, comparison, sync]);
}

/** Starts the fair test and shows how far it is. */
export function RunProgress({ runSec = TUTORIAL_RUN_SEC }: { runSec?: number }) {
  const seconds = useAppStore((s) => {
    const c = s.baselineComparison;
    return c && !c.editedMidRun ? (c.editedSample?.simTimeSec ?? 0) : 0;
  });
  const replay = useAppStore((s) => s.replayFromStart);
  if (seconds <= 0) {
    return (
      <Button onClick={replay} className="min-h-11 self-end px-4">
        <TimerReset aria-hidden="true" />
        Replay from 00:00
      </Button>
    );
  }
  const share = Math.min(1, seconds / runSec);
  return (
    <div>
      <div
        role="progressbar"
        aria-label="Simulated time watched"
        aria-valuemin={0}
        aria-valuemax={runSec / 60}
        aria-valuenow={Math.floor(seconds / 60)}
        className="h-1.5 overflow-hidden rounded-full bg-secondary"
      >
        <div
          className="h-full origin-left bg-primary transition-transform duration-200 ease-out"
          style={{ transform: `scaleX(${share})` }}
        />
      </div>
      <p className="mt-1 text-xs tabular-nums text-muted-foreground">
        {Math.floor(seconds / 60)} of {runSec / 60} simulated minutes
      </p>
    </div>
  );
}

const ANSWERS = [
  ["better", "Better"],
  ["same", "About the same"],
  ["worse", "Worse"],
] as const;

/** Asks the person to judge the result first, then shows how to read it. */
function ReadResult({
  question,
  why,
}: {
  question: string;
  why: Readonly<Partial<Record<Verdict, string>>>;
}) {
  const comparison = useAppStore((s) => s.baselineComparison);
  const next = useAppStore((s) => s.nextTutorialStep);
  const [answer, setAnswer] = useState<Verdict | null>(null);
  const before = comparison?.baselineSample;
  const after = comparison?.editedSample;
  if (!before || !after) return null;
  const result = readResult(after, before);
  return (
    <>
      <p className="text-sm text-pretty text-muted-foreground">
        Look at <strong className="font-semibold text-foreground">Time on the road</strong> in Your
        changes. Before is the same traffic without your change. {question}
      </p>
      {answer === null ? (
        <div role="group" aria-label={question} className="flex flex-wrap gap-1.5">
          {ANSWERS.map(([value, label]) => (
            <Button
              key={value}
              variant="outline"
              onClick={() => setAnswer(value)}
              className="min-h-11 px-3"
            >
              {label}
            </Button>
          ))}
        </div>
      ) : (
        <>
          <p role="status" className="text-sm text-pretty">
            <strong className="font-semibold">
              {answer === result.verdict ? "Yes. " : "Not quite. "}
            </strong>
            {describeResult(result)} It went from {before.avgTimeOnRoadSec.toFixed(0)} s to{" "}
            {after.avgTimeOnRoadSec.toFixed(0)} s, and less is better. {why[result.verdict]}
          </p>
          <Button onClick={next} className="min-h-11 self-end px-4">
            Next
          </Button>
        </>
      )}
    </>
  );
}

function Text({ children }: { children: ReactNode }) {
  return <p className="text-sm text-pretty text-muted-foreground">{children}</p>;
}

function NextButton({ label = "Next" }: { label?: string }) {
  const next = useAppStore((s) => s.nextTutorialStep);
  return (
    <Button onClick={next} className="min-h-11 self-end px-4">
      {label}
    </Button>
  );
}

function StepBody({ step }: { step: TutorialStep }) {
  const close = useAppStore((s) => s.closeTutorial);
  const hasEdits = useAppStore((s) => s.sandboxEdits.length > 0);
  switch (step) {
    case "welcome":
      return (
        <>
          <Text>
            This is a small copy of Naga you can change. In about 4 minutes you will close a road,
            change the traffic lights and see for yourself whether it helped.
          </Text>
          {hasEdits && <Text>Starting removes your changes. Undo brings them back.</Text>}
          <div className="flex justify-end gap-1">
            <Button variant="ghost" onClick={close} className="min-h-11 px-3">
              Skip
            </Button>
            <NextButton label="Start" />
          </div>
        </>
      );
    case "colors":
      return (
        <>
          <Text>
            Every road is colored by how well traffic moves on it. Drag to look around, and scroll
            or pinch to zoom.
          </Text>
          <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
            {TRAFFIC_RAMP.map((stop) => (
              <li key={stop.label} className="flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="size-2.5 rounded-full"
                  style={{ backgroundColor: stop.hex }}
                />
                {stop.label}
              </li>
            ))}
          </ul>
          <NextButton />
        </>
      );
    case "traffic_menu":
      return (
        <Text>
          Open the <strong className="font-semibold text-foreground">vehicle count</strong> in the
          bottom bar, the button with the ring. The word next to a number says if it is good or bad.
          Click any number to learn what it means.
        </Text>
      );
    case "close_road":
      return (
        <Text>
          Click the marked road, {TUTORIAL_PLACE.road}, then choose{" "}
          <strong className="font-semibold text-foreground">Close this side</strong>. What do you
          think will happen to the streets around it?
        </Text>
      );
    case "replay_road":
      return (
        <>
          <Text>
            For a fair test, both runs must start the same. Press{" "}
            <strong className="font-semibold text-foreground">Replay from 00:00</strong>, here or in
            Your changes. It plays fast and stops by itself.
          </Text>
          <RunProgress />
        </>
      );
    case "read_road":
      return (
        <ReadResult
          question="Did closing the road help?"
          why={{
            worse: "The traffic did not go away. It took other streets, and those filled up.",
            same: "The streets around it took over the traffic.",
            better: "Without that side, the junctions next to it have less to handle.",
          }}
        />
      );
    case "lights":
      return (
        <Text>
          The road is open again, so that only one thing changes at a time. Open{" "}
          <strong className="font-semibold text-foreground">Rules</strong> in the bottom bar and set
          the traffic lights to Longest queue.
        </Text>
      );
    case "replay_lights":
      return (
        <>
          <Text>
            Now each light picks the side with the most vehicles. Press{" "}
            <strong className="font-semibold text-foreground">Replay from 00:00</strong> again.
          </Text>
          <RunProgress />
        </>
      );
    case "read_lights":
      return (
        <ReadResult
          question="Did the new lights help?"
          why={{
            better: "Green time now goes where the vehicles are.",
            same: "A run this short may not show it. Try a longer one later.",
            worse: "Other runs can turn out differently, so try a longer one later.",
          }}
        />
      );
    case "done":
      return (
        <>
          <Text>
            You know the loop: change one thing, replay, compare. Click any road or traffic light to
            change it. In Rules, “Does it help?” shows what each rule costs. This is a simulation to
            learn from, not a forecast for the real Naga.
          </Text>
          <Button onClick={close} className="min-h-11 self-end px-4">
            Explore on my own
          </Button>
        </>
      );
  }
}

const TITLES: Readonly<Record<TutorialStep, string>> = {
  welcome: "Try to fix Naga’s traffic",
  colors: "Read the road colors",
  traffic_menu: "Check the numbers",
  close_road: "Close a road",
  replay_road: "Test it fairly",
  read_road: "Read the result",
  lights: "Change the traffic lights",
  replay_lights: "Test it again",
  read_lights: "Read the result",
  done: "Now it is your turn",
};

export function Tutorial() {
  const step = useAppStore((s) => s.tutorialStep);
  const close = useAppStore((s) => s.closeTutorial);
  useTutorialSync();
  if (step === null) return null;
  const index = TUTORIAL_STEPS.indexOf(step);
  return (
    <section
      aria-label="Tutorial"
      className="panel-motion pointer-events-auto flex w-full max-w-sm flex-col gap-2 rounded-xl bg-card p-3 shadow-raised"
    >
      <div className="flex items-start justify-between gap-2">
        <div aria-live="polite">
          {index > 0 && (
            <p className="text-xs tabular-nums text-muted-foreground">
              Step {index} of {LAST}
            </p>
          )}
          <h2 className="text-sm font-semibold">{TITLES[step]}</h2>
        </div>
        {step !== "welcome" && (
          <Button
            variant="ghost"
            size="icon"
            onClick={close}
            aria-label="Close the tutorial"
            title="Close the tutorial"
            className="-mt-2 -mr-2 size-11"
          >
            <X aria-hidden="true" />
          </Button>
        )}
      </div>
      <StepBody key={step} step={step} />
    </section>
  );
}
