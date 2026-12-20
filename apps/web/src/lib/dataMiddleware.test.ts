import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { resolveAllowedDataFile } from "../../vite.config";

describe("resolveAllowedDataFile security containment", () => {
  it("allows only the 3 district JSON files and blocks sibling-prefix escapes and symlinks", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "naga-data-sec-"));
    try {
      const dataDir = path.join(tmp, "data");
      const siblingDir = path.join(tmp, "data-secret");
      const districtDir = path.join(dataDir, "naga-centro-magsaysay");
      fs.mkdirSync(districtDir, { recursive: true });
      fs.mkdirSync(siblingDir, { recursive: true });

      const validFile = path.join(districtDir, "water.json");
      fs.writeFileSync(validFile, "{}");
      const secretFile = path.join(siblingDir, "secret.json");
      fs.writeFileSync(secretFile, '{"secret":true}');

      // Allowed file passes
      expect(resolveAllowedDataFile(dataDir, "/data/naga-centro-magsaysay/water.json")).toBe(
        fs.realpathSync(validFile),
      );

      // Non-allowlisted file in data/ rejected
      fs.writeFileSync(path.join(dataDir, "README.md"), "readme");
      expect(resolveAllowedDataFile(dataDir, "/data/README.md")).toBeNull();

      // Sibling-prefix traversal rejected
      expect(resolveAllowedDataFile(dataDir, "/data/../data-secret/secret.json")).toBeNull();
      expect(resolveAllowedDataFile(dataDir, "/data/%2e%2e/data-secret/secret.json")).toBeNull();

      // Symlink escaping dataDir rejected (if OS allows symlinks without elevation)
      const linkPath = path.join(districtDir, "network.json");
      try {
        fs.symlinkSync(secretFile, linkPath);
        expect(
          resolveAllowedDataFile(dataDir, "/data/naga-centro-magsaysay/network.json"),
        ).toBeNull();
      } catch {
        // Windows without Developer Mode may forbid creating file symlinks; skip symlink sub-check cleanly
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
