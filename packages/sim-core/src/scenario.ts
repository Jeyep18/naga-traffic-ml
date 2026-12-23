/** Versioned scenario format and forward migration helpers (v1 foundation for M3/M6). */

import type { JeepneyStopPolicy } from "./types";

export interface ScenarioVehicleMix {
  readonly car: number;
  readonly motorcycle: number;
  readonly jeepney: number;
  readonly tricycle: number;
  readonly etrike: number;
  readonly bus: number;
}

export type ScenarioEdit =
  | { readonly type: "close_edge"; readonly edgeId: string }
  | { readonly type: "set_oneway"; readonly edgeId: string; readonly oneway: boolean }
  | { readonly type: "set_lanes"; readonly edgeId: string; readonly lanes: number }
  | {
      readonly type: "set_signal_timing";
      readonly nodeId: string;
      readonly phaseIndex: number;
      readonly greenSec: number;
    }
  | { readonly type: "toggle_signal"; readonly nodeId: string; readonly enabled: boolean }
  /** One light follows its longest queue, whatever the city's lights do. */
  | { readonly type: "set_smart_light"; readonly nodeId: string }
  /** Puts a new traffic light at a junction. The simulation starts again from 00:00. */
  | { readonly type: "add_signal"; readonly nodeId: string }
  /** Paints or removes a crosswalk at a crossing place. The simulation starts again from 00:00. */
  | { readonly type: "set_crosswalk"; readonly siteId: string; readonly marked: boolean }
  | {
      readonly type: "set_signal_control";
      readonly control: "fixed" | "longest_queue" | "ai";
    }
  | { readonly type: "set_jeepney_stops"; readonly policy: JeepneyStopPolicy }
  | { readonly type: "set_curb_parking"; readonly enabled: boolean };

export interface ScenarioConfigV1 {
  readonly v: 1;
  readonly districtId: string;
  readonly seed: number;
  readonly simSpeed: number;
  readonly demand: {
    readonly spawnRatePerMin: number;
    readonly maxVehicles: number;
    readonly vehicleMix: ScenarioVehicleMix;
  };
  readonly edits: readonly ScenarioEdit[];
}

export const CURRENT_SCENARIO_VERSION = 1 as const;

export const DEFAULT_SCENARIO_V1: ScenarioConfigV1 = {
  v: 1,
  districtId: "naga-centro-magsaysay-v1",
  seed: 20260730,
  simSpeed: 1,
  demand: {
    spawnRatePerMin: 60,
    maxVehicles: 1000,
    vehicleMix: {
      car: 0.24,
      motorcycle: 0.34,
      jeepney: 0.13,
      tricycle: 0.15,
      etrike: 0.1,
      bus: 0.04,
    },
  },
  edits: [],
};

function requireFiniteNumber(val: unknown, fallback: number, fieldName: string): number {
  if (val === undefined) return fallback;
  if (typeof val !== "number" || !Number.isFinite(val)) {
    throw new Error(`Invalid scenario field '${fieldName}': expected a finite number.`);
  }
  return val;
}

