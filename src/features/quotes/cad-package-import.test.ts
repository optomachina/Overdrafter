import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import {
  lexingPackageCases,
  PADDED_STEP_CASES,
  withUnreferencedProduct,
  WORKER_STEP_FIXTURE_ROUTES,
} from "../../../shared/cad-import/step-classification-fixtures";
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

function zipFile(names: string[]): File {
  const encoder = new TextEncoder();
  const encoded = names.map((name) => encoder.encode(name));
  const centralSize = encoded.reduce((size, name) => size + 46 + name.length, 0);
  const bytes = new Uint8Array(4 + centralSize + 22);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x04034b50, true);
  let pos = 4;
  for (const name of encoded) {
    view.setUint32(pos, 0x02014b50, true);
    view.setUint16(pos + 28, name.length, true);
    bytes.set(name, pos + 46);
    pos += 46 + name.length;
  }
  view.setUint32(pos, 0x06054b50, true);
  view.setUint16(pos + 8, names.length, true);
  view.setUint16(pos + 10, names.length, true);
  view.setUint32(pos + 12, centralSize, true);
  view.setUint32(pos + 16, 4, true);
  return { name: "package.zip", size: bytes.length, slice: (start: number, end?: number) => ({ arrayBuffer: async () => bytes.slice(start, end).buffer }) } as unknown as File;
}

