import { VEHICLE_BUFFER_STRIDE } from "@naga/sim-core";

export interface InterpolatedPose {
  id: number;
  x: number;
  y: number;
  ux: number;
  uy: number;
  speed: number;
  type: number;
  flags: number;
}

/**
 * Pure snapshot double-buffer holding the two most recent fixed-timestep vehicle buffers
 * from the simulation Web Worker for smooth 60-144 FPS interpolation in R3F `useFrame`.
 */
export class TrafficSnapshotInterpolator {
  private prevBuf: Float32Array = new Float32Array(0);
  private prevIndexById = new Map<number, number>();
  private currBuf: Float32Array = new Float32Array(0);
  private currIndexById = new Map<number, number>();
  private currReceivedMs = 0;
  private stepIntervalMs = 100;
  private count = 0;

  /** Each row starts with id, x, y, direction x and y, speed, kind; flags follow for vehicles. */
  constructor(private readonly stride = VEHICLE_BUFFER_STRIDE) {}

  pushFrame(vehicles: Float32Array, nowMs: number, simSpeed: number): void {
    const newCount = Math.floor(vehicles.length / this.stride);

    // Swap current -> previous
    this.prevBuf = this.currBuf;
    this.prevIndexById = this.currIndexById;

    this.currBuf = vehicles;
    this.count = newCount;

    const nextMap = new Map<number, number>();
    for (let i = 0; i < newCount; i++) {
      const id = vehicles[i * this.stride];
      if (id !== undefined) {
        nextMap.set(id, i);
      }
    }
    this.currIndexById = nextMap;

    const nominalMs = 100 / Math.max(0.25, simSpeed);
    if (this.currReceivedMs > 0) {
      const observed = nowMs - this.currReceivedMs;
      if (observed >= 12 && observed <= 350) {
        this.stepIntervalMs = this.stepIntervalMs * 0.6 + observed * 0.4;
      } else {
        this.stepIntervalMs = nominalMs;
      }
    } else {
      this.stepIntervalMs = nominalMs;
    }
    this.currReceivedMs = nowMs;
  }

  clear(): void {
    this.prevBuf = new Float32Array(0);
    this.prevIndexById.clear();
    this.currBuf = new Float32Array(0);
    this.currIndexById.clear();
    this.count = 0;
    this.currReceivedMs = 0;
  }

  getVehicleCount(): number {
    return this.count;
  }

  getVehicleIdAtSlot(slot: number): number | null {
    if (slot < 0 || slot >= this.count) return null;
    const id = this.currBuf[slot * this.stride];
    return id !== undefined ? id : null;
  }

  computeAlpha(nowMs: number, running: boolean): number {
    if (!running || this.currReceivedMs === 0 || this.prevBuf.length === 0) return 1;
    const elapsed = nowMs - this.currReceivedMs;
    if (elapsed <= 0) return 0;
    const raw = elapsed / Math.max(16, this.stepIntervalMs);
    return raw >= 1 ? 1 : raw;
  }

  /**
   * Samples vehicle `slot` interpolated at `alpha` in `[0, 1]` into `out` without allocations.
   */
  sampleSlot(slot: number, alpha: number, out: InterpolatedPose): boolean {
    if (slot < 0 || slot >= this.count) return false;
    const base = slot * this.stride;
    const id = this.currBuf[base] ?? 0;
    const cx = this.currBuf[base + 1] ?? 0;
    const cy = this.currBuf[base + 2] ?? 0;
    const cux = this.currBuf[base + 3] ?? 1;
    const cuy = this.currBuf[base + 4] ?? 0;
    const cspd = this.currBuf[base + 5] ?? 0;
    const ctype = this.currBuf[base + 6] ?? 0;
    const cflags = this.stride > 7 ? (this.currBuf[base + 7] ?? 0) : 0;

    out.id = id;
    out.type = ctype;
    out.flags = cflags;

    const prevSlot = alpha < 0.999 ? this.prevIndexById.get(id) : undefined;
    if (prevSlot === undefined) {
      out.x = cx;
      out.y = cy;
      out.ux = cux;
      out.uy = cuy;
      out.speed = cspd;
      return true;
    }

    const pBase = prevSlot * this.stride;
    const px = this.prevBuf[pBase + 1] ?? cx;
    const py = this.prevBuf[pBase + 2] ?? cy;
    const dx = cx - px;
    const dy = cy - py;

    // Guard against visual streaking if a vehicle teleported across an unlikely gap
    if (dx * dx + dy * dy > 625) {
      out.x = cx;
      out.y = cy;
      out.ux = cux;
      out.uy = cuy;
      out.speed = cspd;
      return true;
    }

    const pux = this.prevBuf[pBase + 3] ?? cux;
    const puy = this.prevBuf[pBase + 4] ?? cuy;
    const pspd = this.prevBuf[pBase + 5] ?? cspd;

    out.x = px + dx * alpha;
    out.y = py + dy * alpha;
    out.speed = pspd + (cspd - pspd) * alpha;

    const ix = pux + (cux - pux) * alpha;
    const iy = puy + (cuy - puy) * alpha;
    const len = Math.sqrt(ix * ix + iy * iy);
    if (len > 0.05) {
      out.ux = ix / len;
      out.uy = iy / len;
    } else {
      out.ux = cux;
      out.uy = cuy;
    }
    return true;
  }

  sampleVehicleById(vehicleId: number, alpha: number, out: InterpolatedPose): boolean {
    const slot = this.currIndexById.get(vehicleId);
    if (slot === undefined) return false;
    return this.sampleSlot(slot, alpha, out);
  }
}