function parseScenarioEdit(raw: unknown, idx: number): ScenarioEdit {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error(`Invalid scenario edit at index ${idx}: expected an object.`);
  }
  const e = raw as Record<string, unknown>;
  const type = e["type"];

  const requireId = (field: string): string => {
    const v = e[field];
    if (typeof v !== "string" || v.trim().length === 0) {
      throw new Error(`Invalid scenario edit[${idx}].${field}: expected non-empty string.`);
    }
    return v;
  };

  switch (type) {
    case "close_edge":
      return { type: "close_edge", edgeId: requireId("edgeId") };
    case "set_oneway": {
      const oneway = e["oneway"];
      if (typeof oneway !== "boolean") {
        throw new Error(`Invalid scenario edit[${idx}].oneway: expected boolean.`);
      }
      return { type: "set_oneway", edgeId: requireId("edgeId"), oneway };
    }
    case "set_lanes": {
      const lanes = e["lanes"];
      if (typeof lanes !== "number" || !Number.isInteger(lanes) || lanes < 1 || lanes > 6) {
        throw new Error(`Invalid scenario edit[${idx}].lanes: expected integer 1..6.`);
      }
      return { type: "set_lanes", edgeId: requireId("edgeId"), lanes };
    }
    case "set_signal_timing": {
      const phaseIndex = e["phaseIndex"];
      const greenSec = e["greenSec"];
      if (
        typeof phaseIndex !== "number" ||
        !Number.isInteger(phaseIndex) ||
        phaseIndex < 0 ||
        phaseIndex > 15
      ) {
        throw new Error(`Invalid scenario edit[${idx}].phaseIndex: expected integer 0..15.`);
      }
      if (
        typeof greenSec !== "number" ||
        !Number.isInteger(greenSec) ||
        greenSec < 5 ||
        greenSec > 120
      ) {
        throw new Error(`Invalid scenario edit[${idx}].greenSec: expected integer 5..120.`);
      }
      return {
        type: "set_signal_timing",
        nodeId: requireId("nodeId"),
        phaseIndex,
        greenSec,
      };
    }
    case "toggle_signal": {
      const enabled = e["enabled"];
      if (typeof enabled !== "boolean") {
        throw new Error(`Invalid scenario edit[${idx}].enabled: expected boolean.`);
      }
      return { type: "toggle_signal", nodeId: requireId("nodeId"), enabled };
    }
    case "set_smart_light":
      return { type: "set_smart_light", nodeId: requireId("nodeId") };
    case "add_signal":
      return { type: "add_signal", nodeId: requireId("nodeId") };
    case "set_crosswalk": {
      const marked = e["marked"];
      if (typeof marked !== "boolean") {
        throw new Error(`Invalid scenario edit[${idx}].marked: expected boolean.`);
      }
      return { type: "set_crosswalk", siteId: requireId("siteId"), marked };
    }
    case "set_signal_control": {
      const control = e["control"];
      if (control !== "fixed" && control !== "longest_queue" && control !== "ai") {
        throw new Error(
          `Invalid scenario edit[${idx}].control: expected 'fixed', 'longest_queue' or 'ai'.`,
        );
      }
      return { type: "set_signal_control", control };
    }
    case "set_jeepney_stops": {
      const policy = e["policy"];
      if (policy !== "anywhere" && policy !== "marked_stops_only") {
        throw new Error(
          `Invalid scenario edit[${idx}].policy: expected 'anywhere' or 'marked_stops_only'.`,
        );
      }
      return { type: "set_jeepney_stops", policy };
    }
    case "set_curb_parking": {
      const enabled = e["enabled"];
      if (typeof enabled !== "boolean") {
        throw new Error(`Invalid scenario edit[${idx}].enabled: expected boolean.`);
      }
      return { type: "set_curb_parking", enabled };
    }
    default:
      throw new Error(`Unknown scenario edit type at index ${idx}.`);
  }
}

/**
 * Validates and migrates an untrusted parsed JSON object to the current ScenarioConfig version.
 * Rejects unknown future versions, non-finite numbers, overflowing weights, and malformed edits.
 */
