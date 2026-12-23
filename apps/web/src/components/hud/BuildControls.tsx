import { canAddSignal, type CrossingPlace } from "@naga/sim-core";
import { TrafficCone } from "lucide-react";
import { useMemo } from "react";

import { ActionNotes, Disclosure } from "@/components/hud/explain";
import { formatSignalName } from "@/components/hud/labels";
import { SwitchRow } from "@/components/hud/parts";
import { Button } from "@/components/ui/button";
import type { EdgeData, NetworkFile, NodeData } from "@/data/schemas";
import { CROSSWALK_GUIDE, NEW_LIGHT_GUIDE } from "@/guide/ruleGuide";
import { crossingPlacesOn } from "@/lib/crossingPlaces";
import { useAppStore } from "@/store/useAppStore";

const MOVE_REACH_M = 250;

const RESTART_NOTE = "Changing lights or crosswalks rebuilds the street, so the day starts again.";

function crosswalkLabel(place: CrossingPlace, edge: EdgeData, index: number): string {
  // Places on a two-way street are measured along either side
  const along = place.edgeId === edge.id ? place.s : edge.lengthM - place.s;
  return `Crosswalk ${index + 1}, ${Math.max(0, Math.round(along))} m along`;
}

/** Crosswalks and new lights for the selected road. The map shows the same numbers. */
export function RoadBuildControls({ edge, network }: { edge: EdgeData; network: NetworkFile }) {
  const places = useAppStore((s) => s.streetPaint?.crossingPlaces);
  const setCrosswalk = useAppStore((s) => s.setCrosswalk);
  const toggleNewSignal = useAppStore((s) => s.toggleNewSignal);
  const edgeById = useMemo(() => new Map(network.edges.map((e) => [e.id, e])), [network.edges]);
  const here = crossingPlacesOn(edge.id, places ?? []);
  const ends = [edge.toNode, edge.fromNode]
    .map((id) => network.nodes.find((n) => n.id === id))
    .filter((n) => n !== undefined)
    .filter((n) => canAddSignal(n, network.edges));

  if (here.length === 0 && ends.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5">
      {ends.map((n) => (
        <Button
          key={n.id}
          variant="outline"
          onClick={() => toggleNewSignal(n.id)}
          className="h-auto min-h-11 w-full px-2.5 py-1.5 text-xs font-medium whitespace-normal"
        >
          <TrafficCone data-icon="inline-start" aria-hidden="true" />
          Add a light at {formatSignalName(n.id, edgeById)}
        </Button>
      ))}
      {here.length > 0 && (
        <Disclosure
          label={`Crosswalks: ${here.filter((p) => p.marked).length} of ${here.length} places`}
        >
          {here.map((place, i) => (
            <SwitchRow
              key={place.id}
              label={crosswalkLabel(place, edge, i)}
              checked={place.marked}
              onChange={(marked) => setCrosswalk(place.id, marked)}
            />
          ))}
        </Disclosure>
      )}
      <p className="text-xs text-pretty text-muted-foreground">{RESTART_NOTE}</p>
      <ActionNotes
        label="What do lights and crosswalks do?"
        notes={[
          ["New light", NEW_LIGHT_GUIDE],
          ["Crosswalk", CROSSWALK_GUIDE],
        ]}
      />
    </div>
  );
}

/** Moves the selected light to a junction close by. */
export function MoveLightControls({ node, network }: { node: NodeData; network: NetworkFile }) {
  const moveSignal = useAppStore((s) => s.moveSignal);
  const targets = useMemo(() => {
    const edgeById = new Map(network.edges.map((e) => [e.id, e]));
    return network.nodes
      .map((n) => ({ n, distance: Math.hypot(n.x - node.x, n.y - node.y) }))
      .filter(({ n, distance }) => distance <= MOVE_REACH_M && canAddSignal(n, network.edges))
      .sort((a, b) => a.distance - b.distance)
      .slice(0, 4)
      .map(({ n, distance }) => ({ id: n.id, distance, name: formatSignalName(n.id, edgeById) }));
  }, [network, node]);
  if (targets.length === 0) return null;
  return (
    <Disclosure label="Move this light">
      <div className="flex flex-col gap-1.5">
        {targets.map((t) => (
          <Button
            key={t.id}
            variant="outline"
            onClick={() => moveSignal(node.id, t.id)}
            className="h-auto min-h-11 w-full justify-between px-2.5 py-1.5 text-left text-xs font-medium whitespace-normal"
          >
            {t.name}
            <span className="shrink-0 font-normal tabular-nums text-muted-foreground">
              {Math.round(t.distance)} m away
            </span>
          </Button>
        ))}
        <p className="text-xs text-pretty text-muted-foreground">{RESTART_NOTE}</p>
      </div>
    </Disclosure>
  );
}
