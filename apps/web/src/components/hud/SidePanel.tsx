import { X } from "lucide-react";
import { useMemo } from "react";

import { EditsPanel } from "@/components/hud/EditsPanel";
import {
  FollowedVehicleCard,
  SelectedRoadCard,
  SelectedSignalCard,
  SelectedStationCard,
} from "@/components/hud/SelectionCards";
import { Button } from "@/components/ui/button";
import type { EdgeData, NetworkFile, NodeData } from "@/data/schemas";
import { deriveSignalControlFromEdits, useAppStore } from "@/store/useAppStore";

function RoadSelection({ edge, reverseEdgeId }: { edge: EdgeData; reverseEdgeId: string | null }) {
  const edits = useAppStore((s) => s.sandboxEdits);
  const closedEdgeIds = useAppStore((s) => s.closedEdgeIds);
  const oneWayIds = useAppStore((s) => s.oneWayOverrideEdgeIds);
  const stations = useAppStore((s) => s.stations);
  const toggleClose = useAppStore((s) => s.toggleCloseEdge);
  const toggleOneWay = useAppStore((s) => s.toggleOneWayEdge);
  const selectEdge = useAppStore((s) => s.selectEdge);

  const madeOneWay = (id: string | null) =>
    edits.some((e) => e.type === "set_oneway" && e.edgeId === id && e.oneway);
  const closed = edits.some((e) => e.type === "close_edge" && e.edgeId === edge.id);

  return (
    <SelectedRoadCard
      edge={edge}
      hasStation={stations.some((st) => st.edgeId === edge.id)}
      reverseEdgeId={reverseEdgeId}
      isExplicitClosed={closed}
      isClosedByReverseOneWay={
        !closed && (closedEdgeIds.includes(edge.id) || madeOneWay(reverseEdgeId))
      }
      isOneWayOverride={madeOneWay(edge.id) || oneWayIds.includes(edge.id)}
      onToggleClose={() => toggleClose(edge.id)}
      onToggleOneWay={() => toggleOneWay(edge.id)}
      onRestoreReverseOneWay={() => {
        if (reverseEdgeId) toggleOneWay(reverseEdgeId);
      }}
      onClear={() => selectEdge(null)}
    />
  );
}

function SignalSelection({ node }: { node: NodeData }) {
  const edits = useAppStore((s) => s.sandboxEdits);
  const disabledIds = useAppStore((s) => s.disabledSignalNodeIds);
  const timings = useAppStore((s) => s.signalTimings);
  const liveState = useAppStore((s) => s.selectedSignalState);
  const setPhaseGreen = useAppStore((s) => s.setSignalPhaseGreen);
  const toggleEnabled = useAppStore((s) => s.toggleSignalEnabled);
  const selectNode = useAppStore((s) => s.selectNode);

  const greens = (node.signalConfig?.phases ?? []).map((p, i) => {
    const edit = edits.find(
      (e) => e.type === "set_signal_timing" && e.nodeId === node.id && e.phaseIndex === i,
    );
    if (edit?.type === "set_signal_timing") return edit.greenSec;
    return timings[node.id]?.[i] ?? p.greenSec;
  });

  return (
    <SelectedSignalCard
      node={node}
      liveState={liveState}
      effectiveGreenSecs={greens}
      signalControl={deriveSignalControlFromEdits(edits)}
      isDisabled={
        edits.some((e) => e.type === "toggle_signal" && e.nodeId === node.id && !e.enabled) ||
        disabledIds.includes(node.id)
      }
      onSetPhaseGreen={(phase, next, base) => setPhaseGreen(node.id, phase, next, base)}
      onToggleEnabled={() => toggleEnabled(node.id)}
      onClear={() => selectNode(null)}
    />
  );
}

/** Right side on wide screens, bottom sheet on phones. Empty, and so hidden, most of the time. */
export function SidePanel({ network }: { network: NetworkFile }) {
  const open = useAppStore((s) => s.inspectorOpen);
  const selectedEdgeId = useAppStore((s) => s.selectedEdgeId);
  const selectedNodeId = useAppStore((s) => s.selectedNodeId);
  const selectedStationId = useAppStore((s) => s.selectedStationId);
  const stations = useAppStore((s) => s.stations);
  const vehicle = useAppStore((s) => s.followedVehicleInfo);
  const notice = useAppStore((s) => s.followedNotice);
  const dismissNotice = useAppStore((s) => s.dismissFollowedNotice);
  const stopFollowing = useAppStore((s) => s.stopFollowing);
  const selectStation = useAppStore((s) => s.selectStation);
  const focusPoint = useAppStore((s) => s.focusPoint);
  const hasEdits = useAppStore((s) => s.sandboxEdits.length > 0);

  const { edgeById, reverseOf } = useMemo(() => {
    const byId = new Map(network.edges.map((e) => [e.id, e]));
    const byPair = new Map<string, EdgeData[]>();
    for (const e of network.edges) {
      const key = `${e.fromNode}:${e.toNode}`;
      const list = byPair.get(key);
      if (list) list.push(e);
      else byPair.set(key, [e]);
    }
    const reverse = new Map<string, string>();
    for (const e of network.edges) {
      const back = (byPair.get(`${e.toNode}:${e.fromNode}`) ?? []).filter((c) => c.id !== e.id);
      const match = back.find((c) => c.name === e.name) ?? back[0];
      if (match) reverse.set(e.id, match.id);
    }
    return { edgeById: byId, reverseOf: reverse };
  }, [network.edges]);

  const edge = selectedEdgeId ? edgeById.get(selectedEdgeId) : undefined;
  const node = selectedNodeId ? network.nodes.find((n) => n.id === selectedNodeId) : undefined;
  const station = selectedStationId
    ? stations.find((st) => st.id === selectedStationId)
    : undefined;
  const showEdits = open && hasEdits;
  const hasSelection = Boolean(edge ?? node ?? station ?? vehicle);
  if (!hasSelection && !showEdits && !notice) return null;

  return (
    <aside
      aria-label="Details"
      className="panel-scroll panel-motion pointer-events-auto flex max-h-[42vh] w-full flex-col gap-4 overflow-y-auto rounded-xl bg-card p-3 shadow-raised md:max-h-full md:w-80"
    >
      {notice && (
        <div role="status" className="flex items-center justify-between gap-2 text-sm">
          <span>{notice}</span>
          <Button
            variant="ghost"
            size="icon"
            onClick={dismissNotice}
            aria-label="Dismiss arrival notice"
            className="size-11"
          >
            <X aria-hidden="true" />
          </Button>
        </div>
      )}
      {vehicle && <FollowedVehicleCard info={vehicle} onStop={stopFollowing} />}
      {station && (
        <SelectedStationCard
          station={station}
          roadName={edgeById.get(station.edgeId)?.name ?? null}
          onFocus={() => focusPoint(station.x, station.y)}
          onClear={() => selectStation(null)}
        />
      )}
      {edge && <RoadSelection edge={edge} reverseEdgeId={reverseOf.get(edge.id) ?? null} />}
      {node && <SignalSelection node={node} />}
      {hasSelection && showEdits && <div className="h-px shrink-0 bg-border" />}
      {showEdits && <EditsPanel edgeById={edgeById} />}
    </aside>
  );
}
