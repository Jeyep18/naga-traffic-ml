/**
 * Searches for changes that ease the worst traffic spots, by trying many mixes of small changes in the
 * simulator and keeping what works.
 *
 * 1. Rank junctions by delay and pick areas at least AREA_GAP_M apart.
 *    Switching a light off is never tried: the simulator has no crashes, so it would look better
 *    than it is.
 * 2. Learn: every run tries a random mix of changes in every area. A regression estimates what each
 *    change does, and the next round tries the promising ones more often.
 * 3. Compare the best mixes of each area with each other.
 * 4. Test the single winner of each area alone, on traffic never used above.
 *
 * Usage: node dist/suggest.mjs <network.json> <suggestions.json> <runs.jsonl> [threads]
 * Delete the runs file after any change to the simulation.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { isMainThread, parentPort, workerData } from "node:worker_threads";

import {
  applyBuildEdits,
  canAddSignal,
  type CrossingPlace,
  type DelayCause,
  type ScenarioEdit,
  SeededRng,
  type SimNetwork,
  type SimNode,
  type TimeOfDayId,
  TrafficSimulation,
} from "@naga/sim-core";

import { interval, mean, round, runPool } from "./pool";

const AREAS = 8;
const AREA_GAP_M = 200;
/** Delay is counted this far around a junction. */
const ZONE_M = 250;
const REACH_M = 200;
const RANK_SEEDS = [901, 902, 903, 904, 905, 906];
/** One percent of city time counts as much as this many percent of waiting in one area. */
const CITY_WEIGHT = 10;
const LEARN_ROUNDS = 3;
const RUNS_PER_ROUND = 120;
const FINALISTS = 4;
const RUNS_PER_FINALIST = 24;
const TEST_SEEDS = Array.from({ length: 16 }, (_, i) => 80001 + i);
const LEARN_MINUTES = 15;
const TEST_MINUTES = 20;
const WARMUP_MINUTES = 3;
const RATE = 60;
const CAUSES: readonly DelayCause[] = [
  "red_light",
  "people",
  "pickup",
  "road_ahead_full",
  "giving_way",
  "slow_moving",
];

interface Task {
  readonly key: string;
  readonly area?: string;
  readonly seed: number;
  readonly timeOfDay: TimeOfDayId;
  readonly minutes: number;
  readonly edits: readonly ScenarioEdit[];
  /** Changes tried per area, for the learning runs. */
  readonly tried?: Readonly<Record<string, readonly string[]>>;
  readonly why?: boolean;
}

interface Result {
  readonly task: Task;
  /** Average number of vehicles' worth of delay heading for each junction. */
  readonly nodeDelay: readonly number[];
  readonly causes?: Readonly<Record<string, Readonly<Record<DelayCause, number>>>>;
  /** Share of green time with nobody using it while others wait, by junction. */
  readonly emptyGreen?: Readonly<Record<string, number>>;
  readonly timeOnRoadSec: number;
  readonly crossWaitSec: number;
  readonly arrived: number;
  readonly violations: number;
}

function runTask(network: SimNetwork, task: Task): Result {
  const sim = new TrafficSimulation(applyBuildEdits(network, task.edits), {
    seed: task.seed,
    maxVehicles: 1000,
    spawnRatePerMin: RATE,
    timeOfDay: task.timeOfDay,
  });
  sim.applyEdits(task.edits);
  const nodeDelay = new Array<number>(network.nodes.length).fill(0);
  const causes = new Map<number, Record<DelayCause, number>>();
  const green = new Map<string, { all: number; empty: number }>();
  let active = 0;
  let samples = 0;
  let violations = 0;
  for (let t = 1; t <= task.minutes * 600; t++) {
    sim.step();
    if (t % 50 !== 0) continue;
    violations += sim.checkInvariants().length;
    active += sim.getMetrics(false).activeCount;
    if (t <= WARMUP_MINUTES * 600) continue;
    samples += 1;
    for (const [n, d] of sim.getDelayByNode()) nodeDelay[n] = (nodeDelay[n] ?? 0) + d;
    if (!task.why) continue;
    for (const [n, row] of sim.getDelayCauses()) {
      const sum = causes.get(n);
      if (!sum) causes.set(n, row);
      else for (const c of CAUSES) sum[c] += row[c];
    }
    for (const obs of sim.getSignalObservations()) {
      if (obs.greenSec === 0) continue;
      const g = green.get(obs.nodeId) ?? { all: 0, empty: 0 };
      g.all += 1;
      const unused = obs.phases[obs.phaseIndex]?.detected === 0;
      if (unused && obs.phases.some((p) => p.queued > 0)) g.empty += 1;
      green.set(obs.nodeId, g);
    }
  }
  const m = sim.getMetrics(false);
  return {
    task,
    nodeDelay: nodeDelay.map((d) => Math.round((1000 * d) / samples) / 1000),
    ...(task.why
      ? {
          causes: Object.fromEntries(
            [...causes].map(([n, row]) => [network.nodes[n]?.id ?? "", row]),
          ),
          emptyGreen: Object.fromEntries([...green].map(([id, g]) => [id, g.empty / g.all])),
        }
      : {}),
    timeOnRoadSec: (active * 5) / Math.max(1, m.totalSpawned),
    crossWaitSec: m.pedestrians?.avgCrossingWaitSec ?? 0,
    arrived: m.totalArrived,
    violations,
  };
}

