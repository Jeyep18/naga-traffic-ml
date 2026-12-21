/**
 * Integer-tick fixed-time traffic signal controller with pluggable phase override hook (M5-ready).
 * Tracks elapsed durations in integer 0.1 s ticks to avoid floating-point boundary drift.
 */

import type { SignalLight, SignalRuntimeState, SimNode, SimSignalPhase } from "./types";

interface CompiledPhase {
  readonly phase: SimSignalPhase;
  readonly allowedSet: ReadonlySet<string>;
  readonly greenTicks: number;
  readonly yellowTicks: number;
  readonly allRedTicks: number;
}

interface SignalSlot {
  readonly nodeIndex: number;
  readonly nodeId: string;
  readonly phases: readonly CompiledPhase[];
  phaseIndex: number;
  light: SignalLight;
  elapsedTicks: number;
  /** Optional external phase switch request (used by M5 RL controller). */
  requestedNextPhaseIndex: number | null;
}

export class SignalController {
  private readonly slotsByNodeIndex: Map<number, SignalSlot> = new Map();
  private readonly orderedSlots: SignalSlot[] = [];
  private readonly ticksPerSecond: number;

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

      const compiled: CompiledPhase[] = node.signalConfig.phases.map((phase) => ({
        phase,
        allowedSet: new Set(phase.allowedMovementIds),
        greenTicks: Math.max(1, Math.round(phase.greenSec * this.ticksPerSecond)),
        yellowTicks: Math.max(1, Math.round(phase.yellowSec * this.ticksPerSecond)),
        allRedTicks: Math.max(0, Math.round(phase.allRedSec * this.ticksPerSecond)),
      }));

      const slot: SignalSlot = {
        nodeIndex: i,
        nodeId: node.id,
        phases: compiled,
        phaseIndex: 0,
        light: "green",
        elapsedTicks: 0,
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
      this.orderedSlots.push(slot);
    }
  }

  /** Advance all signals by one fixed simulation tick. */
  step(_dtSec?: number): void {
    for (let i = 0; i < this.orderedSlots.length; i++) {
      const slot = this.orderedSlots[i];
      if (slot) this.advanceSlot(slot);
    }
  }

  private advanceSlot(slot: SignalSlot): void {
    const cur = slot.phases[slot.phaseIndex];
    if (!cur) return;

    slot.elapsedTicks += 1;

    if (slot.light === "green") {
      if (slot.elapsedTicks >= cur.greenTicks) {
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

  private switchToNextPhase(slot: SignalSlot): void {
    const nextIdx =
      slot.requestedNextPhaseIndex !== null
        ? slot.requestedNextPhaseIndex % slot.phases.length
        : (slot.phaseIndex + 1) % slot.phases.length;
    slot.requestedNextPhaseIndex = null;
    slot.phaseIndex = nextIdx;
    slot.light = "green";
    slot.elapsedTicks = 0;
  }

  /**
   * M5 RL hook: request switching out of the current green phase (respecting minGreenSec).
   * Transitions safely through yellow + all_red before activating `targetPhaseIndex`.
   */
  requestPhaseSwitch(nodeIndex: number, targetPhaseIndex: number): boolean {
    const slot = this.slotsByNodeIndex.get(nodeIndex);
    if (!slot || slot.light !== "green") return false;
    const cur = slot.phases[slot.phaseIndex];
    if (!cur) return false;
    const minGreenTicks = Math.round(cur.phase.minGreenSec * this.ticksPerSecond);
    if (slot.elapsedTicks < minGreenTicks) return false;
    const normalizedTarget = targetPhaseIndex % slot.phases.length;
    if (normalizedTarget === slot.phaseIndex) return false;

    slot.requestedNextPhaseIndex = normalizedTarget;
    slot.light = "yellow";
    slot.elapsedTicks = 0;
    return true;
  }

  /** Returns true only when the node is in active GREEN for the given movement ID. */
  isMovementGreen(nodeIndex: number, movementId: string): boolean {
    const slot = this.slotsByNodeIndex.get(nodeIndex);
    if (!slot) return true; // Unsignalized node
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
        ? cur.greenTicks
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
