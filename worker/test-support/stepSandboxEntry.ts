import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { build } from "vite";

const built = new Map<string, Promise<string>>();

/** Bundles one TypeScript entry to a plain JavaScript file alone in its own temporary directory. */
function bundle(source: string, fileName: string): Promise<string> {
  let result = built.get(source);
  if (!result) {
    result = (async () => {
      const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "step-sandbox-"));
      await build({
        configFile: false,
        logLevel: "silent",
        build: {
          ssr: source,
          outDir,
          emptyOutDir: false,
          target: "node20",
          minify: false,
          rollupOptions: { output: { format: "es", entryFileNames: fileName } },
        },
      });
      return path.join(outDir, fileName);
    })();
    built.set(source, result);
  }
  return result;
}

/**
 * The sandbox child, bundled to plain JavaScript. Tests run the TypeScript sources in-process, but a
 * child process has no TypeScript loader, so it gets the same code bundled once per test run.
 */
export function stepSandboxEntry(): Promise<string> {
  return bundle(path.resolve(__dirname, "../src/cad-import/step-sandbox-child.ts"), "step-sandbox-child.mjs");
}

/** A child that runs the real lockdown, then tries what the sandbox must refuse (stepSandboxHostileChild.ts). */
export function stepSandboxHostileEntry(): Promise<string> {
  return bundle(path.resolve(__dirname, "stepSandboxHostileChild.ts"), "step-sandbox-hostile-child.mjs");
}
