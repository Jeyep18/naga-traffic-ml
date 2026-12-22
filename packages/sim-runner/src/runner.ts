/**
 * Headless simulator for training and evaluation. Reads one JSON command per line on stdin and
 * writes one JSON reply per line on stdout.
 *
 * - `{"cmd":"reset","seed":1,"timeOfDay":"midday","rate":60}` starts a run and returns a frame.
 * - `{"cmd":"act","phases":[...]}` asks each signal for a phase, runs 5 s, and returns a frame.
 * - `{"cmd":"run","control":"fixed",...,"minutes":30}` plays a whole run and returns its results.
 *   `control` is `fixed`, `longest_queue`, or `policy` (with the exported policy in `policy`).
 */

import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";

import {
  policyPhase,
  SIGNAL_DECISION_TICKS,
  signalFeatures,
  type SignalPolicy,
  type SimNetwork,
  type TimeOfDayId,
  TrafficSimulation,
} from "@naga/sim-core";

interface Scenario {
  readonly seed: number;
  readonly timeOfDay: TimeOfDayId;
  readonly rate: number;
}

type Command =
  | ({ readonly cmd: "reset" } & Scenario)
  | { readonly cmd: "act"; readonly phases: readonly number[] }
  | ({
      readonly cmd: "run";
      readonly minutes: number;
      readonly control: "fixed" | "longest_queue" | "policy";
      readonly policy?: SignalPolicy;
    } & Scenario);

const networkPath = process.argv[2];
if (!networkPath) throw new Error("Usage: node runner.mjs <network.json>");
const network = JSON.parse(readFileSync(networkPath, "utf8")) as SimNetwork;

let sim: TrafficSimulation | null = null;
let nodes: number[] = [];

function makeSim(s: Scenario, signalControl: "fixed" | "longest_queue" | "external") {
  return new TrafficSimulation(network, {
    seed: s.seed,
    maxVehicles: 1000,
    spawnRatePerMin: s.rate,
    timeOfDay: s.timeOfDay,
    signalControl,
  });
}

function round(x: number): number {
  return Math.round(x * 10000) / 10000;
}

function frame(current: TrafficSimulation, delay: readonly number[]): unknown {
  const obs = current.getSignalObservations();
  return {
    features: obs.map((o) => signalFeatures(o).map((x) => x.map(round))),
    phase: obs.map((o) => o.phaseIndex),
    canSwitch: obs.map((o) => o.canSwitch),
    delay: delay.map(round),
  };
}

function act(current: TrafficSimulation, phases: readonly number[]): unknown {
  phases.forEach((phase, i) => {
    const node = nodes[i];
    if (node !== undefined) current.requestSignalPhase(node, phase);
  });
  const delay = nodes.map(() => 0);
  const samples = 5;
  for (let k = 0; k < samples; k++) {
    for (let t = 0; t < SIGNAL_DECISION_TICKS / samples; t++) current.step();
    const byNode = current.getDelayByNode();
    nodes.forEach((node, i) => {
      delay[i] = (delay[i] ?? 0) + (byNode.get(node) ?? 0) / samples;
    });
  }
  return frame(current, delay);
}

function run(c: Extract<Command, { cmd: "run" }>): unknown {
  const current = makeSim(c, c.control === "policy" ? "external" : c.control);
  const ticks = Math.round(c.minutes * 600);
  let activeSum = 0;
  let violations = 0;
  let maxRedSec = 0;
  for (let t = 1; t <= ticks; t++) {
    current.step();
    if (t % 10 === 0) violations += current.checkInvariants().length;
    if (t % SIGNAL_DECISION_TICKS !== 0) continue;
    activeSum += current.getMetrics(false).activeCount;
    for (const obs of current.getSignalObservations()) {
      // Longest time any phase with a waiting vehicle has gone without green
      for (const p of obs.phases) if (p.queued > 0) maxRedSec = Math.max(maxRedSec, p.redSec);
      if (c.control === "policy" && c.policy) {
        current.requestSignalPhase(obs.nodeIndex, policyPhase(c.policy, obs));
      }
    }
  }
  const m = current.getMetrics(true);
  return {
    arrived: m.totalArrived,
    tripSec: m.avgTravelTimeSec,
    // Time spent by every vehicle, finished or not, per vehicle that entered
    timeInNetworkSec: (activeSum * (SIGNAL_DECISION_TICKS / 10)) / Math.max(1, m.totalSpawned),
    towed: m.totalTowed,
    maxRedSec,
    violations,
    stateHash: m.stateHash,
  };
}

function handle(c: Command): unknown {
  switch (c.cmd) {
    case "reset":
      sim = makeSim(c, "external");
      nodes = sim.getSignalObservations().map((o) => o.nodeIndex);
      return frame(
        sim,
        nodes.map(() => 0),
      );
    case "act":
      if (!sim) throw new Error("Send reset before act");
      return act(sim, c.phases);
    case "run":
      return run(c);
  }
}

for await (const line of createInterface({ input: process.stdin })) {
  if (line.trim()) process.stdout.write(`${JSON.stringify(handle(JSON.parse(line) as Command))}\n`);
}
