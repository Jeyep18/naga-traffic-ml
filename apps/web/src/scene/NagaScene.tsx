import { CameraControls } from "@react-three/drei";
import { Canvas, useFrame } from "@react-three/fiber";
import { type ComponentRef, type RefObject, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";

import type { DistrictBundle, EdgeData } from "@/data/schemas";
import {
  buildBusCorridorOverlayGeometry,
  buildClosedRoadsOverlayGeometry,
  buildMergedBuildingsGeometry,
  buildMergedContextRoadsGeometry,
  buildMergedRoadsGeometry,
  buildMergedWaterGeometry,
  buildOneWayArrowsGeometry,
  pickNearestEdge,
} from "@/scene/geometryBuilders";
import { createGroundMaterial } from "@/scene/groundMaterial";
import { buildGroundGeometry } from "@/scene/river";
import { RoadRulesLayer } from "@/scene/RoadRulesLayer";
import {
  buildRoadSurface,
  createPlainAsphaltMaterial,
  createRoadMaterial,
} from "@/scene/roadSurface";
import { SceneLighting } from "@/scene/SceneLighting";
import { SCENE_UNIFORMS } from "@/scene/sceneUniforms";
import { SignalAssembly } from "@/scene/SignalAssembly";
import { PeopleLayer } from "@/scene/PeopleLayer";
import { StationMarkers } from "@/scene/StationMarkers";
import { CrosswalkLayer } from "@/scene/CrosswalkLayer";
import { StreetScenery } from "@/scene/StreetScenery";
import { TRAFFIC_TEXTURE_WIDTH, TrafficColorSmoother } from "@/scene/trafficColors";
import { TrafficLayer } from "@/scene/TrafficLayer";
import { BuildMarkers } from "@/scene/BuildMarkers";
import { TutorialMarker } from "@/scene/TutorialMarker";
import type { InterpolatedPose } from "@/scene/trafficInterpolation";
import { DEFAULT_LANDMARK, useAppStore } from "@/store/useAppStore";
import { useBuiltNetwork } from "@/store/useBuiltNetwork";
import type { LiveSimFrameRef } from "@/worker/useSimulationWorker";

const NO_RAYCAST = () => null;

const WORLD_PALETTE = {
  light: {
    water: "#4f6f6a",
    buildings: "#c9c2b3",
    highlight: "#ffffff",
    osmSignal: "#0f766e",
    estSignal: "#b45309",
    selectedSignal: "#1d4ed8",
  },
  dark: {
    water: "#3d5257",
    buildings: "#8d8a84",
    highlight: "#ffffff",
    osmSignal: "#2dd4bf",
    estSignal: "#fbbf24",
    selectedSignal: "#93c5fd",
  },
} as const;

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() =>
    typeof window !== "undefined"
      ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
      : false,
  );
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = (e: MediaQueryListEvent) => setReduced(e.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return reduced;
}

function findStreetViewPose(edges: readonly EdgeData[]): {
  cam: [number, number, number];
  look: [number, number, number];
} {
  const panganiban =
    edges.find((e) => e.name?.toLowerCase().includes("panganiban") && e.lengthM >= 40) ??
    edges.find((e) => e.highway === "secondary" && e.lengthM >= 40) ??
    edges[0];

  if (!panganiban || panganiban.points.length < 2) {
    return { cam: [220, 3.2, -110], look: [270, 2.8, -140] };
  }

  const midIdx = Math.floor((panganiban.points.length - 1) / 2);
  const p = panganiban.points[midIdx];
  if (!p) {
    return { cam: [220, 3.2, -110], look: [270, 2.8, -140] };
  }
  const u = panganiban.segUnits[Math.min(midIdx, panganiban.segUnits.length - 1)] ?? [1, 0];
  const rightX = u[1] * 2.4;
  const rightY = -u[0] * 2.4;
  const camX = p[0] + rightX;
  const camZ = -(p[1] + rightY);
  const lookX = camX + u[0] * 1.5;
  const lookZ = camZ - u[1] * 1.5;
  return {
    cam: [camX, 5.0, camZ],
    look: [lookX, 4.9, lookZ],
  };
}

