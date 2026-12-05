import { describe, expect, it } from "vitest";
import { CAD_PACKAGE_MAX_BYTES, isCadPackageImportEnabled, sortCadPackageFiles } from "./cad-package-import";

function file(name: string, contents: string, size = contents.length): File {
  const bytes = new TextEncoder().encode(contents);
  return {
    name, size,
    slice: (start: number, end: number) => ({
      arrayBuffer: async () => bytes.slice(start, end).buffer,
      text: async () => contents.slice(start, end),
    }),
  } as unknown as File;
}

describe("CAD package selection", () => {
  it("routes ZIP and multi-product STEP, leaving a single part on the ordinary path", async () => {
    const zip = file("assembly.ZIP", "PK\u0003\u0004test");
    const step = file("assembly.step", "#1=PRODUCT('a'); #2=PRODUCT('b');");
    const part = file("part.stp", "#1=PRODUCT('a');");
    const result = await sortCadPackageFiles([zip, step, part]);
    expect(result.packages).toEqual([{ file: zip, kind: "packgo_zip" }, { file: step, kind: "step_assembly" }]);
    expect(result.others).toEqual([part]);
    expect(result.errors).toEqual([]);
  });

  it("refuses oversized packages, other archives and invalid ZIPs", async () => {
    const result = await sortCadPackageFiles([
      file("large.zip", "PK\u0003\u0004", CAD_PACKAGE_MAX_BYTES + 1),
      file("archive.rar", "data"), file("bad.zip", "wrong"),
      file("large.step", "NEXT_ASSEMBLY_USAGE_OCCURRENCE", CAD_PACKAGE_MAX_BYTES + 1),
    ]);
    expect(result.packages).toEqual([]);
    expect(result.errors).toHaveLength(4);
    expect(result.errors[0]).toContain("250 MiB");
    expect(result.errors[3]).toContain("250 MiB");
  });

  it("defaults the entry point off", () => {
    expect(isCadPackageImportEnabled("")).toBe(false);
    expect(isCadPackageImportEnabled("1")).toBe(true);
  });
});
