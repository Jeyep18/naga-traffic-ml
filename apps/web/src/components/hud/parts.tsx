import { Switch } from "radix-ui";
import { type ReactNode, useId } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** Floating bar that groups controls over the map. */
export function Bar({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div
      className={cn(
        "pointer-events-auto flex items-center gap-1 rounded-xl bg-card p-1 shadow-raised",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function MenuHeading({ children }: { children: ReactNode }) {
  return <h2 className="text-sm font-semibold text-foreground">{children}</h2>;
}

interface SwitchRowProps {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}

export function SwitchRow({ label, hint, checked, onChange }: SwitchRowProps) {
  const id = useId();
  return (
    <div className="flex min-h-11 items-center justify-between gap-3">
      <label htmlFor={id} className="flex min-h-11 flex-1 cursor-pointer flex-col justify-center">
        <span className="text-sm">{label}</span>
        {hint && (
          <span id={`${id}-hint`} className="text-xs text-muted-foreground">
            {hint}
          </span>
        )}
      </label>
      <Switch.Root
        id={id}
        checked={checked}
        onCheckedChange={onChange}
        aria-describedby={hint ? `${id}-hint` : undefined}
        className="relative h-6 w-10 shrink-0 cursor-pointer rounded-full bg-input transition-colors duration-150 ease-out outline-none after:absolute after:-inset-2.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring data-[state=checked]:bg-primary"
      >
        <Switch.Thumb className="block size-5 translate-x-0.5 rounded-full bg-popover shadow-sm transition-transform duration-150 ease-out data-[state=checked]:translate-x-[1.125rem]" />
      </Switch.Root>
    </div>
  );
}

interface ChoiceProps<T extends string | number> {
  label: string;
  describedBy?: string;
  options: readonly { value: T; label: string; title?: string }[];
  value: T | null;
  onChange: (value: T) => void;
}

/** One choice out of a few, as a row of equal buttons. */
export function Choice<T extends string | number>({
  label,
  describedBy,
  options,
  value,
  onChange,
}: ChoiceProps<T>) {
  return (
    <div
      role="group"
      aria-label={label}
      aria-describedby={describedBy}
      className="grid auto-cols-fr grid-flow-col gap-0.5 rounded-lg bg-secondary p-0.5"
    >
      {options.map((o) => (
        <Button
          key={o.value}
          variant="ghost"
          aria-pressed={value === o.value}
          title={o.title}
          onClick={() => onChange(o.value)}
          className={cn(
            "min-h-11 rounded-md px-2 text-xs tabular-nums",
            value === o.value
              ? "bg-popover text-foreground shadow-raised hover:bg-popover"
              : "text-muted-foreground",
          )}
        >
          {o.label}
        </Button>
      ))}
    </div>
  );
}

/** Label and value on one line, with an optional note such as where the number comes from. */
export function Fact({
  label,
  note,
  children,
}: {
  label: string;
  note?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-8 items-center justify-between gap-3 border-b border-border/60 py-1 text-sm last:border-b-0">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="flex items-center gap-2 text-right font-medium tabular-nums">
        {children}
        {note}
      </dd>
    </div>
  );
}
