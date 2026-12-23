import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { canAddSignal, type SimNetwork } from "@naga/sim-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MainToWorkerMessage, WorkerToMainMessage } from "./simProtocol";

const network = JSON.parse(
  readFileSync(resolve(process.cwd(), "../../data/naga-centro-magsaysay/network.json"), "utf8"),
) as SimNetwork;

const sent: WorkerToMainMessage[] = [];
const scope = globalThis as unknown as {
  postMessage: (m: WorkerToMainMessage) => void;
  onmessage: ((e: { data: MainToWorkerMessage }) => void) | null;
};
const send = (data: MainToWorkerMessage) => scope.onmessage?.({ data });
const paints = () =>
  sent.flatMap((m) => (m.type === "frame" && m.streetPaint ? [m.streetPaint] : []));

const common = {
  seed: 5,
  maxVehicles: 1000,
  spawnRatePerMin: 60,
  timeOfDay: "morning_rush",
  enableCurbParking: true,
  running: true,
} as const;

describe("simulation worker", () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    sent.length = 0;
    scope.postMessage = (m) => sent.push(m);
    await import("./simWorker");
  });
  afterEach(() => vi.useRealTimers());

  it("rebuilds the city for a new light, and measures the waiting nearby in both runs", () => {
    send({ type: "init", runId: 1, network, ...common, edits: [], speed: 8, warmupTicks: 0 });
    const node = network.nodes.find((n) => canAddSignal(n, network.edges));
    const nodeId = node?.id ?? "";
    const edits = [{ type: "add_signal" as const, nodeId }];
    send({ type: "reset", runId: 2, ...common, edits, watchedNodeIds: ["n254715222"] });

    expect(paints()).toHaveLength(2);
    const last = sent.filter((m) => m.type === "frame").at(-1);
    expect(last?.signals.some((s) => s.nodeId === nodeId)).toBe(true);

    vi.advanceTimersByTime(30_000);
    const c = sent.filter((m) => m.type === "metrics").at(-1)?.comparison;
    expect(c?.editedMidRun).toBe(false);
    expect(c?.editedSample?.simTimeSec).toBeGreaterThan(200);
    expect(c?.editedSample?.areaDelay).toBeGreaterThan(0);
    expect(c?.baselineSample?.areaDelay).toBeGreaterThan(0);
    expect(c?.baselineSample?.tick).toBe(c?.editedSample?.tick);

    // Undo gives the map's own streets back
    send({ type: "reset", runId: 3, ...common, edits: [], watchedNodeIds: [] });
    expect(paints().at(-1)).toEqual(paints()[0]);
    const after = sent.filter((m) => m.type === "frame").at(-1);
    expect(after?.signals.some((s) => s.nodeId === nodeId)).toBe(false);
  }, 60_000);
});
