/**
 * Deterministic Dijkstra router with binary min-heap and per-vehicle local-knowledge edge penalties.
 * Drivers start with baseline road travel times (no bird's-eye view of live traffic) and add
 * personal penalties when discovering slow or blocked streets by trial and error.
 */

export interface RoutableEdge {
  readonly index: number;
  readonly fromNodeIdx: number;
  readonly toNodeIdx: number;
  readonly baseTravelTimeSec: number;
  readonly closed: boolean;
}

/** Deterministic integer hash mixing (seed, vehicleId, edgeIdx) into a slight jitter [0.94, 1.06]. */
function edgeJitterFactor(seed: number, vehicleId: number, edgeIdx: number): number {
  let h = (seed ^ Math.imul(vehicleId, 0x9e3779b1) ^ Math.imul(edgeIdx, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0;
  h = (h ^ (h >>> 16)) >>> 0;
  return 0.94 + (h / 4294967296) * 0.12;
}

/**
 * Finds the lowest-cost edge-index path from `startNodeIdx` to `goalNodeIdx`.
 * Strictly deterministic: ties break by lower node index and sorted adjacency order.
 */
export function findRoute(
  nodeCount: number,
  outgoingByNode: readonly (readonly number[])[],
  edges: readonly RoutableEdge[],
  startNodeIdx: number,
  goalNodeIdx: number,
  localPenalties: ReadonlyMap<number, number> | null,
  seed: number,
  vehicleId: number,
): number[] | null {
  if (startNodeIdx === goalNodeIdx) return [];
  if (
    startNodeIdx < 0 ||
    startNodeIdx >= nodeCount ||
    goalNodeIdx < 0 ||
    goalNodeIdx >= nodeCount
  ) {
    return null;
  }

  const dist = new Float64Array(nodeCount);
  const prevNode = new Int32Array(nodeCount);
  const prevEdge = new Int32Array(nodeCount);
  const visited = new Uint8Array(nodeCount);

  for (let i = 0; i < nodeCount; i++) {
    dist[i] = Infinity;
    prevNode[i] = -1;
    prevEdge[i] = -1;
  }
  dist[startNodeIdx] = 0;

  // Simple binary min-heap storing (cost, nodeIdx) in parallel arrays
  const heapNodes: number[] = [startNodeIdx];
  const heapCosts: number[] = [0];

  const pushHeap = (node: number, cost: number): void => {
    let idx = heapNodes.length;
    heapNodes.push(node);
    heapCosts.push(cost);
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      const pCost = heapCosts[parent] ?? Infinity;
      const pNode = heapNodes[parent] ?? 0;
      if (cost < pCost || (cost === pCost && node < pNode)) {
        heapNodes[idx] = pNode;
        heapCosts[idx] = pCost;
        heapNodes[parent] = node;
        heapCosts[parent] = cost;
        idx = parent;
      } else {
        break;
      }
    }
  };

  const popHeap = (): number => {
    const top = heapNodes[0] ?? -1;
    const lastNode = heapNodes.pop();
    const lastCost = heapCosts.pop();
    if (heapNodes.length > 0 && lastNode !== undefined && lastCost !== undefined) {
      heapNodes[0] = lastNode;
      heapCosts[0] = lastCost;
      let idx = 0;
      const len = heapNodes.length;
      while (idx < len) {
        const left = (idx << 1) + 1;
        const right = left + 1;
        let smallest = idx;
        let sCost = heapCosts[smallest] ?? Infinity;
        let sNode = heapNodes[smallest] ?? 0;

        if (left < len) {
          const lCost = heapCosts[left] ?? Infinity;
          const lNode = heapNodes[left] ?? 0;
          if (lCost < sCost || (lCost === sCost && lNode < sNode)) {
            smallest = left;
            sCost = lCost;
            sNode = lNode;
          }
        }
        if (right < len) {
          const rCost = heapCosts[right] ?? Infinity;
          const rNode = heapNodes[right] ?? 0;
          if (rCost < sCost || (rCost === sCost && rNode < sNode)) {
            smallest = right;
            sCost = rCost;
            sNode = rNode;
          }
        }
        if (smallest === idx) break;
        const curN = heapNodes[idx] ?? 0;
        const curC = heapCosts[idx] ?? Infinity;
        heapNodes[idx] = sNode;
        heapCosts[idx] = sCost;
        heapNodes[smallest] = curN;
        heapCosts[smallest] = curC;
        idx = smallest;
      }
    }
    return top;
  };

  while (heapNodes.length > 0) {
    const u = popHeap();
    if (u < 0) break;
    if (visited[u] === 1) continue;
    visited[u] = 1;
    if (u === goalNodeIdx) break;

    const baseDist = dist[u] ?? Infinity;
    const outEdges = outgoingByNode[u];
    if (!outEdges) continue;

    for (let i = 0; i < outEdges.length; i++) {
      const eIdx = outEdges[i];
      if (eIdx === undefined) continue;
      const edge = edges[eIdx];
      if (!edge || edge.closed) continue;

      const penalty = localPenalties ? (localPenalties.get(eIdx) ?? 1.0) : 1.0;
      if (penalty >= 1e9) continue; // Discovered blocked/closed by this driver

      const cost = edge.baseTravelTimeSec * penalty * edgeJitterFactor(seed, vehicleId, eIdx);
      const nextDist = baseDist + cost;
      const v = edge.toNodeIdx;
      const curDist = dist[v] ?? Infinity;

      if (nextDist < curDist) {
        dist[v] = nextDist;
        prevNode[v] = u;
        prevEdge[v] = eIdx;
        pushHeap(v, nextDist);
      }
    }
  }

  if (prevEdge[goalNodeIdx] === -1) return null;

  const path: number[] = [];
  let cur = goalNodeIdx;
  let guard = 0;
  while (cur !== startNodeIdx && guard <= nodeCount) {
    const eIdx = prevEdge[cur] ?? -1;
    if (eIdx < 0) return null;
    path.push(eIdx);
    cur = prevNode[cur] ?? -1;
    guard += 1;
  }
  path.reverse();
  return path;
}
