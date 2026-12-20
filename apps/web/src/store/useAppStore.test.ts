import { describe, expect, it } from "vitest";

import { NAGA_LANDMARKS, useAppStore } from "./useAppStore";

describe("useAppStore held-control cleanup and instant keyboard commands", () => {
  it("clears held D-pad movement when switching camera mode or jumping landmarks", () => {
    const s = useAppStore.getState();
    s.setCameraMode("street");
    s.setHeldMove(1, -1);
    expect(useAppStore.getState().heldMove).toEqual({ forward: 1, right: -1 });

    // Switching back to overview must immediately clear heldMove
    useAppStore.getState().setCameraMode("overview", true);
    expect(useAppStore.getState().heldMove).toEqual({ forward: 0, right: 0 });
    expect(useAppStore.getState().cameraCommand.instant).toBe(true);

    // Landmark jump and reset must also clear heldMove
    const plaza = NAGA_LANDMARKS[1];
    expect(plaza).toBeDefined();
    if (!plaza) return;
    useAppStore.getState().setHeldMove(0, 1);
    useAppStore.getState().jumpToPreset(plaza);
    expect(useAppStore.getState().heldMove).toEqual({ forward: 0, right: 0 });

    useAppStore.getState().setHeldMove(-1, 0);
    useAppStore.getState().resetCamera(true);
    expect(useAppStore.getState().heldMove).toEqual({ forward: 0, right: 0 });
    expect(useAppStore.getState().cameraCommand.instant).toBe(true);
  });
});
