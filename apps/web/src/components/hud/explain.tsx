import { ChevronDown } from "lucide-react";
import { type ReactNode, useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { METRIC_GUIDE, type Level, type MetricId, type Reading } from "@/guide/metricGuide";
import type { RuleGuide } from "@/guide/ruleGuide";
import { cn } from "@/lib/utils";
import { TRAFFIC_RAMP } from "@/scene/trafficColors";

/** The same colors as the roads, so "Jammed" looks like a jam. */
const LEVEL_COLOR: Readonly<Record<Level, string>> = {
  good: TRAFFIC_RAMP[0].hex,
  fair: TRAFFIC_RAMP[1].hex,
  poor: TRAFFIC_RAMP[3].hex,
};

function Chevron({ open }: { open: boolean }) {
  return (
    <ChevronDown
      aria-hidden="true"
      className={cn(
        "size-4 shrink-0 text-muted-foreground transition-transform duration-150 ease-out",
        open && "rotate-180",
      )}
    />
  );
}

/** A button that shows or hides more text below it. */
export function Disclosure({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div>
      <Button
        variant="ghost"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        className="-mx-2 min-h-11 px-2 text-xs"
      >
        {label}
        <Chevron open={open} />
      </Button>
      <div id={id} hidden={!open}>
        {children}
      </div>
    </div>
  );
}

const PARTS = [
  ["helps", "How it helps"],
  ["costs", "What it costs"],
  ["tested", "In our test"],
] as const;

export function RuleParts({ guide }: { guide: RuleGuide }) {
  return (
    <dl className="flex flex-col gap-2 pb-2 text-xs text-pretty">
      {PARTS.map(([key, heading]) => (
        <div key={key}>
          <dt className="font-semibold">{heading}</dt>
          <dd className="text-muted-foreground">{guide[key]}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Explains the buttons of a card in one place, so the card itself stays short. */
export function ActionNotes({
  label = "What do these changes do?",
  notes,
}: {
  label?: string;
  notes: readonly (readonly [string, RuleGuide])[];
}) {
  return (
    <Disclosure label={label}>
      {notes.map(([name, guide]) => (
        <div key={name} className="mb-2 border-t border-border/60 pt-2">
          <h3 className="text-sm font-semibold">{name}</h3>
          <p className="mb-2 text-xs text-pretty text-muted-foreground">{guide.what}</p>
          <RuleParts guide={guide} />
        </div>
      ))}
    </Disclosure>
  );
}

/** What a rule does, with its benefits, costs and measured effect one click away. */
export function RuleNote({ id, about, guide }: { id?: string; about: string; guide: RuleGuide }) {
  return (
    <div>
      <p id={id} className="text-xs text-pretty text-muted-foreground">
        {guide.what}
      </p>
      <Disclosure label={`Does it help? ${about}`}>
        <RuleParts guide={guide} />
      </Disclosure>
    </div>
  );
}

/** A number that explains itself when clicked, with a word for how good it is where we can tell. */
export function MetricRow({
  metric,
  reading,
  children,
}: {
  metric: MetricId;
  reading?: Reading;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const guide = METRIC_GUIDE[metric];
  return (
    <div className="border-b border-border/60 last:border-b-0">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        className="hover-surface -mx-1.5 flex min-h-11 w-[calc(100%+0.75rem)] cursor-pointer items-center gap-2 rounded-md px-1.5 text-left text-sm outline-none focus-visible:outline-2 focus-visible:outline-ring"
      >
        <span className="flex-1 text-muted-foreground">{guide.label}</span>
        {reading && (
          <span className="flex items-center gap-1.5 text-xs">
            <span
              aria-hidden="true"
              className="size-2.5 rounded-full"
              style={{ backgroundColor: LEVEL_COLOR[reading.level] }}
            />
            {reading.word}
          </span>
        )}
        <span className="font-medium tabular-nums">{children}</span>
        <Chevron open={open} />
      </button>
      <p id={id} hidden={!open} className="pb-2 text-xs text-pretty text-muted-foreground">
        {guide.what} {guide.read}
      </p>
    </div>
  );
}
