import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { canAddSignal, type SimNetwork } from "@naga/sim-core";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { RoadBuildControls } from "@/components/hud/BuildControls";
import { Suggestions } from "@/components/hud/Suggestions";
import type { EdgeData, NetworkFile } from "@/data/schemas";
import { SUGGESTIONS, type TourStep, TOUR_RUN_SEC } from "@/guide/suggestions";
import { useAppStore } from "@/store/useAppStore";
import type { BaselineComparisonSample, BaselineComparisonSnapshot } from "@/worker/simProtocol";

// Without a DOM, React reads the store's initial state; let it read the current state instead.
vi.spyOn(React, "useSyncExternalStore").mockImplementation((_subscribe, read) => read());

const network = JSON.parse(
  readFileSync(resolve(process.cwd(), "../../data/naga-centro-magsaysay/network.json"), "utf8"),
) as NetworkFile & SimNetwork;
const edgeById = new Map<string, EdgeData>(network.edges.map((e) => [e.id, e]));
const nodeIds = new Set(network.nodes.map((n) => n.id));

function sample(areaDelay: number, simTimeSec: number): BaselineComparisonSample {
  return {
    tick: simTimeSec * 10,
    simTimeSec,
    avgTimeOnRoadSec: 100,
    avgSpeedMps: 3,
    stoppedCount: 80,
    totalArrived: 75,
    totalAbandoned: 0,
    totalTowed: 0,
    activeCount: 200,
    areaDelay,
  };
}

function ran(before: number, after: number, sec = TOUR_RUN_SEC): BaselineComparisonSnapshot {
  return {
    baselineReady: true,
    baselineSample: sample(before, sec),
    editedSample: sample(after, sec),
    series: [],
    editedMidRun: false,
  };
}

const store = () => useAppStore.getState();
const step = () => store().tour?.step;
const html = () => renderToStaticMarkup(<Suggestions edgeById={edgeById} />);
const withFix = SUGGESTIONS.areas.find((a) => a.edits.length > 0);

describe("the published suggestions", () => {
  it("come from a finished search without any safety violation", () => {
    expect(SUGGESTIONS.mixesTried).toBeGreaterThan(1000);
    expect((SUGGESTIONS as unknown as { violations: number }).violations).toBe(0);
    expect(SUGGESTIONS.areas.length).toBeGreaterThan(4);
  });

  it("point at real places", () => {
    for (const area of SUGGESTIONS.areas) {
      expect(nodeIds.has(area.nodeId)).toBe(true);
      expect(area.zoneNodeIds).toContain(area.nodeId);
      for (const e of area.edits) {
        if ("nodeId" in e) expect(nodeIds.has(e.nodeId)).toBe(true);
        if ("edgeId" in e) expect(edgeById.has(e.edgeId)).toBe(true);
      }
    }
  });

  it("only claim a fix when the tests on new traffic clearly showed one", () => {
    for (const { verdict, morning } of SUGGESTIONS.areas) {
      const helps = morning.area.pct + morning.area.plusMinus < 0;
      const cityWorse = morning.city.pct - morning.city.plusMinus > 0;
      expect(verdict === "helps").toBe(helps && !cityWorse);
    }
  });
});

