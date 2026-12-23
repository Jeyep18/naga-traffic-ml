/**
 * Sandbox edits that change what is built on the street: new traffic lights and crosswalks. They move
 * stop lines and turn paths, so they make a new network and the simulation starts again from 00:00.
 */

import type { ScenarioEdit } from "./scenario";
import type { SimEdge, SimNetwork, SimNode, SimSignalConfig, SimSignalPhase } from "./types";

type BuildEdit = Extract<ScenarioEdit, { type: "add_signal" | "set_crosswalk" }>;

export function isBuildEdit(edit: ScenarioEdit): edit is BuildEdit {
  return edit.type === "add_signal" || edit.type === "set_crosswalk";
}

const TAN_22_5 = 0.41421356;
const TAN_67_5 = 2.41421356;
const PHASE_NAMES = ["East-West", "NE-SW", "North-South", "NW-SE"] as const;
const MAJOR = ["motorway", "trunk", "primary", "secondary"];

/** Groups approaches that face each other: 0 east-west, 1 NE-SW, 2 north-south, 3 NW-SE. */
function approachAxis(ux: number, uy: number): number {
  const flip = uy < 0 ? -1 : 1;
  const x = ux * flip;
  const y = uy * flip;
  const w = Math.abs(x);
  if (y < TAN_22_5 * w) return 0;
  if (y >= TAN_67_5 * w) return 2;
  return x > 0 ? 1 : 3;
}

/**
 * Light plan for a junction, by the same rules as the map pipeline: roads that face each other share
 * a green, 30 s for main roads and 22 s for the rest.
 */
export function planSignal(node: SimNode, edges: readonly SimEdge[]): SimSignalConfig | null {
  const groups = new Map<number, { edgeIds: Set<string>; major: boolean }>();
  for (const e of edges) {
    const unit = e.toNode === node.id ? e.segUnits[e.segUnits.length - 1] : undefined;
    if (!unit) continue;
    const axis = approachAxis(unit[0], unit[1]);
    const group = groups.get(axis) ?? { edgeIds: new Set<string>(), major: false };
    group.edgeIds.add(e.id);
    if (MAJOR.includes(e.highway.split("_")[0] ?? "")) group.major = true;
    groups.set(axis, group);
  }
  const phases: SimSignalPhase[] = [];
  [...groups.keys()]
    .sort((a, b) => a - b)
    .forEach((axis, i) => {
      const group = groups.get(axis);
      const allowed = node.movements.filter((m) => group?.edgeIds.has(m.fromEdge));
      if (!group || allowed.length === 0) return;
      const ids = new Set(allowed.map((m) => m.id));
      phases.push({
        id: `${node.id}-p${i}`,
        name: PHASE_NAMES[axis] ?? "All Approaches",
        allowedMovementIds: [...ids],
        arbitration: allowed.some((m) => m.conflictsWith.some((id) => ids.has(id)))
          ? "permissive_reservation"
          : "protected",
        greenSec: group.major ? 30 : 22,
        yellowSec: 3,
        allRedSec: 1,
        minGreenSec: 10,
        maxGreenSec: 60,
      });
    });
  if (phases.length === 0) return null;
  return { phases, offsetSec: (node.osmId % 4) * 5, timingSource: "estimated" };
}

/** Junctions where a new light has at least two directions to take turns. */
export function canAddSignal(node: SimNode, edges: readonly SimEdge[]): boolean {
  return node.control !== "signal" && (planSignal(node, edges)?.phases.length ?? 0) > 1;
}

/** The network with every build edit in place, or the same object when there are none. */
export function applyBuildEdits<N extends SimNetwork>(
  network: N,
  edits: readonly ScenarioEdit[],
): N {
  const build = edits.filter(isBuildEdit);
  if (build.length === 0) return network;
  const lights = new Set(build.flatMap((e) => (e.type === "add_signal" ? [e.nodeId] : [])));
  const crosswalkOverrides: Record<string, boolean> = {};
  for (const e of build) if (e.type === "set_crosswalk") crosswalkOverrides[e.siteId] = e.marked;
  return {
    ...network,
    crosswalkOverrides,
    nodes: network.nodes.map((node) => {
      if (!lights.has(node.id) || !canAddSignal(node, network.edges)) return node;
      return {
        ...node,
        control: "signal" as const,
        controlSource: "estimated" as const,
        signalConfig: planSignal(node, network.edges),
      };
    }),
  };
}

/** Two edit lists with the same key build the same streets. */
export function buildKey(edits: readonly ScenarioEdit[]): string {
  return edits
    .filter(isBuildEdit)
    .map((e) => (e.type === "add_signal" ? `light ${e.nodeId}` : `walk ${e.siteId} ${e.marked}`))
    .sort()
    .join("|");
}
