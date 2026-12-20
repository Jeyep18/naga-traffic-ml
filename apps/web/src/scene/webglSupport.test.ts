import { describe, expect, it, vi } from "vitest";

import { isWebGL2Available } from "./webglSupport";

describe("isWebGL2Available", () => {
  it("returns false when only WebGL 1 is supported (Three.js requires WebGL 2)", () => {
    const fakeDoc = {
      createElement: () => ({
        getContext: (id: string) => (id === "webgl" ? {} : null),
      }),
    } as unknown as Document;

    expect(isWebGL2Available(fakeDoc)).toBe(false);
  });

  it("returns true and releases probe context when WebGL 2 is supported", () => {
    const loseContext = vi.fn();
    const fakeDoc = {
      createElement: () => ({
        getContext: (id: string) =>
          id === "webgl2"
            ? {
                getExtension: () => ({ loseContext }),
              }
            : null,
      }),
    } as unknown as Document;

    expect(isWebGL2Available(fakeDoc)).toBe(true);
    expect(loseContext).toHaveBeenCalledOnce();
  });
});
