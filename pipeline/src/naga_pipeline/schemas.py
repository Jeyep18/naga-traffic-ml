"""Strict Pydantic v2 schemas for network.json, buildings.json, and water.json."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

Provenance = Literal["osm", "estimated"]
ControlType = Literal["none", "yield", "signal"]
TurnType = Literal["straight", "right", "left", "uturn"]
PhaseArbitration = Literal["protected", "permissive_reservation"]
PoiCategory = Literal[
    "school",
    "university",
    "college",
    "marketplace",
    "mall",
    "supermarket",
    "hospital",
    "clinic",
    "office",
    "bank",
    "bus_station",
    "townhall",
    "place_of_worship",
]

Point2D = tuple[float, float]


class TurnMovement(BaseModel):
    """Explicit lane-to-lane turn movement across an intersection box."""

    id: str
    fromEdge: str
    fromLane: int = Field(ge=0)
    toEdge: str
    toLane: int = Field(ge=0)
    turnType: TurnType
    points: list[Point2D] = Field(min_length=2)
    lengthM: float = Field(gt=0)
    segLengths: list[float] = Field(min_length=1)
    segUnits: list[Point2D] = Field(min_length=1)
    conflictsWith: list[str] = Field(default_factory=list)


class SignalPhase(BaseModel):
    """Single green signal phase referencing allowed movement IDs."""

    id: str
    name: str
    allowedMovementIds: list[str]
    arbitration: PhaseArbitration = "permissive_reservation"
    greenSec: int = Field(ge=5, le=120)
    yellowSec: int = Field(default=3, ge=1, le=10)
    allRedSec: int = Field(default=1, ge=0, le=5)
    minGreenSec: int = Field(default=10, ge=5, le=60)
    maxGreenSec: int = Field(default=60, ge=10, le=180)


class SignalConfig(BaseModel):
    """Signal plan attached to a signalized intersection node."""

    phases: list[SignalPhase] = Field(min_length=1)
    offsetSec: int = Field(default=0, ge=0)
    timingSource: Provenance = "estimated"


class NodeData(BaseModel):
    """Intersection or graph vertex in local projected meters."""

    id: str
    osmId: int
    x: float
    y: float
    control: ControlType
    controlSource: Provenance
    signalConfig: SignalConfig | None = None
    movements: list[TurnMovement] = Field(default_factory=list)


class EdgeData(BaseModel):
    """Directed multi-lane road segment with precomputed unit vectors."""

    id: str
    osmWayId: int | None = None
    fromNode: str
    toNode: str
    name: str | None = None
    highway: str
    oneway: bool
    onewaySource: Provenance
    lanes: int = Field(ge=1, le=6)
    lanesSource: Provenance
    laneWidthM: float = Field(gt=1.5, le=5.0)
    laneWidthSource: Provenance = "estimated"
    # Paved width outside the lanes on each side, where OSM gives the street's full width
    shoulderM: float = Field(default=0.0, ge=0.0)
    shoulderSource: Provenance = "estimated"
    maxSpeedMps: float = Field(gt=1.0, le=40.0)
    speedSource: Provenance
    lengthM: float = Field(ge=1.0)
    startOffsetM: float = Field(ge=0.0)
    stopLineOffsetM: float = Field(ge=0.0)
    points: list[Point2D] = Field(min_length=2)
    segLengths: list[float] = Field(min_length=1)
    segUnits: list[Point2D] = Field(min_length=1)


class ContextRoad(BaseModel):
    """Non-simulated backdrop road (outer residential subdivisions, alleys)."""

    id: str
    name: str | None = None
    highway: str
    widthM: float = Field(gt=1.0)
    points: list[Point2D] = Field(min_length=2)


class PoiData(BaseModel):
    """Point of interest snapped to the nearest simulation node."""

    id: str
    name: str | None = None
    category: PoiCategory
    x: float
    y: float
    nearestNodeId: str
    weight: float = Field(gt=0)


class CrossingData(BaseModel):
    """Pedestrian crossing mapped in OSM. The simulator snaps it to the nearest road."""

    osmId: int
    x: float
    y: float


class NetworkStats(BaseModel):
    """Summary counts for provenance transparency and QA."""

    nodeCount: int
    edgeCount: int
    contextRoadCount: int
    osmSignalCount: int
    estimatedSignalCount: int
    estimatedOnewayEdges: int
    estimatedLanesEdges: int
    estimatedSpeedEdges: int
    poiCount: int


class NetworkFile(BaseModel):
    """Top-level schema for network.json (v1)."""

    version: Literal[1] = 1
    districtId: str
    districtName: str
    generatedAt: str
    osmSource: str
    coordinateSystem: str = "EPSG:32651 local meters relative to originLatLon (+x East, +y North; 3D maps to x, 0, -y)"
    originLatLon: Point2D
    outerBboxLonLat: tuple[float, float, float, float]
    centroBboxLonLat: tuple[float, float, float, float]
    bboxMeters: tuple[float, float, float, float]
    stats: NetworkStats
    nodes: list[NodeData]
    edges: list[EdgeData]
    contextRoads: list[ContextRoad] = Field(default_factory=list)
    pois: list[PoiData] = Field(default_factory=list)
    crossings: list[CrossingData] = Field(default_factory=list)


class BuildingData(BaseModel):
    """Extrudable building footprint in local meters."""

    id: str
    footprint: list[Point2D] = Field(min_length=3)
    heightM: float = Field(gt=1.5, le=120.0)
    heightSource: Provenance
    levels: float | None = Field(default=None, gt=0.0)
    areaM2: float = Field(gt=0.0)


class BuildingsFile(BaseModel):
    """Top-level schema for buildings.json (v1)."""

    version: Literal[1] = 1
    districtId: str
    generatedAt: str
    totalCount: int
    osmHeightCount: int
    estimatedHeightCount: int
    buildings: list[BuildingData]


class WaterPolygon(BaseModel):
    """Flat landmark water polygon (Naga River / tributaries) in local meters."""

    id: str
    name: str | None = None
    ring: list[Point2D] = Field(min_length=3)


class WaterFile(BaseModel):
    """Top-level schema for water.json (v1)."""

    version: Literal[1] = 1
    districtId: str
    generatedAt: str
    polygons: list[WaterPolygon]
