/**
 * Measures what each rule in the app does, so its explanation shows numbers from this simulator.
 * Every change is compared with the same traffic (same seed) left unchanged.
 *
 * Usage: node dist/measureRules.mjs <network.json> <app.json> <detail.json> [threads]
 *
 * Finished runs are kept next to the detail file, so an interrupted measurement continues where it
 * stopped. Delete that `.runs.jsonl` file after any change to the simulation.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { isMainThread, parentPort, workerData } from "node:worker_threads";

import {
  applyBuildEdits,
  canAddSignal,
  type ScenarioEdit,
  type SimNetwork,
  TIME_OF_DAY_PROFILES,
  type TimeOfDayId,
  TrafficSimulation,
} from "@naga/sim-core";

import { intervalByBaseline, mean, round, runPool, tFactor } from "./pool";

const MINUTES = 20;
const CITY_SEEDS = [4001, 4002, 4003, 4004, 4005, 4006];
const LOCAL_SEEDS = [4001, 4002, 4003, 4004];
const LOCAL_TARGETS = 8;
/**
 * Runs that show how much a change too small to matter still moves the result. Most do not move it at
 * all and a few move it a lot, so it takes many to get a steady answer.
 */
const LUCK_SEEDS = Array.from({ length: 60 }, (_, i) => 5001 + i);
/** Same amounts as the Light, Normal and Heavy buttons in the app. */
const DEMAND = { light: 30, normal: 60, heavy: 100 };
const CHECKPOINTS_MIN = [3, 5, 10, 20];

const CITY_RULES: Readonly<Record<string, readonly ScenarioEdit[]>> = {
  longest_queue: [{ type: "set_signal_control", control: "longest_queue" }],
  ai: [{ type: "set_signal_control", control: "ai" }],
  marked_stops_only: [{ type: "set_jeepney_stops", policy: "marked_stops_only" }],
  no_curb_parking: [{ type: "set_curb_parking", enabled: false }],
};

interface Task {
  readonly key: string;
  readonly target?: string;
  readonly seed: number;
  readonly timeOfDay: TimeOfDayId;
  readonly rate: number;
  readonly edits: readonly ScenarioEdit[];
  readonly rank?: boolean;
}

interface Checkpoint {
  readonly minute: number;
  readonly tripSec: number;
  readonly speedKph: number;
  readonly stoppedPct: number;
  readonly arrived: number;
  /** Average driving time per vehicle that entered, finished or not. */
  readonly timeInNetworkSec: number;
}

interface Result {
  readonly task: Task;
  readonly checkpoints: readonly Checkpoint[];
  readonly maxRedSec: number;
  readonly crossWaitSec: number;
  readonly gaveUp: number;
  readonly pickedUp: number;
  readonly abandoned: number;
  readonly violations: number;
  readonly edgeLoad?: readonly (readonly [string, number])[];
  readonly nodeDelay?: readonly (readonly [string, number])[];
}

function runTask(network: SimNetwork, task: Task): Result {
  const sim = new TrafficSimulation(applyBuildEdits(network, task.edits), {
    seed: task.seed,
    maxVehicles: 1000,
    spawnRatePerMin: task.rate,
    timeOfDay: task.timeOfDay,
  });
  sim.applyEdits(task.edits);
  const checkpoints: Checkpoint[] = [];
  const edgeLoad = new Float64Array(network.edges.length);
  const nodeDelay = new Map<number, number>();
  let activeSum = 0;
  let maxRedSec = 0;
  let violations = 0;
  let speed = 0;
  let stopped = 0;
  let samples = 0;
  for (let t = 1; t <= MINUTES * 600; t++) {
    sim.step();
    if (t % 50 !== 0) continue;
    violations += sim.checkInvariants().length;
    const m = sim.getMetrics(false);
    activeSum += m.activeCount;
    speed += m.avgSpeedMps * 3.6;
    stopped += (100 * m.stoppedCount) / Math.max(1, m.activeCount);
    samples += 1;
    for (const obs of sim.getSignalObservations()) {
      for (const p of obs.phases) if (p.queued > 0) maxRedSec = Math.max(maxRedSec, p.redSec);
    }
    if (task.rank) {
      sim.computeEdgeCongestion().forEach((c, i) => {
        edgeLoad[i] = (edgeLoad[i] ?? 0) + c;
      });
      for (const [node, delay] of sim.getDelayByNode()) {
        nodeDelay.set(node, (nodeDelay.get(node) ?? 0) + delay);
      }
    }
    if (CHECKPOINTS_MIN.includes(t / 600)) {
      checkpoints.push({
        minute: t / 600,
        tripSec: m.avgTravelTimeSec,
        speedKph: speed / samples,
        stoppedPct: stopped / samples,
        arrived: m.totalArrived,
        timeInNetworkSec: (activeSum * 5) / Math.max(1, m.totalSpawned),
      });
      speed = 0;
      stopped = 0;
      samples = 0;
    }
  }
  const m = sim.getMetrics(false);
  return {
    task,
    checkpoints,
    maxRedSec,
    crossWaitSec: m.pedestrians?.avgCrossingWaitSec ?? 0,
    gaveUp: m.pedestrians?.totalGaveUp ?? 0,
    pickedUp: m.pedestrians?.totalPickedUp ?? 0,
    abandoned: m.totalAbandoned,
    violations,
    ...(task.rank
      ? {
          edgeLoad: network.edges.map((e, i) => [e.id, edgeLoad[i] ?? 0] as const),
          nodeDelay: [...nodeDelay].map(([i, d]) => [network.nodes[i]?.id ?? "", d] as const),
        }
      : {}),
  };
}

