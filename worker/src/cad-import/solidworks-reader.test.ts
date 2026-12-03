import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  appXml,
  buildSwContainer,
  buildSwRecord,
  componentTreeXml,
  coreXml,
  keywordsXml,
  propertiesXml,
  tinyPng,
  type ContainerStream,
  type TreeModel,
} from "../../test-support/swContainer.js";
import {
  DEFAULT_SOLIDWORKS_READ_LIMITS,
  findSolidWorksProperty,
  readSolidWorksFile,
  resolveSolidWorksReadLimits,
  type SolidWorksFileInfo,
  type SolidWorksReadResult,
} from "./solidworks-reader.js";

const FIXTURES = path.resolve(__dirname, "../../../server/engineering/fixtures/candidate");
const fixture = (relative: string) => new Uint8Array(fs.readFileSync(path.join(FIXTURES, relative)));

function ok(result: SolidWorksReadResult): SolidWorksFileInfo {
  if (result.status !== "ok") {
    throw new Error(`expected ok, got ${result.reason}: ${result.message}`);
  }
  return result.file;
}

describe("readSolidWorksFile on the repository's own SOLIDWORKS samples", () => {
  it("reads the synthetic assembly: files, instances, flags, transform and preview", () => {
    const file = ok(readSolidWorksFile(fixture("synthetic-assembly.SLDASM"), { fileName: "synthetic-assembly.SLDASM" }));
    expect(file.documentType).toBe("assembly");
    expect(file.solidWorksYear).toBe(2015);
    expect(file.summary.created).toBe("2026-09-08T18:44:47Z");
    expect(file.configurationNames).toEqual(["Default"]);
    expect(file.referencedFiles.map((entry) => [entry.fileName, entry.documentType])).toEqual([
      ["baseline-5mm.SLDPRT", "part"],
      ["candidate-8mm.SLDPRT", "part"],
    ]);

    expect(file.configurations).toHaveLength(1);
    const configuration = file.configurations[0]!;
    expect(configuration).toMatchObject({ name: "Default", treeAvailable: true });
    expect(configuration.components.map((c) => c.fileName)).toEqual(["baseline-5mm.SLDPRT", "candidate-8mm.SLDPRT"]);
    expect(configuration.components.every((c) => !c.suppressed && !c.excludedFromBom && !c.virtual)).toBe(true);
    expect(configuration.components[0]!.transform).toEqual([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    expect(configuration.components[1]!.transform?.slice(12, 15)).toEqual([0.04, 0, 0]);
    expect(configuration.components[0]!.boundingBoxM).toEqual([-0.01, -0.01, 0, 0.01, 0.01, 0.008]);
    expect(configuration.bom.map(({ originalPath, fileKey: _fileKey, ...line }) => [line, originalPath.endsWith(line.fileName)])).toEqual([
      [{ fileName: "baseline-5mm.SLDPRT", documentType: "part", configurationName: "Default", quantity: 1 }, true],
      [{ fileName: "candidate-8mm.SLDPRT", documentType: "part", configurationName: "Default", quantity: 1 }, true],
    ]);
    expect(configuration.omitted).toEqual([]);

    expect(file.preview).toMatchObject({ width: 640, height: 480 });
    expect(Buffer.from(file.preview!.png.subarray(0, 4)).toString("latin1")).toBe("\u0089PNG");
    expect(findSolidWorksProperty(file.systemProperties, "sw-file name")?.value).toBe("synthetic-assembly");
    expect(file.systemProperties.some((property) => /folder/i.test(property.name))).toBe(false);
    expect(file.warnings).toEqual([]);
  });

  it("reads a part: configurations and preview, no component tree", () => {
    const file = ok(readSolidWorksFile(fixture("parts/baseline-5mm.SLDPRT"), { fileName: "baseline-5mm.SLDPRT" }));
    expect(file.documentType).toBe("part");
    expect(file.configurationNames).toEqual(["Default"]);
    expect(file.configurations).toEqual([]);
    expect(file.referencedFiles).toEqual([]);
    expect(file.preview).toMatchObject({ width: 640, height: 480 });
  });

  it("tells assembly from part by content when no file name is given", () => {
    expect(ok(readSolidWorksFile(fixture("synthetic-assembly.SLDASM"))).documentType).toBe("assembly");
    expect(ok(readSolidWorksFile(fixture("parts/candidate-8mm.SLDPRT"))).documentType).toBe("unknown");
  });

  it("accepts a Node Buffer view into a larger pool", () => {
    const bytes = fixture("parts/baseline-5mm.SLDPRT");
    const padded = Buffer.concat([Buffer.alloc(7, 1), Buffer.from(bytes), Buffer.alloc(5, 2)]);
    const view = new Uint8Array(padded.buffer, padded.byteOffset + 7, bytes.length);
    expect(ok(readSolidWorksFile(view)).configurationNames).toEqual(["Default"]);
  });
});

const SIMPLE_FILES = [
  { id: 3, type: "ASSEMBLY" as const, path: "C:\\Users\\someone\\Top.SLDASM" },
  { id: 6, type: "ASSEMBLY" as const, path: "C:\\Users\\someone\\Sub.SLDASM" },
  { id: 9, type: "PART" as const, path: "C:\\Users\\someone\\Bolt.SLDPRT" },
  { id: 12, type: "PART" as const, path: "/home/someone/Plate.SLDPRT" },
];

function assemblyStreams(models: TreeModel[], configurations: Array<{ id: number; name: string; modelRef: number; mostRecent?: boolean }>, extra: ContainerStream[] = []): ContainerStream[] {
  return [
    { name: "docProps/app.xml", data: appXml("30.0000") },
    { name: "docProps/core.xml", data: coreXml() },
    { name: "[Content_Types].xml", data: "<Types/>" },
    {
      name: "swXmlContents/COMPINSTANCETREE",
      data: componentTreeXml({ files: SIMPLE_FILES, models, configurations }),
    },
    ...extra,
  ];
}

const NESTED_MODELS: TreeModel[] = [
  { id: 2, name: "Top", fileRef: 3, configuration: "A", references: [
    { id: 21, name: "Sub", number: 1, modelRef: 5, configuration: "Default" },
    { id: 22, name: "Sub", number: 2, modelRef: 5, configuration: "Default" },
    { id: 23, name: "Plate", modelRef: 11, configuration: "Default" },
    { id: 24, name: "Bolt", modelRef: 8, configuration: "M5", suppressed: true },
    { id: 25, name: "Bolt", number: 2, modelRef: 8, configuration: "M5", excludeFromBom: true, hidden: true },
  ] },
  { id: 5, name: "Sub", fileRef: 6, references: [
    { id: 51, name: "Bolt", modelRef: 8, configuration: "M5" },
    { id: 52, name: "Bolt", number: 2, modelRef: 8, configuration: "M5" },
    { id: 53, name: "Bolt", number: 3, modelRef: 8, configuration: "M6" },
  ] },
  { id: 8, name: "Bolt", fileRef: 9 },
  { id: 11, name: "Plate", fileRef: 12 },
  { id: 20, name: "Top", fileRef: 3, configuration: "B", references: [{ id: 26, name: "Plate", modelRef: 11, virtual: true }] },
];

describe("readSolidWorksFile on byte-built containers", () => {
  it("expands subassemblies, counts instances across levels and reports omitted lines", () => {
    const bytes = buildSwContainer(
      assemblyStreams(NESTED_MODELS, [
        { id: 0, name: "A", modelRef: 2 },
        { id: 1, name: "B", modelRef: 20, mostRecent: true },
      ]),
    );
    const file = ok(readSolidWorksFile(bytes, { fileName: "Top.SLDASM" }));
    expect(file.documentType).toBe("assembly");
    expect(file.referencedFiles.map((entry) => entry.fileName)).toEqual(["Sub.SLDASM", "Plate.SLDPRT", "Bolt.SLDPRT"]);

    const [a, b] = file.configurations;
    expect(a).toMatchObject({ name: "A", isLastSaved: false });
    expect(b).toMatchObject({ name: "B", isLastSaved: true });

    const sub = a!.components[0]!;
    expect(sub).toMatchObject({ componentName: "Sub", instanceNumber: 1, documentType: "assembly", configurationName: "Default" });
    expect(sub.children.map((child) => [child.fileName, child.configurationName])).toEqual([
      ["Bolt.SLDPRT", "M5"],
      ["Bolt.SLDPRT", "M5"],
      ["Bolt.SLDPRT", "M6"],
    ]);
    expect(a!.components[3]).toMatchObject({ suppressed: true });
    expect(a!.components[4]).toMatchObject({ excludedFromBom: true, hidden: true });

    // Two Sub instances, each with 2x M5 and 1x M6 bolts; the top level's own bolts are omitted.
    expect(a!.bom).toEqual([
      { fileName: "Sub.SLDASM", originalPath: "C:\\Users\\someone\\Sub.SLDASM", fileKey: expect.stringMatching(/^path:/), documentType: "assembly", configurationName: "Default", quantity: 2 },
      { fileName: "Bolt.SLDPRT", originalPath: "C:\\Users\\someone\\Bolt.SLDPRT", fileKey: expect.stringMatching(/^path:/), documentType: "part", configurationName: "M5", quantity: 4 },
      { fileName: "Bolt.SLDPRT", originalPath: "C:\\Users\\someone\\Bolt.SLDPRT", fileKey: expect.stringMatching(/^path:/), documentType: "part", configurationName: "M6", quantity: 2 },
      { fileName: "Plate.SLDPRT", originalPath: "/home/someone/Plate.SLDPRT", fileKey: expect.stringMatching(/^path:/), documentType: "part", configurationName: "Default", quantity: 1 },
    ]);
    expect(a!.omitted).toEqual([
      { fileName: "Bolt.SLDPRT", originalPath: "C:\\Users\\someone\\Bolt.SLDPRT", fileKey: expect.stringMatching(/^path:/), documentType: "part", configurationName: "M5", quantity: 1, reason: "suppressed" },
      { fileName: "Bolt.SLDPRT", originalPath: "C:\\Users\\someone\\Bolt.SLDPRT", fileKey: expect.stringMatching(/^path:/), documentType: "part", configurationName: "M5", quantity: 1, reason: "excluded_from_bom" },
    ]);
    expect(b!.components[0]).toMatchObject({ fileName: "Plate.SLDPRT", virtual: true });
  });

  it("lists a suppressed subassembly once and not its children", () => {
    const models = structuredClone(NESTED_MODELS);
    models[0]!.references![0]!.suppressed = true;
    const file = ok(
      readSolidWorksFile(buildSwContainer(assemblyStreams(models, [{ id: 0, name: "A", modelRef: 2 }])), { fileName: "Top.SLDASM" }),
    );
    const config = file.configurations[0]!;
    expect(config.omitted.filter((line) => line.fileName === "Sub.SLDASM")).toEqual([
      { fileName: "Sub.SLDASM", originalPath: "C:\\Users\\someone\\Sub.SLDASM", fileKey: expect.stringMatching(/^path:/), documentType: "assembly", configurationName: "Default", quantity: 1, reason: "suppressed" },
    ]);
    expect(config.bom.find((line) => line.fileName === "Sub.SLDASM")?.quantity).toBe(1);
  });

  it("reads custom, equation and configuration properties and maps configuration ids to names", () => {
    const bytes = buildSwContainer([
      { name: "docProps/app.xml", data: appXml("30.0000") },
      { name: "docProps/core.xml", data: coreXml() },
      { name: "[Content_Types].xml", data: "<Types/>" },
      { name: "swXmlContents/KeyWords", data: keywordsXml([{ id: 0, name: "Default" }, { id: 4, name: "Long" }]) },
      {
        name: "docProps/custom.xml",
        data: propertiesXml([
          { name: "PartNo", value: "ABC-1" },
          { name: "Revision", value: "B" },
          { name: "Mass", value: "1.5", expression: '"SW-Mass@Part.SLDPRT"' },
          { name: "Desc", value: "A &amp; B" },
        ]),
      },
      { name: "docProps/Config-4-Properties.xml", data: propertiesXml([{ name: "Material", value: "6061" }], "ConfigProperties") },
      { name: "docProps/Config-9-Properties.xml", data: propertiesXml([{ name: "X", value: "y" }], "ConfigProperties") },
    ]);
    const file = ok(readSolidWorksFile(bytes, { fileName: "p.SLDPRT" }));
    expect(file.documentType).toBe("part");
    expect(file.solidWorksYear).toBe(2022);
    expect(file.configurationNames).toEqual(["Default", "Long"]);
    expect(file.properties).toEqual([
      { name: "PartNo", value: "ABC-1", expression: null, isEquation: false },
      { name: "Revision", value: "B", expression: null, isEquation: false },
      { name: "Mass", value: "1.5", expression: '"SW-Mass@Part.SLDPRT"', isEquation: true },
      { name: "Desc", value: "A & B", expression: null, isEquation: false },
    ]);
    expect(findSolidWorksProperty(file.properties, "partno", "part number")?.value).toBe("ABC-1");
    expect(file.configurationProperties).toEqual([
      { configurationName: "Long", properties: [{ name: "Material", value: "6061", expression: null, isEquation: false }] },
      { configurationName: "Config-9", properties: [{ name: "X", value: "y", expression: null, isEquation: false }] },
    ]);
  });

  it("returns per-configuration previews and ignores a preview that is not a PNG", () => {
    const bytes = buildSwContainer([
      { name: "docProps/app.xml", data: appXml() },
      { name: "docProps/core.xml", data: coreXml() },
      { name: "[Content_Types].xml", data: "<Types/>" },
      { name: "swXmlContents/KeyWords", data: keywordsXml([{ id: 2, name: "Wide" }]) },
      { name: "PreviewPNG", data: "not a png" },
      { name: "Config-2-PreviewPNG", data: tinyPng(3, 5) },
    ]);
    const file = ok(readSolidWorksFile(bytes));
    expect(file.preview).toBeNull();
    expect(file.configurationPreviews).toHaveLength(1);
    expect(file.configurationPreviews[0]).toMatchObject({ configurationName: "Wide", width: 3, height: 5 });
  });

  it("skips decoy records whose payload does not inflate", () => {
    const bytes = buildSwContainer(
      [
        { name: "docProps/app.xml", data: appXml() },
        { name: "docProps/core.xml", data: coreXml() },
        { name: "[Content_Types].xml", data: "<Types/>" },
        { name: "docProps/custom.xml", data: propertiesXml([{ name: "PartNo", value: "Z9" }]) },
      ],
      { decoys: ["docProps/custom.xml", "docProps/app.xml"] },
    );
    expect(ok(readSolidWorksFile(bytes, { fileName: "p.SLDPRT" })).properties[0]?.value).toBe("Z9");
  });

  it("warns on an unrecognized flag value and treats it as set", () => {
    const models = structuredClone(NESTED_MODELS);
    models[0]!.references![2]!.suppressedRaw = "LIGHTWEIGHT";
    const file = ok(
      readSolidWorksFile(buildSwContainer(assemblyStreams(models, [{ id: 0, name: "A", modelRef: 2 }])), { fileName: "Top.SLDASM" }),
    );
    expect(file.configurations[0]!.components[2]!.suppressed).toBe(true);
    expect(file.warnings).toEqual(['Unrecognized swSuppressed value "LIGHTWEIGHT"; treated as set.']);
  });

  it("keeps a configuration whose model is missing, without components", () => {
    const file = ok(
      readSolidWorksFile(buildSwContainer(assemblyStreams(NESTED_MODELS, [{ id: 0, name: "A", modelRef: 2 }, { id: 1, name: "Gone", modelRef: 999 }])), {
        fileName: "Top.SLDASM",
      }),
    );
    expect(file.configurations[1]).toMatchObject({ name: "Gone", treeAvailable: false, components: [], bom: [], omitted: [] });
    expect(file.warnings).toEqual([expect.stringContaining('Configuration "Gone" has no component data')]);
  });

  it("drops an unreadable properties stream with a warning but still reads the rest", () => {
    const bytes = buildSwContainer([
      { name: "docProps/app.xml", data: appXml() },
      { name: "docProps/core.xml", data: coreXml() },
      { name: "[Content_Types].xml", data: "<Types/>" },
      { name: "docProps/custom.xml", data: '<!DOCTYPE x [<!ENTITY a "b">]><Properties/>' },
    ]);
    const file = ok(readSolidWorksFile(bytes, { fileName: "p.SLDPRT" }));
    expect(file.properties).toEqual([]);
    expect(file.warnings).toEqual(["Could not read docProps/custom.xml: DOCTYPE and ENTITY declarations are not allowed at offset 0."]);
  });
});

describe("readSolidWorksFile identity and trust", () => {
  const BASE: ContainerStream[] = [
    { name: "docProps/app.xml", data: appXml() },
    { name: "docProps/core.xml", data: coreXml() },
    { name: "[Content_Types].xml", data: "<Types/>" },
  ];

  it("keeps two different files that share a base name apart", () => {
    const models: TreeModel[] = [
      { id: 2, name: "Top", fileRef: 3, references: [
        { id: 21, name: "Bolt", modelRef: 8 },
        { id: 22, name: "Bolt", number: 2, modelRef: 9 },
        { id: 23, name: "Bolt", number: 3, modelRef: 9 },
      ] },
      { id: 8, name: "Bolt", fileRef: 20 },
      { id: 9, name: "Bolt", fileRef: 21 },
    ];
    const bytes = buildSwContainer([
      ...BASE,
      {
        name: "swXmlContents/COMPINSTANCETREE",
        data: componentTreeXml({
          files: [
            { id: 3, type: "ASSEMBLY", path: "C:\\a\\Top.SLDASM" },
            { id: 20, type: "PART", path: "C:\\vendor\\Bolt.SLDPRT" },
            { id: 21, type: "PART", path: "C:\\shop\\Bolt.SLDPRT" },
          ],
          models,
          configurations: [{ id: 0, name: "A", modelRef: 2, mostRecent: true }],
        }),
      },
    ]);
    const file = ok(readSolidWorksFile(bytes, { fileName: "Top.SLDASM" }));
    expect(file.configurations[0]!.bom.map((line) => [line.originalPath, line.quantity])).toEqual([
      ["C:\\vendor\\Bolt.SLDPRT", 1],
      ["C:\\shop\\Bolt.SLDPRT", 2],
    ]);
    expect(file.referencedFiles.map((entry) => entry.originalPath)).toEqual(["C:\\vendor\\Bolt.SLDPRT", "C:\\shop\\Bolt.SLDPRT"]);
  });

  const treeBytes = (models: TreeModel[], configurations: Array<{ id: number; name: string; modelRef: number; mostRecent?: boolean }>) =>
    buildSwContainer(assemblyStreams(models, configurations));

  it("refuses an assembly that contains itself, one nested past the depth limit, and dangling references", () => {
    const cyclic: TreeModel[] = [
      { id: 2, name: "Top", fileRef: 3, references: [{ id: 21, name: "Sub", modelRef: 5 }] },
      { id: 5, name: "Sub", fileRef: 6, references: [{ id: 51, name: "Sub", modelRef: 5 }] },
    ];
    expect(readSolidWorksFile(treeBytes(cyclic, [{ id: 0, name: "A", modelRef: 2 }]), { fileName: "Top.SLDASM" })).toMatchObject({
      status: "unsupported",
      reason: "assembly_tree_unreadable",
    });

    const deep: TreeModel[] = [1, 2, 3, 4, 5].map((n) => ({
      id: n,
      name: `L${n}`,
      fileRef: 6,
      references: n < 5 ? [{ id: 100 + n, name: `L${n + 1}`, modelRef: n + 1 }] : [{ id: 105, name: "Bolt", modelRef: 8 }],
    }));
    deep.push({ id: 8, name: "Bolt", fileRef: 9 });
    expect(readSolidWorksFile(treeBytes(deep, [{ id: 0, name: "A", modelRef: 1 }]), { fileName: "Top.SLDASM", limits: { maxDepth: 3 } })).toMatchObject({
      status: "unsupported",
      reason: "limits_exceeded",
    });
    expect(ok(readSolidWorksFile(treeBytes(deep, [{ id: 0, name: "A", modelRef: 1 }]), { fileName: "Top.SLDASM" })).configurations[0]!.bom.at(-1)?.fileName).toBe("Bolt.SLDPRT");

    const missingModel: TreeModel[] = [{ id: 2, name: "Top", fileRef: 3, references: [{ id: 21, name: "Ghost", modelRef: 999 }] }];
    expect(readSolidWorksFile(treeBytes(missingModel, [{ id: 0, name: "A", modelRef: 2 }]), { fileName: "Top.SLDASM" })).toMatchObject({
      status: "unsupported",
      reason: "assembly_tree_unreadable",
    });
    const missingFile: TreeModel[] = [
      { id: 2, name: "Top", fileRef: 3, references: [{ id: 21, name: "Bolt", modelRef: 8 }] },
      { id: 8, name: "Bolt", fileRef: 777 },
    ];
    expect(readSolidWorksFile(treeBytes(missingFile, [{ id: 0, name: "A", modelRef: 2 }]), { fileName: "Top.SLDASM" })).toMatchObject({
      status: "unsupported",
      reason: "assembly_tree_unreadable",
    });
  });

  it("refuses an assembly whose last-saved configuration has no component data", () => {
    const result = readSolidWorksFile(
      treeBytes(NESTED_MODELS, [{ id: 0, name: "A", modelRef: 2 }, { id: 1, name: "Gone", modelRef: 999, mostRecent: true }]),
      { fileName: "Top.SLDASM" },
    );
    expect(result).toMatchObject({ status: "unsupported", reason: "assembly_tree_unreadable" });
  });

  it("does not let a marker embedded in a stored payload shadow a real stream", () => {
    const fake = buildSwRecord({ name: "docProps/app.xml", data: appXml("99.0000") });
    const carrier = Buffer.concat([Buffer.from("<Properties><!--"), fake, Buffer.from("--></Properties>")]);
    const bytes = buildSwContainer([
      { name: "docProps/custom.xml", data: carrier, level: 0 },
      ...BASE,
    ]);
    expect(ok(readSolidWorksFile(bytes, { fileName: "p.SLDPRT" })).solidWorksYear).toBe(2022);
  });

  it("rejects two different readable records with one name but accepts identical ones", () => {
    const different = buildSwContainer([...BASE, { name: "docProps/app.xml", data: appXml("23.0000") }]);
    expect(readSolidWorksFile(different, { fileName: "p.SLDPRT" })).toMatchObject({ status: "unsupported", reason: "corrupt" });
    const identical = buildSwContainer([...BASE, { name: "docProps/app.xml", data: appXml() }]);
    expect(ok(readSolidWorksFile(identical, { fileName: "p.SLDPRT" })).solidWorksYear).toBe(2022);
  });

  it("fails rather than drop a record the reader needs when too many share its name", () => {
    const decoys = Array.from({ length: 40 }, () => "docProps/custom.xml");
    const bytes = buildSwContainer([...BASE, { name: "docProps/custom.xml", data: propertiesXml([{ name: "PartNo", value: "Q" }]) }], { decoys });
    expect(readSolidWorksFile(bytes, { fileName: "p.SLDPRT" })).toMatchObject({ status: "unsupported", reason: "limits_exceeded" });
    // Surplus records of a stream the reader does not use are only counted.
    const noise = buildSwContainer([...BASE], { decoys: Array.from({ length: 40 }, () => "Contents/DisplayLists") });
    expect(ok(readSolidWorksFile(noise, { fileName: "p.SLDPRT" })).warnings).toEqual(["Ignored 24 duplicate or surplus records."]);
  });

  it("keeps pathless files and long shared-prefix paths apart, and never scans far past a payload", () => {
    const prefix = "C:\\".concat("d\\".repeat(1500));
    const models: TreeModel[] = [
      { id: 2, name: "Top", fileRef: 3, references: [
        { id: 21, name: "A", modelRef: 8 }, { id: 22, name: "B", modelRef: 9 },
        { id: 23, name: "C", modelRef: 10 }, { id: 24, name: "D", modelRef: 11 },
      ] },
      { id: 8, name: "A", fileRef: 20 }, { id: 9, name: "B", fileRef: 21 },
      { id: 10, name: "C", fileRef: 22 }, { id: 11, name: "D", fileRef: 23 },
    ];
    const bytes = buildSwContainer([
      ...BASE,
      { name: "swXmlContents/COMPINSTANCETREE", data: componentTreeXml({
        files: [
          { id: 3, type: "ASSEMBLY", path: "C:\\a\\Top.SLDASM" },
          { id: 20, type: "PART", path: `${prefix}X1.SLDPRT` },
          { id: 21, type: "PART", path: `${prefix}X2.SLDPRT` },
          { id: 22, type: "PART", path: "" },
          { id: 23, type: "PART", path: "" },
        ],
        models,
        configurations: [{ id: 0, name: "A", modelRef: 2, mostRecent: true }],
      }) },
    ]);
    const bom = ok(readSolidWorksFile(bytes, { fileName: "Top.SLDASM" })).configurations[0]!.bom;
    expect(bom).toHaveLength(4);
    expect(bom.slice(0, 2).map((line) => line.fileName)).toEqual(["X1.SLDPRT", "X2.SLDPRT"]);
    expect(new Set(bom.map((line) => line.fileKey)).size).toBe(4);

    // Many headers whose payloads point into a long marker-free tail must not cost a scan each.
    const header = buildSwRecord({ name: "x", data: "y" });
    const tail = Buffer.alloc(20_000_000);
    const headers = Buffer.concat(Array.from({ length: 5000 }, () => {
      const copy = Buffer.from(header);
      copy.writeUInt32LE(19_000_000, 14);
      return copy;
    }));
    const started = Date.now();
    readSolidWorksFile(Buffer.concat([headers, tail]));
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it("stops when the inflate budget is exceeded and skips previews past the retained budget", () => {
    const previews: ContainerStream[] = [1, 2, 3, 4, 5].map((id) => ({ name: `Config-${id}-PreviewPNG`, data: tinyPng(10, 10, 1_000_000) }));
    const bytes = buildSwContainer([...BASE, ...previews]);
    expect(readSolidWorksFile(bytes, { limits: { maxTotalInflatedBytes: 3_000_000 } })).toMatchObject({
      status: "unsupported",
      reason: "limits_exceeded",
    });
    const file = ok(readSolidWorksFile(bytes, { limits: { maxRetainedPreviewBytes: 2_500_000 } }));
    expect(file.configurationPreviews).toHaveLength(2);
    expect(file.warnings).toEqual([
      "Skipped the Config-3 preview: too many preview bytes.",
      "Skipped the Config-4 preview: too many preview bytes.",
      "Skipped the Config-5 preview: too many preview bytes.",
    ]);
    expect(readSolidWorksFile(bytes, { limits: { maxConfigurations: 3 } })).toMatchObject({ status: "unsupported", reason: "limits_exceeded" });
  });

  it("ignores a preview that is cut short and bounds untrusted strings and warnings", () => {
    const cut = Buffer.from(tinyPng()).subarray(0, 40);
    const models = structuredClone(NESTED_MODELS);
    models[0]!.references = Array.from({ length: 80 }, (_, i) => ({
      id: 200 + i,
      name: "Plate",
      number: i + 1,
      modelRef: 11,
      suppressedRaw: `V${i}`,
    }));
    const bytes = buildSwContainer([
      ...assemblyStreams(models, [{ id: 0, name: "A", modelRef: 2 }]),
      { name: "PreviewPNG", data: cut },
      { name: "docProps/custom.xml", data: propertiesXml([{ name: "Note\u0001", value: `a\u0001b${"x".repeat(20_000)}` }]) },
    ]);
    const file = ok(readSolidWorksFile(bytes, { fileName: "Top.SLDASM" }));
    expect(file.preview).toBeNull();
    expect(file.warnings).toHaveLength(51);
    expect(file.warnings.at(-1)).toBe("More warnings were dropped.");
    expect(file.properties[0]!.name).toBe("Note");
    expect(file.properties[0]!.value).toHaveLength(8192);
    expect(file.properties[0]!.value.startsWith("abxxx")).toBe(true);
  });

  it("refuses an assembly whose component tree is present but unreadable, whatever the file name says", () => {
    const damaged = buildSwContainer([...BASE, { name: "swXmlContents/COMPINSTANCETREE", data: "x".repeat(50), sizeOverride: 9999 }]);
    const oversized = buildSwContainer([...BASE, { name: "swXmlContents/COMPINSTANCETREE", data: "<swSolidWorks/>" }]);
    for (const [bytes, options] of [
      [damaged, {}],
      [damaged, { fileName: "part.SLDPRT" }],
      [oversized, { limits: { maxTreeBytes: 4 } }],
      [oversized, { fileName: "part.SLDPRT", limits: { maxTreeBytes: 4 } }],
    ] as const) {
      expect(readSolidWorksFile(bytes, options)).toMatchObject({ status: "unsupported", reason: "assembly_tree_unreadable" });
    }
  });

  it("reads a model's bounding box once, ignores an oversized number list and treats an empty flag as unset", () => {
    const huge = Array.from({ length: 5000 }, () => "0.1").join(" ");
    const xml = componentTreeXml({
      files: [{ id: 3, type: "ASSEMBLY", path: "C:\\a\\Top.SLDASM" }, { id: 20, type: "PART", path: "C:\\a\\Bolt.SLDPRT" }],
      models: [
        { id: 2, name: "Top", fileRef: 3, references: [
          { id: 21, name: "Bolt", modelRef: 8, suppressedRaw: "" },
          { id: 22, name: "Bolt", number: 2, modelRef: 8 },
          { id: 23, name: "Nut", modelRef: 9 },
        ] },
        { id: 8, name: "Bolt", fileRef: 20, boundingBox: huge },
        { id: 9, name: "Nut", fileRef: 20, boundingBox: "-1 -2 -3 1 2 3" },
      ],
      configurations: [{ id: 0, name: "A", modelRef: 2, mostRecent: true }],
    });
    const file = ok(readSolidWorksFile(buildSwContainer([...BASE, { name: "swXmlContents/COMPINSTANCETREE", data: xml }]), { fileName: "Top.SLDASM" }));
    const component = file.configurations[0]!.components[0]!;
    expect(component.boundingBoxM).toBeNull();
    expect(file.configurations[0]!.components[2]!.boundingBoxM).toEqual([-1, -2, -3, 1, 2, 3]);
    expect(component.suppressed).toBe(false);
    expect(file.warnings).toEqual([]);
  });

  it("rejects a record whose checksum does not match its inflated bytes", () => {
    const good = propertiesXml([{ name: "PartNo", value: "A1" }]);
    const bytes = buildSwContainer([...BASE, { name: "docProps/custom.xml", data: good, crcOverride: 123 }]);
    const file = ok(readSolidWorksFile(bytes, { fileName: "p.SLDPRT" }));
    expect(file.properties).toEqual([]);
    expect(file.warnings).toEqual(["Could not read docProps/custom.xml: the record is damaged."]);
    // A changed byte that keeps the length is caught too.
    const intact = Buffer.from(buildSwContainer([...BASE, { name: "docProps/custom.xml", data: good, level: 0 }]));
    const at = intact.indexOf("PartNo");
    intact[intact.indexOf("A1", at)] = "B".charCodeAt(0);
    expect(ok(readSolidWorksFile(intact, { fileName: "p.SLDPRT" })).properties).toEqual([]);
    expect(ok(readSolidWorksFile(buildSwContainer([...BASE, { name: "docProps/custom.xml", data: good }]), { fileName: "p.SLDPRT" })).properties).toHaveLength(1);
  });

  it("limits configurations listed in KeyWords and bounds dense record markers", () => {
    const many = Array.from({ length: 300 }, (_, i) => ({ id: i, name: `C${i}` }));
    const bytes = buildSwContainer([...BASE, { name: "swXmlContents/KeyWords", data: keywordsXml(many) }]);
    expect(readSolidWorksFile(bytes, { fileName: "p.SLDPRT" })).toMatchObject({ status: "unsupported", reason: "limits_exceeded" });
    const marker = Buffer.from([0x14, 0x00, 0x06, 0x00, 0x08, 0x00]);
    const dense = Buffer.concat(Array.from({ length: 200_000 }, () => marker));
    expect(readSolidWorksFile(dense, { limits: { maxRecords: 1000 } })).toMatchObject({ status: "unsupported", reason: "limits_exceeded" });
  });

  it("does not rescan a long run of dropped characters for every reference", () => {
    const models: TreeModel[] = [
      { id: 2, name: "Top", fileRef: 9, references: Array.from({ length: 3000 }, (_, i) => ({ id: 100 + i, name: "", number: i + 1, modelRef: 8 })) },
      { id: 8, name: "\t".repeat(200_000), fileRef: 9 },
    ];
    const bytes = buildSwContainer(assemblyStreams(models, [{ id: 0, name: "A", modelRef: 2 }]));
    const started = Date.now();
    const file = ok(readSolidWorksFile(bytes, { fileName: "Top.SLDASM" }));
    expect(file.configurations[0]!.components).toHaveLength(3000);
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it("does not case-convert an oversized flag for every reuse of a subassembly", () => {
    const models = structuredClone(NESTED_MODELS);
    models[0]!.references![0]!.suppressedRaw = "x".repeat(5_000_000);
    const file = ok(readSolidWorksFile(buildSwContainer(assemblyStreams(models, [{ id: 0, name: "A", modelRef: 2 }])), { fileName: "Top.SLDASM" }));
    expect(file.warnings).toEqual(["Unrecognized swSuppressed value; treated as set."]);
  });

  it("caps the element count of every property-style stream, app.xml and core.xml included", () => {
    const dense = `<Properties>${"<a/>".repeat(250_000)}</Properties>`;
    for (const name of ["docProps/app.xml", "docProps/core.xml", "docProps/custom.xml"]) {
      const streams = BASE.filter((stream) => stream.name !== name);
      const file = ok(readSolidWorksFile(buildSwContainer([...streams, { name, data: dense }, { name: "swXmlContents/KeyWords", data: keywordsXml([{ id: 0, name: "Default" }]) }]), { fileName: "p.SLDPRT" }));
      expect(file.warnings.some((warning) => warning.startsWith(`Could not read ${name}`))).toBe(true);
    }
  });

  it("does not trust a container on a preview record alone", () => {
    const bytes = buildSwContainer([
      { name: "[Content_Types].xml", data: "<Types/>" },
      { name: "docProps/custom.xml", data: "<x/>" },
      { name: "PreviewPNG", data: tinyPng() },
    ], { decoys: ["docProps/app.xml", "docProps/core.xml"] });
    expect(readSolidWorksFile(bytes, { fileName: "p.SLDPRT" })).toMatchObject({ status: "unsupported", reason: "unrecognized_container" });
  });

  it("uses defaults for undefined or invalid limit overrides", () => {
    const limits = resolveSolidWorksReadLimits({ maxRecords: undefined, maxDepth: Number.NaN, maxComponents: 7 });
    expect(limits).toEqual({ ...DEFAULT_SOLIDWORKS_READ_LIMITS, maxComponents: 7 });
  });
});

describe("readSolidWorksFile unsupported results", () => {
  const unsupported = (result: SolidWorksReadResult) => {
    expect(result.status).toBe("unsupported");
    return result.status === "unsupported" ? result.reason : null;
  };

  it("says why for empty, legacy, foreign and garbage input", () => {
    expect(unsupported(readSolidWorksFile(new Uint8Array()))).toBe("empty");
    const ole = new Uint8Array(512);
    ole.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    expect(unsupported(readSolidWorksFile(ole))).toBe("legacy_ole_format");
    expect(unsupported(readSolidWorksFile(new TextEncoder().encode("%PDF-1.7 hello")))).toBe("unrecognized_container");
    expect(unsupported(readSolidWorksFile(new Uint8Array(4096).fill(0x14)))).toBe("unrecognized_container");
    expect(unsupported(readSolidWorksFile(buildSwContainer([{ name: "random/stream", data: "x" }])))).toBe("unrecognized_container");
  });

  it("recognizes a container by name only after a known stream really inflates", () => {
    const bytes = buildSwContainer([], { decoys: ["docProps/app.xml", "docProps/core.xml", "docProps/custom.xml", "Header2"] });
    expect(unsupported(readSolidWorksFile(bytes))).toBe("unrecognized_container");
  });

  it("falls back for an assembly whose tree is missing, damaged or has the wrong root", () => {
    const base: ContainerStream[] = [
      { name: "docProps/app.xml", data: appXml() },
      { name: "docProps/core.xml", data: coreXml() },
      { name: "[Content_Types].xml", data: "<Types/>" },
    ];
    expect(unsupported(readSolidWorksFile(buildSwContainer(base), { fileName: "a.SLDASM" }))).toBe("assembly_tree_unreadable");
    expect(
      unsupported(readSolidWorksFile(buildSwContainer([...base, { name: "swXmlContents/COMPINSTANCETREE", data: "<swSolidWorks><oops>" }]))),
    ).toBe("assembly_tree_unreadable");
    expect(
      unsupported(readSolidWorksFile(buildSwContainer([...base, { name: "swXmlContents/COMPINSTANCETREE", data: "<other/>" }]))),
    ).toBe("assembly_tree_unreadable");
  });

  it("does not trust a size field that understates the payload (decompression bomb)", () => {
    const bomb = "A".repeat(2_000_000);
    const bytes = buildSwContainer([
      { name: "docProps/app.xml", data: appXml() },
      { name: "docProps/core.xml", data: coreXml() },
      { name: "[Content_Types].xml", data: "<Types/>" },
      { name: "swXmlContents/COMPINSTANCETREE", data: bomb, sizeOverride: 100 },
    ]);
    expect(unsupported(readSolidWorksFile(bytes, { fileName: "a.SLDASM" }))).toBe("assembly_tree_unreadable");
  });

  it("enforces file, record, tree and component limits", () => {
    const bytes = buildSwContainer(
      assemblyStreams(NESTED_MODELS, [{ id: 0, name: "A", modelRef: 2 }]),
    );
    expect(unsupported(readSolidWorksFile(bytes, { limits: { maxFileBytes: 100 } }))).toBe("too_large");
    expect(unsupported(readSolidWorksFile(bytes, { limits: { maxRecords: 2 } }))).toBe("limits_exceeded");
    expect(unsupported(readSolidWorksFile(bytes, { fileName: "a.SLDASM", limits: { maxTreeBytes: 10 } }))).toBe("assembly_tree_unreadable");
    expect(unsupported(readSolidWorksFile(bytes, { limits: { maxComponents: 3 } }))).toBe("limits_exceeded");
  });

  it("never throws on damaged copies of real files", () => {
    let seed = 12345;
    const random = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    for (const name of ["synthetic-assembly.SLDASM", "parts/baseline-5mm.SLDPRT"]) {
      const original = fixture(name);
      for (let round = 0; round < 60; round += 1) {
        const copy = original.slice(0, round % 7 === 0 ? Math.floor(random() * original.length) : original.length);
        const flips = 1 + Math.floor(random() * 40);
        for (let i = 0; i < flips && copy.length > 0; i += 1) {
          copy[Math.floor(random() * copy.length)] = Math.floor(random() * 256);
        }
        const result = readSolidWorksFile(copy, { fileName: name });
        expect(["ok", "unsupported"]).toContain(result.status);
      }
    }
  });
});
