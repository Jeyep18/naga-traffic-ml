/**
 * Naga City local transport data (M4):
 * - 18 user-marked tricycle & e-trike standby stations across AdNU, Centro, CBD-2/SM, Rotonda, and Balatas
 * - Bicol Central Station (CBD Bus Terminal) and user-defined arterial bus corridor network
 * - 4 time-of-day demand & POI attraction profiles
 *
 * All points snap deterministically to the nearest qualifying drivable edge in `SimNetwork` so
 * regenerating `network.json` never breaks station IDs.
 */

import { laneRightOffset, samplePolylinePose } from "./kinematics";
import type {
  FleetMixWeights,
  NagaStandbyStation,
  SimEdge,
  SimNetwork,
  SimNode,
  TimeOfDayId,
  TimeOfDayProfile,
} from "./types";

/**
 * Realistic Naga fleet mix with buses and jeepneys kept to a low, realistic share
 * so 11.2 m coaches and 6.8 m jeepneys stay proportional to motorcycles, cars, and trikes.
 */
export const NAGA_DEFAULT_FLEET_MIX: FleetMixWeights = {
  car: 0.3,
  motorcycle: 0.38,
  jeepney: 0.048,
  tricycle: 0.16,
  etrike: 0.1,
  bus: 0.012,
};

export const TIME_OF_DAY_PROFILES: Readonly<Record<TimeOfDayId, TimeOfDayProfile>> = {
  morning_rush: {
    id: "morning_rush",
    label: "7:30 AM Rush",
    clockHint: "School & office inflow",
    defaultSpawnRatePerMin: 260,
    fleetMix: NAGA_DEFAULT_FLEET_MIX,
    originCategoryBoost: {
      bus_station: 1.6,
      residential: 1.4,
      place_of_worship: 0.8,
    },
    destCategoryBoost: {
      school: 2.6,
      university: 2.8,
      office: 2.2,
      marketplace: 2.0,
      hospital: 1.6,
      mall: 1.5,
      bank: 1.5,
    },
  },
  midday: {
    id: "midday",
    label: "12:00 PM Midday",
    clockHint: "Centro & SM errands",
    defaultSpawnRatePerMin: 190,
    fleetMix: {
      car: 0.28,
      motorcycle: 0.34,
      jeepney: 0.05,
      tricycle: 0.19,
      etrike: 0.13,
      bus: 0.01,
    },
    originCategoryBoost: {
      mall: 1.8,
      marketplace: 1.8,
      supermarket: 1.6,
      office: 1.4,
    },
    destCategoryBoost: {
      mall: 2.4,
      marketplace: 2.4,
      supermarket: 2.0,
      bank: 1.8,
      hospital: 1.5,
    },
  },
  evening_rush: {
    id: "evening_rush",
    label: "5:30 PM Evening",
    clockHint: "Outbound commute surge",
    defaultSpawnRatePerMin: 280,
    fleetMix: {
      car: 0.3,
      motorcycle: 0.39,
      jeepney: 0.05,
      tricycle: 0.16,
      etrike: 0.088,
      bus: 0.012,
    },
    originCategoryBoost: {
      school: 2.5,
      university: 2.6,
      office: 2.3,
      mall: 2.0,
      marketplace: 1.9,
    },
    destCategoryBoost: {
      bus_station: 2.2,
      supermarket: 1.6,
      mall: 1.6,
    },
  },
  late_night: {
    id: "late_night",
    label: "10:00 PM Night",
    clockHint: "Light flow & provincial buses",
    defaultSpawnRatePerMin: 80,
    fleetMix: {
      car: 0.38,
      motorcycle: 0.44,
      jeepney: 0.03,
      tricycle: 0.09,
      etrike: 0.04,
      bus: 0.02,
    },
    originCategoryBoost: {
      bus_station: 2.0,
      mall: 1.5,
    },
    destCategoryBoost: {
      bus_station: 2.0,
      hospital: 1.6,
    },
  },
};