describe("a tour", () => {
  beforeEach(() => {
    store().closeTour();
    store().clearAllSandboxEdits();
    store().openSuggestions();
  });

  it("shows the problem, plays the AI's fix and then lets the person beat it", () => {
    if (!withFix) throw new Error("No area with a fix");
    expect(step()).toBe("list");
    store().startTour(withFix.nodeId);
    expect(step()).toBe("problem");
    expect(store().cameraCommand.pointXY).toEqual([withFix.x, withFix.y]);

    store().watchAiFix();
    expect(store().sandboxEdits).toEqual(withFix.edits);
    expect(step()).toBe("run");
    store().setSandboxRuntimeState({ comparison: ran(10, 9, 60) });
    store().syncTour();
    expect(step()).toBe("run");
    store().setSandboxRuntimeState({ comparison: ran(10, 8) });
    store().syncTour();
    expect(step()).toBe("result");
    expect(store().tour?.scores.ai).toBeCloseTo(-20);
    expect(html()).toContain("20% less");

    store().tryOwnFix();
    expect(store().sandboxEdits).toEqual([]);
    store().toggleCloseEdge("e1");
    store().testOwnFix();
    store().setSandboxRuntimeState({ comparison: ran(10, 11) });
    store().syncTour();
    expect(html()).toContain("10% more");
    expect(html()).toContain("20% less");

    // Going back to improve them keeps the person's own changes
    store().tryOwnFix();
    expect(store().sandboxEdits).toEqual([{ type: "close_edge", edgeId: "e1" }]);
  });

  it("gives no score when something was changed partway through", () => {
    if (!withFix) throw new Error("No area with a fix");
    store().startTour(withFix.nodeId);
    store().watchAiFix();
    store().setSandboxRuntimeState({ comparison: { ...ran(10, 8), editedMidRun: true } });
    store().syncTour();
    expect(step()).toBe("run");
  });

  it("scores a run as the AI's only while its changes are exactly the AI's", () => {
    if (!withFix) throw new Error("No area with a fix");
    store().startTour(withFix.nodeId);
    store().watchAiFix();
    // A new light starts the day again, so this is a fair run, but not the AI's
    store().toggleNewSignal("n1");
    store().syncTour();
    expect(html()).toContain("now with your changes");
    store().setSandboxRuntimeState({ comparison: ran(10, 15) });
    store().syncTour();
    expect(store().tour?.scores.ai).toBeUndefined();
    expect(store().tour?.scores.you).toBeCloseTo(50);

    store().watchAiFix();
    store().toggleNewSignal("n1");
    store().syncTour();
    store().undoSandboxEdit();
    store().setSandboxRuntimeState({ comparison: ran(10, 8) });
    store().syncTour();
    expect(store().tour?.scores.ai).toBeCloseTo(-20);
    expect(store().tour?.scores.you).toBeCloseTo(50);
  });

  it("starts a test again with the tour's own traffic, whichever way it restarts", () => {
    if (!withFix) throw new Error("No area with a fix");
    const restarts = [
      () => store().replayFromStart(),
      () => store().resetSim(),
      () => store().toggleNewSignal("n1"),
      () => store().undoSandboxEdit(),
    ];
    store().startTour(withFix.nodeId);
    store().watchAiFix();
    const { timeOfDay, spawnRatePerMin } = store();
    for (const restart of restarts) {
      store().setTimeOfDay("late_night");
      store().setSpawnRatePerMin(100);
      const before = store().simResetNonce;
      restart();
      expect(store().simResetNonce).toBe(before + 1);
      expect(store().timeOfDay).toBe(timeOfDay);
      expect(store().spawnRatePerMin).toBe(spawnRatePerMin);
    }
    // Outside a test, a replay keeps the traffic the person chose
    store().closeTour();
    store().setSpawnRatePerMin(100);
    store().replayFromStart();
    expect(store().spawnRatePerMin).toBe(100);
    store().setSpawnRatePerMin(spawnRatePerMin);
  });

  it("has text for every step of every spot, without technical ids", () => {
    expect(html()).toContain(SUGGESTIONS.areas[0]?.name);
    for (const area of SUGGESTIONS.areas) {
      for (const s of ["problem", "try", "run", "result"] satisfies TourStep[]) {
        useAppStore.setState({ tour: { step: s, nodeId: area.nodeId, by: "ai", scores: {} } });
        const text = html().replace(/<[^>]*>/g, " ");
        expect(text, `${area.name} ${s}`).toContain(area.name);
        expect(text).not.toMatch(/—|undefined|NaN|\bn\d{6}|@/);
      }
    }
  });
});

describe("building", () => {
  beforeEach(() => store().clearAllSandboxEdits());
  const nonce = () => store().simResetNonce;

  it("starts the day again for a new light, but not for a closed road", () => {
    const start = nonce();
    store().toggleCloseEdge("e1");
    expect(nonce()).toBe(start);
    store().toggleNewSignal("n1");
    expect(nonce()).toBe(start + 1);
    store().undoSandboxEdit();
    expect(nonce()).toBe(start + 2);
    expect(store().sandboxEdits).toEqual([{ type: "close_edge", edgeId: "e1" }]);
  });

  it("moves a light in one step", () => {
    store().moveSignal("old", "new");
    expect(store().sandboxEdits).toEqual([
      { type: "toggle_signal", nodeId: "old", enabled: false },
      { type: "add_signal", nodeId: "new" },
    ]);
    store().moveSignal("new", "newer");
    expect(store().sandboxEdits.map((e) => e.type)).toEqual(["toggle_signal", "add_signal"]);
    store().undoSandboxEdit();
    store().undoSandboxEdit();
    expect(store().sandboxEdits).toEqual([]);
  });

  it("offers a light where one makes sense and lists crosswalk places", () => {
    const node = network.nodes.find((n) => canAddSignal(n, network.edges));
    const edge = network.edges.find((e) => e.toNode === node?.id);
    if (!edge) throw new Error("No road");
    const place = { id: `${edge.id}@20`, edgeId: edge.id, reverseEdgeId: null, s: 20, x: 0, y: 0 };
    store().setStreetPaint({
      crosswalks: [],
      stopLines: [],
      crossingPlaces: [{ ...place, marked: false }],
    });
    const markup = renderToStaticMarkup(<RoadBuildControls edge={edge} network={network} />);
    expect(markup).toContain("Add a light at");
    expect(markup).toContain("Crosswalks: 0 of 1 places");
    store().setCrosswalk(place.id, true);
    store().setCrosswalk(place.id, false);
    expect(store().sandboxEdits).toEqual([]);
  });
});
