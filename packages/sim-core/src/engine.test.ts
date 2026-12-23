import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { TrafficSimulation } from "./engine";
import {
  type SimEdge,
  type SimNetwork,
  type SimNode,
  type SimTurnMovement,
  VEHICLE_BUFFER_STRIDE,
  VehicleTypeCode,
} from "./types";

function loadRealNagaNetwork(): SimNetwork {
  const path = resolve(process.cwd(), "../../data/naga-centro-magsaysay/network.json");
  return JSON.parse(readFileSync(path, "utf8")) as SimNetwork;
}

function makeStraightEdge(
  id: string,
  fromNode: string,
  toNode: string,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  lanes = 1,
  maxSpeedMps = 11.11,
): SimEdge {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.sqrt(dx * dx + dy * dy);
  const ux = dx / len;
  const uy = dy / len;
  return {
    id,
    osmWayId: null,
    fromNode,
    toNode,
    name: id,
    highway: "secondary",
    oneway: true,
    onewaySource: "osm",
    lanes,
    lanesSource: "estimated",
    laneWidthM: 3.2,
    laneWidthSource: "estimated",
    maxSpeedMps,
    speedSource: "estimated",
    lengthM: len,
    startOffsetM: 3,
    stopLineOffsetM: 4,
    points: [
      [x0, y0],
      [x1, y1],
    ],
    segLengths: [len],
    segUnits: [[ux, uy]],
  };
}

function makeLinearMovement(
  id: string,
  fromEdge: string,
  fromLane: number,
  toEdge: string,
  toLane: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  turnType: "straight" | "right" | "left" = "straight",
  conflictsWith: string[] = [],
): SimTurnMovement {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.sqrt(dx * dx + dy * dy);
  return {
    id,
    fromEdge,
    fromLane,
    toEdge,
    toLane,
    turnType,
    points: [
      [x0, y0],
      [x1, y1],
    ],
    lengthM: len,
    segLengths: [len],
    segUnits: [[dx / len, dy / len]],
    conflictsWith,
  };
}