/** One change the search may try. Two changes with the same `slot` cannot be combined. */
interface Option {
  readonly id: string;
  readonly slot: string;
  readonly edit: ScenarioEdit;
}

interface Area {
  readonly node: SimNode;
  readonly zone: readonly number[];
  readonly options: readonly Option[];
}

const gap = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.hypot(a.x - b.x, a.y - b.y);

/** Street names at a junction. In the middle of a street, the nearest cross street too. */
function describePlace(network: SimNetwork, node: SimNode): string {
  const namesAt = (id: string) => [
    ...new Set(
      network.edges.flatMap((e) => (e.toNode === id || e.fromNode === id ? [e.name ?? ""] : [])),
    ),
  ];
  const here = namesAt(node.id).filter((n) => n !== "");
  if (here.length > 1) return here.slice(0, 2).join(" and ");
  const cross = [...network.nodes]
    .sort((a, b) => gap(a, node) - gap(b, node))
    .flatMap((n) => namesAt(n.id))
    .find((name) => name !== "" && name !== here[0]);
  return `${here[0] ?? "Unnamed street"} near ${cross ?? "the edge of the map"}`;
}

function optionsAround(
  network: SimNetwork,
  places: readonly CrossingPlace[],
  center: SimNode,
): Option[] {
  const near = network.nodes
    .filter((n) => gap(n, center) <= REACH_M)
    .sort((a, b) => gap(a, center) - gap(b, center));
  const lights = near.filter((n) => (n.signalConfig?.phases.length ?? 0) > 1).slice(0, 2);
  const options: Option[] = [];
  const add = (slot: string, value: string, edit: ScenarioEdit) =>
    options.push({ id: `${slot}=${value}`, slot, edit });
  for (const n of lights) {
    add(`light ${n.id}`, "smart", { type: "set_smart_light", nodeId: n.id });
    n.signalConfig?.phases.forEach((p, phaseIndex) => {
      for (const greenSec of [15, 30, 45, 60]) {
        if (Math.abs(greenSec - p.greenSec) < 8) continue;
        add(`green ${n.id} ${phaseIndex}`, String(greenSec), {
          type: "set_signal_timing",
          nodeId: n.id,
          phaseIndex,
          greenSec,
        });
      }
    });
  }
  near
    .filter((n) => canAddSignal(n, network.edges))
    .slice(0, 3)
    .forEach((n) => add(`light ${n.id}`, "new", { type: "add_signal", nodeId: n.id }));
  places
    .filter((p) => gap(p, center) <= REACH_M)
    .sort((a, b) => gap(a, center) - gap(b, center))
    .slice(0, 6)
    .forEach((p) =>
      add(`crosswalk ${p.id}`, String(!p.marked), {
        type: "set_crosswalk",
        siteId: p.id,
        marked: !p.marked,
      }),
    );
  // One closed side of a two-way road makes it one-way
  const twoWay = new Set(network.edges.map((e) => `${e.fromNode} ${e.toNode}`));
  const hubs = new Set([center.id, ...lights.slice(0, 1).map((n) => n.id)]);
  network.edges
    .filter((e) => hubs.has(e.toNode) || hubs.has(e.fromNode))
    .filter((e) => !e.oneway && twoWay.has(`${e.toNode} ${e.fromNode}`))
    .forEach((e) => add("one-way", e.id, { type: "close_edge", edgeId: e.id }));
  return options;
}

