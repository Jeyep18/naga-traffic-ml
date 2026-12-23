/**
 * Integer-tick fixed-time traffic signal controller with an adaptive mode driven by phase requests.
 * Tracks elapsed durations in integer 0.1 s ticks to avoid floating-point boundary drift.
 */

import type { SignalLight, SignalRuntimeState, SimNode, SimSignalPhase } from "./types";

interface CompiledPhase {
  readonly phase: SimSignalPhase;
  readonly allowedSet: ReadonlySet<string>;
  readonly defaultGreenTicks: number;
  greenTicks: number;
  readonly yellowTicks: number;
  readonly allRedTicks: number;
}

interface SignalSlot {
  readonly nodeIndex: number;
  readonly nodeId: string;
  readonly phases: readonly CompiledPhase[];
  enabled: boolean;
  /** Follows requests even when the other signals run fixed times. */
  smart: boolean;
  phaseIndex: number;
  light: SignalLight;
  elapsedTicks: number;
  /** Ticks since each phase last had green. */
  readonly redTicks: number[];
  /** Phase to serve next, set by an adaptive controller. */
  requestedNextPhaseIndex: number | null;
}

export class SignalController {
  private readonly slotsByNodeIndex: Map<number, SignalSlot> = new Map();
  private readonly slotsByNodeId: Map<string, SignalSlot> = new Map();
  private readonly orderedSlots: SignalSlot[] = [];
  private readonly ticksPerSecond: number;
  /** When true, greens run until switched or until their maximum, not their configured time. */
  private adaptive = false;