function FpsMonitor() {
  const setFps = useAppStore((s) => s.setFps);
  const triggerLowQualitySuggestion = useAppStore((s) => s.triggerLowQualitySuggestion);

  const stateRef = useRef({
    frames: 0,
    elapsed: 0,
    totalElapsed: 0,
    lowWindows: 0,
  });

  useFrame((_, delta) => {
    if (typeof document !== "undefined" && document.hidden) {
      return;
    }
    const st = stateRef.current;
    const clamped = Math.min(delta, 0.25);
    st.frames += 1;
    st.elapsed += clamped;
    st.totalElapsed += clamped;

    if (st.elapsed >= 0.5) {
      const fps = Math.round(st.frames / st.elapsed);
      setFps(fps);
      if (st.totalElapsed > 4.0) {
        if (fps > 0 && fps < 20) {
          st.lowWindows += 1;
          if (st.lowWindows >= 6) {
            triggerLowQualitySuggestion();
            st.lowWindows = 0;
          }
        } else {
          st.lowWindows = 0;
        }
      }
      st.frames = 0;
      st.elapsed = 0;
    }
  });

  return null;
}

interface TrafficColors {
  smoother: TrafficColorSmoother;
  texture: THREE.DataTexture;
}

/** Ease road colors toward the latest 4 Hz snapshot on every frame. */
function easeTrafficColors(
  { smoother, texture }: TrafficColors,
  congestion: Uint8Array | null,
  isNew: boolean,
  junctionEdges: readonly (readonly number[])[],
  delta: number,
) {
  if (isNew) {
    if (congestion) smoother.setTargets(congestion, junctionEdges);
    else smoother.clear();
  }
  smoother.step(Math.min(delta, 0.1));
  texture.needsUpdate = true;
}

function updateViewUniforms(
  camera: THREE.Camera,
  elapsed: number,
  delta: number,
  showOverlay: boolean,
) {
  const u = SCENE_UNIFORMS;
  u.uOverlay.value += ((showOverlay ? 1 : 0) - u.uOverlay.value) * (1 - Math.exp(-delta / 0.15));
  u.uTime.value = elapsed;
  u.uFar.value = THREE.MathUtils.smoothstep(camera.position.y, 60, 620);

  // Moving the near plane out with height keeps depth precise, so thin layers never shimmer.
  if (camera instanceof THREE.PerspectiveCamera) {
    const near = Math.min(40, Math.max(0.4, camera.position.y * 0.05));
    if (Math.abs(near - camera.near) > camera.near * 0.08) {
      camera.near = near;
      camera.updateProjectionMatrix();
    }
  }
}

interface SceneContentProps {
  bundle: DistrictBundle;
  simFrameRef: RefObject<LiveSimFrameRef>;
  onBuildingsCountChange: (count: number) => void;
}