const runAll = (
  networkPath: string,
  tasks: readonly Task[],
  threads: number,
  runsPath: string,
): Promise<Result[]> =>
  runPool<Task, Result>(import.meta.url, networkPath, tasks, threads, runsPath);

async function main(
  networkPath: string,
  appPath: string,
  detailPath: string,
  threads: number,
): Promise<void> {
  const runsPath = detailPath.replace(/\.json$/, "") + ".runs.jsonl";
  const network = JSON.parse(readFileSync(networkPath, "utf8")) as SimNetwork;
  const rush = { timeOfDay: "morning_rush", rate: DEMAND.normal } as const;

  // The busiest places are where people are most likely to try a change.
  const ranking = await runAll(
    networkPath,
    [901, 902, 903].map((seed) => ({ key: "rank", seed, ...rush, edits: [], rank: true })),
    threads,
    runsPath,
  );
  const total = (pick: (r: Result) => Result["edgeLoad"]) => {
    const sums = new Map<string, number>();
    for (const r of ranking)
      for (const [id, x] of pick(r) ?? []) sums.set(id, (sums.get(id) ?? 0) + x);
    return [...sums].sort((a, b) => b[1] - a[1]).map(([id]) => id);
  };
  const edgeById = new Map(network.edges.map((e) => [e.id, e]));
  const seenNames = new Map<string, number>();
  const roads = total((r) => r.edgeLoad)
    .filter((id) => {
      const e = edgeById.get(id);
      if (!e?.name || e.oneway || e.lengthM < 40) return false;
      const n = seenNames.get(e.name) ?? 0;
      seenNames.set(e.name, n + 1);
      return n < 2;
    })
    .slice(0, LOCAL_TARGETS);
  const nodeById = new Map(network.nodes.map((n) => [n.id, n]));
  const signalsByDelay = total((r) => r.nodeDelay).filter(
    (id) => (nodeById.get(id)?.signalConfig?.phases.length ?? 0) > 1,
  );
  const signals = signalsByDelay.slice(0, LOCAL_TARGETS);
  const unlit = total((r) => r.nodeDelay)
    .filter((id) => {
      const node = nodeById.get(id);
      return node !== undefined && canAddSignal(node, network.edges);
    })
    .slice(0, LOCAL_TARGETS);
  // The first place of each kind on the busiest roads
  const crossings = new TrafficSimulation(network, {
    seed: 1,
    maxVehicles: 0,
    spawnRatePerMin: 0,
  }).getStreetPaint().crossingPlaces;
  const busyRoads = total((r) => r.edgeLoad);
  const crosswalks = (marked: boolean) =>
    [
      ...new Set(
        busyRoads.flatMap(
          (id) =>
            crossings.find(
              (p) => p.marked === marked && (p.edgeId === id || p.reverseEdgeId === id),
            )?.id ?? [],
        ),
      ),
    ].slice(0, LOCAL_TARGETS);

  const tasks: Task[] = [];
  for (const timeOfDay of Object.keys(TIME_OF_DAY_PROFILES) as TimeOfDayId[]) {
    const rate = TIME_OF_DAY_PROFILES[timeOfDay].defaultSpawnRatePerMin;
    for (const seed of CITY_SEEDS) {
      tasks.push({ key: "base", seed, timeOfDay, rate, edits: [] });
      for (const [key, edits] of Object.entries(CITY_RULES)) {
        tasks.push({ key, seed, timeOfDay, rate, edits });
      }
    }
  }
  for (const seed of CITY_SEEDS) {
    tasks.push({ key: "light", seed, ...rush, rate: DEMAND.light, edits: [] });
    tasks.push({ key: "heavy", seed, ...rush, rate: DEMAND.heavy, edits: [] });
  }
  // One second of green at the quietest light
  const quiet = signalsByDelay[signalsByDelay.length - 1] ?? "";
  const quietGreen = Math.round(nodeById.get(quiet)?.signalConfig?.phases[0]?.greenSec ?? 30);
  for (const seed of LUCK_SEEDS) {
    tasks.push({ key: "base", seed, ...rush, edits: [] });
    tasks.push({
      key: "luck",
      seed,
      ...rush,
      edits: [
        { type: "set_signal_timing", nodeId: quiet, phaseIndex: 0, greenSec: quietGreen + 1 },
      ],
    });
  }
  for (const seed of LOCAL_SEEDS) {
    for (const edgeId of roads) {
      tasks.push({
        key: "close",
        target: edgeId,
        seed,
        ...rush,
        edits: [{ type: "close_edge", edgeId }],
      });
    }
    for (const nodeId of signals) {
      const phases = nodeById.get(nodeId)?.signalConfig?.phases ?? [];
      const longer = (add: number): ScenarioEdit[] =>
        phases.slice(0, 1).map((p, phaseIndex) => ({
          type: "set_signal_timing",
          nodeId,
          phaseIndex,
          greenSec: Math.min(p.maxGreenSec, Math.round(p.greenSec) + add),
        }));
      tasks.push({ key: "green", target: nodeId, seed, ...rush, edits: longer(15) });
      tasks.push({
        key: "off",
        target: nodeId,
        seed,
        ...rush,
        edits: [{ type: "toggle_signal", nodeId, enabled: false }],
      });
    }
    for (const nodeId of signals) {
      tasks.push({
        key: "smartLight",
        target: nodeId,
        seed,
        ...rush,
        edits: [{ type: "set_smart_light", nodeId }],
      });
    }
    for (const nodeId of unlit) {
      tasks.push({
        key: "newLight",
        target: nodeId,
        seed,
        ...rush,
        edits: [{ type: "add_signal", nodeId }],
      });
    }
    for (const marked of [true, false]) {
      for (const siteId of crosswalks(!marked)) {
        tasks.push({
          key: marked ? "addCrosswalk" : "removeCrosswalk",
          target: siteId,
          seed,
          ...rush,
          edits: [{ type: "set_crosswalk", siteId, marked }],
        });
      }
    }
  }

  const results = await runAll(networkPath, tasks, threads, runsPath);
  const baseOf = (t: Task) =>
    results.find(
      (r) => r.task.key === "base" && r.task.seed === t.seed && r.task.timeOfDay === t.timeOfDay,
    );

  const last = (r: Result) => {
    const c = r.checkpoints[r.checkpoints.length - 1];
    if (!c) throw new Error("Run without checkpoints");
    return c;
  };
  const summarize = (rows: readonly Result[]) => {
    const pairs = rows.flatMap((r) => {
      const b = baseOf(r.task);
      return b ? [{ r, b }] : [];
    });
    const [pct, plusMinus] = intervalByBaseline(
      pairs.map(({ r, b }) => ({
        baseline: `${b.task.seed} ${b.task.timeOfDay}`,
        value: 100 * (last(r).timeInNetworkSec / last(b).timeInNetworkSec - 1),
      })),
    );
    const diff = (f: (r: Result) => number) => ({
      before: round(mean(pairs.map(({ b }) => f(b)))),
      after: round(mean(pairs.map(({ r }) => f(r)))),
    });
    return {
      runs: pairs.length,
      timeOnRoadPct: round(pct),
      plusMinusPct: round(plusMinus),
      betterRuns: pairs.filter(({ r, b }) => last(r).timeInNetworkSec < last(b).timeInNetworkSec)
        .length,
      timeOnRoadSec: diff((r) => last(r).timeInNetworkSec),
      longestRedSec: diff((r) => r.maxRedSec),
      crossWaitSec: diff((r) => r.crossWaitSec),
      gaveUp: diff((r) => r.gaveUp),
      pickedUp: diff((r) => r.pickedUp),
      abandoned: diff((r) => r.abandoned),
    };
  };
  const byKey = (key: string) => results.filter((r) => r.task.key === key);
  const perTarget = (key: string, ids: readonly string[]) =>
    ids.map((id) => ({
      id,
      ...summarize(byKey(key).filter((r) => r.task.target === id)),
      byMinute: CHECKPOINTS_MIN.map((minute) => {
        const d = byKey(key)
          .filter((r) => r.task.target === id)
          .map((r) => {
            const at = (x: Result | undefined) => x?.checkpoints.find((c) => c.minute === minute);
            const a = at(r);
            const b = at(baseOf(r.task));
            return a && b
              ? [100 * (a.timeInNetworkSec / b.timeInNetworkSec - 1), a.arrived - b.arrived]
              : [0, 0];
          });
        return {
          minute,
          timeOnRoadPct: d.map((x) => round(x[0] ?? 0)),
          arrived: d.map((x) => round(x[1] ?? 0)),
        };
      }),
    }));
  const levels = Object.fromEntries(
    (["light", "base", "heavy"] as const).map((key) => {
      const rows = byKey(key).filter((r) => r.task.timeOfDay === "morning_rush");
      return [
        key === "base" ? "normal" : key,
        {
          byMinute: CHECKPOINTS_MIN.map((minute) => {
            const cs = rows.flatMap((r) => r.checkpoints.filter((c) => c.minute === minute));
            return {
              minute,
              speedKph: round(mean(cs.map((c) => c.speedKph))),
              stoppedPct: round(mean(cs.map((c) => c.stoppedPct))),
              tripSec: round(mean(cs.map((c) => c.tripSec))),
            };
          }),
          crossWaitSec: round(mean(rows.map((r) => r.crossWaitSec))),
        },
      ];
    }),
  );

  const luck = CHECKPOINTS_MIN.map((minute) => {
    const changes = byKey("luck").flatMap((r) => {
      const at = (x: Result | undefined) => x?.checkpoints.find((c) => c.minute === minute);
      const a = at(r);
      const b = at(baseOf(r.task));
      return a && b ? [100 * (a.timeInNetworkSec / b.timeInNetworkSec - 1)] : [];
    });
    const spread = Math.sqrt(mean(changes.map((x) => x * x)));
    return { minute, pct: round(tFactor(changes.length) * spread) };
  });

  const app = {
    minutes: MINUTES,
    city: Object.fromEntries(Object.keys(CITY_RULES).map((k) => [k, summarize(byKey(k))])),
    close: summarize(byKey("close")),
    green: summarize(byKey("green")),
    off: summarize(byKey("off")),
    smartLight: summarize(byKey("smartLight")),
    newLight: summarize(byKey("newLight")),
    addCrosswalk: summarize(byKey("addCrosswalk")),
    removeCrosswalk: summarize(byKey("removeCrosswalk")),
    levels,
    luck,
  };
  const detail = {
    violations: results.reduce((a, r) => a + r.violations, 0),
    cityByTime: Object.fromEntries(
      Object.keys(CITY_RULES).map((k) => [
        k,
        Object.fromEntries(
          Object.keys(TIME_OF_DAY_PROFILES).map((t) => {
            const s = summarize(byKey(k).filter((r) => r.task.timeOfDay === t));
            return [t, [s.timeOnRoadPct, s.plusMinusPct]];
          }),
        ),
      ]),
    ),
    close: perTarget("close", roads),
    green: perTarget("green", signals),
    off: perTarget("off", signals),
    smartLight: perTarget("smartLight", signals),
    newLight: perTarget("newLight", unlit),
    addCrosswalk: perTarget("addCrosswalk", crosswalks(false)),
    removeCrosswalk: perTarget("removeCrosswalk", crosswalks(true)),
  };
  writeFileSync(appPath, `${JSON.stringify(app, null, 2)}\n`);
  writeFileSync(detailPath, `${JSON.stringify(detail, null, 1)}\n`);
  console.log(`Wrote ${appPath} and ${detailPath}`);
}

if (isMainThread) {
  const [networkPath, appPath, detailPath, threads] = process.argv.slice(2);
  if (!networkPath || !appPath || !detailPath) {
    throw new Error("Usage: measureRules.mjs <network.json> <app.json> <detail.json> [threads]");
  }
  await main(networkPath, appPath, detailPath, Number(threads ?? 8));
} else {
  const network = JSON.parse(readFileSync(workerData as string, "utf8")) as SimNetwork;
  parentPort?.on("message", (task: Task) => parentPort?.postMessage(runTask(network, task)));
}