describe("TrafficSimulation invariants, continuity & determinism", () => {
  it("enforces fixed dtSec = 0.1 s before initializing signals", () => {
    const net: SimNetwork = {
      version: 1,
      districtId: "test-dt",
      nodes: [
        {
          id: "N0",
          osmId: 1,
          x: 0,
          y: 0,
          control: "signal",
          controlSource: "osm",
          signalConfig: {
            offsetSec: 15,
            timingSource: "estimated",
            phases: [
              {
                id: "p0",
                name: "P0",
                allowedMovementIds: [],
                arbitration: "protected",
                greenSec: 20,
                yellowSec: 3,
                allRedSec: 1,
                minGreenSec: 10,
                maxGreenSec: 40,
              },
            ],
          },
          movements: [],
        },
      ],
      edges: [],
      pois: [],
    };

    expect(
      () => new TrafficSimulation(net, { seed: 1, maxVehicles: 10, spawnRatePerMin: 0, dtSec: 0 }),
    ).toThrow(RangeError);
    expect(
      () =>
        new TrafficSimulation(net, { seed: 1, maxVehicles: 10, spawnRatePerMin: 0, dtSec: -0.1 }),
    ).toThrow(RangeError);
    expect(
      () =>
        new TrafficSimulation(net, {
          seed: 1,
          maxVehicles: 10,
          spawnRatePerMin: 0,
          dtSec: Number.NaN,
        }),
    ).toThrow(RangeError);
    expect(
      () =>
        new TrafficSimulation(net, { seed: 1, maxVehicles: 10, spawnRatePerMin: 0, dtSec: 0.25 }),
    ).toThrow(RangeError);
  });

  it("stops cleanly before the stop line on red and clears only on green", () => {
    const e1 = makeStraightEdge("e1", "A", "B", 0, 0, 120, 0);
    const e2 = makeStraightEdge("e2", "B", "C", 120, 0, 240, 0);
    const mov = makeLinearMovement("m_ab_bc", "e1", 0, "e2", 0, 116, 0, 123, 0);

    const nodes: SimNode[] = [
      {
        id: "A",
        osmId: 1,
        x: 0,
        y: 0,
        control: "none",
        controlSource: "osm",
        signalConfig: null,
        movements: [],
      },
      {
        id: "B",
        osmId: 2,
        x: 120,
        y: 0,
        control: "signal",
        controlSource: "osm",
        signalConfig: {
          offsetSec: 0,
          timingSource: "estimated",
          phases: [
            {
              id: "p0_cross",
              name: "Cross street",
              allowedMovementIds: [],
              arbitration: "protected",
              greenSec: 20,
              yellowSec: 3,
              allRedSec: 1,
              minGreenSec: 10,
              maxGreenSec: 40,
            },
            {
              id: "p1_main",
              name: "Main corridor",
              allowedMovementIds: ["m_ab_bc"],
              arbitration: "protected",
              greenSec: 20,
              yellowSec: 3,
              allRedSec: 1,
              minGreenSec: 10,
              maxGreenSec: 40,
            },
          ],
        },
        movements: [mov],
      },
      {
        id: "C",
        osmId: 3,
        x: 240,
        y: 0,
        control: "none",
        controlSource: "osm",
        signalConfig: null,
        movements: [],
      },
    ];

    const net: SimNetwork = {
      version: 1,
      districtId: "test-signal",
      nodes,
      edges: [e1, e2],
      pois: [],
    };

    const sim = new TrafficSimulation(net, { seed: 42, maxVehicles: 10, spawnRatePerMin: 0 });
    const vid = sim.spawnTrip(0, 2, VehicleTypeCode.Car);
    expect(vid).not.toBeNull();

    for (let t = 0; t < 235; t++) {
      sim.step();
      expect(sim.checkInvariants()).toEqual([]);
    }

    const duringRed = sim.getVehicleInspectInfo(vid ?? -1);
    expect(duringRed).not.toBeNull();
    expect(duringRed?.edgeId).toBe("e1");
    expect(duringRed?.inIntersection).toBe(false);
    expect(duringRed?.speedMps ?? 99).toBeLessThan(0.2);

    for (let t = 0; t < 250; t++) {
      sim.step();
      expect(sim.checkInvariants()).toEqual([]);
    }

    const metrics = sim.getMetrics();
    expect(metrics.totalSpawned).toBe(1);
    expect(metrics.totalArrived).toBe(1);
    expect(metrics.activeCount).toBe(0);
  });

  it("terminates trips ending at a signalized node before the stop line on all-red (High #2 repro)", () => {
    const net = loadRealNagaNetwork();
    const sim = new TrafficSimulation(net, {
      seed: 20260730,
      maxVehicles: 100,
      spawnRatePerMin: 0,
    });

    for (let t = 0; t < 110; t++) {
      sim.step();
    }
    const vid = sim.spawnTrip(26, 77, VehicleTypeCode.Car);
    expect(vid).not.toBeNull();

    for (let t = 0; t < 120; t++) {
      sim.step();
      expect(sim.checkInvariants()).toEqual([]);
    }
    expect(sim.getMetrics().totalArrived).toBe(1);
  });

  it("uses local-knowledge rerouting when stuck behind an unserved leg or wrong turn lane (High #4)", () => {
    // 2-lane approach A -> B where lane 0 can ONLY go right (B->C->D) and lane 1 goes straight (B->D).
    // Spawn car in lane 0 wanting A -> B -> D (shorter); it must NOT jump into lane 1's movement
    // if lane 1 is blocked or before changing lanes, and must either merge legally or reroute via B->C->D.
    const eAB = makeStraightEdge("eAB", "A", "B", 0, 0, 80, 0, 2);
    const eBD = makeStraightEdge("eBD", "B", "D", 80, 0, 160, 0, 1);
    const eBC = makeStraightEdge("eBC", "B", "C", 80, 0, 80, -90, 1);
    const eCD = makeStraightEdge("eCD", "C", "D", 80, -90, 160, 0, 1);

    const mABD_lane1 = makeLinearMovement(
      "mABD_l1",
      "eAB",
      1,
      "eBD",
      0,
      76,
      1.6,
      83,
      0,
      "straight",
    );
    const mABC_lane0 = makeLinearMovement("mABC_l0", "eAB", 0, "eBC", 0, 76, -1.6, 80, -3, "right");
    const mBCD = makeLinearMovement("mBCD", "eBC", 0, "eCD", 0, 80, -86, 83, -87, "left");

    const nodes: SimNode[] = [
      {
        id: "A",
        osmId: 1,
        x: 0,
        y: 0,
        control: "none",
        controlSource: "osm",
        signalConfig: null,
        movements: [],
      },
      {
        id: "B",
        osmId: 2,
        x: 80,
        y: 0,
        control: "signal",
        controlSource: "osm",
        signalConfig: {
          offsetSec: 0,
          timingSource: "estimated",
          phases: [
            {
              id: "p_only_right",
              name: "Right turn only",
              allowedMovementIds: ["mABC_l0"],
              arbitration: "protected",
              greenSec: 60,
              yellowSec: 3,
              allRedSec: 1,
              minGreenSec: 10,
              maxGreenSec: 60,
            },
          ],
        },
        movements: [mABD_lane1, mABC_lane0],
      },
      {
        id: "C",
        osmId: 3,
        x: 80,
        y: -90,
        control: "none",
        controlSource: "osm",
        signalConfig: null,
        movements: [mBCD],
      },
      {
        id: "D",
        osmId: 4,
        x: 160,
        y: 0,
        control: "none",
        controlSource: "osm",
        signalConfig: null,
        movements: [],
      },
    ];

    const net: SimNetwork = {
      version: 1,
      districtId: "test-wrong-lane-reroute",
      nodes,
      edges: [eAB, eBD, eBC, eCD],
      pois: [],
    };

    const sim = new TrafficSimulation(net, { seed: 7, maxVehicles: 10, spawnRatePerMin: 0 });
    // Put a blocking car in lane 1 (stuck on permanently red mABD_l1) and spawn test car in lane 0
    sim.spawnTrip(0, 3, VehicleTypeCode.Car, 1);
    const vidLane0 = sim.spawnTrip(0, 3, VehicleTypeCode.Car, 0);
    expect(vidLane0).not.toBeNull();

    for (let t = 0; t < 450; t++) {
      sim.step();
      expect(sim.checkInvariants()).toEqual([]);
    }

    const m = sim.getMetrics();
    expect(m.totalReroutes).toBeGreaterThanOrEqual(1);
    // Lane 0 car must legally reroute onto B->C->D and arrive without ever jumping into lane 1's movement
    expect(m.totalArrived).toBeGreaterThanOrEqual(1);
  });

  it("holds continuous motion & zero cross-bucket overlaps on every tick under 900/min Naga load (High #1/#3/#4 repro)", () => {
    const net = loadRealNagaNetwork();
    const sim = new TrafficSimulation(net, {
      seed: 20260730,
      maxVehicles: 1000,
      spawnRatePerMin: 900,
    });

    const prevPos = new Map<number, [number, number]>();
    let maxStepDispM = 0;

    for (let t = 1; t <= 520; t++) {
      sim.step();
      const violations = sim.checkInvariants();
      expect(violations, `tick ${t}: ${violations.map((v) => v.detail).join("; ")}`).toEqual([]);

      // Verify physical displacement continuity (no 4.4 m movement-exit teleport jumps!)
      const buf = sim.packVehicleBuffer();
      const nextPos = new Map<number, [number, number]>();
      for (let i = 0; i < buf.length; i += VEHICLE_BUFFER_STRIDE) {
        const id = buf[i] ?? 0;
        const x = buf[i + 1] ?? 0;
        const y = buf[i + 2] ?? 0;
        nextPos.set(id, [x, y]);
        const prev = prevPos.get(id);
        if (prev) {
          const dx = x - prev[0];
          const dy = y - prev[1];
          const disp = Math.sqrt(dx * dx + dy * dy);
          if (disp > maxStepDispM) maxStepDispM = disp;
        }
      }
      prevPos.clear();
      for (const [k, val] of nextPos) prevPos.set(k, val);
    }

    // Max speed is 13.9 m/s => 1.39 m per 0.1 s tick (+ minor lane-change lateral step <= 3.5 m)
    // A 4.4 m longitudinal teleport jump on movement exit would exceed 4.5 m.
    expect(maxStepDispM).toBeLessThan(3.8);
  });

  it("maintains full 1,200-tick canonical determinism and clears after demand stops", () => {
    const net = loadRealNagaNetwork();
    const simA = new TrafficSimulation(net, {
      seed: 20260730,
      maxVehicles: 1000,
      spawnRatePerMin: 360,
    });
    const simB = new TrafficSimulation(net, {
      seed: 20260730,
      maxVehicles: 1000,
      spawnRatePerMin: 360,
    });
    const simDiffSeed = new TrafficSimulation(net, {
      seed: 20260731,
      maxVehicles: 1000,
      spawnRatePerMin: 360,
    });

    const checkpoints = new Set([100, 300, 600, 1200]);

    for (let t = 1; t <= 1200; t++) {
      simA.step();
      simB.step();
      if (t <= 300) simDiffSeed.step();

      expect(simA.checkInvariants()).toEqual([]);

      if (checkpoints.has(t)) {
        expect(simA.computeStateHash()).toBe(simB.computeStateHash());
        if (t <= 300) {
          expect(simA.computeStateHash()).not.toBe(simDiffSeed.computeStateHash());
        }
      }
    }

    const metrics = simA.getMetrics(true);
    expect(metrics.totalSpawned).toBe(metrics.activeCount + metrics.totalArrived);
    expect(metrics.activeCount).toBeGreaterThan(100);
    expect(metrics.totalArrived).toBeGreaterThan(20);
    expect(metrics.avgSpeedMps).toBeGreaterThan(1.5);
    expect(metrics.stateHash).not.toBe(0);

    // Stop demand and verify mixed local traffic drains smoothly without permanent box-lock
    const activeBeforeDrain = metrics.activeCount;
    simA.setSpawnRatePerMin(0);
    for (let t = 0; t < 6000; t++) {
      simA.step();
      if (t % 20 === 0) expect(simA.checkInvariants()).toEqual([]);
    }
    // Ten minutes is long enough to tell slow queues from locked ones (49% left before the M5 fix)
    expect(simA.getMetrics().activeCount).toBeLessThan(activeBeforeDrain * 0.4);
  });

  it("keeps arrivals steady for 15 minutes at 60 trips/min instead of slowly locking up", () => {
    const sim = new TrafficSimulation(loadRealNagaNetwork(), {
      seed: 2,
      maxVehicles: 1000,
      spawnRatePerMin: 60,
      timeOfDay: "morning_rush",
    });
    let arrivedAt9Min = 0;
    for (let t = 1; t <= 9000; t++) {
      sim.step();
      if (t % 20 === 0) expect(sim.checkInvariants()).toEqual([]);
      if (t === 5400) arrivedAt9Min = sim.getMetrics().totalArrived;
    }
    const m = sim.getMetrics();
    // Before the M5 jam fix: 230 arrivals in the last 6 minutes and 256 of 449 vehicles stopped
    expect(m.totalArrived - arrivedAt9Min).toBeGreaterThan(280);
    expect(m.stoppedCount).toBeLessThan(m.activeCount * 0.4);
  });

  it("counts unfinished trips in the average time on the road", () => {
    const sim = new TrafficSimulation(loadRealNagaNetwork(), {
      seed: 5,
      maxVehicles: 1000,
      spawnRatePerMin: 60,
    });
    let vehicleSeconds = 0;
    for (let i = 0; i < 600; i++) {
      sim.step();
      vehicleSeconds += sim.getMetrics().activeCount / 10;
    }
    const m = sim.getMetrics();
    expect(m.totalSpawned).toBeGreaterThan(m.totalArrived);
    // Vehicles entering or leaving within a step may differ by one step each
    expect(Math.abs(m.avgTimeOnRoadSec - vehicleSeconds / m.totalSpawned)).toBeLessThan(0.2);
  });

  it("clears both competing movements cleanly after a blocked exit reopens (blocked-box clearance)", () => {
    // 2 conflicting movements (W->E and S->N) meeting at an unsignalized junction with a short
    // exit e_out where a stopped car briefly blocks W->E, then moves away; both competing cars must clear.
    const wIn = makeStraightEdge("w_in", "W", "C", -60, 0, 0, 0);
    const eOut = makeStraightEdge("e_out", "C", "E", 0, 0, 60, 0);
    const sIn = makeStraightEdge("s_in", "S", "C", 0, -60, 0, 0);
    const nOut = makeStraightEdge("n_out", "C", "N", 0, 0, 0, 60);

    const mWE = makeLinearMovement("m_we", "w_in", 0, "e_out", 0, -4, 0, 3, 0, "straight", [
      "m_sn",
    ]);
    const mSN = makeLinearMovement("m_sn", "s_in", 0, "n_out", 0, 0, -4, 0, 3, "straight", [
      "m_we",
    ]);

    const net: SimNetwork = {
      version: 1,
      districtId: "test-blocked-box",
      nodes: [
        {
          id: "W",
          osmId: 1,
          x: -60,
          y: 0,
          control: "none",
          controlSource: "osm",
          signalConfig: null,
          movements: [],
        },
        {
          id: "E",
          osmId: 2,
          x: 60,
          y: 0,
          control: "none",
          controlSource: "osm",
          signalConfig: null,
          movements: [],
        },
        {
          id: "S",
          osmId: 3,
          x: 0,
          y: -60,
          control: "none",
          controlSource: "osm",
          signalConfig: null,
          movements: [],
        },
        {
          id: "N",
          osmId: 4,
          x: 0,
          y: 60,
          control: "none",
          controlSource: "osm",
          signalConfig: null,
          movements: [],
        },
        {
          id: "C",
          osmId: 5,
          x: 0,
          y: 0,
          control: "yield",
          controlSource: "estimated",
          signalConfig: null,
          movements: [mWE, mSN],
        },
      ],
      edges: [wIn, eOut, sIn, nOut],
      pois: [],
    };

    const sim = new TrafficSimulation(net, { seed: 11, maxVehicles: 20, spawnRatePerMin: 0 });
    // Spawn a queue on both competing approaches so conflict reservations contend heavily
    for (let k = 0; k < 4; k++) {
      sim.spawnTrip(0, 1, VehicleTypeCode.Car);
      sim.spawnTrip(2, 3, VehicleTypeCode.Car);
      for (let t = 0; t < 15; t++) {
        sim.step();
        expect(sim.checkInvariants()).toEqual([]);
      }
    }

    // Stop spawning and verify EVERY single car across both competing movements clears cleanly
    for (let t = 0; t < 400; t++) {
      sim.step();
      expect(sim.checkInvariants()).toEqual([]);
    }
    const m = sim.getMetrics();
    expect(m.activeCount).toBe(0);
    expect(m.totalArrived).toBe(m.totalSpawned);
    expect(m.totalSpawned).toBeGreaterThanOrEqual(6);
  });

  it("holds invariants on every tick at full 1,000-vehicle Naga rush load and queues overflow demand", () => {
    const net = loadRealNagaNetwork();
    const sim = new TrafficSimulation(net, {
      seed: 20260730,
      maxVehicles: 1000,
      spawnRatePerMin: 2400,
    });

    for (let t = 1; t <= 420; t++) {
      sim.step();
      const violations = sim.checkInvariants();
      expect(violations, `tick ${t}: ${violations.map((v) => v.detail).join("; ")}`).toEqual([]);
    }

    const metrics = sim.getMetrics();
    expect(metrics.activeCount).toBeGreaterThanOrEqual(850);
    expect(metrics.activeCount).toBeLessThanOrEqual(1000);
    expect(metrics.queuedDemand).toBeGreaterThan(0);
    expect(metrics.totalSpawned).toBe(metrics.activeCount + metrics.totalArrived);
  });
});