describe("CAD package selection", () => {
  it("refuses a zip without SOLIDWORKS members and ignores Mac metadata", async () => {
    const empty = zipFile(["readme.txt", "__MACOSX/Plate.SLDPRT", "folder/._Top.SLDASM"]);
    expect((await sortCadPackageFiles([empty])).errors[0]).toContain("has no SOLIDWORKS parts or assemblies");
    const valid = zipFile(["../folder/Top.SLDASM"]);
    expect((await sortCadPackageFiles([valid])).packages).toEqual([{ file: valid, kind: "packgo_zip" }]);
  });
  it("merges definitions referring to the same product, even when references follow definitions", async () => {
    const make = (secondProduct: boolean) => file("part.step", `DATA;
      #3=PRODUCT_DEFINITION('','',#2,#9); #6=PRODUCT_DEFINITION('','',#5,#9);
      #2=PRODUCT_DEFINITION_FORMATION('','',#1); #5=PRODUCT_DEFINITION_FORMATION('','',#${secondProduct ? 4 : 1});
      #1=PRODUCT('a','A','',()); ${secondProduct ? "#4=PRODUCT('b','B','',());" : ""} ENDSEC;`);
    const single = make(false);
    const multiple = make(true);
    expect((await sortCadPackageFiles([single])).others).toEqual([single]);
    expect((await sortCadPackageFiles([multiple])).packages).toEqual([{ file: multiple, kind: "step_assembly" }]);
  });

  it("resolves product references in complex entities after long unrelated parts", async () => {
    const padding = "1,".repeat(300);
    const step = file("part.step", `DATA;#1=PRODUCT();
      #2=(OTHER(${padding}1) PRODUCT_DEFINITION_FORMATION('','',#1));
      #3=(OTHER(${padding}1) PRODUCT_DEFINITION('','',#2,#9));
      #4=(OTHER(${padding}1) PRODUCT_DEFINITION('','',#2,#9));ENDSEC;`);
    expect((await sortCadPackageFiles([step])).others).toEqual([step]);
  });

  it("resolves a definition whose formation reference sits past 512 characters", async () => {
    const description = "x".repeat(600);
    const padding = " \n".repeat(400);
    const make = (secondProduct: boolean) => file("padded.step", `DATA;
      #1=PRODUCT('a','A','',()); ${secondProduct ? "#4=PRODUCT('b','B','',());" : ""}
      #2=PRODUCT_DEFINITION_FORMATION('','${description}',${padding}#1);
      #5=PRODUCT_DEFINITION_FORMATION('',${padding}'${description}',${padding}#${secondProduct ? 4 : 1});
      #3=PRODUCT_DEFINITION('design','${description}',${padding}#2,#9);
      #6=(OTHER(${"1,".repeat(300)}1) PRODUCT_DEFINITION('design',${padding}'${description}',${padding}#5,#9));
      ENDSEC;`);
    const single = make(false);
    const multiple = make(true);
    expect((await sortCadPackageFiles([single])).others).toEqual([single]);
    expect((await sortCadPackageFiles([multiple])).packages).toEqual([{ file: multiple, kind: "step_assembly" }]);
  });

  it("reads references across scan slices without truncating the statement", async () => {
    const padding = " ".repeat(1024 * 1024);
    const step = file("sliced.step", `DATA;#1=PRODUCT('a','A','',());#2=PRODUCT_DEFINITION_FORMATION('','',#1);
      #3=PRODUCT_DEFINITION('design','',${padding}#2,#9);#4=PRODUCT_DEFINITION('design','',${padding}#2,#9);ENDSEC;`);
    expect((await sortCadPackageFiles([step])).others).toEqual([step]);
  });

  // The worker asserts the same shared table in worker/src/cad-import/step-classification-fixtures.test.ts.
  it("keeps each padded shared fixture's route", async () => {
    for (const { name, fixture, transform, route } of PADDED_STEP_CASES) {
      const contents = transform(readFileSync(`worker/src/cad-import/fixtures/${fixture}`, "utf8"));
      const result = await sortCadPackageFiles([file(`${name}.step`, contents)]);
      expect({ name, route: result.packages.length > 0 ? "package" : "ordinary" }).toEqual({ name, route });
    }
  });

  it("never reads an oversized STEP", async () => {
    const slice = vi.fn(() => { throw new Error("oversized file read"); });
    const oversized = { name: "large.step", size: CAD_PACKAGE_MAX_BYTES + 1, slice } as unknown as File;
    expect((await sortCadPackageFiles([oversized])).errors[0]).toContain("250 MiB");
    expect(slice).not.toHaveBeenCalled();
  });

  it("yields between STEP slices", async () => {
    let yielded = false;
    const step = file("large.step", "DATA;/*" + "x".repeat(1024 * 1024 + 1) + "*/ENDSEC;");
    setTimeout(() => { yielded = true; }, 0);
    await sortCadPackageFiles([step]);
    expect(yielded).toBe(true);
  });
  it("keeps a real-shaped single product and its definition on the ordinary path", async () => {
    const part = file("part.step", `ISO-10303-21;HEADER;ENDSEC;DATA;
      #1=PRODUCT('part','Part','',());
      #2=PRODUCT_DEFINITION_FORMATION('','',#1);
      #3=PRODUCT_DEFINITION('design','',#2,#4);
      #5=SHAPE_REPRESENTATION('',(),#6);
      ENDSEC;END-ISO-10303-21;`);
    const result = await sortCadPackageFiles([part]);
    expect(result.others).toEqual([part]);
    expect(result.packages).toEqual([]);
  });

  it("routes two complex product definitions without assembly usage", async () => {
    const step = file("complex.step", `DATA;
      #1=(PRODUCT_DEFINITION('design','',#3,#4) OTHER());
      #2=(OTHER() PRODUCT_DEFINITION('design','',#5,#4));
      ENDSEC;`);
    expect((await sortCadPackageFiles([step])).packages).toEqual([{ file: step, kind: "step_assembly" }]);
  });

  it("routes two products with definitions and no assembly usage", async () => {
    const step = file("set.step", `DATA;
      #1=PRODUCT('a','A','',()); #2=PRODUCT_DEFINITION_FORMATION('','',#1);
      #3=PRODUCT_DEFINITION('design','',#2,#9);
      #4=PRODUCT('b','B','',()); #5=PRODUCT_DEFINITION_FORMATION('','',#4);
      #6=PRODUCT_DEFINITION('design','',#5,#9);
      ENDSEC;`);
    expect((await sortCadPackageFiles([step])).packages).toEqual([{ file: step, kind: "step_assembly" }]);
  });

  it("counts complex products and deduplicates types within an entity", async () => {
    const products = file("products.step", `DATA;#1=(OTHER() PRODUCT('a','A','',()));#2=(PRODUCT('b','B','',()) OTHER());
      #3=PRODUCT_DEFINITION_FORMATION('','',#1);#4=PRODUCT_DEFINITION_FORMATION('','',#2);
      #5=PRODUCT_DEFINITION('design','',#3,#9);#6=PRODUCT_DEFINITION('design','',#4,#9);ENDSEC;`);
    const single = file("single.step", "DATA;#1=(PRODUCT() PRODUCT() PRODUCT_DEFINITION() PRODUCT_DEFINITION_WITH_ASSOCIATED_DOCUMENTS());ENDSEC;");
    const result = await sortCadPackageFiles([products, single]);
    expect(result.packages).toEqual([{ file: products, kind: "step_assembly" }]);
    expect(result.others).toEqual([single]);
  });

  // The worker asserts the same shared table in worker/src/cad-import/step-classification-fixtures.test.ts.
  it("routes the worker's single-part and assembly STEP fixtures as the shared table says", async () => {
    for (const [name, route] of Object.entries(WORKER_STEP_FIXTURE_ROUTES)) {
      const contents = readFileSync(`worker/src/cad-import/fixtures/${name}`, "utf8");
      const result = await sortCadPackageFiles([file(name, contents)]);
      expect({ name, route: result.packages.length > 0 ? "package" : "ordinary" }).toEqual({ name, route });
    }
  });

  it("keeps a STEP ordinary when its second product has no product definition", async () => {
    const inline = file("extra.step", `DATA;
      #1=PRODUCT('a','A','',()); #2=PRODUCT_DEFINITION_FORMATION('','',#1);
      #3=PRODUCT_DEFINITION('design','',#2,#9);
      #4=PRODUCT('b','B','',());
      ENDSEC;`);
    const flat = readFileSync("worker/src/cad-import/fixtures/flat-multibody.step", "utf8");
    const fixture = file("flat-extra.step", withUnreferencedProduct(flat));
    const result = await sortCadPackageFiles([inline, fixture]);
    expect(result.packages).toEqual([]);
    expect(result.others).toEqual([inline, fixture]);
    const assembly = readFileSync("worker/src/cad-import/fixtures/frame-assembly.step", "utf8");
    expect((await sortCadPackageFiles([file("frame.step", withUnreferencedProduct(assembly))])).packages).toHaveLength(1);
  });

  it("keeps two products without any definition ordinary", async () => {
    const step = file("bare.step", "DATA;#1=PRODUCT('a','A','',());#2=PRODUCT('b','B','',());ENDSEC;");
    expect((await sortCadPackageFiles([step])).others).toEqual([step]);
  });

  it("mirrors the worker's 250 MiB source cap", () => {
    const source = readFileSync("worker/src/cad-import/limits.ts", "utf8");
    const expression = /export const CAD_IMPORT_MAX_SOURCE_BYTES = ([\d\s*]+);/.exec(source)?.[1];
    expect(expression).toBeDefined();
    const workerBytes = expression!.split("*").reduce((product, factor) => product * Number(factor.trim()), 1);
    expect(CAD_PACKAGE_MAX_BYTES).toBe(workerBytes);
    expect(CAD_PACKAGE_MAX_BYTES).toBe(250 * 1024 * 1024);
  });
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
    const products = file("products.step", `DATA;#1=PRODUCT('a','A','',());#2=PRODUCT('b','B','',());
      #3=PRODUCT_DEFINITION_FORMATION('','',#1);#4=PRODUCT_DEFINITION_FORMATION('','',#2);
      #5=PRODUCT_DEFINITION('design','',#3,#9);#6=PRODUCT_DEFINITION('design','',#4,#9);ENDSEC;`);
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

  it("ignores entity-like text inside binary, enumerations, and signature sections", async () => {
    const binary = file("binary.step", `DATA;#1=(OTHER(";#9=PRODUCT();/*") .PRODUCT());ENDSEC;SIGNATURE;DATA;#8=PRODUCT();#9=PRODUCT();ENDSEC;`);
    expect((await sortCadPackageFiles([binary])).others).toEqual([binary]);
  });

  it("handles comment and string delimiters across chunk boundaries", async () => {
    const prefix = "DATA;#1=PRODUCT('" + "a".repeat(1024 * 1024 - 17);
    const body = prefix + "'' #9=NEXT_ASSEMBLY_USAGE_OCCURRENCE()');ENDSEC;";
    const result = await sortCadPackageFiles([file("part.step", body)]);
    expect(result.packages).toHaveLength(0);
  });

  // The worker indexes two products and two definitions in each case (shared fixtures).
  it("routes the shared edition-3 and literal lexing cases as packages, across slices", async () => {
    for (const { name, text } of lexingPackageCases()) {
      expect({ name, packages: (await sortCadPackageFiles([file(name, text)])).packages.length }).toEqual({ name, packages: 1 });
    }
  });

  it("defaults the entry point off", () => {
    expect(isCadPackageImportEnabled("")).toBe(false);
    expect(isCadPackageImportEnabled("1")).toBe(true);
  });
});