/** Drops options that clash, and crosswalk removals that would leave people without one nearby. */
function compatible(picked: readonly Option[], places: readonly CrossingPlace[]): Option[] {
  const slots = new Set<string>();
  const kept = picked.filter((o) => {
    if (slots.has(o.slot)) return false;
    slots.add(o.slot);
    return true;
  });
  const smart = kept.flatMap((o) => (o.edit.type === "set_smart_light" ? [o.edit.nodeId] : []));
  const marked = new Map(places.map((p) => [p.id, p.marked]));
  const out = kept.filter(
    (o) => !(o.edit.type === "set_signal_timing" && smart.includes(o.edit.nodeId)),
  );
  for (const o of out)
    if (o.edit.type === "set_crosswalk") marked.set(o.edit.siteId, o.edit.marked);
  return out.filter((o) => {
    if (o.edit.type !== "set_crosswalk" || o.edit.marked) return true;
    const { siteId } = o.edit;
    const here = places.find((p) => p.id === siteId);
    return places.some((p) => here && marked.get(p.id) && gap(p, here) <= 80);
  });
}

/** Ridge regression of the score on the changes tried: effect and its standard error. */
function learnEffects(
  options: readonly Option[],
  rows: readonly { tried: ReadonlySet<string>; y: number }[],
): Map<string, { effect: number; error: number }> {
  const k = options.length + 1;
  const a = Array.from({ length: k }, (_, i) =>
    Array.from({ length: 2 * k }, (_, j): number => (j === k + i ? 1 : i === j && i > 0 ? 1 : 0)),
  );
  const b = new Array<number>(k).fill(0);
  const xs = rows.map((r) => [1, ...options.map((o) => (r.tried.has(o.id) ? 1 : 0))]);
  xs.forEach((x, r) => {
    for (let i = 0; i < k; i++) {
      if (!x[i]) continue;
      b[i] = (b[i] ?? 0) + (rows[r]?.y ?? 0);
      const row = a[i] ?? [];
      for (let j = 0; j < k; j++) row[j] = (row[j] ?? 0) + (x[j] ?? 0);
    }
  });
  // Gauss-Jordan; the matrix is positive definite, so no pivoting is needed
  for (let i = 0; i < k; i++) {
    const pivotRow = a[i] ?? [];
    const pivot = pivotRow[i] ?? 1;
    for (let j = 0; j < 2 * k; j++) pivotRow[j] = (pivotRow[j] ?? 0) / pivot;
    for (let r = 0; r < k; r++) {
      const row = a[r] ?? [];
      const f = row[i] ?? 0;
      if (r === i || f === 0) continue;
      for (let j = 0; j < 2 * k; j++) row[j] = (row[j] ?? 0) - f * (pivotRow[j] ?? 0);
    }
  }
  const beta = a.map((row) => b.reduce((s, y, j) => s + y * (row[k + j] ?? 0), 0));
  const rss = xs.reduce((s, x, r) => {
    const e = (rows[r]?.y ?? 0) - x.reduce((p, v, i) => p + v * (beta[i] ?? 0), 0);
    return s + e * e;
  }, 0);
  const variance = rss / Math.max(1, rows.length - k);
  return new Map(
    options.map((o, i) => [
      o.id,
      { effect: beta[i + 1] ?? 0, error: Math.sqrt(variance * (a[i + 1]?.[k + i + 1] ?? 0)) },
    ]),
  );
}