function SceneContent({ bundle, simFrameRef, onBuildingsCountChange }: SceneContentProps) {
  const theme = useAppStore((s) => s.theme);
  const quality = useAppStore((s) => s.quality);
  const cameraMode = useAppStore((s) => s.cameraMode);
  const cameraCommand = useAppStore((s) => s.cameraCommand);
  const showSignalMarkers = useAppStore((s) => s.showSignalMarkers);
  const showRoadRules = useAppStore((s) => s.showRoadRules);
  const showBusCorridor = useAppStore((s) => s.showBusCorridor);
  const showCongestionOverlay = useAppStore((s) => s.showCongestionOverlay);
  const showStationMarkers = useAppStore((s) => s.showStationMarkers);
  const stations = useAppStore((s) => s.stations);
  const closedEdgeIds = useAppStore((s) => s.closedEdgeIds);
  const oneWayOverrideEdgeIds = useAppStore((s) => s.oneWayOverrideEdgeIds);
  const undoSandboxEdit = useAppStore((s) => s.undoSandboxEdit);
  const redoSandboxEdit = useAppStore((s) => s.redoSandboxEdit);
  const selectedEdgeId = useAppStore((s) => s.selectedEdgeId);
  const selectedNodeId = useAppStore((s) => s.selectedNodeId);
  const selectedStationId = useAppStore((s) => s.selectedStationId);
  const selectEdge = useAppStore((s) => s.selectEdge);
  const selectNode = useAppStore((s) => s.selectNode);
  const selectStation = useAppStore((s) => s.selectStation);
  const resetCamera = useAppStore((s) => s.resetCamera);
  const setCameraMode = useAppStore((s) => s.setCameraMode);
  const toggleSimRunning = useAppStore((s) => s.toggleSimRunning);
  const stopFollowing = useAppStore((s) => s.stopFollowing);

  const palette = WORLD_PALETTE[theme];
  const prefersReducedMotion = usePrefersReducedMotion();
  const controlsRef = useRef<ComponentRef<typeof CameraControls>>(null);
  const pointerDownPos = useRef<{ x: number; y: number } | null>(null);
  const followTrackRef = useRef<{ vehicleId: number | null; initialized: boolean }>({
    vehicleId: null,
    initialized: false,
  });
  const followPoseScratch = useMemo<InterpolatedPose>(
    () => ({ id: 0, x: 0, y: 0, ux: 1, uy: 0, speed: 0, type: 0, flags: 0 }),
    [],
  );

  const { buildings, water, scenery } = bundle;
  const network = useBuiltNetwork(bundle.network);
  const minBuildingArea = quality === "low" ? 60 : 0;

  const effectiveRuleEdges = useMemo(() => {
    if (closedEdgeIds.length === 0 && oneWayOverrideEdgeIds.length === 0) return network.edges;
    const closedSet = new Set(closedEdgeIds);
    const oneWaySet = new Set(oneWayOverrideEdgeIds);
    const out: EdgeData[] = [];
    for (let i = 0; i < network.edges.length; i++) {
      const e = network.edges[i];
      if (!e || closedSet.has(e.id)) continue;
      if (oneWaySet.has(e.id) && !e.oneway) {
        out.push({ ...e, oneway: true });
      } else {
        out.push(e);
      }
    }
    return out;
  }, [network.edges, closedEdgeIds, oneWayOverrideEdgeIds]);

  const roadsBuild = useMemo(
    () => buildRoadSurface(network.edges, network.nodes),
    [network.edges, network.nodes],
  );
  const traffic = useMemo(() => {
    const smoother = new TrafficColorSmoother(
      network.edges.length + roadsBuild.junctionEdges.length,
    );
    const texture = new THREE.DataTexture(
      smoother.data,
      TRAFFIC_TEXTURE_WIDTH,
      smoother.textureHeight,
      THREE.RGBAFormat,
      THREE.FloatType,
    );
    texture.needsUpdate = true;
    return { smoother, texture, material: createRoadMaterial(texture) };
  }, [network.edges.length, roadsBuild.junctionEdges.length]);
  const groundMaterial = useMemo(() => createGroundMaterial(), []);
  const backStreetMaterial = useMemo(() => createPlainAsphaltMaterial(1.12), []);
  const oneWayArrowsGeo = useMemo(
    () => buildOneWayArrowsGeometry(effectiveRuleEdges),
    [effectiveRuleEdges],
  );
  const closedRoadsGeo = useMemo(
    () =>
      closedEdgeIds.length > 0
        ? buildClosedRoadsOverlayGeometry(network.edges, closedEdgeIds)
        : null,
    [network.edges, closedEdgeIds],
  );
  const busCorridorGeo = useMemo(
    () => buildBusCorridorOverlayGeometry(network.edges),
    [network.edges],
  );
  const contextGeo = useMemo(
    () => buildMergedContextRoadsGeometry(network.contextRoads),
    [network.contextRoads],
  );
  const waterGeo = useMemo(() => buildMergedWaterGeometry(water.polygons), [water.polygons]);
  const buildingBuild = useMemo(() => {
    // Plain boxes stand in until the scenery file arrives, or for good if it does not load.
    if (scenery) {
      return { geometry: null, renderedCount: new Set(scenery.buildings.map((b) => b.id)).size };
    }
    return buildMergedBuildingsGeometry(buildings.buildings, minBuildingArea);
  }, [buildings.buildings, scenery, minBuildingArea]);

  const selectedEdgeGeo = useMemo(() => {
    if (!selectedEdgeId) return null;
    const edge = network.edges.find((e) => e.id === selectedEdgeId);
    if (!edge) return null;
    return buildMergedRoadsGeometry([edge], 0.28).geometry;
  }, [network.edges, selectedEdgeId]);

  const signalNodes = useMemo(
    () => network.nodes.filter((n) => n.control === "signal"),
    [network.nodes],
  );

  const streetPose = useMemo(() => findStreetViewPose(network.edges), [network.edges]);

  const lastCongestionVersion = useRef(-1);

  useEffect(() => {
    onBuildingsCountChange(buildingBuild.renderedCount);
  }, [buildingBuild.renderedCount, onBuildingsCountChange]);

  // Dispose merged GPU geometries on rebuild or unmount
  useEffect(() => () => roadsBuild.geometry.dispose(), [roadsBuild.geometry]);
  useEffect(
    () => () => {
      traffic.texture.dispose();
      traffic.material.dispose();
    },
    [traffic],
  );
  useEffect(() => () => groundMaterial.dispose(), [groundMaterial]);
  useEffect(() => () => backStreetMaterial.dispose(), [backStreetMaterial]);
  useEffect(() => () => oneWayArrowsGeo.dispose(), [oneWayArrowsGeo]);
  useEffect(() => () => closedRoadsGeo?.dispose(), [closedRoadsGeo]);
  useEffect(() => () => busCorridorGeo.dispose(), [busCorridorGeo]);
  useEffect(() => () => contextGeo.dispose(), [contextGeo]);
  useEffect(() => () => waterGeo.dispose(), [waterGeo]);
  useEffect(() => () => buildingBuild.geometry?.dispose(), [buildingBuild.geometry]);
  useEffect(() => () => selectedEdgeGeo?.dispose(), [selectedEdgeGeo]);

  // Apply camera bounds and initial framing
  useEffect(() => {
    const controls = controlsRef.current;
    if (!controls) return;
    const [minX, minY, maxX, maxY] = network.bboxMeters;
    const pad = 450;
    controls.setBoundary(
      new THREE.Box3(
        new THREE.Vector3(minX - pad, -10, -maxY - pad),
        new THREE.Vector3(maxX + pad, 1600, -minY + pad),
      ),
    );
    const initial = DEFAULT_LANDMARK;
    void controls.setLookAt(
      initial.cameraXYZ[0],
      initial.cameraXYZ[1],
      initial.cameraXYZ[2],
      initial.targetXY[0],
      0,
      -initial.targetXY[1],
      false,
    );
  }, [network.bboxMeters]);

  // Execute store camera commands (landmark jump, street view, mobile step, focus)
  useEffect(() => {
    const controls = controlsRef.current;
    if (!controls || cameraCommand.tick === 0) return;
    const animate = !prefersReducedMotion && !cameraCommand.instant;

    if (cameraCommand.kind === "preset" && cameraCommand.preset) {
      const p = cameraCommand.preset;
      void controls.setLookAt(
        p.cameraXYZ[0],
        p.cameraXYZ[1],
        p.cameraXYZ[2],
        p.targetXY[0],
        0,
        -p.targetXY[1],
        animate,
      );
    } else if (cameraCommand.kind === "street") {
      void controls.setLookAt(
        streetPose.cam[0],
        streetPose.cam[1],
        streetPose.cam[2],
        streetPose.look[0],
        streetPose.look[1],
        streetPose.look[2],
        animate,
      );
    } else if (cameraCommand.kind === "step") {
      if (cameraCommand.stepForwardM) {
        void controls.forward(cameraCommand.stepForwardM, animate);
      }
      if (cameraCommand.stepRightM) {
        void controls.truck(cameraCommand.stepRightM, 0, animate);
      }
    } else if (cameraCommand.kind === "focus_point" && cameraCommand.pointXY) {
      const [px, py] = cameraCommand.pointXY;
      void controls.setLookAt(px - 80, 175, -py + 130, px, 0, -py, animate);
    }
  }, [cameraCommand, prefersReducedMotion, streetPose]);

  // Continuous smooth directional panning (WASD / Arrow keys + mobile hold D-pad + Space/Esc shortcuts)
  const pressedCodesRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const trackedCodes = new Set([
      "KeyW",
      "KeyA",
      "KeyS",
      "KeyD",
      "KeyQ",
      "KeyE",
      "ArrowUp",
      "ArrowDown",
      "ArrowLeft",
      "ArrowRight",
      "Equal",
      "NumpadAdd",
      "Minus",
      "NumpadSubtract",
    ]);

    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        if (e.code === "KeyZ") {
          e.preventDefault();
          if (e.shiftKey) redoSandboxEdit();
          else undoSandboxEdit();
        } else if (e.code === "KeyY") {
          e.preventDefault();
          redoSandboxEdit();
        }
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (e.code === "Space") {
        // Let focused buttons/links handle Space natively and ignore auto-repeats on held Space
        if (e.repeat || tag === "BUTTON" || tag === "A") return;
        e.preventDefault();
        toggleSimRunning();
        return;
      }

      if (e.code === "Escape") {
        stopFollowing();
        return;
      }

      if (trackedCodes.has(e.code)) {
        e.preventDefault();
        pressedCodesRef.current.add(e.code);
      } else if (e.code === "KeyR") {
        resetCamera(true);
      } else if (e.code === "Digit1") {
        setCameraMode("overview", true);
      } else if (e.code === "Digit2") {
        setCameraMode("street", true);
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      pressedCodesRef.current.delete(e.code);
    };

    const clearKeys = () => {
      pressedCodesRef.current.clear();
      useAppStore.getState().setHeldMove(0, 0);
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", clearKeys);
    document.addEventListener("visibilitychange", clearKeys);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", clearKeys);
      document.removeEventListener("visibilitychange", clearKeys);
    };
  }, [
    resetCamera,
    setCameraMode,
    toggleSimRunning,
    stopFollowing,
    undoSandboxEdit,
    redoSandboxEdit,
  ]);

  useFrame(({ camera, clock }, delta) => {
    const { edgeCongestion, congestionVersion } = simFrameRef.current;
    const isNew = congestionVersion !== lastCongestionVersion.current;
    lastCongestionVersion.current = congestionVersion;
    easeTrafficColors(traffic, edgeCongestion, isNew, roadsBuild.junctionEdges, delta);
    // With reduced motion the water stands still; 0.5 also keeps hazard lights lit.
    const shaderTime = prefersReducedMotion ? 0.5 : clock.elapsedTime;
    updateViewUniforms(camera, shaderTime, delta, showCongestionOverlay);

    const controls = controlsRef.current;
    if (!controls) return;

    const dt = Math.min(delta, 0.05);
    const codes = pressedCodesRef.current;
    const state = useAppStore.getState();
    const { cameraMode: mode, heldMove, followedVehicleId, simRunning } = state;

    let fwd = mode === "street" ? heldMove.forward : 0;
    let right = mode === "street" ? heldMove.right : 0;

    if (codes.has("KeyW") || codes.has("ArrowUp")) fwd += 1;
    if (codes.has("KeyS") || codes.has("ArrowDown")) fwd -= 1;
    if (codes.has("KeyD") || codes.has("ArrowRight")) right += 1;
    if (codes.has("KeyA") || codes.has("ArrowLeft")) right -= 1;

    fwd = Math.max(-1, Math.min(1, fwd)) as -1 | 0 | 1;
    right = Math.max(-1, Math.min(1, right)) as -1 | 0 | 1;

    // Follow-vehicle tracking: rides smoothly along with the chosen car; WASD/Arrows break out cleanly
    if (mode === "follow" && followedVehicleId !== null) {
      if (fwd !== 0 || right !== 0) {
        followTrackRef.current = { vehicleId: null, initialized: false };
        state.stopFollowing();
      } else {
        const { interpolator } = simFrameRef.current;
        const alpha = interpolator.computeAlpha(performance.now(), simRunning);
        if (interpolator.sampleVehicleById(followedVehicleId, alpha, followPoseScratch)) {
          const vx = followPoseScratch.x;
          const vz = -followPoseScratch.y;
          const track = followTrackRef.current;
          if (track.vehicleId !== followedVehicleId || !track.initialized) {
            track.vehicleId = followedVehicleId;
            track.initialized = true;
            const camX = vx - followPoseScratch.ux * 26;
            const camZ = vz + followPoseScratch.uy * 26;
            void controls.setLookAt(camX, 17, camZ, vx, 1.4, vz, !prefersReducedMotion);
          } else {
            void controls.moveTo(vx, 1.4, vz, false);
          }
        }
      }
    } else if (followTrackRef.current.vehicleId !== null) {
      followTrackRef.current = { vehicleId: null, initialized: false };
    }

    if (fwd !== 0 || right !== 0) {
      const norm = fwd !== 0 && right !== 0 ? Math.SQRT1_2 : 1;
      const speed =
        mode === "street" ? 55 : Math.max(120, Math.min(1100, controls.distance * 0.95));
      if (fwd !== 0) {
        void controls.forward(fwd * norm * speed * dt, false);
      }
      if (right !== 0) {
        void controls.truck(right * norm * speed * dt, 0, false);
      }
    }

    if (codes.has("KeyQ")) {
      void controls.rotate(1.1 * dt, 0, false);
    }
    if (codes.has("KeyE")) {
      void controls.rotate(-1.1 * dt, 0, false);
    }
    if (codes.has("Equal") || codes.has("NumpadAdd")) {
      const zoomSpeed = mode === "street" ? 10 : Math.max(120, controls.distance * 1.1);
      void controls.dolly(zoomSpeed * dt, false);
    }
    if (codes.has("Minus") || codes.has("NumpadSubtract")) {
      const zoomSpeed = mode === "street" ? 10 : Math.max(120, controls.distance * 1.1);
      void controls.dolly(-zoomSpeed * dt, false);
    }
  });

  const [minX, minY, maxX, maxY] = network.bboxMeters;
  const groundGeo = useMemo(
    () =>
      buildGroundGeometry(
        [minX - 3600, minY - 3600, maxX + 3600, maxY + 3600],
        scenery?.river ?? [],
      ),
    [minX, minY, maxX, maxY, scenery],
  );
  useEffect(() => () => groundGeo.dispose(), [groundGeo]);

  return (
    <>
      <SceneLighting
        theme={theme}
        quality={quality}
        controlsRef={controlsRef}
        sceneryKey={buildings}
      />

      <CameraControls
        ref={controlsRef}
        makeDefault
        minDistance={cameraMode === "street" ? 0.5 : cameraMode === "follow" ? 10 : 28}
        maxDistance={cameraMode === "street" ? 40 : 2400}
        minPolarAngle={0.08}
        maxPolarAngle={cameraMode === "street" ? Math.PI * 0.62 : Math.PI * 0.475}
        dollyToCursor={cameraMode === "overview"}
        smoothTime={prefersReducedMotion ? 0.001 : 0.25}
      />

      <FpsMonitor />

      {/* Ground, open where the river runs */}
      <mesh
        geometry={groundGeo}
        material={groundMaterial}
        receiveShadow={quality === "normal"}
        onPointerDown={(e) => {
          pointerDownPos.current = { x: e.clientX, y: e.clientY };
        }}
        onClick={(e) => {
          const down = pointerDownPos.current;
          if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) {
            return;
          }
          const picked = pickNearestEdge(network.edges, e.point.x, -e.point.z, 20);
          selectEdge(picked ? picked.id : null);
        }}
      ></mesh>

      {/* Flat river, until the scenery file with banks and bridges has loaded */}
      {!scenery && (
        <mesh geometry={waterGeo} raycast={NO_RAYCAST}>
          <meshStandardMaterial color={palette.water} roughness={0.12} metalness={0} />
        </mesh>
      )}

      {/* Back streets without simulated traffic */}
      <mesh
        geometry={contextGeo}
        material={backStreetMaterial}
        receiveShadow={quality === "normal"}
        raycast={NO_RAYCAST}
      />

      {/* Drivable simulation roads (single merged mesh with exact triangle-to-edge picking) */}
      <mesh
        geometry={roadsBuild.geometry}
        material={traffic.material}
        receiveShadow={quality === "normal"}
        onPointerDown={(e) => {
          pointerDownPos.current = { x: e.clientX, y: e.clientY };
        }}
        onClick={(e) => {
          e.stopPropagation();
          const down = pointerDownPos.current;
          if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) {
            return;
          }
          const directEdgeId =
            e.faceIndex != null ? roadsBuild.triangleToEdgeId[e.faceIndex] : undefined;
          if (directEdgeId) {
            selectEdge(directEdgeId);
            return;
          }
          const picked = pickNearestEdge(network.edges, e.point.x, -e.point.z, 22);
          selectEdge(picked ? picked.id : null);
        }}
      ></mesh>

      {/* Detailed buildings and street furniture where scenery data exists */}
      {scenery && (
        <StreetScenery
          scenery={scenery}
          buildings={buildings.buildings}
          theme={theme}
          quality={quality}
        />
      )}

      {/* Painted one-way directional arrows + roadside No-Entry & Yield signs */}
      {showRoadRules && (
        <>
          <mesh geometry={oneWayArrowsGeo} raycast={NO_RAYCAST}>
            <meshStandardMaterial
              color="#d8d6cf"
              roughness={0.9}
              polygonOffset
              polygonOffsetFactor={-1}
              polygonOffsetUnits={-1}
            />
          </mesh>
          <RoadRulesLayer nodes={network.nodes} edges={effectiveRuleEdges} />
        </>
      )}

      {/* M3 Sandbox closed-road crimson barricade ribbons */}
      {closedRoadsGeo && (
        <mesh geometry={closedRoadsGeo} raycast={NO_RAYCAST}>
          <meshBasicMaterial
            color={theme === "light" ? "#be123c" : "#fb7185"}
            transparent
            opacity={0.78}
          />
        </mesh>
      )}

      {/* Optional arterial Bus Corridor route overlay */}
      {showBusCorridor && (
        <mesh geometry={busCorridorGeo} raycast={NO_RAYCAST}>
          <meshBasicMaterial color={theme === "light" ? "#f59e0b" : "#fbbf24"} />
        </mesh>
      )}

      {/* Selected road highlight */}
      {selectedEdgeGeo && (
        <mesh geometry={selectedEdgeGeo} raycast={NO_RAYCAST}>
          <meshBasicMaterial color={palette.highlight} />
        </mesh>
      )}

      {/* Live interpolated M4 Naga 6-class vehicles + curbside parked cars & standby queues */}
      <TutorialMarker />
      <BuildMarkers network={network} />
      <CrosswalkLayer />
      <TrafficLayer simFrameRef={simFrameRef} />
      <PeopleLayer simFrameRef={simFrameRef} />

      {/* 18 user-marked tricycle/e-trike standby stations + Bicol Central Station (CBD Bus Terminal) */}
      {showStationMarkers && (
        <StationMarkers
          stations={stations}
          edges={network.edges}
          selectedStationId={selectedStationId}
          onSelectStation={selectStation}
        />
      )}

      {/* Extruded flat-shaded buildings (single merged BufferGeometry) */}
      {buildingBuild.geometry && (
        <mesh
          geometry={buildingBuild.geometry}
          castShadow={quality === "normal"}
          receiveShadow={quality === "normal"}
        >
          <meshStandardMaterial
            color={palette.buildings}
            vertexColors
            flatShading
            roughness={0.88}
            metalness={0.02}
          />
        </mesh>
      )}

      {/* Signalized intersection cantilever traffic lights (OSM vs estimated collar + 3-lens head) */}
      {showSignalMarkers && (
        <SignalAssembly
          signalNodes={signalNodes}
          edges={network.edges}
          selectedNodeId={selectedNodeId}
          theme={theme}
          osmColor={palette.osmSignal}
          estColor={palette.estSignal}
          selectedColor={palette.selectedSignal}
          simFrameRef={simFrameRef}
          onSelectNode={selectNode}
        />
      )}
    </>
  );
}

