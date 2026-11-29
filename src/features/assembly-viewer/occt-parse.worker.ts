import { getOcctImportModule } from "@/lib/occt-import";
self.onmessage = async (event: MessageEvent<ArrayBuffer>) => {
  try {
    const occt = await getOcctImportModule();
    const result = occt.ReadStepFile(new Uint8Array(event.data), { linearUnit: "millimeter", linearDeflectionType: "bounding_box_ratio", linearDeflection: 0.0025, angularDeflection: 0.35 });
    if (!result.success || !result.meshes.length)
      throw new Error("STEP parse failed");
    self.postMessage({ result });
  }
  catch {
    self.postMessage({ error: true });
  }
};