export function migrateScenario(raw: unknown): ScenarioConfigV1 {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("Invalid scenario payload: expected an object.");
  }
  const obj = raw as Record<string, unknown>;
  const version = obj["v"];
  if (typeof version !== "number" || !Number.isInteger(version)) {
    throw new Error("Invalid scenario payload: missing integer version field 'v'.");
  }
  if (version !== CURRENT_SCENARIO_VERSION) {
    throw new Error(
      `Unsupported scenario version ${version}. This build supports version ${CURRENT_SCENARIO_VERSION}.`,
    );
  }

  const districtId =
    typeof obj["districtId"] === "string" && obj["districtId"].length > 0
      ? obj["districtId"]
      : DEFAULT_SCENARIO_V1.districtId;
  const seedRaw = requireFiniteNumber(obj["seed"], DEFAULT_SCENARIO_V1.seed, "seed");
  const seed = Math.max(0, Math.floor(seedRaw)) >>> 0;
  const simSpeedRaw = requireFiniteNumber(
    obj["simSpeed"],
    DEFAULT_SCENARIO_V1.simSpeed,
    "simSpeed",
  );
  const simSpeed = Math.max(0.25, Math.min(8, simSpeedRaw));

  if (
    obj["demand"] !== undefined &&
    (typeof obj["demand"] !== "object" || obj["demand"] === null || Array.isArray(obj["demand"]))
  ) {
    throw new Error("Invalid scenario field 'demand': expected an object.");
  }
  const demandObj = (obj["demand"] as Record<string, unknown> | undefined) ?? {};
  const spawnRateRaw = requireFiniteNumber(
    demandObj["spawnRatePerMin"],
    DEFAULT_SCENARIO_V1.demand.spawnRatePerMin,
    "demand.spawnRatePerMin",
  );
  const maxVehRaw = requireFiniteNumber(
    demandObj["maxVehicles"],
    DEFAULT_SCENARIO_V1.demand.maxVehicles,
    "demand.maxVehicles",
  );

  if (
    demandObj["vehicleMix"] !== undefined &&
    (typeof demandObj["vehicleMix"] !== "object" ||
      demandObj["vehicleMix"] === null ||
      Array.isArray(demandObj["vehicleMix"]))
  ) {
    throw new Error("Invalid scenario field 'demand.vehicleMix': expected an object.");
  }
  const mixObj = (demandObj["vehicleMix"] as Record<string, unknown> | undefined) ?? {};
  const car = requireFiniteNumber(mixObj["car"], 1, "demand.vehicleMix.car");
  const motorcycle = requireFiniteNumber(mixObj["motorcycle"], 0, "demand.vehicleMix.motorcycle");
  const jeepney = requireFiniteNumber(mixObj["jeepney"], 0, "demand.vehicleMix.jeepney");
  const tricycle = requireFiniteNumber(mixObj["tricycle"], 0, "demand.vehicleMix.tricycle");
  const etrike = requireFiniteNumber(mixObj["etrike"], 0, "demand.vehicleMix.etrike");
  const bus = requireFiniteNumber(mixObj["bus"], 0, "demand.vehicleMix.bus");

  if (car < 0 || motorcycle < 0 || jeepney < 0 || tricycle < 0 || etrike < 0 || bus < 0) {
    throw new Error("Invalid scenario field 'demand.vehicleMix': weights must be >= 0.");
  }
  const sum = car + motorcycle + jeepney + tricycle + etrike + bus;
  if (!Number.isFinite(sum) || sum <= 0) {
    throw new Error(
      "Invalid scenario field 'demand.vehicleMix': sum of weights must be finite and > 0.",
    );
  }
  const vehicleMix: ScenarioVehicleMix = {
    car: car / sum,
    motorcycle: motorcycle / sum,
    jeepney: jeepney / sum,
    tricycle: tricycle / sum,
    etrike: etrike / sum,
    bus: bus / sum,
  };

  if (obj["edits"] !== undefined && !Array.isArray(obj["edits"])) {
    throw new Error("Invalid scenario field 'edits': expected an array.");
  }
  const rawEdits = (obj["edits"] as unknown[] | undefined) ?? [];
  const edits: ScenarioEdit[] = rawEdits.map((item, idx) => parseScenarioEdit(item, idx));

  return {
    v: 1,
    districtId,
    seed,
    simSpeed,
    demand: {
      spawnRatePerMin: Math.max(0, Math.min(2400, spawnRateRaw)),
      maxVehicles: Math.max(1, Math.min(2500, Math.floor(maxVehRaw))),
      vehicleMix,
    },
    edits,
  };
}
