// Static imports only: a dynamic import() here would make Vite code-split the
// worker, which its default IIFE worker format does not support.
import occtImportJsFactory from "occt-import-js";
import occtWasmUrl from "occt-import-js/dist/occt-import-js.wasm?url";

let occtModulePromise: ReturnType<typeof occtImportJsFactory> | null = null;

function getOcct() {
  occtModulePromise ??= occtImportJsFactory({
    locateFile: (path) => (path.endsWith(".wasm") ? occtWasmUrl : path),
  });
  return occtModulePromise;
}

self.onmessage = async (event: MessageEvent<ArrayBuffer>) => {
  try {
    const occt = await getOcct();
    const result = occt.ReadStepFile(new Uint8Array(event.data), {
      linearUnit: "millimeter",
      linearDeflectionType: "bounding_box_ratio",
      linearDeflection: 0.0025,
      angularDeflection: 0.35,
    });
    if (!result.success || !result.meshes.length) throw new Error("STEP parse failed");
    self.postMessage({ result });
  } catch {
    self.postMessage({ error: true });
  }
};
