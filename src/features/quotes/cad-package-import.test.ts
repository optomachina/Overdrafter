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
    const step = file("assembly.step", "DATA;#1=PRODUCT('a'); #2=PRODUCT('b'); #3=NEXT_ASSEMBLY_USAGE_OCCURRENCE(); ENDSEC;");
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
      file("large.step", "DATA;#1=PRODUCT();#2=PRODUCT();#3=NEXT_ASSEMBLY_USAGE_OCCURRENCE();ENDSEC;", CAD_PACKAGE_MAX_BYTES + 1),
    ]);
    expect(result.packages).toEqual([]);
    expect(result.errors).toHaveLength(4);
    expect(result.errors[0]).toContain("250 MiB");
    expect(result.errors[3]).toContain("250 MiB");
  });

  it("recognizes lowercase DATA entities but ignores keywords in comments and escaped strings", async () => {
    const assembly = file("assembly.step", "DATA; #1=product(); #2=product_definition(); #3=next_assembly_usage_occurrence(); ENDSEC;");
    const part = file("part.step", "DATA; #1=PRODUCT('it''s #2=PRODUCT(); #3=NEXT_ASSEMBLY_USAGE_OCCURRENCE()'); /* #4=PRODUCT(); #5=NEXT_ASSEMBLY_USAGE_OCCURRENCE(); */ ENDSEC;");
    const result = await sortCadPackageFiles([assembly, part]);
    expect(result.packages).toEqual([{ file: assembly, kind: "step_assembly" }]);
    expect(result.others).toEqual([part]);
  });

  it("requires complete entity tokens in the DATA section", async () => {
    const inputs = [
      file("header.step", "HEADER;#1=PRODUCT();#2=PRODUCT();#3=NEXT_ASSEMBLY_USAGE_OCCURRENCE();ENDSEC;DATA;ENDSEC;"),
      file("complex-header.step", "HEADER;#1=(NEXT_ASSEMBLY_USAGE_OCCURRENCE());ENDSEC;DATA;#2=PRODUCT();ENDSEC;"),
      file("suffix.step", "DATA;#1=PRODUCT();#2=PRODUCT_DEFINITION_FORMATION();ENDSEC;"),
      file("nested.step", "DATA;#1=(OTHER(NEXT_ASSEMBLY_USAGE_OCCURRENCE()));ENDSEC;"),
    ];
    expect((await sortCadPackageFiles(inputs)).others).toEqual(inputs);
  });

  it("routes multiple products and complex usage independently, but keeps a single product ordinary", async () => {
    const products = file("products.step", "DATA;#1=PRODUCT();#2=PRODUCT();ENDSEC;");
    const usage = file("usage.step", `DATA;#1=(OTHER(${'1,'.repeat(300)}1) NEXT_ASSEMBLY_USAGE_OCCURRENCE${" ".repeat(100)}());ENDSEC;`);
    const part = file("part.step", "DATA;#1=PRODUCT();ENDSEC;");
    const result = await sortCadPackageFiles([products, usage, part]);
    expect(result.packages).toEqual([{ file: products, kind: "step_assembly" }, { file: usage, kind: "step_assembly" }]);
    expect(result.others).toEqual([part]);
  });

  it("uses the package limit message for oversized multi-product STEP without a usage", async () => {
    const result = await sortCadPackageFiles([file("large.step", "DATA;#1=PRODUCT();#2=PRODUCT();ENDSEC;", CAD_PACKAGE_MAX_BYTES + 1)]);
    expect(result.errors).toEqual([expect.stringContaining("250 MiB")]);
    expect(result.others).toEqual([]);
  });

  it("uses the package limit message for oversized complex usage", async () => {
    const result = await sortCadPackageFiles([file("large.step", "DATA;#1=(NEXT_ASSEMBLY_USAGE_OCCURRENCE());ENDSEC;", CAD_PACKAGE_MAX_BYTES + 1)]);
    expect(result.errors).toEqual([expect.stringContaining("250 MiB")]);
    expect(result.others).toEqual([]);
  });

  it("handles comment and string delimiters across chunk boundaries", async () => {
    const prefix = "DATA;#1=PRODUCT('" + "a".repeat(1024 * 1024 - 17);
    const body = prefix + "'' #9=NEXT_ASSEMBLY_USAGE_OCCURRENCE()');ENDSEC;";
    const result = await sortCadPackageFiles([file("part.step", body)]);
    expect(result.packages).toHaveLength(0);
  });

  it("defaults the entry point off", () => {
    expect(isCadPackageImportEnabled("")).toBe(false);
    expect(isCadPackageImportEnabled("1")).toBe(true);
  });
});
