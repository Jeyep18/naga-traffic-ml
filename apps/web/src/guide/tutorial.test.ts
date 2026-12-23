import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { followTutorial, TUTORIAL_RUN_SEC, type TutorialView } from "./tutorial";
import { TUTORIAL_PLACE } from "./tutorialPlace";

const start: TutorialView = {
  edits: [],
  trafficMenuOpened: false,
  fairComparison: false,
  simTimeSec: 0,
};
const closed: TutorialView = { ...start, edits: [{ type: "close_edge", edgeId: "e1" }] };

describe("newcomer tutorial", () => {
  it("moves on when the person has done the step", () => {
    expect(followTutorial("traffic_menu", start)).toBe("traffic_menu");
    expect(followTutorial("traffic_menu", { ...start, trafficMenuOpened: true })).toBe(
      "close_road",
    );
    expect(followTutorial("close_road", start)).toBe("close_road");
    expect(followTutorial("close_road", closed)).toBe("replay_road");
  });

  it("waits for a replay from 00:00 before reading a result", () => {
    const longRun = { ...closed, simTimeSec: TUTORIAL_RUN_SEC + 60 };
    expect(followTutorial("replay_road", longRun)).toBe("replay_road");
    expect(followTutorial("replay_road", { ...longRun, fairComparison: true })).toBe("read_road");
  });

  it("goes back when the change is undone, instead of getting stuck", () => {
    expect(followTutorial("replay_road", start)).toBe("close_road");
    expect(followTutorial("read_lights", closed)).toBe("lights");
  });

  it("only accepts the lights change it asked for", () => {
    const ai: TutorialView = { ...start, edits: [{ type: "set_signal_control", control: "ai" }] };
    expect(followTutorial("lights", ai)).toBe("lights");
    const queue: TutorialView = {
      ...start,
      edits: [{ type: "set_signal_control", control: "longest_queue" }],
    };
    expect(followTutorial("lights", queue)).toBe("replay_lights");
  });

  it("stays on steps that only need reading", () => {
    expect(followTutorial("welcome", closed)).toBe("welcome");
    expect(followTutorial("colors", closed)).toBe("colors");
  });
});

describe("tutorial road", () => {
  it("exists on the map, with the name and place the tutorial shows", () => {
    const path = resolve(process.cwd(), "../../data/naga-centro-magsaysay/network.json");
    const { edges } = JSON.parse(readFileSync(path, "utf8")) as {
      edges: { id: string; name: string | null; points: [number, number][] }[];
    };
    const edge = edges.find((e) => e.id === TUTORIAL_PLACE.edgeId);
    expect(edge?.name).toBe(TUTORIAL_PLACE.road);
    const [x, y] = TUTORIAL_PLACE.pointXY;
    const gaps = (edge?.points ?? []).map((p) => Math.hypot(p[0] - x, p[1] - y));
    expect(Math.min(...gaps)).toBeLessThan(5);
  });
});
