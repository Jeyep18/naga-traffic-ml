import { describe, expect, it } from "vitest";

import { TrafficSimulation } from "./engine";
import { SeededRng } from "./prng";
import {
  type SimEdge,
  type SimNetwork,
  type SimNode,
  type SimTurnMovement,
  VehicleTypeCode,
} from "./types";

/**
 * Builds a clean synthetic 4-way fixed-time signalized intersection matching standard
 * HCM / SUMO 1-junction benchmarks:
 * - 4 orthogonal approaches, 250 m each, 1 lane, 40 km/h (11.11 m/s)
 * - Fixed 2-phase signal: 30 s green, 3 s yellow, 1 s all-red (68 s cycle)
 */
function buildFourWayIntersection(): SimNetwork {
  const mkEdge = (
    id: string,
    fromNode: string,
    toNode: string,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
  ): SimEdge => {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len = Math.sqrt(dx * dx + dy * dy);
    return {
      id,
      osmWayId: null,
      fromNode,
      toNode,
      name: id,
      highway: "secondary",
      oneway: true,
      onewaySource: "osm",
      lanes: 1,
      lanesSource: "osm",
      laneWidthM: 3.2,
      laneWidthSource: "estimated",
      maxSpeedMps: 11.11,
      speedSource: "osm",
      lengthM: len,
      startOffsetM: 3,
      stopLineOffsetM: 5,
      points: [
        [x0, y0],
        [x1, y1],
      ],
      segLengths: [len],
      segUnits: [[dx / len, dy / len]],
    };
  };

  const mkMov = (
    id: string,
    fromEdge: string,
    toEdge: string,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    conflictsWith: string[],
  ): SimTurnMovement => {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len = Math.sqrt(dx * dx + dy * dy);
    return {
      id,
      fromEdge,
      fromLane: 0,
      toEdge,
      toLane: 0,
      turnType: "straight",
      points: [
        [x0, y0],
        [x1, y1],
      ],
      lengthM: len,
      segLengths: [len],
      segUnits: [[dx / len, dy / len]],
      conflictsWith,
    };
  };

  // Nodes: 0=W_in, 1=E_out, 2=E_in, 3=W_out, 4=S_in, 5=N_out, 6=N_in, 7=S_out, 8=Center
  const edges: SimEdge[] = [
    mkEdge("w_in", "W_in", "C", -250, -1.6, 0, -1.6),
    mkEdge("e_out", "C", "E_out", 0, -1.6, 250, -1.6),
    mkEdge("e_in", "E_in", "C", 250, 1.6, 0, 1.6),
    mkEdge("w_out", "C", "W_out", 0, 1.6, -250, 1.6),
    mkEdge("s_in", "S_in", "C", 1.6, -250, 1.6, 0),
    mkEdge("n_out", "C", "N_out", 1.6, 0, 1.6, 250),
    mkEdge("n_in", "N_in", "C", -1.6, 250, -1.6, 0),
    mkEdge("s_out", "C", "S_out", -1.6, 0, -1.6, -250),
  ];

  const movements: SimTurnMovement[] = [
    mkMov("m_we", "w_in", "e_out", -5, -1.6, 3, -1.6, ["m_sn", "m_ns"]),
    mkMov("m_ew", "e_in", "w_out", 5, 1.6, -3, 1.6, ["m_sn", "m_ns"]),
    mkMov("m_sn", "s_in", "n_out", 1.6, -5, 1.6, 3, ["m_we", "m_ew"]),
    mkMov("m_ns", "n_in", "s_out", -1.6, 5, -1.6, -3, ["m_we", "m_ew"]),
  ];

  const mkPlain = (id: string, osmId: number, x: number, y: number): SimNode => ({
    id,
    osmId,
    x,
    y,
    control: "none",
    controlSource: "osm",
    signalConfig: null,
    movements: [],
  });

  const nodes: SimNode[] = [
    mkPlain("W_in", 1, -250, -1.6),
    mkPlain("E_out", 2, 250, -1.6),
    mkPlain("E_in", 3, 250, 1.6),
    mkPlain("W_out", 4, -250, 1.6),
    mkPlain("S_in", 5, 1.6, -250),
    mkPlain("N_out", 6, 1.6, 250),
    mkPlain("N_in", 7, -1.6, 250),
    mkPlain("S_out", 8, -1.6, -250),
    {
      id: "C",
      osmId: 9,
      x: 0,
      y: 0,
      control: "signal",
      controlSource: "osm",
      signalConfig: {
        offsetSec: 0,
        timingSource: "estimated",
        phases: [
          {
            id: "p0_ew",
            name: "East-West",
            allowedMovementIds: ["m_we", "m_ew"],
            arbitration: "protected",
            greenSec: 30,
            yellowSec: 3,
            allRedSec: 1,
            minGreenSec: 10,
            maxGreenSec: 60,
          },
          {
            id: "p1_ns",
            name: "North-South",
            allowedMovementIds: ["m_sn", "m_ns"],
            arbitration: "protected",
            greenSec: 30,
            yellowSec: 3,
            allRedSec: 1,
            minGreenSec: 10,
            maxGreenSec: 60,
          },
        ],
      },
      movements,
    },
  ];

  return { version: 1, districtId: "synthetic-4way", nodes, edges, pois: [] };
}

/**
 * HCM 2010 / Akcelik finite-period control delay (s) extending Webster's uniform delay (d1)
 * with a finite-window incremental overflow term (d2) for fixed-time isolated signals.
 */
