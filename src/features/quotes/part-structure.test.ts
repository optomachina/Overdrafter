import { describe, expect, it } from "vitest";
import { findNativeAssemblyFile, isAssemblyPart } from "./part-structure";

describe("isAssemblyPart", () => {
  it("treats a STEP whose import root is an assembly as an assembly", () => {
    expect(isAssemblyPart({ importedRootKind: "assembly", fileNames: ["Synthetic gearbox.step"] })).toBe(true);
  });

  it("treats a single-product STEP as a part", () => {
    expect(isAssemblyPart({ importedRootKind: "part", fileNames: ["Synthetic bracket.step"] })).toBe(false);
    expect(isAssemblyPart({ fileNames: ["Synthetic bracket.stp"] })).toBe(false);
  });

  it("falls back to a native assembly file name only when nothing was imported", () => {
    expect(isAssemblyPart({ fileNames: ["Synthetic gearbox.SLDASM", "Synthetic gearbox.step"] })).toBe(true);
    expect(isAssemblyPart({ importedRootKind: null, fileNames: ["Synthetic gearbox.asm"] })).toBe(true);
    expect(isAssemblyPart({ importedRootKind: "assembly", fileNames: ["Synthetic gearbox.SLDASM"] })).toBe(true);
    expect(isAssemblyPart({})).toBe(false);
  });

  it("lets the imported structure win over a misleading file name", () => {
    expect(isAssemblyPart({ importedRootKind: "part", fileNames: ["Synthetic single.SLDASM"] })).toBe(false);
  });
});

describe("findNativeAssemblyFile", () => {
  it("picks the native assembly file, not a STEP", () => {
    const files = [{ id: "step", original_name: "Synthetic gearbox.step" }, { id: "native", original_name: "Synthetic gearbox.SLDASM" }];
    expect(findNativeAssemblyFile(files)?.id).toBe("native");
    expect(findNativeAssemblyFile([files[0]])).toBeUndefined();
    expect(findNativeAssemblyFile(undefined)).toBeUndefined();
  });
});

describe("STEP structure precedence", () => {
  it("classifies scans before extensions and imports before scans", () => {
    expect(isAssemblyPart({ fileNames: ["synthetic.step"], stepStructures: ["assembly"] })).toBe(true);
    expect(isAssemblyPart({ fileNames: ["synthetic.step"], stepStructures: ["part"] })).toBe(false);
    expect(isAssemblyPart({ fileNames: ["synthetic.SLDASM"], stepStructures: [null] })).toBe(true);
    expect(isAssemblyPart({ importedRootKind: "part", stepStructures: ["assembly"] })).toBe(false);
    expect(isAssemblyPart({ importedRootKind: "assembly", stepStructures: ["part"] })).toBe(true);
    expect(isAssemblyPart({ fileNames: ["synthetic.SLDASM"], stepStructures: ["part"] })).toBe(true);
    expect(isAssemblyPart({ fileNames: ["synthetic.step"], stepStructures: [null] })).toBe(false);
  });
});