interface NagaSceneProps {
  bundle: DistrictBundle;
  simFrameRef: RefObject<LiveSimFrameRef>;
  onWebGLContextLost: () => void;
  onBuildingsCountChange: (count: number) => void;
}

export function NagaScene({
  bundle,
  simFrameRef,
  onWebGLContextLost,
  onBuildingsCountChange,
}: NagaSceneProps) {
  const quality = useAppStore((s) => s.quality);

  return (
    <div className="touch-canvas relative h-full w-full">
      <Canvas
        shadows={quality === "normal"}
        dpr={quality === "low" ? 1 : [1, 1.5]}
        camera={{ fov: 46, near: 1.5, far: 9000, position: [160, 740, 720] }}
        gl={{
          antialias: quality === "normal",
          powerPreference: quality === "low" ? "low-power" : "high-performance",
        }}
        onCreated={({ gl }) => {
          gl.toneMapping = THREE.NeutralToneMapping;
          gl.toneMappingExposure = 0.95;
          gl.domElement.addEventListener(
            "webglcontextlost",
            (event) => {
              event.preventDefault();
              onWebGLContextLost();
            },
            false,
          );
        }}
      >
        <SceneContent
          bundle={bundle}
          simFrameRef={simFrameRef}
          onBuildingsCountChange={onBuildingsCountChange}
        />
      </Canvas>
    </div>
  );
}
