import { ArrowLeft, Play, X } from "lucide-react";
import { type ReactNode, useEffect } from "react";

import { Disclosure } from "@/components/hud/explain";
import { formatEditLabel } from "@/components/hud/labels";
import { RunProgress } from "@/components/hud/Tutorial";
import { Button } from "@/components/ui/button";
import type { EdgeData } from "@/data/schemas";
import {
  describeProblem,
  describeTest,
  mainCauses,
  type Suggestion,
  SUGGESTIONS,
  type Tour,
  tourArea,
  TOUR_RUN_SEC,
  VERDICT_LABELS,
} from "@/guide/suggestions";
import { useAppStore } from "@/store/useAppStore";

function Text({ children }: { children: ReactNode }) {
  return <p className="text-sm text-pretty text-muted-foreground">{children}</p>;
}

function AreaList() {
  const startTour = useAppStore((s) => s.startTour);
  const hasEdits = useAppStore((s) => s.sandboxEdits.length > 0);
  return (
    <>
      <Text>
        The {SUGGESTIONS.areas.length} worst traffic spots in this simulation. The AI tried{" "}
        {SUGGESTIONS.mixesTried.toLocaleString()} mixes of changes in the simulator and tested the
        best ones on new traffic.
      </Text>
      <Text>
        It never switches a light off. Nobody crashes in this simulation, so that would look better
        than it is.
      </Text>
      {hasEdits && <Text>A tour removes your changes. Undo brings them back.</Text>}
      <ol className="flex flex-col">
        {SUGGESTIONS.areas.map((area) => (
          <li key={area.nodeId} className="border-b border-border/60 last:border-b-0">
            <Button
              variant="ghost"
              onClick={() => startTour(area.nodeId)}
              className="-mx-2 h-auto min-h-12 w-[calc(100%+1rem)] justify-between gap-3 px-2 py-1.5 text-left whitespace-normal"
            >
              <span className="flex flex-col">
                <span>{area.name}</span>
                <span className="text-xs font-normal tabular-nums text-muted-foreground">
                  {area.delaySharePct.toFixed(1)}% of all waiting
                </span>
              </span>
              <span className="shrink-0 text-xs font-normal text-muted-foreground">
                {VERDICT_LABELS[area.verdict]}
              </span>
            </Button>
          </li>
        ))}
      </ol>
    </>
  );
}

function Causes({ area }: { area: Suggestion }) {
  return (
    <div>
      <h3 className="mb-1 text-xs font-semibold">What vehicles wait for here</h3>
      <dl className="flex flex-col gap-1.5 text-xs">
        {mainCauses(area).map(({ label, pct }) => (
          <div key={label}>
            <div className="flex justify-between gap-2">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="font-medium tabular-nums">{pct}%</dd>
            </div>
            <div aria-hidden="true" className="h-1.5 overflow-hidden rounded-full bg-secondary">
              <div
                className="h-full w-full origin-left bg-primary"
                style={{ transform: `scaleX(${pct / 100})` }}
              />
            </div>
          </div>
        ))}
      </dl>
    </div>
  );
}

function Changes({
  area,
  edgeById,
}: {
  area: Suggestion;
  edgeById: ReadonlyMap<string, EdgeData>;
}) {
  return (
    <ul className="flex list-disc flex-col gap-1 pl-4 text-sm marker:text-muted-foreground">
      {area.edits.map((edit) => {
        const label = formatEditLabel(edit, edgeById);
        return <li key={label}>{label}</li>;
      })}
    </ul>
  );
}

function Actions({ area, tour }: { area: Suggestion; tour: Tour }) {
  const watchAiFix = useAppStore((s) => s.watchAiFix);
  const tryOwnFix = useAppStore((s) => s.tryOwnFix);
  const canWatch = area.edits.length > 0 && !(tour.step === "result" && tour.by === "ai");
  return (
    <div className="flex flex-wrap justify-end gap-1.5">
      <Button
        variant={canWatch ? "outline" : "default"}
        onClick={tryOwnFix}
        className="min-h-11 px-3"
      >
        {tour.scores.you === undefined ? "Try it myself" : "Change mine again"}
      </Button>
      {canWatch && (
        <Button onClick={watchAiFix} className="min-h-11 px-3">
          <Play aria-hidden="true" />
          Watch the AI’s fix
        </Button>
      )}
    </div>
  );
}

const score = (pct: number) =>
  Math.abs(pct) < 0.5 ? "no change" : `${Math.abs(pct).toFixed(0)}% ${pct < 0 ? "less" : "more"}`;