export const TIME_OF_DAY_LIST: readonly TimeOfDayProfile[] = [
  TIME_OF_DAY_PROFILES.morning_rush,
  TIME_OF_DAY_PROFILES.midday,
  TIME_OF_DAY_PROFILES.evening_rush,
  TIME_OF_DAY_PROFILES.late_night,
];

/**
 * Exact Naga arterial bus corridor road name fragments matching the user-drawn bus route map:
 * Bicol Central Station (Boning Sia / Ninoy & Cory) -> Panganiban Drive -> Naga Rotonda ->
 * Maharlika Highway East / Roxas Ave South / Magsaysay Ave -> Balatas Road & San Felipe,
 * plus Penafrancia Ave / Elias Angeles -> Bagumbayan St -> Calabanga & Queborac West.
 */
const BUS_CORRIDOR_NAME_HINTS: readonly string[] = [
  "boning sia",
  "ninoy and cory",
  "panganiban",
  "naga rotonda",
  "maharlika",
  "roxas",
  "magsaysay",
  "balatas-cararayan",
  "san felipe",
  "peñafrancia",
  "penafrancia",
  "elias angeles",
  "m. t. villanueva",
  "bagumbayan",
  "calabanga",
  "queborac",
];

/**
 * Returns true if `edge` lies on Naga's designated arterial bus corridor network.
 * Regular CBD buses are restricted strictly to these wide passable avenues.
 */
export function isBusCorridorEdge(
  edge: Pick<SimEdge, "name" | "highway" | "lanes" | "points">,
): boolean {
  const lower = edge.name?.toLowerCase() ?? "";
  if (lower.length > 0) {
    // Elias Angeles Street south of Panganiban Drive (y < -30) feeds narrow Centro one-way alleys
    if (lower.includes("elias angeles") && edge.points.length > 0) {
      const p0 = edge.points[0];
      const pLast = edge.points[edge.points.length - 1];
      if (p0 && pLast && (p0[1] + pLast[1]) * 0.5 < -30) {
        return false;
      }
    }
    for (let i = 0; i < BUS_CORRIDOR_NAME_HINTS.length; i++) {
      const hint = BUS_CORRIDOR_NAME_HINTS[i];
      if (hint && lower.includes(hint)) return true;
    }
    return false;
  }
  // Include the unnamed 2-lane secondary continuation of Ninoy & Cory Ave south of Bicol Central Station
  if (edge.highway === "secondary" && edge.lanes >= 2 && edge.points.length > 0) {
    const p0 = edge.points[0];
    if (p0 && p0[0] >= 50 && p0[0] <= 220 && p0[1] <= -480) {
      return true;
    }
  }
  return false;
}

interface RawStationSpec {
  readonly id: string;
  readonly label: string;
  readonly area: string;
  readonly kind: "tricycle_etrike_station" | "bus_terminal";
  readonly isOfficial: boolean;
  readonly targetX: number;
  readonly targetY: number;
  readonly preferredRoadHint: string;
  /** Optional unit-ish preferred edge travel direction `[dx, dy]` to pick the exact curb side. */
  readonly preferredDir?: readonly [number, number];
  /** Optional normalized distance `[0.15, 0.88]` along the matched edge (defaults to `0.45`). */
  readonly sFraction?: number;
  readonly standbyCapacity: number;
}

/**
 * Exact 18 user-marked tricycle / e-trike standby stations (incorporating all 6 resident pin
 * adjustments from visual map QA) plus Bicol Central Station (CBD Bus Terminal).
 */
