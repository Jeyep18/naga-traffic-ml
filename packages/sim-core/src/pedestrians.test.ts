import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { TrafficSimulation } from "./engine";
import {
  boardingTicks,
  PEDESTRIAN_BUFFER_STRIDE,
  type PedestrianModel,
  PedestrianState,
} from "./pedestrians";
import { type Point2D, type SimEdge, type SimNetwork, VehicleTypeCode } from "./types";

const naga = JSON.parse(
  readFileSync(resolve(process.cwd(), "../../data/naga-centro-magsaysay/network.json"), "utf8"),
) as SimNetwork;

const WAITING_FOR_RIDE: number = PedestrianState.WaitingForRide;

function nagaRun(seed: number, extra: object = {}): TrafficSimulation {
  return new TrafficSimulation(naga, {
    seed,
    maxVehicles: 1000,
    spawnRatePerMin: 70,
    timeOfDay: "morning_rush",
    ...extra,
  });
}

/** People as plain objects, read from the buffer the app draws from. */
function readPeople(sim: TrafficSimulation) {
  const buf = sim.packPedestrianBuffer();
  const out: { id: number; x: number; y: number; state: number }[] = [];
  for (let i = 0; i < buf.length; i += PEDESTRIAN_BUFFER_STRIDE) {
    out.push({ id: buf[i] ?? 0, x: buf[i + 1] ?? 0, y: buf[i + 2] ?? 0, state: buf[i + 6] ?? 0 });
  }
  return out;
}

/** One 300 m two-way street with a mapped crosswalk halfway. */
function streetWithCrosswalk(): SimNetwork {
  const edge = (id: string, from: string, to: string, points: Point2D[]): SimEdge => ({
    id,
    osmWayId: 1,
    fromNode: from,
    toNode: to,
    name: "Test Street",
    highway: "secondary",
    oneway: false,
    onewaySource: "osm",
    lanes: 1,
    lanesSource: "osm",
    laneWidthM: 3.2,
    laneWidthSource: "osm",
    maxSpeedMps: 11,
    speedSource: "osm",
    lengthM: 300,
    startOffsetM: 4,
    stopLineOffsetM: 4,
    points,
    segLengths: [300],
    segUnits: [points[0]?.[0] === 0 ? [1, 0] : [-1, 0]],
  });
  const node = (id: string, x: number) => ({
    id,
    osmId: x,
    x,
    y: 0,
    control: "none" as const,
    controlSource: "osm" as const,
    signalConfig: null,
    movements: [],
  });
  return {
    version: 1,
    districtId: "test-street",
    nodes: [node("w", 0), node("e", 300)],
    edges: [
      edge("we", "w", "e", [
        [0, 0],
        [300, 0],
      ]),
      edge("ew", "e", "w", [
        [300, 0],
        [0, 0],
      ]),
    ],
    pois: [],
    crossings: [{ osmId: 5, x: 150, y: 0 }],
  };
}