function hcmControlDelaySec(
  cycleSec: number,
  effectiveGreenSec: number,
  flowVehPerHr: number,
  satFlowVehPerHr: number,
  analysisHours: number,
): { d1: number; d2: number; total: number; vOverC: number } {
  const lambda = effectiveGreenSec / cycleSec;
  const capacity = satFlowVehPerHr * lambda;
  const x = flowVehPerHr / capacity;
  const xCapped = Math.min(1.0, x);
  const d1 = (0.5 * cycleSec * (1 - lambda) * (1 - lambda)) / (1 - xCapped * lambda);
  // HCM isolated pretimed signal: k = 0.5, I = 1.0
  const xm1 = x - 1;
  const d2 =
    900 * analysisHours * (xm1 + Math.sqrt(xm1 * xm1 + (4 * x) / (capacity * analysisHours)));
  return { d1, d2, total: d1 + d2, vOverC: x };
}

describe("1-junction SUMO & HCM/Webster analytical realism check", () => {
  it("matches realistic saturation flow (1,500-2,000 veh/hr/lane) and monotonic HCM control delay", () => {
    const net = buildFourWayIntersection();

    // 1. Measure free-flow travel time across the 500 m corridor on green
    const freeSim = new TrafficSimulation(net, { seed: 1, maxVehicles: 10, spawnRatePerMin: 0 });
    freeSim.spawnTrip(0, 1, VehicleTypeCode.Car);
    for (let t = 0; t < 1000; t++) {
      freeSim.step();
      if (freeSim.getMetrics().totalArrived === 1) break;
    }
    const freeFlowTravelSec = freeSim.getMetrics().avgTravelTimeSec;
    expect(freeFlowTravelSec).toBeGreaterThan(42);
    expect(freeFlowTravelSec).toBeLessThan(54);

    // 2. Measure steady-state saturation flow over 8 full saturated cycles (after 2 warmup cycles)
    const satSim = new TrafficSimulation(net, { seed: 99, maxVehicles: 400, spawnRatePerMin: 0 });
    const cycleTicks = 680; // 68 s
    let arrivedAtWarmup = 0;
    for (let t = 1; t <= 10 * cycleTicks; t++) {
      if (t % 8 === 0) {
        satSim.spawnTrip(0, 1, VehicleTypeCode.Car);
      }
      satSim.step();
      if (t === 2 * cycleTicks) {
        arrivedAtWarmup = satSim.getMetrics().totalArrived;
      }
    }
    expect(satSim.checkInvariants()).toEqual([]);
    const steadyArrivals = satSim.getMetrics().totalArrived - arrivedAtWarmup;
    // 8 cycles * 30 s green = 240 s of green time
    const measuredSatFlowVph = (steadyArrivals / (8 * 30)) * 3600;
    expect(measuredSatFlowVph).toBeGreaterThan(1500);
    expect(measuredSatFlowVph).toBeLessThan(2050);

    // 3. Measure average control delay at 300, 450, 600, and 700 veh/hr/lane across 3 seeds (10 min runs)
    const flows = [300, 450, 600, 700] as const;
    const seeds = [101, 202, 303] as const;
    const meanDelays: number[] = [];

    for (const flowVph of flows) {
      const seedDelays: number[] = [];
      let spawnedTotal = 0;
      for (const s of seeds) {
        const sim = new TrafficSimulation(net, {
          seed: s,
          maxVehicles: 800,
          spawnRatePerMin: 0,
        });
        const rng = new SeededRng(s * 17 + 13);
        const probPerTick = (flowVph / 3600) * 0.1;
        const pairs: readonly [number, number][] = [
          [0, 1],
          [2, 3],
          [4, 5],
          [6, 7],
        ];
        const pending = [0, 0, 0, 0];

        for (let t = 0; t < 6000; t++) {
          for (let pIdx = 0; pIdx < pairs.length; pIdx++) {
            if (rng.nextFloat() < probPerTick) {
              pending[pIdx] = (pending[pIdx] ?? 0) + 1;
            }
            const pair = pairs[pIdx];
            if (pair && (pending[pIdx] ?? 0) > 0) {
              if (sim.spawnTrip(pair[0], pair[1], VehicleTypeCode.Car) !== null) {
                pending[pIdx] = (pending[pIdx] ?? 1) - 1;
              }
            }
          }
          sim.step();
          if (t % 50 === 0) {
            expect(sim.checkInvariants()).toEqual([]);
          }
        }
        expect(sim.checkInvariants()).toEqual([]);
        const m = sim.getMetrics();
        spawnedTotal += m.totalSpawned;
        expect(m.totalArrived).toBeGreaterThan(150);
        seedDelays.push(Math.max(0, m.avgTravelTimeSec - freeFlowTravelSec));
      }

      const mean = seedDelays.reduce((a, b) => a + b, 0) / seedDelays.length;
      const realizedFlowVph = (spawnedTotal / seeds.length / 4) * 6; // 10 min -> /hr per approach
      const hcm = hcmControlDelaySec(68, 28, realizedFlowVph, measuredSatFlowVph, 600 / 3600);
      meanDelays.push(mean);

      // Should track HCM finite-period delay within a realistic engineering band
      expect(mean).toBeGreaterThan(hcm.total * 0.6);
      expect(mean).toBeLessThan(hcm.total * 1.65);
    }

    // Delay must rise strictly monotonically with arrival volume
    expect(meanDelays[1] ?? 0).toBeGreaterThan(meanDelays[0] ?? 0);
    expect(meanDelays[2] ?? 0).toBeGreaterThan(meanDelays[1] ?? 0);
    expect(meanDelays[3] ?? 0).toBeGreaterThan(meanDelays[2] ?? 0);
  });
});