async function main(networkPath: string, outPath: string, runsPath: string, threads: number) {
  const network = JSON.parse(readFileSync(networkPath, "utf8")) as SimNetwork;
  const run = (tasks: readonly Task[]) =>
    runPool<Task, Result>(import.meta.url, networkPath, tasks, threads, runsPath);
  const places = new TrafficSimulation(network, {
    seed: 1,
    maxVehicles: 0,
    spawnRatePerMin: 0,
  }).getStreetPaint().crossingPlaces;
  const rush = { timeOfDay: "morning_rush" } as const;

  const ranking = await run(
    RANK_SEEDS.map((seed, i) => ({
      key: "rank",
      seed,
      timeOfDay: i < 3 ? "morning_rush" : "evening_rush",
      minutes: TEST_MINUTES,
      edits: [],
      why: true,
    })),
  );
  const delay = network.nodes.map((_, i) => mean(ranking.map((r) => r.nodeDelay[i] ?? 0)));
  const cityDelay = delay.reduce((a, b) => a + b, 0);
  const centers: SimNode[] = [];
  for (const { node } of network.nodes
    .map((node, i) => ({ node, d: delay[i] ?? 0 }))
    .sort((a, b) => b.d - a.d)) {
    if (centers.length < AREAS && centers.every((c) => gap(c, node) > AREA_GAP_M)) {
      centers.push(node);
    }
  }
  const areas: Area[] = centers.map((node) => ({
    node,
    zone: network.nodes.flatMap((n, i) => (gap(n, node) <= ZONE_M ? [i] : [])),
    options: optionsAround(network, places, node),
  }));
  const zoneDelay = (r: Result, area: Area) =>
    area.zone.reduce((s, i) => s + (r.nodeDelay[i] ?? 0), 0);
  /** Lower is better. Counts the whole city, so pushing the jam elsewhere earns nothing. */
  const score = (r: Result, area: Area) =>
    Math.log(zoneDelay(r, area)) + CITY_WEIGHT * Math.log(r.timeOnRoadSec);
  console.log(areas.map((a) => `${a.node.id}: ${a.options.length} options`).join("\n"));

  const learned: Result[] = [];
  const effectsOf = (area: Area) =>
    learnEffects(
      area.options,
      learned.map((r) => ({
        tried: new Set(r.task.tried?.[area.node.id]),
        y: score(r, area),
      })),
    );
  for (let roundNo = 0; roundNo < LEARN_ROUNDS; roundNo++) {
    const rng = new SeededRng(31 + roundNo);
    const chances = areas.map((area) => {
      const effects = roundNo > 0 ? effectsOf(area) : null;
      return area.options.map((o) => {
        const e = effects?.get(o.id);
        const base = o.slot === "one-way" ? 0.06 : 0.15;
        if (!e) return base;
        const z = e.effect / e.error;
        return z < -1.5 ? 0.6 : z < -0.5 ? 0.35 : z < 0.5 ? base : 0.05;
      });
    });
    const tasks = Array.from({ length: RUNS_PER_ROUND }, (_, i): Task => {
      const tried: Record<string, string[]> = {};
      const edits: ScenarioEdit[] = [];
      areas.forEach((area, k) => {
        const picked = area.options
          .map((o, j) => ({
            o,
            on: rng.nextFloat() < (chances[k]?.[j] ?? 0),
            order: rng.nextFloat(),
          }))
          .filter((x) => x.on)
          .sort((x, y) => x.order - y.order)
          .map((x) => x.o);
        const mix = compatible(picked, places);
        tried[area.node.id] = mix.map((o) => o.id);
        edits.push(...mix.map((o) => o.edit));
      });
      const seed = 20001 + roundNo * 1000 + i;
      return { key: `learn${roundNo}`, seed, ...rush, minutes: LEARN_MINUTES, edits, tried };
    });
    console.log(`Learning round ${roundNo + 1}`);
    learned.push(...(await run(tasks)));
  }

  const finalists = areas.map((area) => {
    const ranked = [...effectsOf(area)]
      .map(([id, e]) => ({ id, z: e.effect / e.error, ...e }))
      .sort((a, b) => a.effect + a.error - (b.effect + b.error));
    const good = ranked.filter((r) => r.z < -1);
    console.log(area.node.id, good.map((g) => `${g.id} ${round(100 * g.effect)}%`).join("; "));
    const mixes = [1, 2, 3, good.length].map((n) =>
      compatible(
        good.slice(0, n).flatMap((g) => area.options.filter((o) => o.id === g.id)),
        places,
      ),
    );
    const seen = new Set<string>();
    return mixes.filter((m) => {
      const key = m.map((o) => o.id).join("|");
      if (m.length === 0 || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  });
  const finalTasks = Array.from({ length: FINALISTS * RUNS_PER_FINALIST }, (_, i): Task => {
    const tried: Record<string, string[]> = {};
    const edits: ScenarioEdit[] = [];
    areas.forEach((area, k) => {
      const mixes = finalists[k] ?? [];
      if (mixes.length === 0) return;
      // Different areas step at different speeds, so their mixes do not always meet
      const mix = mixes[(i + Math.floor(i / FINALISTS) * k) % mixes.length] ?? [];
      tried[area.node.id] = mix.map((o) => o.id);
      edits.push(...mix.map((o) => o.edit));
    });
    return { key: "final", seed: 50001 + i, ...rush, minutes: LEARN_MINUTES, edits, tried };
  });
  console.log("Comparing the best mixes");
  const finals = await run(finalTasks);
  const winners = areas.map((area, k) => {
    const scored = (finalists[k] ?? []).map((mix) => {
      const key = mix.map((o) => o.id).join("|");
      const ys = finals
        .filter((r) => r.task.tried?.[area.node.id]?.join("|") === key)
        .map((r) => score(r, area));
      return { mix, score: mean(ys) };
    });
    return scored.sort((a, b) => a.score - b.score)[0]?.mix ?? [];
  });

  console.log("Testing the winners on new traffic");
  const testTasks = (timeOfDay: TimeOfDayId, seeds: readonly number[]): Task[] =>
    seeds.flatMap((seed) => [
      { key: "base", seed, timeOfDay, minutes: TEST_MINUTES, edits: [] },
      ...areas.flatMap((area, k) => {
        const edits = (winners[k] ?? []).map((o) => o.edit);
        if (edits.length === 0) return [];
        return [{ key: "test", area: area.node.id, seed, timeOfDay, minutes: TEST_MINUTES, edits }];
      }),
    ]);
  const tests = await run([
    ...testTasks("morning_rush", TEST_SEEDS),
    ...testTasks("evening_rush", TEST_SEEDS.slice(0, 8)),
  ]);

  const out = areas.map((area, k) => {
    const i = network.nodes.indexOf(area.node);
    const sums = CAUSES.map((c) =>
      ranking.reduce((s, r) => s + (r.causes?.[area.node.id]?.[c] ?? 0), 0),
    );
    const total = Math.max(
      1e-9,
      sums.reduce((a, b) => a + b, 0),
    );
    const compare = (timeOfDay: TimeOfDayId) => {
      const pairs = tests
        .filter((r) => r.task.area === area.node.id && r.task.timeOfDay === timeOfDay)
        .flatMap((r) => {
          const b = tests.find(
            (x) =>
              x.task.key === "base" &&
              x.task.seed === r.task.seed &&
              x.task.timeOfDay === timeOfDay,
          );
          return b ? [{ r, b }] : [];
        });
      const change = (f: (r: Result) => number) => {
        const [pct, plusMinus] = interval(pairs.map(({ r, b }) => 100 * (f(r) / f(b) - 1)));
        return { pct: round(pct), plusMinus: round(plusMinus) };
      };
      return {
        runs: pairs.length,
        betterRuns: pairs.filter(({ r, b }) => zoneDelay(r, area) < zoneDelay(b, area)).length,
        area: change((r) => zoneDelay(r, area)),
        junction: change((r) => r.nodeDelay[i] ?? 0),
        city: change((r) => r.timeOnRoadSec),
        peopleWait: change((r) => r.crossWaitSec),
        arrived: change((r) => r.arrived),
      };
    };
    const edits = (winners[k] ?? []).map((o) => o.edit);
    const morning = compare("morning_rush");
    // Pass mark, set before the first run: the area clearly gains and the city does not clearly lose
    const areaGains = edits.length > 0 && morning.area.pct + morning.area.plusMinus < 0;
    const cityLoses = morning.city.pct - morning.city.plusMinus > 0;
    return {
      nodeId: area.node.id,
      name: describePlace(network, area.node),
      x: Math.round(area.node.x),
      y: Math.round(area.node.y),
      zoneNodeIds: area.zone.map((n) => network.nodes[n]?.id ?? ""),
      delaySharePct: round((100 * (delay[i] ?? 0)) / cityDelay),
      delayedVehicles: round(delay[i] ?? 0),
      causesPct: Object.fromEntries(
        CAUSES.map((c, j) => [c, Math.round((100 * (sums[j] ?? 0)) / total)]),
      ),
      emptyGreenPct: ranking[0]?.emptyGreen?.[area.node.id]
        ? Math.round(100 * mean(ranking.map((r) => r.emptyGreen?.[area.node.id] ?? 0)))
        : null,
      verdict: !areaGains ? "nothing_found" : cityLoses ? "jam_moves" : "helps",
      edits,
      morning,
      evening: compare("evening_rush"),
    };
  });
  const all = [...ranking, ...learned, ...finals, ...tests];
  writeFileSync(
    outPath,
    `${JSON.stringify(
      {
        runs: all.length,
        mixesTried: learned.length * areas.length,
        testMinutes: TEST_MINUTES,
        violations: all.reduce((s, r) => s + r.violations, 0),
        areas: out,
      },
      null,
      2,
    )}\n`,
  );
  console.log(`Wrote ${outPath}`);
}

if (isMainThread) {
  const [networkPath, outPath, runsPath, threads] = process.argv.slice(2);
  if (!networkPath || !outPath || !runsPath) {
    throw new Error("Usage: suggest.mjs <network.json> <suggestions.json> <runs.jsonl> [threads]");
  }
  await main(networkPath, outPath, runsPath, Number(threads ?? 6));
} else {
  const network = JSON.parse(readFileSync(workerData as string, "utf8")) as SimNetwork;
  parentPort?.on("message", (task: Task) => parentPort?.postMessage(runTask(network, task)));
}