describe("people on foot", () => {
  it("lets people cross, wait, gather, and ride without anyone being touched, on every tick", () => {
    const sim = nagaRun(11);
    const seen = new Set<number>();
    for (let t = 0; t < 1800; t++) {
      sim.step();
      expect(sim.checkInvariants()).toEqual([]);
      if (t % 20 === 0) for (const p of readPeople(sim)) seen.add(p.state);
    }
    expect([...seen].sort()).toEqual([
      PedestrianState.Walking,
      PedestrianState.WaitingToCross,
      PedestrianState.Crossing,
      PedestrianState.Gathering,
      PedestrianState.WaitingForRide,
      PedestrianState.Boarding,
      PedestrianState.Alighting,
    ]);
    const m = sim.getMetrics().pedestrians;
    expect(m?.totalCrossings).toBeGreaterThan(100);
    expect(m?.totalPickedUp).toBeGreaterThan(0);
  });

  it("never loses a passenger: whoever leaves a vehicle appears on the street", () => {
    const sim = nagaRun(11);
    const inside = sim as unknown as { vehicles: { id: number; passengers: number }[] };
    let before = new Map<number, number>();
    let gotOff = 0;
    for (let t = 0; t < 1800; t++) {
      sim.step();
      for (const v of inside.vehicles) {
        gotOff += Math.max(0, (before.get(v.id) ?? v.passengers) - v.passengers);
      }
      before = new Map(inside.vehicles.map((v) => [v.id, v.passengers]));
    }
    expect(gotOff).toBeGreaterThan(5);
    expect(sim.getMetrics().pedestrians?.totalDroppedOff).toBe(gotOff);
  });

  it("keeps a full jeepney's riders boarding until the last one is on", () => {
    const sim = nagaRun(11);
    for (let t = 0; t < 600; t++) sim.step();
    const { people } = sim as unknown as { people: PedestrianModel };
    const model = people as unknown as {
      people: { state: number; ride: string; edgeS: number; timer: number }[];
      ridersByEdge: Map<number, unknown[]>;
    };
    const riders = model.people.slice(0, 18);
    for (const p of riders)
      Object.assign(p, { state: WAITING_FOR_RIDE, ride: "public", edgeS: 50 });
    model.ridersByEdge.set(0, riders);
    const jeepney = { id: 999_999, type: VehicleTypeCode.Jeepney, edgeIdx: 0 };
    expect(people.startBoarding(jeepney, 45, 55, 18, 0, 0)).toBe(18);
    expect(Math.min(...riders.map((p) => p.timer))).toBeGreaterThan(boardingTicks(18));
  });

  it("repeats a run exactly from the same seed and differs with another seed", () => {
    const hash = (seed: number): number => {
      const sim = nagaRun(seed);
      for (let t = 0; t < 300; t++) sim.step();
      return sim.computeStateHash();
    };
    expect(hash(5)).toBe(hash(5));
    expect(hash(5)).not.toBe(hash(6));
  });

  it("makes drivers brake for the crosswalk in time instead of stopping dead", () => {
    const sim = new TrafficSimulation(streetWithCrosswalk(), {
      seed: 3,
      maxVehicles: 40,
      spawnRatePerMin: 0,
      enablePedestrians: true,
    });
    const crosswalks = sim.walkSites.filter((s) => s.marked);
    expect(crosswalks.map((s) => [Math.round(s.s), s.markedSource])).toEqual([[150, "osm"]]);

    const speeds = new Map<number, number>();
    let stoppedForPeople = 0;
    let hardest = 0;
    for (let t = 0; t < 6000; t++) {
      if (t % 80 === 0) sim.spawnTrip(0, 1);
      if (t % 80 === 40) sim.spawnTrip(1, 0);
      sim.step();
      expect(sim.checkInvariants()).toEqual([]);
      const buf = sim.packVehicleBuffer();
      for (let i = 0; i < buf.length; i += 8) {
        const id = buf[i] ?? 0;
        const speed = buf[i + 5] ?? 0;
        const before = speeds.get(id);
        if (before !== undefined) hardest = Math.max(hardest, (before - speed) / sim.dtSec);
        speeds.set(id, speed);
        // Nothing else on this street makes a vehicle stop in the middle
        if (speed < 0.1 && Math.abs((buf[i + 1] ?? 0) - 150) < 12) stoppedForPeople += 1;
      }
    }
    expect(stoppedForPeople).toBeGreaterThan(0);
    // Emergency braking is allowed (8 m/s² for a car), an instant stop is not
    expect(hardest).toBeLessThan(8.6);
    expect(sim.getMetrics().totalArrived).toBeGreaterThan(60);
  });

  it("sends people who want a ride to the station bays under marked stops only", () => {
    const sim = nagaRun(7);
    sim.applyEdits([{ type: "set_jeepney_stops", policy: "marked_stops_only" }]);
    for (let t = 0; t < 2400; t++) sim.step();
    const waiting = readPeople(sim).filter((p) => p.state === WAITING_FOR_RIDE);
    expect(waiting.length).toBeGreaterThan(0);
    for (const p of waiting) {
      const nearest = Math.min(
        ...sim.stations.map((s) => Math.sqrt((s.x - p.x) ** 2 + (s.y - p.y) ** 2)),
      );
      expect(nearest).toBeLessThan(15);
    }
  });

  it("puts a crosswalk behind the stop line at most traffic lights and marks mapped ones", () => {
    const sites = nagaRun(1).walkSites.filter((s) => s.marked);
    const lights = new Set(naga.nodes.flatMap((n, i) => (n.control === "signal" ? [i] : [])));
    const withCrosswalk = new Set(sites.map((s) => s.nodeIdx).filter((i) => lights.has(i)));
    expect(withCrosswalk.size).toBeGreaterThanOrEqual(30);
    expect(sites.filter((s) => s.markedSource === "osm").length).toBeGreaterThanOrEqual(60);
  });

  it("empties the streets late at night and fills them again in the evening", () => {
    const count = (timeOfDay: "late_night" | "evening_rush"): number =>
      nagaRun(1, { timeOfDay }).getMetrics().pedestrians?.people ?? 0;
    expect(count("evening_rush")).toBeGreaterThan(count("late_night") * 3);
  });

  it("can run without people", () => {
    const sim = nagaRun(1, { enablePedestrians: false });
    sim.step();
    expect(sim.getMetrics().pedestrians).toBeNull();
    expect(sim.packPedestrianBuffer()).toHaveLength(0);
  });
});
