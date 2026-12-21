/**
 * Deterministic 32-bit seeded PRNG (Mulberry32).
 * Uses only 32-bit integer arithmetic so outputs match bit-for-bit across all JS engines.
 */
export class SeededRng {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  /** Returns the current unsigned 32-bit internal state (for determinism hashing). */
  getState(): number {
    return this.state >>> 0;
  }

  /** Returns an unsigned 32-bit integer in [0, 2^32 - 1]. */
  nextUint32(): number {
    this.state = (this.state + 0x6d2b79f5) | 0;
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (t ^ (t >>> 14)) >>> 0;
  }

  /** Returns a float in [0, 1). */
  nextFloat(): number {
    return this.nextUint32() / 4294967296;
  }

  /** Returns an integer in [0, maxExclusive - 1]. */
  nextInt(maxExclusive: number): number {
    if (maxExclusive <= 1) return 0;
    return this.nextUint32() % maxExclusive;
  }

  /** Picks an index proportional to strictly non-negative weights. */
  pickWeightedIndex(weights: readonly number[], totalWeight: number): number {
    if (weights.length === 0) return -1;
    if (totalWeight <= 0) return this.nextInt(weights.length);
    const target = this.nextFloat() * totalWeight;
    let acc = 0;
    for (let i = 0; i < weights.length; i++) {
      acc += weights[i] ?? 0;
      if (target < acc) return i;
    }
    return weights.length - 1;
  }
}
