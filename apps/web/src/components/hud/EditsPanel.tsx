import { Redo2, Trash2, Undo2, X } from "lucide-react";

import { ComparisonCard } from "@/components/ComparisonCard";
import { formatEditLabel } from "@/components/hud/labels";
import { MenuHeading } from "@/components/hud/parts";
import { Button } from "@/components/ui/button";
import type { EdgeData } from "@/data/schemas";
import { useAppStore } from "@/store/useAppStore";

/** Before and after numbers plus the list of changes, shown once something has been changed. */
export function EditsPanel({ edgeById }: { edgeById: ReadonlyMap<string, EdgeData> }) {
  const edits = useAppStore((s) => s.sandboxEdits);
  const metrics = useAppStore((s) => s.simMetrics);
  const comparison = useAppStore((s) => s.baselineComparison);
  const replayFromStart = useAppStore((s) => s.replayFromStart);
  const removeEdit = useAppStore((s) => s.removeSandboxEditAt);
  const clearAll = useAppStore((s) => s.clearAllSandboxEdits);
  const undo = useAppStore((s) => s.undoSandboxEdit);
  const redo = useAppStore((s) => s.redoSandboxEdit);
  const canUndo = useAppStore((s) => s.undoStack.length > 0);
  const canRedo = useAppStore((s) => s.redoStack.length > 0);
  const setOpen = useAppStore((s) => s.setInspectorOpen);

  return (
    <section aria-label="Your changes" className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-1">
        <MenuHeading>Your changes</MenuHeading>
        <div className="flex">
          <Button
            variant="ghost"
            size="icon"
            disabled={!canUndo}
            onClick={undo}
            aria-label="Undo last change (Ctrl+Z)"
            title="Undo (Ctrl+Z)"
            className="size-11"
          >
            <Undo2 aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            disabled={!canRedo}
            onClick={redo}
            aria-label="Redo change (Ctrl+Shift+Z)"
            title="Redo (Ctrl+Shift+Z)"
            className="size-11"
          >
            <Redo2 aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            onClick={() => setOpen(false)}
            aria-label="Hide your changes"
            className="size-11"
          >
            <X aria-hidden="true" />
          </Button>
        </div>
      </div>
      <ul>
        {edits.map((edit, i) => {
          const label = formatEditLabel(edit, edgeById);
          return (
            <li
              key={`${edit.type}-${i}`}
              className="flex items-center justify-between gap-2 border-b border-border/60 text-sm last:border-b-0"
            >
              <span className="min-w-0 truncate" title={label}>
                {label}
              </span>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => removeEdit(i)}
                aria-label={`Remove change: ${label}`}
                className="size-11"
              >
                <X aria-hidden="true" />
              </Button>
            </li>
          );
        })}
      </ul>
      <ComparisonCard
        metrics={metrics}
        comparison={comparison}
        editCount={edits.length}
        onReplayFromStart={replayFromStart}
      />
      {edits.length > 1 && (
        <Button
          variant="ghost"
          onClick={clearAll}
          className="min-h-11 self-start text-xs text-muted-foreground"
        >
          <Trash2 aria-hidden="true" />
          Remove all changes
        </Button>
      )}
    </section>
  );
}
