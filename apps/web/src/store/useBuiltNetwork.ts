import { applyBuildEdits, buildKey } from "@naga/sim-core";
import { useMemo } from "react";

import type { NetworkFile } from "@/data/schemas";
import { useAppStore } from "@/store/useAppStore";

/** The map with the lights and crosswalks the person added. Only changes when one of those does. */
export function useBuiltNetwork(network: NetworkFile): NetworkFile {
  const key = useAppStore((s) => buildKey(s.sandboxEdits));
  return useMemo(
    () => (key === "" ? network : applyBuildEdits(network, useAppStore.getState().sandboxEdits)),
    [network, key],
  );
}