  constructor(nodes: readonly SimNode[], dtSec = 0.1) {
    if (!Number.isFinite(dtSec) || dtSec !== 0.1) {
      throw new RangeError(
        `SignalController requires fixed timestep dtSec = 0.1 s (received ${dtSec}).`,
      );
    }
    this.ticksPerSecond = 10;

    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (
        !node ||
        node.control !== "signal" ||
        !node.signalConfig ||
        node.signalConfig.phases.length === 0
      ) {
        continue;
      }

      const compiled: CompiledPhase[] = node.signalConfig.phases.map((phase) => {
        const defaultGreenTicks = Math.max(1, Math.round(phase.greenSec * this.ticksPerSecond));
        return {
          phase,
          allowedSet: new Set(phase.allowedMovementIds),
          defaultGreenTicks,
          greenTicks: defaultGreenTicks,
          yellowTicks: Math.max(1, Math.round(phase.yellowSec * this.ticksPerSecond)),
          allRedTicks: Math.max(0, Math.round(phase.allRedSec * this.ticksPerSecond)),
        };
      });

      const slot: SignalSlot = {
        nodeIndex: i,
        nodeId: node.id,
        phases: compiled,
        enabled: true,
        smart: false,
        phaseIndex: 0,
        light: "green",
        elapsedTicks: 0,
        redTicks: compiled.map(() => 0),
        requestedNextPhaseIndex: null,
      };

      // Apply deterministic initial offset in integer ticks
      const offsetTicks = Math.max(
        0,
        Math.round(node.signalConfig.offsetSec * this.ticksPerSecond),
      );
      for (let t = 0; t < offsetTicks; t++) {
        this.advanceSlot(slot);
      }

      this.slotsByNodeIndex.set(i, slot);
      this.slotsByNodeId.set(node.id, slot);
      this.orderedSlots.push(slot);
    }
  }

  /** Advance all signals by one fixed simulation tick. */
  step(_dtSec?: number): void {
    for (let i = 0; i < this.orderedSlots.length; i++) {
      const slot = this.orderedSlots[i];
      if (slot && slot.enabled) this.advanceSlot(slot);
    }
  }

  private advanceSlot(slot: SignalSlot): void {
    const cur = slot.phases[slot.phaseIndex];
    if (!cur) return;

    slot.elapsedTicks += 1;
    for (let p = 0; p < slot.redTicks.length; p++) {
      const isGreen = p === slot.phaseIndex && slot.light === "green";
      slot.redTicks[p] = isGreen ? 0 : (slot.redTicks[p] ?? 0) + 1;
    }

    if (slot.light === "green") {
      if (slot.elapsedTicks >= this.greenLimitTicks(slot, cur)) {
        slot.light = "yellow";
        slot.elapsedTicks = 0;
      }
      return;
    }

    if (slot.light === "yellow") {
      if (slot.elapsedTicks >= cur.yellowTicks) {
        if (cur.allRedTicks > 0) {
          slot.light = "all_red";
          slot.elapsedTicks = 0;
        } else {
          this.switchToNextPhase(slot);
        }
      }
      return;
    }

    // all_red
    if (slot.elapsedTicks >= cur.allRedTicks) {
      this.switchToNextPhase(slot);
    }
  }

  private greenLimitTicks(slot: SignalSlot, cur: CompiledPhase): number {
    // A signal with one phase has nothing to choose, so it keeps its configured cycle
    if (!(this.adaptive || slot.smart) || slot.phases.length < 2) return cur.greenTicks;
    return Math.round(cur.phase.maxGreenSec * this.ticksPerSecond);
  }

  setAdaptive(adaptive: boolean): void {
    this.adaptive = adaptive;
  }

  setSmart(nodeId: string): void {
    const slot = this.slotsByNodeId.get(nodeId);
    if (slot) slot.smart = true;
  }

  isSmart(nodeIndex: number): boolean {
    return this.slotsByNodeIndex.get(nodeIndex)?.smart ?? false;
  }

  /** Whether any signal chooses its own phase. */
  hasSmart(): boolean {
    return this.orderedSlots.some((slot) => slot.smart);
  }

  /** Whether `requestPhaseSwitch` would accept a different phase now. */
  canSwitch(nodeIndex: number): boolean {
    const slot = this.slotsByNodeIndex.get(nodeIndex);
    const cur = slot?.phases[slot.phaseIndex];
    if (!slot || !cur || !slot.enabled || slot.light !== "green") return false;
    return slot.elapsedTicks >= Math.round(cur.phase.minGreenSec * this.ticksPerSecond);
  }

  /** Ticks since each phase last had green, or null if unsignalized or switched off. */
  getRedTicks(nodeIndex: number): readonly number[] | null {
    const slot = this.slotsByNodeIndex.get(nodeIndex);
    return slot?.enabled ? slot.redTicks : null;
  }

  private switchToNextPhase(slot: SignalSlot): void {
    const nextIdx =
      slot.requestedNextPhaseIndex !== null
        ? slot.requestedNextPhaseIndex % slot.phases.length
        : (slot.phaseIndex + 1) % slot.phases.length;
    slot.requestedNextPhaseIndex = null;
    slot.phaseIndex = nextIdx;
    slot.light = "green";
    slot.elapsedTicks = 0;
    slot.redTicks[nextIdx] = 0;
  }

  /**
   * Requests switching out of the current green phase (respecting minGreenSec).
   * Transitions safely through yellow + all_red before activating `targetPhaseIndex`.
   */
  requestPhaseSwitch(nodeIndex: number, targetPhaseIndex: number): boolean {
    const slot = this.slotsByNodeIndex.get(nodeIndex);
    if (!slot || !this.canSwitch(nodeIndex)) return false;
    if (targetPhaseIndex === slot.phaseIndex || !slot.phases[targetPhaseIndex]) return false;

    slot.requestedNextPhaseIndex = targetPhaseIndex;
    slot.light = "yellow";
    slot.elapsedTicks = 0;
    return true;
  }

  /**
   * M3 Sandbox edit: live update of a phase's green duration (clamped to `[minGreenSec, maxGreenSec]`).
   * Only changes the configured duration, so edits stay reversible: a green already past the shortened
   * duration moves to yellow + all_red on the next `step()`, and a disabled signal stays frozen.
   */
  setPhaseGreenSec(nodeId: string, phaseIndex: number, greenSec: number): boolean {
    const slot = this.slotsByNodeId.get(nodeId);
    if (!slot) return false;
    const phase = slot.phases[phaseIndex];
    if (!phase) return false;
    const minSec = Math.max(5, phase.phase.minGreenSec);
    const maxSec = Math.min(120, Math.max(minSec, phase.phase.maxGreenSec));
    const clampedSec = Math.max(minSec, Math.min(maxSec, Math.round(greenSec)));
    const nextTicks = clampedSec * this.ticksPerSecond;
    phase.greenTicks = nextTicks;
    return true;
  }

  /** M3 Sandbox edit: toggle a signalized junction active or unsignalized (yield-controlled). */
  setSignalEnabled(nodeId: string, enabled: boolean): boolean {
    const slot = this.slotsByNodeId.get(nodeId);
    if (!slot) return false;
    slot.enabled = enabled;
    return true;
  }

  /** Restores all signal phases and enabled flags back to base network defaults (for idempotent edit replay). */
  resetAllOverrides(): void {
    for (let i = 0; i < this.orderedSlots.length; i++) {
      const slot = this.orderedSlots[i];
      if (!slot) continue;
      slot.enabled = true;
      slot.smart = false;
      for (let p = 0; p < slot.phases.length; p++) {
        const ph = slot.phases[p];
        if (ph) ph.greenTicks = ph.defaultGreenTicks;
      }
    }
  }

  /** Returns effective green durations (s) for every phase of `nodeId`, or null if unsignalized. */
  getPhaseGreenSecs(nodeId: string): number[] | null {
    const slot = this.slotsByNodeId.get(nodeId);
    if (!slot) return null;
    return slot.phases.map((ph) => Math.round(ph.greenTicks / this.ticksPerSecond));
  }

  /** Returns compact deterministic configuration signature for canonical state hashing. */
  getConfigHashEntries(): number[] {
    const out: number[] = [];
    for (let i = 0; i < this.orderedSlots.length; i++) {
      const slot = this.orderedSlots[i];
      if (!slot) continue;
      out.push(slot.nodeIndex, slot.enabled ? 1 : 0);
      if (slot.smart) out.push(-1);
      for (let p = 0; p < slot.phases.length; p++) {
        out.push(slot.phases[p]?.greenTicks ?? 0);
      }
    }
    return out;
  }

  /** Returns true only when the node is in active GREEN for the given movement ID (or unsignalized/disabled). */
  isMovementGreen(nodeIndex: number, movementId: string): boolean {
    const slot = this.slotsByNodeIndex.get(nodeIndex);
    if (!slot || !slot.enabled) return true; // Unsignalized or disabled signal node
    if (slot.light !== "green") return false;
    const cur = slot.phases[slot.phaseIndex];
    return cur ? cur.allowedSet.has(movementId) : false;
  }

  getSignalState(nodeIndex: number): SignalRuntimeState | null {
    const slot = this.slotsByNodeIndex.get(nodeIndex);
    if (!slot) return null;
    const cur = slot.phases[slot.phaseIndex];
    if (!cur) return null;
    const targetTicks =
      slot.light === "green"
        ? this.greenLimitTicks(slot, cur)
        : slot.light === "yellow"
          ? cur.yellowTicks
          : cur.allRedTicks;
    return {
      nodeIndex: slot.nodeIndex,
      nodeId: slot.nodeId,
      phaseIndex: slot.phaseIndex,
      light: slot.light,
      elapsedTicks: slot.elapsedTicks,
      remainingTicks: Math.max(0, targetTicks - slot.elapsedTicks),
    };
  }

  getAllSignalStates(): SignalRuntimeState[] {
    const out: SignalRuntimeState[] = [];
    for (let i = 0; i < this.orderedSlots.length; i++) {
      const slot = this.orderedSlots[i];
      if (!slot) continue;
      const st = this.getSignalState(slot.nodeIndex);
      if (st) out.push(st);
    }
    return out;
  }
}
