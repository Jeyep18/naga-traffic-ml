import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ComparisonCard } from "@/components/ComparisonCard";
import { RuleNote } from "@/components/hud/explain";
import { Tutorial } from "@/components/hud/Tutorial";
import { SIGNAL_CONTROL_GUIDE } from "@/guide/ruleGuide";
import { TUTORIAL_RUN_SEC, TUTORIAL_STEPS } from "@/guide/tutorial";
import { useAppStore } from "@/store/useAppStore";
import type { BaselineComparisonSample, BaselineComparisonSnapshot } from "@/worker/simProtocol";

// Without a DOM, React reads the store's initial state; let it read the current state instead.
vi.spyOn(React, "useSyncExternalStore").mockImplementation((_subscribe, read) => read());

function sample(avgTimeOnRoadSec: number): BaselineComparisonSample {
  return {
    tick: TUTORIAL_RUN_SEC * 10,
    simTimeSec: TUTORIAL_RUN_SEC,
    avgTimeOnRoadSec,
    avgSpeedMps: 3,
    stoppedCount: 80,
    totalArrived: 75,
    totalAbandoned: 0,
    totalTowed: 0,
    activeCount: 200,
    areaDelay: null,
  };
}

function ran(before: number, after: number): BaselineComparisonSnapshot {
  return {
    baselineReady: true,
    baselineSample: sample(before),
    editedSample: sample(after),
    series: [],
    editedMidRun: false,
  };
}

const store = () => useAppStore.getState();
const step = () => store().tutorialStep;

describe("tutorial from start to finish", () => {
  beforeEach(() => {
    store().clearAllSandboxEdits();
    store().openTutorial();
  });

  it("follows what the person does with the real controls", () => {
    store().nextTutorialStep();
    expect(step()).toBe("colors");
    store().nextTutorialStep();
    store().syncTutorial();
    expect(step()).toBe("traffic_menu");
    store().syncTutorial(true);
    expect(step()).toBe("close_road");

    store().toggleCloseEdge("e1");
    store().syncTutorial();
    expect(step()).toBe("replay_road");
    store().replayFromStart();
    expect(store().simSpeed).toBe(8);

    store().setSandboxRuntimeState({ comparison: ran(120, 150) });
    store().syncTutorial();
    expect(step()).toBe("read_road");
    expect(store().simRunning).toBe(false);
    expect(renderToStaticMarkup(<Tutorial />)).toContain("Did closing the road help?");

    store().nextTutorialStep();
    expect(step()).toBe("lights");
    expect(store().sandboxEdits).toEqual([]);
    store().setSignalControl("longest_queue");
    store().syncTutorial();
    store().replayFromStart();
    store().setSandboxRuntimeState({ comparison: ran(150, 120) });
    store().syncTutorial();
    expect(step()).toBe("read_lights");

    store().nextTutorialStep();
    expect(step()).toBe("done");
    expect(store().simSpeed).toBe(1);
    store().closeTutorial();
    expect(step()).toBeNull();
  });

  it("starts from a clean city, and undo brings earlier changes back", () => {
    store().toggleCloseEdge("e7");
    store().nextTutorialStep();
    expect(store().sandboxEdits).toEqual([]);
    store().undoSandboxEdit();
    expect(store().sandboxEdits).toEqual([{ type: "close_edge", edgeId: "e7" }]);
  });

  it("has a title and text for every step", () => {
    for (const s of TUTORIAL_STEPS) {
      useAppStore.setState({ tutorialStep: s, baselineComparison: ran(120, 150) });
      const html = renderToStaticMarkup(<Tutorial />);
      expect(html, s).toMatch(/<h2[^>]*>[^<]+<\/h2>/);
      expect(html, s).toMatch(/<p[^>]*text-sm[^>]*>/);
      expect(html, s).not.toContain("—");
    }
  });
});

describe("result card", () => {
  const card = (c: BaselineComparisonSnapshot) =>
    renderToStaticMarkup(
      <ComparisonCard comparison={c} editCount={1} onReplayFromStart={() => undefined} />,
    );

  it("says in words whether the change helped", () => {
    expect(card(ran(100, 150))).toContain("Worse: vehicles spend 50% more time on the road.");
    expect(card(ran(200, 100))).toContain("Better: vehicles spend 50% less time on the road.");
  });

  it("gives no verdict when the change was made partway through", () => {
    const html = card({ ...ran(100, 150), editedMidRun: true });
    expect(html).toContain("Replay from 00:00 for a fair comparison");
    expect(html).not.toContain("Worse");
  });
});

describe("rule notes", () => {
  it("show what a rule does, how it helps, what it costs and what was measured", () => {
    const guide = SIGNAL_CONTROL_GUIDE.longest_queue;
    const html = renderToStaticMarkup(<RuleNote about="Longest queue" guide={guide} />);
    for (const text of [guide.what, guide.helps, guide.costs, guide.tested]) {
      expect(html).toContain(text);
    }
  });
});