const RAW_NAGA_STATIONS: readonly RawStationSpec[] = [
  // CBD Bus Terminal (Bicol Central Station beside SM City Naga)
  {
    id: "term-bicol-central",
    label: "Bicol Central Station (CBD Bus Terminal)",
    area: "CBD-2 / SM City Naga",
    kind: "bus_terminal",
    isOfficial: true,
    targetX: 229,
    targetY: -543,
    preferredRoadHint: "boning sia",
    preferredDir: [-1, 0.3],
    sFraction: 0.45,
    standbyCapacity: 0,
  },

  // Zone 1: Ateneo de Naga / Bagumbayan (3 stations)
  {
    id: "sta-adnu-puro",
    label: "Puro / West AdNU Standby",
    area: "Ateneo / Bagumbayan",
    kind: "tricycle_etrike_station",
    isOfficial: false,
    targetX: -522,
    targetY: 501,
    preferredRoadHint: "puro",
    standbyCapacity: 3,
  },
  {
    // Adjusted per user Image 0: Pedro Santos Ave directly beside the Ateneo campus/gym north of Ateneo Ave
    id: "sta-adnu-gate",
    label: "Ateneo Gate / Pedro Santos Station",
    area: "Ateneo / Bagumbayan",
    kind: "tricycle_etrike_station",
    isOfficial: true,
    targetX: -210,
    targetY: 805,
    preferredRoadHint: "pedro santos",
    preferredDir: [-0.45, -0.9],
    sFraction: 0.72,
    standbyCapacity: 4,
  },
  {
    // Adjusted per user Image 1: Bagumbayan St immediately south of the 4-lane M. T. Villanueva intersection
    id: "sta-bagumbayan-north",
    label: "Bagumbayan / M. T. Villanueva Station",
    area: "Ateneo / Bagumbayan",
    kind: "tricycle_etrike_station",
    isOfficial: true,
    targetX: -34,
    targetY: 1074,
    preferredRoadHint: "bagumbayan",
    preferredDir: [-0.2, 1],
    sFraction: 0.85,
    standbyCapacity: 3,
  },

  // Zone 2: Centro / Plaza Quezon / NCPM / Dinaga (4 stations)
  {
    id: "sta-ncpm-river",
    label: "NCPM / General Luna Riverside Terminal",
    area: "Centro / NCPM",
    kind: "tricycle_etrike_station",
    isOfficial: true,
    targetX: -416,
    targetY: -368,
    preferredRoadHint: "general luna",
    standbyCapacity: 5,
  },
  {
    // Adjusted per user Image 5: Abella Street just west of the General Luna signalized intersection
    id: "sta-general-luna",
    label: "Abella / General Luna Station",
    area: "Centro / Plaza Quezon",
    kind: "tricycle_etrike_station",
    isOfficial: true,
    targetX: -406,
    targetY: -98,
    preferredRoadHint: "abella",
    preferredDir: [-1, 0.15],
    sFraction: 0.4,
    standbyCapacity: 4,
  },
  {
    id: "sta-plaza-quezon",
    label: "Plaza Quezon / P. Burgos Terminal",
    area: "Centro / Plaza Quezon",
    kind: "tricycle_etrike_station",
    isOfficial: true,
    targetX: -184,
    targetY: 102,
    preferredRoadHint: "peñafrancia",
    standbyCapacity: 4,
  },
  {
    id: "sta-dinaga-blumentritt",
    label: "Blumentritt / Dinaga Standby",
    area: "Centro / Dinaga",
    kind: "tricycle_etrike_station",
    isOfficial: false,
    targetX: 63,
    targetY: 106,
    preferredRoadHint: "blumentritt",
    standbyCapacity: 3,
  },

  // Zone 3: CBD-2 / SM City Naga / Triangulo (3 stations)
  {
    id: "sta-sm-south",
    label: "SM City Naga / CBD-2 Terminal Bay",
    area: "CBD-2 / SM City Naga",
    kind: "tricycle_etrike_station",
    isOfficial: true,
    targetX: 176,
    targetY: -347,
    preferredRoadHint: "crescenciana",
    standbyCapacity: 5,
  },
  {
    id: "sta-seton-panganiban",
    label: "Seton Road / Panganiban Standby",
    area: "Triangulo / Panganiban",
    kind: "tricycle_etrike_station",
    isOfficial: false,
    targetX: 656,
    targetY: -320,
    preferredRoadHint: "seton",
    standbyCapacity: 3,
  },
  {
    id: "sta-triangulo-south",
    label: "Triangulo South / UV-Express Standby",
    area: "Triangulo",
    kind: "tricycle_etrike_station",
    isOfficial: true,
    targetX: 618,
    targetY: -500,
    preferredRoadHint: "",
    standbyCapacity: 3,
  },

  // Zone 4: Naga Rotonda / City Hall / Concepcion (4 stations)
  {
    // Adjusted per user Image 3: Juan Miranda Ave north beside City Hall between Hall Road & City Hall Loop
    id: "sta-cityhall-miranda",
    label: "Juan Miranda / City Hall Station",
    area: "City Hall / Rotonda",
    kind: "tricycle_etrike_station",
    isOfficial: true,
    targetX: 1222,
    targetY: 352,
    preferredRoadHint: "miranda",
    preferredDir: [-0.6, 0.8],
    sFraction: 0.5,
    standbyCapacity: 3,
  },
  {
    // Adjusted per user Image 4: Leon Sa Aureus St immediately east of the Magsaysay Ave signal
    id: "sta-magsaysay-rotonda",
    label: "Leon Sa Aureus / Magsaysay Station",
    area: "Magsaysay / Rotonda",
    kind: "tricycle_etrike_station",
    isOfficial: true,
    targetX: 1450,
    targetY: 334,
    preferredRoadHint: "leon sa aureus",
    preferredDir: [0.9, 0.4],
    sFraction: 0.38,
    standbyCapacity: 4,
  },
  {
    id: "sta-juvi-panganiban",
    label: "Sct. Fuentebella / Panganiban Standby",
    area: "Concepcion / Rotonda",
    kind: "tricycle_etrike_station",
    isOfficial: false,
    targetX: 1264,
    targetY: -184,
    preferredRoadHint: "fuentebella",
    standbyCapacity: 3,
  },
  {
    id: "sta-greenland-maharlika",
    label: "Greenland / Maharlika East Standby",
    area: "Concepcion / Maharlika",
    kind: "tricycle_etrike_station",
    isOfficial: false,
    targetX: 1745,
    targetY: -353,
    preferredRoadHint: "greenland",
    standbyCapacity: 3,
  },

  // Zone 5: Magsaysay Bridge / Basilica / Balatas (4 stations)
  {
    // Adjusted per user Image 2: opposite (westbound/north) curb of M. T. Villanueva closer to the bridgehead junction
    id: "sta-mtvillanueva-bridge",
    label: "M. T. Villanueva / Bridgehead Terminal",
    area: "Peñafrancia / Bridge",
    kind: "tricycle_etrike_station",
    isOfficial: true,
    targetX: 675,
    targetY: 1106,
    preferredRoadHint: "villanueva",
    preferredDir: [-1, 0.13],
    sFraction: 0.24,
    standbyCapacity: 4,
  },
  {
    id: "sta-balatas-basilica",
    label: "Balatas / Basilica Corner Station",
    area: "Basilica / Balatas",
    kind: "tricycle_etrike_station",
    isOfficial: true,
    targetX: 1019,
    targetY: 920,
    preferredRoadHint: "balatas",
    standbyCapacity: 4,
  },
  {
    id: "sta-dayangdang-south",
    label: "Dayangdang Riverside Standby",
    area: "Dayangdang",
    kind: "tricycle_etrike_station",
    isOfficial: false,
    targetX: 674,
    targetY: 664,
    preferredRoadHint: "dayangdang",
    standbyCapacity: 3,
  },
  {
    id: "sta-narra-balatas",
    label: "Narra / Upper Magsaysay Standby",
    area: "Balatas",
    kind: "tricycle_etrike_station",
    isOfficial: false,
    targetX: 1208,
    targetY: 695,
    preferredRoadHint: "narra",
    standbyCapacity: 3,
  },
];

