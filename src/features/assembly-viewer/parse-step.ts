import type { OcctReadResult } from "occt-import-js";
import { loadCadPreview, type CadPreviewSource } from "@/lib/cad-preview";
export function parseStepInWorker(bytes: Uint8Array): Promise<OcctReadResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./occt-parse.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (event: MessageEvent<{
      result?: OcctReadResult;
      error?: boolean;
    }>) => {
      worker.terminate();
      if (event.data.result)
        resolve(event.data.result);
      else
        reject(new Error("STEP parse failed"));
    };
    worker.onerror = () => {
      worker.terminate();
      reject(new Error("STEP worker failed"));
    };
    const copy = new Uint8Array(bytes);
    worker.postMessage(copy.buffer, [copy.buffer]);
  });
}
const cache = new Map<string, Promise<OcctReadResult>>();
export function loadAssembly(source: CadPreviewSource): Promise<OcctReadResult> {
  const existing = cache.get(source.cacheKey);
  if (existing !== undefined)
    return existing;
  const pending = (async () => {
    try {
      if (typeof Worker === "undefined")
        throw new Error("Worker unavailable");
      return await parseStepInWorker(await source.loadStepBuffer());
    }
    catch {
      return loadCadPreview(source);
    }
  })().catch((error) => {
    cache.delete(source.cacheKey);
    throw error;
  });
  cache.set(source.cacheKey, pending);
  return pending;
}
