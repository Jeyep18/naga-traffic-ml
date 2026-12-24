import fs from "node:fs";
import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const repoDataDir = path.resolve(import.meta.dirname, "../../data");

export const ALLOWED_DATA_FILES = new Set<string>([
  "naga-centro-magsaysay/network.json",
  "naga-centro-magsaysay/buildings.json",
  "naga-centro-magsaysay/water.json",
  "naga-centro-magsaysay/scenery.json",
]);

/**
 * Resolves a `/data/*` URL against an explicit allowlist and verifies canonical containment
 * via `realpathSync` so sibling-prefix paths (`../data-other`) and escaping symlinks are rejected.
 */
export function resolveAllowedDataFile(
  dataRootDir: string,
  reqUrl: string | undefined,
): string | null {
  if (!reqUrl?.startsWith("/data/")) return null;
  let relRaw = reqUrl.slice("/data/".length).split("?")[0] ?? "";
  try {
    relRaw = decodeURIComponent(relRaw);
  } catch {
    return null;
  }
  const normalizedRel = relRaw.replace(/\\/g, "/");
  if (!ALLOWED_DATA_FILES.has(normalizedRel)) return null;
  if (!fs.existsSync(dataRootDir)) return null;

  const canonicalRoot = fs.realpathSync(dataRootDir);
  const candidate = path.resolve(canonicalRoot, normalizedRel);
  if (!fs.existsSync(candidate)) return null;

  const canonicalFile = fs.realpathSync(candidate);
  const rootPrefix = canonicalRoot.endsWith(path.sep)
    ? canonicalRoot
    : `${canonicalRoot}${path.sep}`;
  if (!canonicalFile.startsWith(rootPrefix)) return null;
  if (!fs.statSync(canonicalFile).isFile()) return null;

  return canonicalFile;
}

/**
 * Serves only the allowlisted Naga district JSON files at `/data/*` during dev/preview
 * and copies those exact files into `dist/data/` on build.
 */
function serveRepoDataPlugin(): Plugin {
  const sendDataFile = (
    reqUrl: string | undefined,
    res: {
      statusCode: number;
      setHeader: (k: string, v: string) => void;
      end: (b: Buffer) => void;
    },
    next: () => void,
  ) => {
    const resolved = resolveAllowedDataFile(repoDataDir, reqUrl);
    if (!resolved) {
      next();
      return;
    }
    res.statusCode = 200;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache");
    res.end(fs.readFileSync(resolved));
  };

  return {
    name: "naga-serve-repo-data",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        sendDataFile(req.url, res, next);
      });
    },
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => {
        sendDataFile(req.url, res, next);
      });
    },
    writeBundle(options) {
      if (!fs.existsSync(repoDataDir)) return;
      const outDir = options.dir ?? path.resolve(import.meta.dirname, "dist");
      for (const rel of ALLOWED_DATA_FILES) {
        const safeSrc = resolveAllowedDataFile(repoDataDir, `/data/${rel}`);
        if (!safeSrc) continue;
        const dst = path.join(outDir, "data", rel);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(safeSrc, dst);
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), serveRepoDataPlugin()],
  optimizeDeps: {
    exclude: ["@naga/sim-core"],
  },
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },
  build: {
    target: "es2022",
    sourcemap: false,
    // Published at /licenses.md: the bundled packages require their notices to go with the app.
    license: { fileName: "licenses.md" },
  },
});
