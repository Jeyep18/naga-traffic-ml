import type { ScenarioEdit } from "@naga/sim-core";

import type { EdgeData } from "@/data/schemas";
import type { SignalControlChoice } from "@/store/useAppStore";

export const SIGNAL_CONTROL_LABELS: Readonly<Record<SignalControlChoice, string>> = {
  fixed: "Fixed",
  longest_queue: "Longest queue",
  ai: "AI",
};

function formatEdgeName(edgeId: string, edgeById: ReadonlyMap<string, EdgeData>): string {
  const name = edgeById.get(edgeId)?.name;
  return name && name.trim().length > 0 ? name : `Unnamed street (${edgeId})`;
}

export function formatSignalName(nodeId: string, edgeById: ReadonlyMap<string, EdgeData>): string {
  const names = new Set<string>();
  for (const e of edgeById.values()) {
    if ((e.toNode === nodeId || e.fromNode === nodeId) && e.name?.trim()) names.add(e.name);
  }
  return names.size > 0 ? Array.from(names).slice(0, 2).join(" / ") : nodeId;
}

export function formatEditLabel(
  edit: ScenarioEdit,
  edgeById: ReadonlyMap<string, EdgeData>,
): string {
  switch (edit.type) {
    case "close_edge":
      return `Closed: ${formatEdgeName(edit.edgeId, edgeById)}`;
    case "set_oneway":
      return `${edit.oneway ? "One-way" : "Two-way"}: ${formatEdgeName(edit.edgeId, edgeById)}`;
    case "set_lanes":
      return `Lanes (${edit.lanes}): ${formatEdgeName(edit.edgeId, edgeById)}`;
    case "set_signal_timing":
      return `Signal at ${formatSignalName(edit.nodeId, edgeById)}, phase ${edit.phaseIndex + 1}: ${edit.greenSec}s green`;
    case "toggle_signal":
      return `Signal at ${formatSignalName(edit.nodeId, edgeById)}: ${edit.enabled ? "Active" : "Yield only"}`;
    case "set_smart_light":
      return `Smart light at ${formatSignalName(edit.nodeId, edgeById)}`;
    case "add_signal":
      return `New light at ${formatSignalName(edit.nodeId, edgeById)}`;
    case "set_crosswalk":
      return `Crosswalk ${edit.marked ? "added" : "removed"}: ${formatEdgeName(edit.siteId.split("@")[0] ?? "", edgeById)}`;
    case "set_signal_control":
      return `Traffic lights: ${SIGNAL_CONTROL_LABELS[edit.control]}`;
    case "set_jeepney_stops":
      return edit.policy === "marked_stops_only"
        ? "Jeepneys: Marked stops only"
        : "Jeepneys: Stop anywhere";
    case "set_curb_parking":
      return `Curbside parked cars: ${edit.enabled ? "On" : "Off"}`;
  }
}
