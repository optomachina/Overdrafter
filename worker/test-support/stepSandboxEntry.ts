import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build } from "vite";

let built: Promise<string> | null = null;

/**
 * The sandbox child, bundled to plain JavaScript. Tests run the TypeScript sources in-process, but a
 * child process has no TypeScript loader, so it gets the same code bundled once per test run.
 */
export function stepSandboxEntry(): Promise<string> {
  built ??= (async () => {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "step-sandbox-"));
    await build({
      configFile: false,
      logLevel: "silent",
      build: {
        ssr: path.resolve(__dirname, "../src/cad-import/step-sandbox-child.ts"),
        outDir,
        emptyOutDir: false,
        target: "node20",
        minify: false,
        rollupOptions: { output: { format: "es", entryFileNames: "step-sandbox-child.mjs" } },
      },
    });
    return path.join(outDir, "step-sandbox-child.mjs");
  })();
  return built;
}
