import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { applyBuildEdits, buildKey, canAddSignal, planSignal } from "./buildEdits";
import { TrafficSimulation } from "./engine";
import safetyBreaks from "./fixtures/safetyBreaks.json";
import { migrateScenario, type ScenarioEdit } from "./scenario";
import type { SimNetwork } from "./types";

const network = JSON.parse(
  readFileSync(resolve(process.cwd(), "../../data/naga-centro-magsaysay/network.json"), "utf8"),
) as SimNetwork;

const run = (edits: readonly ScenarioEdit[], seed = 11) => {
  const sim = new TrafficSimulation(applyBuildEdits(network, edits), {
    seed,
    maxVehicles: 1000,
    spawnRatePerMin: 60,
    timeOfDay: "morning_rush",
  });
  sim.applyEdits(edits);
  return sim;
};

/** Busy enough to have real queues: the unlit junctions with the most turn paths. */
const candidates = network.nodes
  .filter((n) => canAddSignal(n, network.edges))
  .sort((a, b) => b.movements.length - a.movements.length)
  .slice(0, 3)
  .map((n) => n.id);

describe("adding a traffic light", () => {
  it("plans every existing light exactly as the map pipeline did", () => {
    const lights = network.nodes.filter((n) => n.control === "signal");
    expect(lights.length).toBe(47);
    for (const n of lights) expect(planSignal(n, network.edges)).toEqual(n.signalConfig);
  });

  it("gives an unlit junction a working light with crosswalks, and changes nothing else", () => {
    const [nodeId = ""] = candidates;
    const built = applyBuildEdits(network, [{ type: "add_signal", nodeId }]);
    expect(built.nodes.filter((n, i) => n !== network.nodes[i]).map((n) => n.id)).toEqual([nodeId]);
    const sim = run([{ type: "add_signal", nodeId }]);
    const lights = () => sim.getSignalStates().find((s) => s.nodeId === nodeId);
    const seen = new Set<number>();
    for (let t = 0; t < 900; t++) {
      sim.step();
      seen.add(lights()?.phaseIndex ?? -1);
    }
    expect(seen.has(-1)).toBe(false);
    expect(seen.size).toBeGreaterThan(1);
    expect(sim.getStreetPaint().crosswalks.length).toBeGreaterThanOrEqual(
      run([]).getStreetPaint().crosswalks.length,
    );
  });

  it("ignores junctions where a light makes no sense", () => {
    const lit = network.nodes.find((n) => n.control === "signal");
    const built = applyBuildEdits(network, [{ type: "add_signal", nodeId: lit?.id ?? "" }]);
    expect(built.nodes).toEqual(network.nodes);
  });
});

describe("crosswalks", () => {
  const places = run([]).getStreetPaint().crossingPlaces;

  it("have a different, stable id each", () => {
    expect(new Set(places.map((p) => p.id)).size).toBe(places.length);
    expect(run([], 99).getStreetPaint().crossingPlaces).toEqual(places);
  });

  it("can be painted and removed without moving any other crossing", () => {
    for (const marked of [true, false]) {
      const place = places.find((p) => p.marked !== marked);
      const edit: ScenarioEdit = { type: "set_crosswalk", siteId: place?.id ?? "", marked };
      const after = run([edit]).getStreetPaint().crossingPlaces;
      expect(after).toEqual(places.map((p) => (p.id === place?.id ? { ...p, marked } : p)));
    }
  });
});

describe("safety with new lights and crosswalks", () => {
  it("keeps every rule on every tick", () => {
    const places = run([]).getStreetPaint().crossingPlaces;
    const edits: ScenarioEdit[] = [
      ...candidates.map((nodeId) => ({ type: "add_signal" as const, nodeId })),
      ...places
        .filter((_, i) => i % 7 === 0)
        .map((p) => ({ type: "set_crosswalk" as const, siteId: p.id, marked: !p.marked })),
    ];
    const sim = run(edits);
    for (let t = 0; t < 2400; t++) {
      sim.step();
      expect(sim.checkInvariants()).toEqual([]);
    }
    expect(sim.getMetrics().totalArrived).toBeGreaterThan(20);
  });
});

describe("runs that once broke a safety rule", () => {
  it.each(safetyBreaks)("$name", ({ seed, tick, edits: raw }) => {
    const { edits } = migrateScenario({ v: 1, edits: raw });
    const sim = run(edits, seed);
    for (let t = 1; t <= tick + 50; t++) {
      sim.step();
      if (t > tick - 50) expect(sim.checkInvariants()).toEqual([]);
    }
  });
});

describe("one smart light", () => {
  const [node] = network.nodes.filter((n) => n.id === "n254715222");
  const nodeId = node?.id ?? "";
  const greens = (edits: readonly ScenarioEdit[]) => {
    const sim = run(edits);
    const lengths: number[] = [];
    let green = 0;
    for (let t = 0; t < 3000; t++) {
      sim.step();
      const s = sim.getSignalStates().find((x) => x.nodeId === nodeId);
      if (s?.light === "green") green += 1;
      else if (green > 0) {
        lengths.push(green);
        green = 0;
      }
      if (t % 50 === 0) expect(sim.checkInvariants()).toEqual([]);
    }
    return lengths.slice(1);
  };

  it("follows its queue while the others keep their times, and undo restores it", () => {
    const planned = new Set(node?.signalConfig?.phases.map((p) => p.greenSec * 10));
    expect(greens([]).every((g) => planned.has(g))).toBe(true);
    expect(greens([{ type: "set_smart_light", nodeId }]).some((g) => !planned.has(g))).toBe(true);
    const sim = run([{ type: "set_smart_light", nodeId }]);
    sim.applyEdits([]);
    const plain = run([]);
    for (let t = 0; t < 600; t++) {
      sim.step();
      plain.step();
    }
    expect(sim.getMetrics(true).stateHash).toBe(plain.getMetrics(true).stateHash);
  });
});

describe("build key", () => {
  it("changes only when something is built, whatever the order", () => {
    const light: ScenarioEdit = { type: "add_signal", nodeId: "a" };
    const walk: ScenarioEdit = { type: "set_crosswalk", siteId: "b", marked: true };
    const close: ScenarioEdit = { type: "close_edge", edgeId: "e" };
    expect(buildKey([light, walk])).toBe(buildKey([walk, close, light]));
    expect(buildKey([close])).toBe(buildKey([]));
    expect(buildKey([light])).not.toBe(buildKey([walk]));
  });
});

describe("why vehicles wait", () => {
  it("splits the delay at every junction without losing any", () => {
    const sim = run([]);
    for (let t = 0; t < 1500; t++) sim.step();
    const total = sim.getDelayByNode();
    const causes = sim.getDelayCauses();
    expect(causes.size).toBe(total.size);
    for (const [node, delay] of total) {
      const row = causes.get(node);
      const sum = Object.values(row ?? {}).reduce((a, b) => a + b, 0);
      expect(sum).toBeCloseTo(delay, 9);
    }
  });
});
