import { type ScenarioEdit } from "@naga/sim-core";
import { Html } from "@react-three/drei";

import type { NetworkFile } from "@/data/schemas";
import { tourArea } from "@/guide/suggestions";
import { crossingPlacesOn } from "@/lib/crossingPlaces";
import { useAppStore } from "@/store/useAppStore";

const LABEL =
  "pointer-events-none -translate-x-1/2 -translate-y-full rounded-md px-2 py-1 text-xs font-semibold whitespace-nowrap shadow-raised";

/** Numbers the crosswalk places of the selected road, like the list in the side panel. */
function CrossingNumbers() {
  const edgeId = useAppStore((s) => s.selectedEdgeId);
  const places = useAppStore((s) => s.streetPaint?.crossingPlaces);
  if (!edgeId || !places) return null;
  return crossingPlacesOn(edgeId, places).map((p, i) => (
    <Html key={p.id} position={[p.x, 1.5, -p.y]} zIndexRange={[9, 0]}>
      <span
        aria-hidden="true"
        className={`${LABEL} block tabular-nums ${p.marked ? "bg-primary text-primary-foreground" : "bg-card text-foreground"}`}
      >
        {i + 1}
      </span>
    </Html>
  ));
}

function placeOf(edit: ScenarioEdit, network: NetworkFile): [number, number] | null {
  const edgeId =
    edit.type === "close_edge" || edit.type === "set_oneway"
      ? edit.edgeId
      : edit.type === "set_crosswalk"
        ? edit.siteId.split("@")[0]
        : null;
  if (edgeId) {
    const points = network.edges.find((e) => e.id === edgeId)?.points;
    return points?.[Math.floor(points.length / 2)] ?? null;
  }
  const node = "nodeId" in edit ? network.nodes.find((n) => n.id === edit.nodeId) : undefined;
  return node ? [node.x, node.y] : null;
}

const SHORT: Readonly<Partial<Record<ScenarioEdit["type"], string>>> = {
  close_edge: "One side closed",
  set_oneway: "One-way",
  set_signal_timing: "New green times",
  toggle_signal: "Light off",
  add_signal: "New light",
  set_smart_light: "Smart light",
};

/** During a tour, marks the junction and what was changed around it. */
function TourLabels({ network }: { network: NetworkFile }) {
  const tour = useAppStore((s) => s.tour);
  const edits = useAppStore((s) => s.sandboxEdits);
  const places = useAppStore((s) => s.streetPaint?.crossingPlaces);
  const area = tourArea(tour);
  if (!area) return null;
  const labels = new Map<string, { at: [number, number]; text: string }>();
  for (const edit of edits) {
    const site =
      edit.type === "set_crosswalk" ? places?.find((p) => p.id === edit.siteId) : undefined;
    const at: [number, number] | null = site ? [site.x, site.y] : placeOf(edit, network);
    const text =
      edit.type === "set_crosswalk"
        ? edit.marked
          ? "New crosswalk"
          : "Crosswalk removed"
        : SHORT[edit.type];
    if (at && text) labels.set(`${at.join()} ${text}`, { at, text });
  }
  if (labels.size === 0) labels.set("spot", { at: [area.x, area.y], text: area.name });
  return [...labels].map(([key, { at, text }]) => (
    <Html key={key} position={[at[0], 8, -at[1]]} zIndexRange={[9, 0]}>
      <span className={`${LABEL} block bg-primary text-primary-foreground`}>{text}</span>
    </Html>
  ));
}

export function BuildMarkers({ network }: { network: NetworkFile }) {
  return (
    <>
      <CrossingNumbers />
      <TourLabels network={network} />
    </>
  );
}