/**
 * Snaps the 18 user-marked standby stations + Bicol Central Station onto the loaded `SimNetwork`.
 * Respects optional `preferredDir` (curb side) and `sFraction` (exact position along long blocks).
 */
export function resolveNagaStations(network: SimNetwork): NagaStandbyStation[] {
  if (!network.districtId.includes("naga")) return [];

  const nodeById = new Map<string, SimNode>();
  for (let i = 0; i < network.nodes.length; i++) {
    const n = network.nodes[i];
    if (n) nodeById.set(n.id, n);
  }

  const resolved: NagaStandbyStation[] = [];
  const pose = { x: 0, y: 0, ux: 1, uy: 0 };

  for (let i = 0; i < RAW_NAGA_STATIONS.length; i++) {
    const spec = RAW_NAGA_STATIONS[i];
    if (!spec) continue;

    let bestEdge: SimEdge | null = null;
    let bestScore = Infinity;

    for (let ei = 0; ei < network.edges.length; ei++) {
      const e = network.edges[ei];
      if (!e || e.lengthM < 20) continue;
      const n0 = nodeById.get(e.fromNode);
      const n1 = nodeById.get(e.toNode);
      if (!n0 || !n1) continue;
      const mx = (n0.x + n1.x) * 0.5;
      const my = (n0.y + n1.y) * 0.5;
      const dx = mx - spec.targetX;
      const dy = my - spec.targetY;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist > 260) continue;

      const nameMatch =
        spec.preferredRoadHint.length > 0 &&
        (e.name?.toLowerCase().includes(spec.preferredRoadHint) ?? false);
      let score = nameMatch ? dist * 0.35 : dist;

      // Tie-break two-way opposite edges by preferred driving direction so the bay sits on the exact curb side
      if (spec.preferredDir) {
        const ex = n1.x - n0.x;
        const ey = n1.y - n0.y;
        const elen = Math.sqrt(ex * ex + ey * ey);
        if (elen > 0.1) {
          const dot = (ex * spec.preferredDir[0] + ey * spec.preferredDir[1]) / elen;
          if (dot < 0) {
            score += 45;
          }
        }
      }

      if (score < bestScore) {
        bestScore = score;
        bestEdge = e;
      }
    }

    if (!bestEdge) continue;

    const frac = spec.sFraction ?? 0.45;
    const minS = Math.min(bestEdge.lengthM * 0.5, Math.max(bestEdge.startOffsetM + 4, 8));
    const maxS = Math.max(minS, bestEdge.lengthM - Math.max(bestEdge.stopLineOffsetM + 5, 10));
    const sPos = Math.max(minS, Math.min(maxS, bestEdge.lengthM * frac));
    // Place station bay marker cleanly along the sidewalk shoulder outside the travel lane
    const curbOff =
      laneRightOffset(0, bestEdge.lanes, bestEdge.laneWidthM, bestEdge.oneway) +
      bestEdge.laneWidthM * 0.65;
    samplePolylinePose(
      bestEdge.points,
      bestEdge.segLengths,
      bestEdge.segUnits,
      sPos,
      curbOff,
      pose,
    );

    resolved.push({
      id: spec.id,
      label: spec.label,
      area: spec.area,
      kind: spec.kind,
      isOfficial: spec.isOfficial,
      x: pose.x,
      y: pose.y,
      edgeId: bestEdge.id,
      nodeId: bestEdge.fromNode,
      sOnEdge: sPos,
      standbyCapacity: spec.standbyCapacity,
    });
  }

  return resolved;
}

/**
 * Arterial bus route destination anchor points matching all outer ends of the user's
 * yellow bus corridor map (every CBD bus departs from or returns to Bicol Central Station).
 */
export const NAGA_BUS_CORRIDOR_TARGETS: readonly (readonly [number, number])[] = [
  [2100, -265], // Maharlika Highway East past Naga Rotonda (Concepcion / Pili / Legazpi)
  [1050, -610], // Roxas Avenue SW (Diversion / Southbound)
  [1550, 1080], // Balatas-Cararayan Road NE past Basilica
  [1200, 1450], // San Felipe-Pacol-Carolina-Panicuason Road North
  [-120, 1420], // Bagumbayan Street North -> Calabanga Road
  [-450, 1165], // Queborac Street / Bagumbayan Marupit Road West
];