function Scores({ tour }: { tour: Tour }) {
  const rows = [
    ["Your changes", tour.scores.you],
    ["The AI’s changes", tour.scores.ai],
  ] as const;
  return (
    <div>
      <h3 className="text-xs font-semibold">Waiting near this junction, in this run</h3>
      <dl>
        {rows.map(
          ([label, pct]) =>
            pct !== undefined && (
              <div key={label} className="flex min-h-8 items-center justify-between gap-3 text-sm">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="font-medium tabular-nums">{score(pct)}</dd>
              </div>
            ),
        )}
      </dl>
    </div>
  );
}

function TourBody({
  area,
  tour,
  edgeById,
}: {
  area: Suggestion;
  tour: Tour;
  edgeById: ReadonlyMap<string, EdgeData>;
}) {
  const hasEdits = useAppStore((s) => s.sandboxEdits.length > 0);
  const testOwnFix = useAppStore((s) => s.testOwnFix);
  switch (tour.step) {
    case "list":
      return null;
    case "problem":
      return (
        <>
          <p className="text-sm text-pretty">{describeProblem(area)}</p>
          <Text>
            {area.delaySharePct.toFixed(1)}% of all waiting in the simulated city happens on the way
            to this junction.
          </Text>
          <Causes area={area} />
          {area.verdict !== "helps" && <Text>{describeTest(area)}</Text>}
          <Actions area={area} tour={tour} />
        </>
      );
    case "try":
      return (
        <>
          <p className="text-sm text-pretty">{describeProblem(area)}</p>
          <Text>
            Click a road or a traffic light near the marked junction and change it: green times,
            lights, crosswalks or one-way streets. Then test it on the same traffic.
          </Text>
          {area.edits.length > 0 && (
            <Disclosure label="Show what the AI would change">
              <Changes area={area} edgeById={edgeById} />
            </Disclosure>
          )}
          <Button disabled={!hasEdits} onClick={testOwnFix} className="min-h-11 self-end px-4">
            <Play aria-hidden="true" />
            Test my changes
          </Button>
        </>
      );
    case "run":
      return (
        <>
          {tour.by === "ai" ? (
            <>
              <Text>The same traffic, now with the AI’s changes:</Text>
              <Changes area={area} edgeById={edgeById} />
            </>
          ) : (
            <Text>The same traffic, now with your changes.</Text>
          )}
          <RunProgress runSec={TOUR_RUN_SEC} />
        </>
      );
    case "result":
      return (
        <>
          <Scores tour={tour} />
          <Text>One run can be lucky, so the AI’s changes were tested many times.</Text>
          <p className="text-sm text-pretty">{describeTest(area)}</p>
          <Disclosure label="What the AI changed">
            <Changes area={area} edgeById={edgeById} />
          </Disclosure>
          <Actions area={area} tour={tour} />
        </>
      );
  }
}

/** What the search found for each traffic spot, as a list and a guided tour of each. */
export function Suggestions({ edgeById }: { edgeById: ReadonlyMap<string, EdgeData> }) {
  const tour = useAppStore((s) => s.tour);
  const edits = useAppStore((s) => s.sandboxEdits);
  const comparison = useAppStore((s) => s.baselineComparison);
  const sync = useAppStore((s) => s.syncTour);
  const close = useAppStore((s) => s.closeTour);
  const openList = useAppStore((s) => s.openSuggestions);
  const testing = tour?.step === "run";
  useEffect(() => {
    if (testing) sync();
  }, [testing, edits, comparison, sync]);
  if (!tour) return null;
  const area = tourArea(tour);
  return (
    <section
      aria-label="AI suggestions"
      className="panel-scroll panel-motion pointer-events-auto flex max-h-[42vh] w-full max-w-sm flex-col gap-2 overflow-y-auto rounded-xl bg-card p-3 shadow-raised md:max-h-full"
    >
      <div className="flex items-start justify-between gap-2">
        {area && (
          <Button
            variant="ghost"
            size="icon"
            onClick={openList}
            aria-label="Back to all traffic spots"
            title="All traffic spots"
            className="-mt-2 -ml-2 size-11"
          >
            <ArrowLeft aria-hidden="true" />
          </Button>
        )}
        <h2 aria-live="polite" className="flex-1 text-sm font-semibold text-balance">
          {area ? area.name : "What the AI suggests"}
        </h2>
        <Button
          variant="ghost"
          size="icon"
          onClick={close}
          aria-label="Close the AI suggestions"
          title="Close"
          className="-mt-2 -mr-2 size-11"
        >
          <X aria-hidden="true" />
        </Button>
      </div>
      {area ? <TourBody area={area} tour={tour} edgeById={edgeById} /> : <AreaList />}
      <p className="text-xs text-pretty text-muted-foreground">
        Found and tested in this simulation only. Not advice for the real streets.
      </p>
    </section>
  );
}
