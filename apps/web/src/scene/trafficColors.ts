import * as THREE from "three";

/**
 * Congestion ramp from free flow to gridlock. Hue and lightness both change along it, so it stays
 * readable with red-green color blindness. The legend uses the same stops.
 */
export const TRAFFIC_RAMP = [
  { at: 0.2, hex: "#2a9da8", label: "Free" },
  { at: 0.45, hex: "#f2c230", label: "Slow" },
  { at: 0.68, hex: "#e4641e", label: "Heavy" },
  { at: 0.88, hex: "#a3195b", label: "Jam" },
] as const;

export const TRAFFIC_TEXTURE_WIDTH = 64;

/** How quickly the shown level follows the measured one. */
const LEVEL_SEC = 3;
const APPEAR_SEC = 0.7;
/** Empty roads keep their color this long, so gaps between vehicles do not make the map pulse. */
const HOLD_SEC = 12;
const FADE_SEC = 4;

/**
 * Turns the 4 Hz per-road congestion snapshots into steady colors. The raw value drops to zero
 * whenever a road is empty for a moment, which used to flash roads on and off.
 */
export class TrafficColorSmoother {
  /** RGBA per slot: level, opacity, unused, unused. */
  readonly data: Float32Array;
  private readonly target: Float32Array;
  private readonly emptySec: Float32Array;

  constructor(
    readonly slotCount: number,
    readonly textureHeight = Math.ceil(slotCount / TRAFFIC_TEXTURE_WIDTH),
  ) {
    this.data = new Float32Array(TRAFFIC_TEXTURE_WIDTH * textureHeight * 4);
    this.target = new Float32Array(slotCount);
    this.emptySec = new Float32Array(slotCount).fill(1e3);
  }

  /** Junction slots follow the roads and show the average of the busy roads that meet there. */
  setTargets(congestion: Uint8Array, junctionEdges: readonly (readonly number[])[] = []): void {
    const roads = this.slotCount - junctionEdges.length;
    for (let i = 0; i < roads; i++) this.target[i] = (congestion[i] ?? 0) / 255;
    junctionEdges.forEach((edges, j) => {
      let sum = 0;
      let busy = 0;
      for (const e of edges) {
        const level = congestion[e] ?? 0;
        if (level === 0) continue;
        sum += level;
        busy++;
      }
      this.target[roads + j] = busy > 0 ? sum / busy / 255 : 0;
    });
  }

  /** Drop all colors at once, for a simulation reset. */
  clear(): void {
    this.data.fill(0);
    this.target.fill(0);
    this.emptySec.fill(1e3);
  }

  step(dt: number): void {
    const levelK = 1 - Math.exp(-dt / LEVEL_SEC);
    const inK = 1 - Math.exp(-dt / APPEAR_SEC);
    const outK = 1 - Math.exp(-dt / FADE_SEC);
    for (let i = 0; i < this.slotCount; i++) {
      const target = this.target[i] ?? 0;
      const level = this.data[i * 4] ?? 0;
      const opacity = this.data[i * 4 + 1] ?? 0;
      if (target > 0) {
        this.emptySec[i] = 0;
        // A road that was not showing starts at the measured color instead of sweeping up to it.
        this.data[i * 4] = opacity < 0.02 ? target : level + (target - level) * levelK;
        this.data[i * 4 + 1] = opacity + (1 - opacity) * inK;
      } else {
        const empty = (this.emptySec[i] ?? 0) + dt;
        this.emptySec[i] = empty;
        if (empty > HOLD_SEC && opacity > 0) {
          this.data[i * 4 + 1] = opacity < 0.004 ? 0 : opacity * (1 - outK);
        }
      }
    }
  }
}

export function trafficRampGlsl(): string {
  const c = TRAFFIC_RAMP.map((s) => {
    const col = new THREE.Color(s.hex);
    return `vec3(${col.r.toFixed(4)}, ${col.g.toFixed(4)}, ${col.b.toFixed(4)})`;
  });
  return `vec3 trafficRamp(float x) {
  vec3 c = mix(${c[0]}, ${c[1]}, smoothstep(${TRAFFIC_RAMP[0].at}, ${TRAFFIC_RAMP[1].at}, x));
  c = mix(c, ${c[2]}, smoothstep(${TRAFFIC_RAMP[1].at}, ${TRAFFIC_RAMP[2].at}, x));
  return mix(c, ${c[3]}, smoothstep(${TRAFFIC_RAMP[2].at}, ${TRAFFIC_RAMP[3].at}, x));
}`;
}
