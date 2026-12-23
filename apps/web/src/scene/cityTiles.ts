import * as THREE from "three";

import type { BuildingData, SceneryFile } from "@/data/schemas";
import { buildDetailedBuildings, type DrawnBuilding } from "@/scene/buildingModels";
import { buildLandmarks, LANDMARK_IDS } from "@/scene/landmarks";
import { seedFrom } from "@/scene/meshBuilder";
import { buildTree, instanced, TREE_KINDS } from "@/scene/streetProps";

const TILE_M = 380;
/** Camera distance at which small building parts and leafy trees appear, and where they go again. */
const DETAIL_IN_M = 520;
const TREES_IN_M = 360;
const HYSTERESIS = 1.12;

interface Tile {
  box: THREE.Box3;
  buildings: DrawnBuilding[];
  trees: SceneryFile["trees"];
  detail: THREE.Mesh | null;
  farTrees: THREE.InstancedMesh | null;
  nearTrees: THREE.InstancedMesh[] | null;
}

function treePose([x, y, size]: SceneryFile["trees"][number]) {
  const a = seedFrom(`${x},${y}`, 9) * Math.PI * 2;
  return { x, y, ux: Math.cos(a), uy: Math.sin(a), scale: size };
}

/**
 * The whole city in square tiles, so off-screen parts are skipped. Main shapes are always there;
 * small parts are built the first time the camera comes near.
 */
export class CityTiles {
  readonly group = new THREE.Group();
  private readonly tiles: Tile[];
  private readonly treeGeo = TREE_KINDS.map((k) => buildTree(k));
  private readonly farTreeGeo = buildTree("far");
  private shadows = true;

  constructor(
    scenery: SceneryFile,
    buildings: readonly BuildingData[],
    private readonly facade: THREE.Material,
    private readonly foliage: THREE.Material,
  ) {
    const byKey = new Map<string, Tile>();
    const tileAt = (x: number, y: number): Tile => {
      const [i, j] = [Math.floor(x / TILE_M), Math.floor(y / TILE_M)];
      const key = `${i},${j}`;
      let t = byKey.get(key);
      if (!t) {
        const box = new THREE.Box3(
          new THREE.Vector3(i * TILE_M, 0, -(j + 1) * TILE_M),
          new THREE.Vector3((i + 1) * TILE_M, 15, -j * TILE_M),
        );
        t = { box, buildings: [], trees: [], detail: null, farTrees: null, nearTrees: null };
        byKey.set(key, t);
      }
      return t;
    };

    const sources = new Map(buildings.map((b) => [b.id, b]));
    for (const look of scenery.buildings) {
      const source = sources.get(look.id);
      const p = source?.footprint[0];
      if (!source || !p || LANDMARK_IDS.has(look.id)) continue;
      tileAt(p[0], p[1]).buildings.push({ source, look });
    }
    for (const t of scenery.trees) tileAt(t[0], t[1]).trees.push(t);

    this.tiles = [...byKey.values()];
    this.add(new THREE.Mesh(buildLandmarks(buildings), facade));
    for (const t of this.tiles) {
      if (t.buildings.length > 0) {
        this.add(new THREE.Mesh(buildDetailedBuildings(t.buildings, "body"), facade));
      }
      if (t.trees.length > 0) {
        t.farTrees = this.add(instanced(this.farTreeGeo, foliage, t.trees.map(treePose)));
      }
    }
  }

  private add<T extends THREE.Mesh>(mesh: T): T {
    mesh.castShadow = this.shadows;
    mesh.receiveShadow = this.shadows;
    mesh.matrixAutoUpdate = false;
    this.group.add(mesh);
    return mesh;
  }

  setShadows(on: boolean) {
    this.shadows = on;
    for (const child of this.group.children) {
      child.castShadow = on;
      child.receiveShadow = on;
    }
  }

  /** Show detail near the camera. Builds at most one new tile per call to avoid stutter. */
  update(camera: THREE.Vector3, detailed: boolean) {
    let mayBuild = true;
    for (const t of this.tiles) {
      const d = detailed ? t.box.distanceToPoint(camera) : Infinity;
      const wantDetail = d < DETAIL_IN_M * (t.detail?.visible ? HYSTERESIS : 1);
      if (wantDetail && !t.detail && mayBuild && t.buildings.length > 0) {
        t.detail = this.add(
          new THREE.Mesh(buildDetailedBuildings(t.buildings, "detail"), this.facade),
        );
        mayBuild = false;
      }
      if (t.detail) t.detail.visible = wantDetail;

      const wantLeaves = d < TREES_IN_M * (t.farTrees?.visible === false ? HYSTERESIS : 1);
      if (wantLeaves && !t.nearTrees && mayBuild && t.trees.length > 0) {
        t.nearTrees = this.treeGeo.map((geo, kind) =>
          this.add(
            instanced(
              geo,
              this.foliage,
              t.trees
                .filter(([x, y]) => {
                  const s = seedFrom(`${x},${y}`);
                  return (s < 0.42 ? 0 : s < 0.76 ? 1 : 2) === kind;
                })
                .map(treePose),
            ),
          ),
        );
        mayBuild = false;
      }
      const showLeaves = wantLeaves && t.nearTrees !== null;
      for (const m of t.nearTrees ?? []) m.visible = showLeaves;
      if (t.farTrees) t.farTrees.visible = !showLeaves;
    }
  }

  dispose() {
    for (const child of this.group.children) {
      if (child instanceof THREE.InstancedMesh) child.dispose();
      else if (child instanceof THREE.Mesh) (child.geometry as THREE.BufferGeometry).dispose();
    }
    this.farTreeGeo.dispose();
    for (const g of this.treeGeo) g.dispose();
  }
}
