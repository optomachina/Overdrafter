// @vitest-environment node
import fs from "node:fs";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { stepSandboxEntry, stepSandboxHostileEntry } from "../../test-support/stepSandboxEntry.js";
import { buildZip } from "../../test-support/zipBuilder.js";
import {
  CadImportRpcError,
  CadImportSettleError,
  EXTRACTED_STEP_TIMESTAMP,
  failCadImport,
  classifyPurchase,
  duplicateIdentities,
  isTransientRpcError,
  normalizeFileBasename,
  parseCadImportPayload,
  planPackAndGo,
  planStepAssembly,
  runCadPackageImport,
  safeOriginalName,
  safeStorageName,
  type CadImportPorts,
  type CadImportRecord,
  type StepSplitter,
} from "./package-import.js";
import {
  CAD_IMPORT_MAX_MEMBER_BYTES,
  CAD_IMPORT_MAX_SOURCE_BYTES,
  CAD_IMPORT_MEMORY_BUDGET_BYTES,
  CadImportSourceTooLargeError,
} from "./limits.js";
import { readZipEntry } from "./package-zip.js";
import { splitStep, splitStepInSandbox, StepSandboxStartError } from "./step-sandbox.js";
import type { SolidWorksComponent, SolidWorksConfiguration, SolidWorksFileInfo, SolidWorksReadResult } from "./solidworks-reader.js";

const REPO = path.resolve(__dirname, "../../..");
const SW = path.join(REPO, "server/engineering/fixtures/candidate");
const STEP = path.join(__dirname, "fixtures");
const read = (file: string) => new Uint8Array(fs.readFileSync(file));
/** The sandbox's work, in-process (the sandbox itself is covered in step-sandbox.test.ts and below). */
const inProcess: StepSplitter = async (bytes) => splitStep({ input: bytes, extractParts: true, timestamp: EXTRACTED_STEP_TIMESTAMP });

// ---------------------------------------------------------------------------------------------
// Fabricated reader results

function info(partial: Partial<SolidWorksFileInfo>): SolidWorksFileInfo {
  return {
    documentType: "part",
    solidWorksYear: 2022,
    summary: { lastModifiedBy: null, created: null, modified: null },
    configurationNames: ["Default"],
    properties: [],
    configurationProperties: [],
    systemProperties: [],
    referencedFiles: [],
    configurations: [],
    preview: null,
    configurationPreviews: [],
    warnings: [],
    ...partial,
  };
}

function component(name: string, file: string, extra: Partial<SolidWorksComponent> = {}): SolidWorksComponent {
  return {
    componentName: name,
    instanceNumber: 1,
    fileName: file,
    originalPath: `C:\\Work\\Rx Pad\\${file}`,
    fileKey: file.toLowerCase(),
    documentType: /\.sldasm$/i.test(file) ? "assembly" : "part",
    configurationName: "Default",
    suppressed: false,
    hidden: false,
    excludedFromBom: false,
    virtual: false,
    flexible: false,
    transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0.04, 0, 0, 1],
    boundingBoxM: null,
    children: [],
    ...extra,
  };
}

function configuration(name: string, components: SolidWorksComponent[], isLastSaved: boolean): SolidWorksConfiguration {
  return { name, isLastSaved, treeAvailable: true, components, bom: [], omitted: [] };
}

function assemblyInfo(configurations: SolidWorksConfiguration[]): SolidWorksFileInfo {
  const files = new Map<string, SolidWorksComponent>();
  const collect = (list: SolidWorksComponent[]) => {
    for (const c of list) {
      files.set(c.fileName, c);
      collect(c.children);
    }
  };
  for (const c of configurations) collect(c.components);
  return info({
    documentType: "assembly",
    configurationNames: configurations.map((c) => c.name),
    configurations,
    referencedFiles: [...files.values()].map((c) => ({
      fileName: c.fileName,
      documentType: c.documentType,
      originalPath: c.originalPath,
      fileKey: c.fileKey,
    })),
  });
}

/** A zip whose entries' bytes are their names; the fake reader maps names to infos. */
function fakeZip(infos: Record<string, SolidWorksFileInfo | null>, extra: string[] = []) {
  const zip = buildZip([...Object.keys(infos), ...extra].map((name) => ({ name, data: `bytes of ${name}` })));
  const readFile = (bytes: Uint8Array, options: { fileName?: string } = {}): SolidWorksReadResult => {
    const entry = Object.entries(infos).find(
      ([name]) => name.split("/").pop() === options.fileName && Buffer.from(bytes).toString() === `bytes of ${name}`,
    );
    if (!entry || !entry[1]) return { status: "unsupported", reason: "corrupt", message: "unreadable" };
    return { status: "ok", file: entry[1] };
  };
  return { zip, readFile };
}

// ---------------------------------------------------------------------------------------------
// Fake ports

type Call = { fn: string; args: Record<string, unknown> };

function fakePorts(options: {
  record?: Partial<CadImportRecord>;
  source: Uint8Array;
  exportControl?: "allowed" | "denied" | "lookup_failed";
  stepMarkings?: string[];
  rpcError?: (call: Call) => string | null;
  geometry?: Array<{ signature: string; itemId: string; itemVersionId: string }>;
  bomOutcome?: (call: Call) => string;
  /** The version id write_bom answers with; defaults to the assembly's, or a new id for new_version. */
  bomVersion?: (call: Call) => string | null;
  resolveOutcome?: (call: Call) => string;
  duplicateCount?: (call: Call) => number;
  /** The SQLSTATE of rpcError's errors (P0001 by default; null for a transport error). */
  rpcCode?: string | null;
  geometryError?: Error;
}) {
  const calls: Call[] = [];
  const uploads = new Map<string, Uint8Array>();
  let downloads = 0;
  let next = 0;
  const record: CadImportRecord = {
    id: "11111111-1111-4111-8111-111111111111",
    organizationId: "org",
    jobId: "22222222-2222-4222-8222-222222222222",
    projectId: "project",
    sourceKind: "packgo_zip",
    attempt: 1,
    status: "queued",
    source: { id: "source-file", bucket: "job-files", path: "job/RX PAD.zip", originalName: "RX PAD.zip", sizeBytes: null },
    ...options.record,
  };
  const ports: CadImportPorts = {
    loadImport: async () => record,
    checkExportControl: async () => {
      if (options.exportControl === "lookup_failed") throw new Error("lookup failed");
      return options.exportControl === "denied" ? { allowed: false, reasonCode: "export_declaration_missing" } : { allowed: true };
    },
    scanStepHeader: async () => options.stepMarkings ?? [],
    download: async () => {
      downloads += 1;
      return options.source;
    },
    upload: async (_bucket, storagePath, bytes) => {
      uploads.set(storagePath, bytes);
    },
    rpc: async (fn, args) => {
      const call = { fn, args };
      calls.push(call);
      const failure = options.rpcError?.(call);
      if (failure) throw new CadImportRpcError(failure, options.rpcCode === undefined ? "P0001" : options.rpcCode);
      if (fn === "cad_import_add_member_file") return `file-${String(args.p_original_name)}`;
      if (fn === "cad_import_resolve_item") {
        next += 1;
        return [
          {
            item_id: `item-${String(args.p_filename)}`,
            item_version_id: `version-${next}`,
            outcome: options.resolveOutcome?.(call) ?? "created",
            duplicate_count: options.duplicateCount?.(call) ?? 0,
          },
        ];
      }
      if (fn === "cad_import_write_bom") {
        const outcome = options.bomOutcome?.(call) ?? "written";
        const id = String(args.p_assembly_item_version_id);
        return [{ item_version_id: options.bomVersion?.(call) ?? (outcome === "new_version" ? `${id}-bom` : id), outcome }];
      }
      return null;
    },
    findGeometryMatches: async () => {
      if (options.geometryError) throw options.geometryError;
      return options.geometry ?? [];
    },
  };
  return { ports, calls, uploads, record, downloads: () => downloads };
}

const fns = (calls: Call[]) => calls.map((call) => call.fn);
const resolves = (calls: Call[]) => calls.filter((call) => call.fn === "cad_import_resolve_item").map((call) => call.args);
const boms = (calls: Call[]) => calls.filter((call) => call.fn === "cad_import_write_bom").map((call) => call.args);
const finishOf = (calls: Call[]) => calls.find((call) => call.fn === "cad_import_finish")!.args;

// ---------------------------------------------------------------------------------------------

describe("Pack and Go import with the real SOLIDWORKS fixtures", () => {
  const zip = buildZip([
    { name: "candidate/synthetic-assembly.SLDASM", data: read(path.join(SW, "synthetic-assembly.SLDASM")) },
    { name: "candidate/parts/baseline-5mm.SLDPRT", data: read(path.join(SW, "parts/baseline-5mm.SLDPRT")) },
    { name: "candidate/parts/candidate-8mm.SLDPRT", data: read(path.join(SW, "parts/candidate-8mm.SLDPRT")) },
    { name: "candidate/synthetic-assembly.SLDDRW", data: "drawing" },
  ]);

  it("imports parts before the assembly, uploads members and writes one BOM line per instance", async () => {
    const { ports, calls, uploads, record } = fakePorts({ source: zip });
    const outcome = await runCadPackageImport(ports, { importId: record.id, attempt: 1 });
    expect(outcome).toMatchObject({ status: "succeeded" });
    expect(resolves(calls).map((args) => [args.p_kind, args.p_filename, args.p_configuration_name])).toEqual([
      ["part", "baseline-5mm.SLDPRT", "Default"],
      ["part", "candidate-8mm.SLDPRT", "Default"],
      ["assembly", "synthetic-assembly.SLDASM", "Default"],
    ]);
    for (const args of [...calls].filter((c) => c.fn !== "cad_import_progress").map((c) => c.args)) {
      expect(args.p_attempt).toBe(1);
    }
    expect([...uploads.keys()].every((key) => key.startsWith(`${record.jobId}/cad-imports/${record.id}/`))).toBe(true);
    expect(uploads.size).toBe(3);
    const [bom] = boms(calls);
    expect(bom.p_assembly_item_version_id).toBe("version-3");
    expect(bom.p_lines).toEqual([
      expect.objectContaining({ child_item_version_id: "version-1", quantity: 1, instance_path: "baseline-5mm<1>", is_bought_part: false }),
      expect.objectContaining({ child_item_version_id: "version-2", quantity: 1, instance_path: "candidate-8mm<1>" }),
    ]);
    expect((bom.p_lines as Array<{ transform: { matrix: number[] } }>)[1].transform.matrix.slice(12, 15)).toEqual([0.04, 0, 0]);
    const finish = finishOf(calls);
    expect(finish).toMatchObject({ p_status: "succeeded", p_root_item_version_id: "version-3", p_configuration_name: "Default" });
    expect((finish.p_report as { ignored_files: string[] }).ignored_files).toEqual(["candidate/synthetic-assembly.SLDDRW"]);
    // Progress before the first write, before every upload (the fence) and after every item.
    expect(calls.filter((c) => c.fn === "cad_import_progress").map((c) => c.args.p_parts_done)).toEqual([0, 0, 0, 1, 1, 2, 2, 3]);
    // Nothing reaches storage without a fence call just before it.
    const order = fns(calls);
    for (const [index, fn] of order.entries()) {
      if (fn === "cad_import_add_member_file") expect(order[index - 1]).toBe("cad_import_progress");
    }
  });
});

describe("Pack and Go planning (approved defaults)", () => {
  it("builds the BOM from the last-saved configuration and keeps the others", () => {
    const top = assemblyInfo([
      configuration("Long", [component("Plate", "Plate.SLDPRT"), component("Plate", "Plate.SLDPRT", { instanceNumber: 2 })], false),
      configuration("Short", [component("Plate", "Plate.SLDPRT")], true),
    ]);
    const { zip, readFile } = fakeZip({ "Top.SLDASM": top, "Plate.SLDPRT": info({}) });
    const plan = planPackAndGo(zip, { readFile });
    const root = plan.nodes.find((node) => node.key === plan.rootKeys[0])!;
    expect(plan.configurationName).toBe("Short");
    expect(root.lines).toHaveLength(1);
    expect(plan.report.other_configurations).toEqual(["Long"]);
    expect(root.cadConfigurations).toEqual([
      expect.objectContaining({ name: "Long", is_last_saved: false }),
      expect.objectContaining({ name: "Short", is_last_saved: true }),
    ]);
  });

  it("marks Purchased only on strong evidence, suggests the rest, and lists a missing Toolbox file as a list-only row", () => {
    const top = assemblyInfo([
      configuration(
        "Default",
        [
          component("Plate", "Plate.SLDPRT"),
          component("hex nut_am", "hex nut_am.sldprt", {
            originalPath: "C:\\SOLIDWORKS Data\\browser\\ansi inch\\nuts\\hex nut_am.sldprt",
          }),
          component("91251A540", "91251A540_Socket Head Screw.SLDPRT"),
          component("Caster", "Caster.SLDPRT"),
          component("2390T5", "2390T5.SLDPRT"),
        ],
        true,
      ),
    ]);
    const { zip, readFile } = fakeZip({
      "Top.SLDASM": top,
      "Plate.SLDPRT": info({}),
      "91251A540_Socket Head Screw.SLDPRT": info({}),
      "Caster.SLDPRT": info({ properties: [{ name: "Vendor", value: "McMaster-Carr", expression: null, isEquation: false }] }),
      "2390T5.SLDPRT": info({ properties: [{ name: "Description", value: "McMaster-Carr swivel caster", expression: null, isEquation: false }] }),
    });
    const plan = planPackAndGo(zip, { readFile });
    const byFile = new Map(plan.nodes.map((node) => [node.fileName, node]));
    expect(byFile.get("hex nut_am.sldprt")).toMatchObject({ file: null, purchased: true, purchaseSource: "toolbox" });
    // A catalog-looking name with no metadata is a suggestion: a made part, no part number from the name.
    expect(byFile.get("91251A540_Socket Head Screw.SLDPRT")).toMatchObject({ purchased: false, purchaseSource: null, partNumber: null });
    expect(plan.report.purchase_suggestions).toEqual([
      expect.objectContaining({ file: "91251A540_Socket Head Screw.SLDPRT", catalog_number: "91251A540" }),
    ]);
    // An exact catalog number plus metadata naming McMaster-Carr is strong evidence.
    expect(byFile.get("2390T5.SLDPRT")).toMatchObject({ purchased: true, purchaseSource: "catalog_part_number", partNumber: "2390T5" });
    expect(byFile.get("Caster.SLDPRT")).toMatchObject({ purchased: true, purchaseSource: "vendor_property" });
    expect(byFile.get("Plate.SLDPRT")).toMatchObject({ purchased: false });
    expect(plan.report.missing).toEqual([expect.objectContaining({ file: "hex nut_am.sldprt", purchased: true, list_only: true })]);
    expect(plan.incomplete).toBe(false);
  });

  it("lists suppressed and excluded components in the report, not in the BOM", () => {
    const top = assemblyInfo([
      configuration(
        "Default",
        [
          component("Plate", "Plate.SLDPRT"),
          component("Shim", "Shim.SLDPRT", { suppressed: true }),
          component("Label", "Label.SLDPRT", { excludedFromBom: true }),
        ],
        true,
      ),
    ]);
    const { zip, readFile } = fakeZip({ "Top.SLDASM": top, "Plate.SLDPRT": info({}), "Shim.SLDPRT": info({}), "Label.SLDPRT": info({}) });
    const plan = planPackAndGo(zip, { readFile });
    const root = plan.nodes.find((node) => node.key === plan.rootKeys[0])!;
    expect(root.lines.map((line) => line.instancePath)).toEqual(["Plate<1>"]);
    expect(plan.report.omitted).toEqual([
      expect.objectContaining({ component: "Shim<1>", reason: "suppressed" }),
      expect.objectContaining({ component: "Label<1>", reason: "excluded_from_bom" }),
    ]);
  });

  it("nests subassemblies, reads part numbers from configuration properties and dedupes shared files", () => {
    const sub = component("Wheel", "Wheel.SLDASM", {
      configurationName: "Big",
      children: [component("Hub", "Hub.SLDPRT"), component("Tire", "Tire.SLDPRT")],
    });
    const top = assemblyInfo([
      configuration("Default", [sub, { ...sub, instanceNumber: 2 }, component("Hub", "Hub.SLDPRT", { componentName: "Spare hub" })], true),
    ]);
    const { zip, readFile } = fakeZip({
      "Top/Top.SLDASM": top,
      "Top/Wheel.SLDASM": assemblyInfo([configuration("Big", sub.children, true)]),
      "Top/Hub.SLDPRT": info({
        configurationProperties: [
          { configurationName: "Default", properties: [{ name: "PartNo", value: "HUB-7", expression: null, isEquation: false }] },
        ],
      }),
      "Top/Tire.SLDPRT": info({ properties: [{ name: "Part Number", value: "TIRE-1", expression: null, isEquation: false }] }),
    });
    const plan = planPackAndGo(zip, { readFile });
    expect(plan.nodes.map((node) => node.fileName)).toEqual(["Hub.SLDPRT", "Tire.SLDPRT", "Wheel.SLDASM", "Top.SLDASM"]);
    expect(plan.nodes.map((node) => node.partNumber)).toEqual(["HUB-7", "TIRE-1", null, null]);
    expect(plan.nodes[2]).toMatchObject({ kind: "assembly", configurationName: "Big" });
    expect(plan.nodes[2].lines.map((line) => line.instancePath)).toEqual(["Hub<1>", "Tire<1>"]);
    expect(plan.nodes[3].lines.map((line) => [line.childKey, line.instancePath])).toEqual([
      ["zip:Top/Wheel.SLDASM|Big", "Wheel<1>"],
      ["zip:Top/Wheel.SLDASM|Big", "Wheel<2>"],
      ["zip:Top/Hub.SLDPRT|Default", "Spare hub<1>"],
    ]);
  });

  it("reports a missing non-purchased part (list-only) and a missing subassembly as partial", async () => {
    const top = assemblyInfo([
      configuration(
        "Default",
        [component("Plate", "Plate.SLDPRT"), component("Bracket", "Bracket.SLDPRT"), component("Frame", "Frame.SLDASM")],
        true,
      ),
    ]);
    const { zip, readFile } = fakeZip({ "Top.SLDASM": top, "Plate.SLDPRT": info({}) });
    const plan = planPackAndGo(zip, { readFile });
    expect(plan.incomplete).toBe(true);
    expect(plan.report.missing.map((m) => [m.file, m.list_only])).toEqual([
      ["Bracket.SLDPRT", true],
      ["Frame.SLDASM", false],
    ]);
    const root = plan.nodes.find((node) => node.key === plan.rootKeys[0])!;
    expect(root.lines.map((line) => line.instancePath)).toEqual(["Plate<1>", "Bracket<1>"]);
    // The missing subassembly is not a line, so the top BOM would be wrong: it is not written.
    expect(root.droppedLines).toBe(1);
    const { ports, calls, record } = fakePorts({ source: zip });
    expect(await runCadPackageImport(ports, { importId: record.id, attempt: 1 }, { readFile })).toMatchObject({ status: "partial" });
    expect(boms(calls)).toEqual([]);
    expect((finishOf(calls).p_report as { errors: unknown[] }).errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ file: "Top.SLDASM", code: "bom_incomplete", missing_lines: 1 })]),
    );
  });

  it("writes no BOM for an assembly whose component file is ambiguous in the zip", async () => {
    const top = assemblyInfo([
      configuration("Default", [component("Plate", "Plate.SLDPRT", { originalPath: "C:\\Work\\Plate.SLDPRT" }), component("Pin", "Pin.SLDPRT")], true),
    ]);
    const { zip, readFile } = fakeZip({ "Top.SLDASM": top, "a/Plate.SLDPRT": info({}), "b/Plate.SLDPRT": info({}), "Pin.SLDPRT": info({}) });
    const plan = planPackAndGo(zip, { readFile });
    expect(plan.report.errors).toEqual([expect.objectContaining({ file: "Plate.SLDPRT", code: "ambiguous_file" })]);
    expect(plan.nodes.find((node) => node.key === plan.rootKeys[0])!.droppedLines).toBe(1);
    const { ports, calls, record } = fakePorts({ source: zip });
    expect(await runCadPackageImport(ports, { importId: record.id, attempt: 1 }, { readFile })).toMatchObject({ status: "partial" });
    expect(boms(calls)).toEqual([]);
  });

  it("writes an empty BOM for an assembly whose components are all suppressed", async () => {
    const top = assemblyInfo([configuration("Default", [component("Shim", "Shim.SLDPRT", { suppressed: true })], true)]);
    const { zip, readFile } = fakeZip({ "Top.SLDASM": top, "Shim.SLDPRT": info({}) });
    const { ports, calls, record } = fakePorts({ source: zip });
    expect(await runCadPackageImport(ports, { importId: record.id, attempt: 1 }, { readFile })).toMatchObject({ status: "succeeded" });
    expect(boms(calls)).toEqual([expect.objectContaining({ p_lines: [] })]);
  });

  it("makes one part node per configuration, each with its own part number", () => {
    const top = assemblyInfo([
      configuration(
        "Default",
        [component("Bolt", "Bolt.SLDPRT", { configurationName: "M6x20" }), component("Bolt", "Bolt.SLDPRT", { configurationName: "M6x30", instanceNumber: 2 })],
        true,
      ),
    ]);
    const bolt = info({
      configurationNames: ["M6x20", "M6x30"],
      configurationProperties: [
        { configurationName: "M6x20", properties: [{ name: "PartNo", value: "B-20", expression: null, isEquation: false }] },
        { configurationName: "M6x30", properties: [{ name: "PartNo", value: "B-30", expression: null, isEquation: false }] },
      ],
    });
    const { zip, readFile } = fakeZip({ "Top.SLDASM": top, "Bolt.SLDPRT": bolt });
    const plan = planPackAndGo(zip, { readFile });
    const parts = plan.nodes.filter((node) => node.kind === "part");
    expect(parts.map((node) => [node.key, node.partNumber, node.configurationName])).toEqual([
      ["zip:Bolt.SLDPRT|M6x20", "B-20", "M6x20"],
      ["zip:Bolt.SLDPRT|M6x30", "B-30", "M6x30"],
    ]);
    expect(plan.report.warnings).toEqual([]);
    expect(duplicateIdentities(plan).size).toBe(0);
  });

  it("collapses more instances than one version holds, writes no BOM and is partial", async () => {
    const many = Array.from({ length: 5001 }, (_, i) => component("Pin", "Pin.SLDPRT", { instanceNumber: i + 1 }));
    const top = assemblyInfo([configuration("Default", many, true)]);
    const { zip, readFile } = fakeZip({ "Top.SLDASM": top, "Pin.SLDPRT": info({}) });
    const plan = planPackAndGo(zip, { readFile });
    expect(plan.incomplete).toBe(true);
    expect(plan.report.errors).toEqual([expect.objectContaining({ code: "bom_too_many_instances", instances: 5001 })]);
    const { ports, calls, record } = fakePorts({ source: zip });
    expect(await runCadPackageImport(ports, { importId: record.id, attempt: 1 }, { readFile })).toMatchObject({ status: "partial" });
    expect(boms(calls)).toEqual([]);
  });

  it("stops before any write when a file property carries an export-control marking", async () => {
    const top = assemblyInfo([configuration("Default", [component("Plate", "Plate.SLDPRT")], true)]);
    const { zip } = fakeZip({
      "Top.SLDASM": top,
      "Plate.SLDPRT": info({ properties: [{ name: "Notice", value: "ITAR controlled", expression: null, isEquation: false }] }),
    });
    const plan = planPackAndGo(zip, {
      readFile: fakeZip({
        "Top.SLDASM": top,
        "Plate.SLDPRT": info({ properties: [{ name: "Notice", value: "ITAR controlled", expression: null, isEquation: false }] }),
      }).readFile,
    });
    expect(plan.markings).toEqual([expect.objectContaining({ file: "Plate.SLDPRT", property: "Notice" })]);
  });

  it("classifies purchases and sanitizes names", () => {
    expect(classifyPurchase({ fileName: "2390T5_Low-Profile Swivel Caster.STEP", originalPath: null, properties: [] })).toEqual({
      purchased: false,
      source: null,
      catalogNumber: "2390T5",
      suggestion: "catalog_part_number",
    });
    const mcmaster = [{ name: "Description", value: "from McMaster-Carr", expression: null, isEquation: false }];
    // The name must be exactly a catalog number for metadata to confirm it.
    expect(classifyPurchase({ fileName: "2390T5_Caster.SLDPRT", originalPath: null, properties: mcmaster }).purchased).toBe(false);
    expect(classifyPurchase({ fileName: "2390T5.SLDPRT", originalPath: null, properties: mcmaster })).toMatchObject({
      purchased: true,
      catalogNumber: "2390T5",
    });
    expect(classifyPurchase({ fileName: "1A1.SLDPRT", originalPath: null, properties: mcmaster }).purchased).toBe(false);
    expect(classifyPurchase({ fileName: "Bracket 2.SLDPRT", originalPath: "C:\\Work\\Bracket 2.SLDPRT", properties: [] }).purchased).toBe(
      false,
    );
    expect(safeStorageName("../../Ünïcode part (2).SLDPRT")).toBe("Unicode-part-2-.SLDPRT");
    expect(safeOriginalName("a/b\\c\u0001.SLDPRT")).toBe("a_b_c_.SLDPRT");
    expect(normalizeFileBasename("Hex Nut_AM.sldprt")).toBe("hex-nut-am");
  });
});

describe("runCadPackageImport fencing and failures", () => {
  const simpleZip = () => {
    const top = assemblyInfo([configuration("Default", [component("Plate", "Plate.SLDPRT")], true)]);
    return fakeZip({ "Top.SLDASM": top, "Plate.SLDPRT": info({}) });
  };

  it("runs the export-control check first and closes a denied import without downloading", async () => {
    const { ports, calls, record, downloads } = fakePorts({ source: new Uint8Array(), exportControl: "denied" });
    const outcome = await runCadPackageImport(ports, { importId: record.id, attempt: 1 });
    expect(outcome).toMatchObject({ status: "failed", error: "export_control:export_declaration_missing" });
    expect(fns(calls)).toEqual(["cad_import_finish"]);
    expect(downloads()).toBe(0);
  });

  it("lets a failed export-control lookup propagate (the task retries) without touching the import", async () => {
    const { ports, calls, record } = fakePorts({ source: new Uint8Array(), exportControl: "lookup_failed" });
    await expect(runCadPackageImport(ports, { importId: record.id, attempt: 1 })).rejects.toThrow("lookup failed");
    expect(calls).toEqual([]);
  });

  it("treats a superseded attempt or a closed import as final without any call", async () => {
    const superseded = fakePorts({ source: new Uint8Array(), record: { attempt: 2 } });
    expect(await runCadPackageImport(superseded.ports, { importId: superseded.record.id, attempt: 1 })).toMatchObject({ status: "stale" });
    expect(superseded.calls).toEqual([]);
    const closed = fakePorts({ source: new Uint8Array(), record: { status: "succeeded" } });
    expect(await runCadPackageImport(closed.ports, { importId: closed.record.id, attempt: 1 })).toMatchObject({ status: "stale" });
    expect(closed.calls).toEqual([]);
  });

  it("stops at the first stale-attempt answer and never finishes", async () => {
    const { zip } = simpleZip();
    const { ports, calls, record } = fakePorts({
      source: zip,
      rpcError: (call) => (call.fn === "cad_import_resolve_item" ? "cad_import_stale_attempt" : null),
    });
    const outcome = await runCadPackageImport(ports, { importId: record.id, attempt: 1 });
    expect(outcome).toMatchObject({ status: "stale" });
    expect(fns(calls).filter((fn) => fn === "cad_import_resolve_item")).toHaveLength(1);
    expect(fns(calls)).not.toContain("cad_import_finish");
  });

  it("finishes partial when one item conflicts, and writes no BOM for the assembly that needed it", async () => {
    const top = assemblyInfo([configuration("Default", [component("Plate", "Plate.SLDPRT"), component("Bolt", "Bolt.SLDPRT")], true)]);
    const { zip, readFile } = fakeZip({ "Top.SLDASM": top, "Plate.SLDPRT": info({}), "Bolt.SLDPRT": info({}) });
    const { ports, calls, record } = fakePorts({
      source: zip,
      rpcError: (call) =>
        call.fn === "cad_import_resolve_item" && call.args.p_filename === "Bolt.SLDPRT" ? "pdm_identity_conflict" : null,
    });
    const outcome = await runCadPackageImport(ports, { importId: record.id, attempt: 1 }, { readFile });
    expect(outcome.status).toBe("partial");
    // A BOM is written whole or not at all.
    expect(boms(calls)).toEqual([]);
    const report = finishOf(calls).p_report as { errors: Array<Record<string, unknown>> };
    expect(report.errors).toEqual([
      expect.objectContaining({ file: "Bolt.SLDPRT", code: "pdm_identity_conflict" }),
      expect.objectContaining({ file: "Top.SLDASM", code: "bom_line_skipped", instance: "Bolt<1>" }),
      expect.objectContaining({ file: "Top.SLDASM", code: "bom_incomplete", missing_lines: 1 }),
    ]);
    expect(finishOf(calls).p_root_item_version_id).toBeTruthy();
  });

  it("skips a second file that claims a part number already used in the package", async () => {
    const pn = (value: string) => info({ properties: [{ name: "PartNo", value, expression: null, isEquation: false }] });
    const top = assemblyInfo([configuration("Default", [component("A", "A.SLDPRT"), component("B", "B.SLDPRT")], true)]);
    const { zip, readFile } = fakeZip({ "Top.SLDASM": top, "A.SLDPRT": pn("P-1"), "B.SLDPRT": pn("p-1 ") });
    const { ports, calls, record } = fakePorts({ source: zip });
    expect(await runCadPackageImport(ports, { importId: record.id, attempt: 1 }, { readFile })).toMatchObject({ status: "partial" });
    expect(resolves(calls).map((args) => args.p_filename)).toEqual(["A.SLDPRT", "Top.SLDASM"]);
    const report = finishOf(calls).p_report as { errors: Array<Record<string, unknown>> };
    expect(report.errors[0]).toMatchObject({ file: "B.SLDPRT", code: "duplicate_identity" });
  });

  it("refuses an export-control marking in a SOLIDWORKS property before any upload or item", async () => {
    const top = assemblyInfo([configuration("Default", [component("Plate", "Plate.SLDPRT")], true)]);
    const { zip, readFile } = fakeZip({
      "Top.SLDASM": top,
      "Plate.SLDPRT": info({ properties: [{ name: "Notice", value: "ITAR controlled", expression: null, isEquation: false }] }),
    });
    const { ports, calls, uploads, record } = fakePorts({ source: zip });
    expect(await runCadPackageImport(ports, { importId: record.id, attempt: 1 }, { readFile })).toMatchObject({
      status: "failed",
      error: "export_control:export_marking",
    });
    expect(fns(calls)).toEqual(["cad_import_progress", "cad_import_finish"]);
    expect(uploads.size).toBe(0);
  });

  it("imports one subassembly used in two configurations as two nodes with their own BOMs", async () => {
    const big = component("Wheel", "Wheel.SLDASM", { configurationName: "Big", children: [component("Hub", "Hub.SLDPRT"), component("Tire", "Tire.SLDPRT")] });
    const small = component("Wheel", "Wheel.SLDASM", { configurationName: "Small", instanceNumber: 2, children: [component("Hub", "Hub.SLDPRT")] });
    const top = assemblyInfo([configuration("Default", [big, small], true)]);
    const { zip, readFile } = fakeZip({
      "Top.SLDASM": top,
      "Wheel.SLDASM": assemblyInfo([configuration("Big", big.children, true), configuration("Small", small.children, false)]),
      "Hub.SLDPRT": info({}),
      "Tire.SLDPRT": info({}),
    });
    const plan = planPackAndGo(zip, { readFile });
    const wheels = plan.nodes.filter((node) => node.fileName === "Wheel.SLDASM");
    expect(wheels.map((node) => [node.configurationName, node.lines.length])).toEqual([
      ["Big", 2],
      ["Small", 1],
    ]);
    const { ports, calls, record } = fakePorts({ source: zip });
    expect(await runCadPackageImport(ports, { importId: record.id, attempt: 1 }, { readFile })).toMatchObject({ status: "succeeded" });
    const wheelResolves = resolves(calls).filter((args) => args.p_filename === "Wheel.SLDASM");
    expect(wheelResolves.map((args) => args.p_configuration_name)).toEqual(["Big", "Small"]);
    expect(boms(calls).map((bom) => (bom.p_lines as unknown[]).length)).toEqual([2, 1, 2]);
  });

  it("never falls back to another configuration when the last-saved one has no tree", async () => {
    const top = assemblyInfo([
      { ...configuration("Short", [component("Plate", "Plate.SLDPRT")], true), treeAvailable: false },
      configuration("Long", [component("Plate", "Plate.SLDPRT"), component("Plate", "Plate.SLDPRT", { instanceNumber: 2 })], false),
    ]);
    const { zip, readFile } = fakeZip({ "Top.SLDASM": top, "Plate.SLDPRT": info({}) });
    const plan = planPackAndGo(zip, { readFile });
    expect(plan.incomplete).toBe(true);
    expect(plan.report.errors).toEqual([expect.objectContaining({ code: "last_saved_configuration_unreadable", configuration: "Short" })]);
    const { ports, calls, record } = fakePorts({ source: zip });
    expect(await runCadPackageImport(ports, { importId: record.id, attempt: 1 }, { readFile })).toMatchObject({ status: "partial" });
    expect(boms(calls)).toEqual([]);
    expect(resolves(calls).find((args) => args.p_kind === "assembly")).toMatchObject({ p_configuration_name: "Short" });
  });

  it("writes no BOM for a subassembly whose tree the parent does not hold", async () => {
    const wheel = component("Wheel", "Wheel.SLDASM", { configurationName: "Big", children: [] });
    const top = assemblyInfo([configuration("Default", [wheel, component("Plate", "Plate.SLDPRT")], true)]);
    const wheelInfo = assemblyInfo([configuration("Big", [component("Hub", "Hub.SLDPRT")], true)]);
    const { zip, readFile } = fakeZip({ "Top.SLDASM": top, "Wheel.SLDASM": wheelInfo, "Plate.SLDPRT": info({}), "Hub.SLDPRT": info({}) });
    const { ports, calls, record } = fakePorts({ source: zip });
    expect(await runCadPackageImport(ports, { importId: record.id, attempt: 1 }, { readFile })).toMatchObject({ status: "partial" });
    const report = finishOf(calls).p_report as { errors: Array<Record<string, unknown>> };
    expect(report.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ file: "Wheel.SLDASM", code: "assembly_tree_unreadable" }),
        expect.objectContaining({ file: "Wheel.SLDASM", code: "bom_incomplete", tree_unknown: true }),
        expect.objectContaining({ file: "Top.SLDASM", code: "bom_line_skipped", reason: "child_bom_incomplete" }),
        expect.objectContaining({ file: "Top.SLDASM", code: "bom_incomplete", child_boms_incomplete: 1 }),
      ]),
    );
    // Neither BOM is written: the wheel's is unknown, and the top's would hold a wheel with a stale BOM.
    expect(boms(calls)).toEqual([]);
  });

  it("follows a sibling version write_bom answers with as unchanged", async () => {
    const wheel = component("Wheel", "Wheel.SLDASM", { configurationName: "Big", children: [component("Hub", "Hub.SLDPRT")] });
    const top = assemblyInfo([configuration("Default", [wheel], true)]);
    const { zip, readFile } = fakeZip({
      "Top.SLDASM": top,
      "Wheel.SLDASM": assemblyInfo([configuration("Big", wheel.children, true)]),
      "Hub.SLDPRT": info({}),
    });
    const { ports, calls, record } = fakePorts({
      source: zip,
      resolveOutcome: () => "reused",
      bomOutcome: () => "unchanged",
      bomVersion: (call) => (call.args.p_assembly_item_version_id === "version-2" ? "wheel-sibling" : null),
    });
    expect(await runCadPackageImport(ports, { importId: record.id, attempt: 1 }, { readFile })).toMatchObject({ status: "succeeded" });
    const [, topBom] = boms(calls);
    expect(topBom.p_lines).toEqual([expect.objectContaining({ child_item_version_id: "wheel-sibling" })]);
    const report = finishOf(calls).p_report as { files: Array<Record<string, unknown>> };
    expect(report.files.find((file) => file.name === "Wheel.SLDASM")).toMatchObject({ item_version_id: "wheel-sibling", bom_outcome: "unchanged" });
  });

  it("counts possible duplicates in the report without naming other projects' items", async () => {
    const { zip, readFile } = fakeZip({ "Plate.SLDPRT": info({ properties: [{ name: "PartNo", value: "P-1", expression: null, isEquation: false }] }) });
    const { ports, calls, record } = fakePorts({ source: zip, duplicateCount: () => 2 });
    expect(await runCadPackageImport(ports, { importId: record.id, attempt: 1 }, { readFile })).toMatchObject({ status: "succeeded" });
    const report = finishOf(calls).p_report as Record<string, unknown>;
    expect(report.possible_duplicates).toEqual([{ name: "Plate.SLDPRT", part_number: "P-1", item_id: "item-Plate.SLDPRT", count: 2 }]);
    expect(report).not.toHaveProperty("part_number_elsewhere");
  });

  it("lets a transient database error fail the task so it retries, instead of failing the file", async () => {
    const { zip, readFile } = fakeZip({ "Plate.SLDPRT": info({}) });
    const lost = fakePorts({ source: zip, rpcError: (call) => (call.fn === "cad_import_resolve_item" ? "fetch failed" : null), rpcCode: null });
    await expect(runCadPackageImport(lost.ports, { importId: lost.record.id, attempt: 1 }, { readFile })).rejects.toBeInstanceOf(CadImportRpcError);
    expect(fns(lost.calls)).not.toContain("cad_import_finish");
    const deadlock = fakePorts({ source: zip, rpcError: (call) => (call.fn === "cad_import_resolve_item" ? "deadlock detected" : null), rpcCode: "40P01" });
    await expect(runCadPackageImport(deadlock.ports, { importId: deadlock.record.id, attempt: 1 }, { readFile })).rejects.toThrow("deadlock");
    expect(isTransientRpcError(new CadImportRpcError("pdm_identity_conflict", "P0001"))).toBe(false);
    expect(isTransientRpcError(new CadImportRpcError("canceling statement due to statement timeout", "57014"))).toBe(true);
    expect(isTransientRpcError(new Error("fetch failed"))).toBe(false);
  });

  it("points parents and the root at the new version the database makes for a changed BOM", async () => {
    const wheel = component("Wheel", "Wheel.SLDASM", { configurationName: "Big", children: [component("Hub", "Hub.SLDPRT")] });
    const top = assemblyInfo([configuration("Default", [wheel], true)]);
    const { zip, readFile } = fakeZip({
      "Top.SLDASM": top,
      "Wheel.SLDASM": assemblyInfo([configuration("Big", wheel.children, true)]),
      "Hub.SLDPRT": info({}),
    });
    const { ports, calls, record } = fakePorts({ source: zip, resolveOutcome: () => "reused", bomOutcome: () => "new_version" });
    const outcome = await runCadPackageImport(ports, { importId: record.id, attempt: 1 }, { readFile });
    expect(outcome).toMatchObject({ status: "succeeded", counts: expect.objectContaining({ bom_new_version: 2 }) });
    const [wheelBom, topBom] = boms(calls);
    expect(wheelBom.p_assembly_item_version_id).toBe("version-2");
    expect(topBom.p_lines).toEqual([expect.objectContaining({ child_item_version_id: "version-2-bom" })]);
    expect(finishOf(calls).p_root_item_version_id).toBe("version-3-bom");
  });

  it("fences every upload: a superseded attempt never reaches storage", async () => {
    const { zip, readFile } = simpleZip();
    let progress = 0;
    const { ports, calls, uploads, record } = fakePorts({
      source: zip,
      rpcError: (call) => (call.fn === "cad_import_progress" && (progress += 1) > 2 ? "cad_import_stale_attempt" : null),
    });
    expect(await runCadPackageImport(ports, { importId: record.id, attempt: 1 }, { readFile })).toMatchObject({ status: "stale" });
    expect(uploads.size).toBe(0);
    expect(fns(calls)).not.toContain("cad_import_add_member_file");
  });

  it("settles a failed import, treats an already-closed one as settled, and reports a failed close", async () => {
    const payload = { importId: "11111111-1111-4111-8111-111111111111", attempt: 1 };
    const closes = (error: string | null) =>
      failCadImport(
        {
          ...fakePorts({ source: new Uint8Array() }).ports,
          rpc: async () => {
            if (error) throw new CadImportRpcError(error);
            return null;
          },
        },
        payload,
        "boom",
      );
    expect(await closes(null)).toBe(true);
    expect(await closes("cad_import_not_open")).toBe(true);
    expect(await closes("connection reset")).toBe(false);
    expect(new CadImportSettleError("x").name).toBe("CadImportSettleError");
  });

  it("refuses a payload without a valid import id and attempt", () => {
    expect(() => parseCadImportPayload({ cad_import_id: "x", attempt: 1 })).toThrow();
    expect(() => parseCadImportPayload({ cad_import_id: "11111111-1111-4111-8111-111111111111", attempt: 0 })).toThrow();
    expect(parseCadImportPayload({ cad_import_id: "11111111-1111-4111-8111-111111111111", attempt: 3 })).toEqual({
      importId: "11111111-1111-4111-8111-111111111111",
      attempt: 3,
    });
  });

  it("closes a damaged zip as failed", async () => {
    const { ports, calls, record } = fakePorts({ source: Buffer.from("this is not a zip archive") });
    expect(await runCadPackageImport(ports, { importId: record.id, attempt: 1 })).toMatchObject({ status: "failed", error: "zip_not_zip" });
    expect(finishOf(calls)).toMatchObject({ p_status: "failed" });
  });
});

describe("package size cap and member buffers (OVD-1212)", () => {
  const MiB = 1024 * 1024;
  /** Caps scaled down from the real 250 MiB ones, so a near-cap package stays cheap to build. */
  const limits = { maxSourceBytes: 4 * MiB, maxMemberBytes: 4 * MiB };

  /** A stored (uncompressed) Pack and Go of the given member sizes; the reader matches by file name. */
  function sizedPackage(sizes: Record<string, number>, infos: Record<string, SolidWorksFileInfo>) {
    const zip = buildZip(
      Object.entries(sizes).map(([name, size], n) => ({ name, data: new Uint8Array(size).fill(n + 1), deflate: false })),
    );
    const readFile = (_bytes: Uint8Array, options: { fileName?: string } = {}): SolidWorksReadResult => {
      const found = infos[options.fileName ?? ""];
      return found ? { status: "ok", file: found } : { status: "unsupported", reason: "corrupt", message: "unreadable" };
    };
    return { zip, readFile };
  }

  /** Counts every member inflation and the bytes the import holds (archive plus members read). */
  function meteredReads(zip: Uint8Array) {
    const reads: string[] = [];
    const buffers = new Set<Uint8Array>();
    let held = zip.byteLength;
    let peak = held;
    const readEntry: typeof readZipEntry = (archive, entry) => {
      const bytes = readZipEntry(archive, entry);
      reads.push(entry.name);
      buffers.add(bytes);
      held += bytes.byteLength;
      peak = Math.max(peak, held);
      return bytes;
    };
    return { readEntry, reads, buffers, peak: () => peak };
  }

  it("keeps the shared caps at the worker's memory budget", () => {
    expect(CAD_IMPORT_MAX_SOURCE_BYTES).toBe(250 * MiB);
    expect(CAD_IMPORT_MAX_MEMBER_BYTES).toBe(250 * MiB);
    expect(CAD_IMPORT_MEMORY_BUDGET_BYTES).toBe(500 * MiB);
  });

  it("refuses a source over the cap as a clean failed import before downloading it", async () => {
    const { ports, calls, record, downloads } = fakePorts({
      source: new Uint8Array(),
      record: {
        source: { id: "source-file", bucket: "job-files", path: "job/big.zip", originalName: "big.zip", sizeBytes: CAD_IMPORT_MAX_SOURCE_BYTES + 1 },
      },
    });
    const outcome = await runCadPackageImport(ports, { importId: record.id, attempt: 1 });
    expect(outcome).toEqual({ status: "failed", importId: record.id, attempt: 1, error: "source_too_large", counts: {} });
    expect(downloads()).toBe(0);
    expect(fns(calls)).toEqual(["cad_import_finish"]);
    const finish = finishOf(calls);
    expect(finish).toMatchObject({ p_status: "failed", p_root_item_version_id: null });
    expect(String(finish.p_error)).toMatch(/^source_too_large: /);
    expect((finish.p_report as { errors: unknown[] }).errors).toEqual([
      { code: "source_too_large", size_bytes: CAD_IMPORT_MAX_SOURCE_BYTES + 1, max_bytes: CAD_IMPORT_MAX_SOURCE_BYTES },
    ]);
  });

  it("passes job_files.size_bytes to the download as its size hint", async () => {
    const { ports, record } = fakePorts({
      source: new Uint8Array(),
      record: { source: { id: "source-file", bucket: "job-files", path: "job/p.zip", originalName: "p.zip", sizeBytes: 4321 } },
    });
    const asked: unknown[][] = [];
    ports.download = async (...args) => {
      asked.push(args);
      throw new CadImportSourceTooLargeError(1, 0);
    };
    await runCadPackageImport(ports, { importId: record.id, attempt: 1 });
    expect(asked).toEqual([["job-files", "job/p.zip", 4321]]);
  });

  it("refuses a download the storage port finds oversized, or bytes past the cap, as a clean failed import", async () => {
    const refused = fakePorts({ source: new Uint8Array() });
    refused.ports.download = async () => {
      throw new CadImportSourceTooLargeError(CAD_IMPORT_MAX_SOURCE_BYTES + 5, CAD_IMPORT_MAX_SOURCE_BYTES);
    };
    expect(await runCadPackageImport(refused.ports, { importId: refused.record.id, attempt: 1 })).toMatchObject({
      status: "failed",
      error: "source_too_large",
    });
    expect(fns(refused.calls)).toEqual(["cad_import_progress", "cad_import_finish"]);
    expect((finishOf(refused.calls).p_report as { errors: unknown[] }).errors).toEqual([
      { code: "source_too_large", size_bytes: CAD_IMPORT_MAX_SOURCE_BYTES + 5, max_bytes: CAD_IMPORT_MAX_SOURCE_BYTES },
    ]);

    // The port's own cap rejected it, not the runner's: the refusal reports the port's cap.
    const portCap = 64 * MiB;
    const portCapped = fakePorts({ source: new Uint8Array() });
    portCapped.ports.download = async () => {
      throw new CadImportSourceTooLargeError(portCap + 1, portCap);
    };
    await runCadPackageImport(portCapped.ports, { importId: portCapped.record.id, attempt: 1 });
    const portFinish = finishOf(portCapped.calls);
    expect((portFinish.p_report as { errors: unknown[] }).errors).toEqual([
      { code: "source_too_large", size_bytes: portCap + 1, max_bytes: portCap },
    ]);
    expect(portFinish.p_error).toBe(`source_too_large: ${portCap + 1} bytes, at most ${portCap} allowed`);

    // The size was unknown up front and the port let it through: the bytes are checked too.
    const { zip, readFile } = sizedPackage({ "Plate.SLDPRT": limits.maxSourceBytes }, { "Plate.SLDPRT": info({}) });
    const over = fakePorts({ source: zip });
    const metered = meteredReads(zip);
    const outcome = await runCadPackageImport(over.ports, { importId: over.record.id, attempt: 1 }, { readFile, readEntry: metered.readEntry, limits });
    expect(outcome).toMatchObject({ status: "failed", error: "source_too_large" });
    expect(metered.reads).toEqual([]);
    expect(over.uploads.size).toBe(0);
    expect(resolves(over.calls)).toEqual([]);
  });

  it("refuses a package whose members expand past the member cap before reading any of them", async () => {
    // Stored entries (no compression ratio to trip) under a roomier source cap, so only the
    // aggregate member check rejects: 4 MiB + 1 byte of members against a 4 MiB member cap.
    const memberCapped = { maxSourceBytes: 8 * MiB, maxMemberBytes: 4 * MiB };
    const { zip } = sizedPackage({ "A.SLDPRT": 2 * MiB, "B.SLDPRT": 2 * MiB + 1 }, {});
    expect(zip.byteLength).toBeLessThan(memberCapped.maxSourceBytes);
    const { ports, calls, record, uploads } = fakePorts({ source: zip });
    const metered = meteredReads(zip);
    const outcome = await runCadPackageImport(
      ports,
      { importId: record.id, attempt: 1 },
      { readFile: sizedPackage({}, {}).readFile, readEntry: metered.readEntry, limits: memberCapped },
    );
    expect(outcome).toMatchObject({ status: "failed", error: "zip_limits_exceeded" });
    expect(metered.reads).toEqual([]);
    expect(uploads.size).toBe(0);
    expect(finishOf(calls)).toMatchObject({ p_status: "failed" });
  });

  it("reads each near-cap package member once and reuses its buffer for upload", async () => {
    const plate = component("Plate", "Plate.SLDPRT");
    const top = assemblyInfo([
      configuration(
        "Default",
        [
          plate,
          component("Bracket", "Bracket.SLDPRT"),
          component("Bracket", "Bracket.SLDPRT", { instanceNumber: 2, configurationName: "Long" }),
          component("Pin", "Pin.SLDPRT"),
        ],
        true,
      ),
    ]);
    // 4 MiB less 4 KiB of members: the archive's headers keep it just under the 4 MiB source cap.
    const sizes = { "Top.SLDASM": 64 * 1024, "Plate.SLDPRT": 2 * MiB, "Bracket.SLDPRT": MiB, "Pin.SLDPRT": MiB - 68 * 1024 };
    const { zip, readFile } = sizedPackage(sizes, {
      "Top.SLDASM": top,
      "Plate.SLDPRT": info({}),
      "Bracket.SLDPRT": info({ configurationNames: ["Default", "Long"] }),
      "Pin.SLDPRT": info({}),
    });
    const memberTotal = Object.values(sizes).reduce((a, b) => a + b, 0);
    expect(memberTotal).toBe(limits.maxMemberBytes - 4 * 1024);
    expect(zip.byteLength).toBeGreaterThan(limits.maxSourceBytes - 4 * 1024);
    expect(zip.byteLength).toBeLessThanOrEqual(limits.maxSourceBytes);

    const { ports, calls, record } = fakePorts({ source: zip });
    const uploaded: Uint8Array[] = [];
    const upload = ports.upload;
    ports.upload = async (bucket, storagePath, bytes) => {
      uploaded.push(bytes);
      await upload(bucket, storagePath, bytes);
    };
    const metered = meteredReads(zip);
    const outcome = await runCadPackageImport(ports, { importId: record.id, attempt: 1 }, { readFile, readEntry: metered.readEntry, limits });
    expect(outcome).toMatchObject({ status: "succeeded" });

    // One inflation per member, though Bracket.SLDPRT becomes two nodes (one per configuration).
    expect([...metered.reads].sort()).toEqual(Object.keys(sizes).sort());
    expect(resolves(calls).filter((args) => args.p_filename === "Bracket.SLDPRT")).toHaveLength(2);
    // Every upload is a buffer planning read, never a fresh copy.
    expect(uploaded).toHaveLength(4);
    expect(uploaded.filter((bytes) => bytes.byteLength === sizes["Bracket.SLDPRT"])).toHaveLength(1);
    for (const bytes of uploaded) expect(metered.buffers.has(bytes)).toBe(true);
    // Counted through the readEntry seam (the parser here is a stub, so its own allocations are not
    // in this number): the archive and returned member buffers, excluding temporary allocations.
    expect(metered.peak()).toBe(zip.byteLength + memberTotal);
    expect(metered.peak()).toBeLessThanOrEqual(limits.maxSourceBytes + limits.maxMemberBytes);
    expect(planPackAndGo(zip, { readFile, limits }).memberBytes).toBe(memberTotal);
  });
  it("runs the real SOLIDWORKS parser on the synthetic fixtures and still reads each member once", async () => {
    const members = {
      "candidate/synthetic-assembly.SLDASM": read(path.join(SW, "synthetic-assembly.SLDASM")),
      "candidate/parts/baseline-5mm.SLDPRT": read(path.join(SW, "parts/baseline-5mm.SLDPRT")),
      "candidate/parts/candidate-8mm.SLDPRT": read(path.join(SW, "parts/candidate-8mm.SLDPRT")),
    };
    const zip = buildZip([
      ...Object.entries(members).map(([name, data]) => ({ name, data })),
      { name: "candidate/synthetic-assembly.SLDDRW", data: "drawing" },
    ]);
    const memberTotal = Object.values(members).reduce((total, bytes) => total + bytes.byteLength, 0);
    const { ports, calls, record } = fakePorts({ source: zip });
    const uploaded: Uint8Array[] = [];
    const upload = ports.upload;
    ports.upload = async (bucket, storagePath, bytes) => {
      uploaded.push(bytes);
      await upload(bucket, storagePath, bytes);
    };
    const metered = meteredReads(zip);
    // No readFile option: the real reader parses every member.
    const outcome = await runCadPackageImport(ports, { importId: record.id, attempt: 1 }, { readEntry: metered.readEntry });
    expect(outcome).toMatchObject({ status: "succeeded" });
    expect(resolves(calls)).toHaveLength(3);
    // The drawing is never inflated; each SOLIDWORKS member is inflated once.
    expect([...metered.reads].sort()).toEqual(Object.keys(members).sort());
    expect(uploaded).toHaveLength(3);
    for (const bytes of uploaded) expect(metered.buffers.has(bytes)).toBe(true);
    expect(metered.peak()).toBe(zip.byteLength + memberTotal);
  });

  it("reads each scaled package member once and reuses its buffer for upload", async () => {
    const member = 8 * MiB;
    const sizes = { "Top.SLDASM": member, "Plate.SLDPRT": member, "Pin.SLDPRT": member };
    const top = assemblyInfo([configuration("Default", [component("Plate", "Plate.SLDPRT"), component("Pin", "Pin.SLDPRT")], true)]);
    const scaled = { maxSourceBytes: 32 * MiB, maxMemberBytes: 32 * MiB };
    const { zip, readFile } = sizedPackage(sizes, { "Top.SLDASM": top, "Plate.SLDPRT": info({}), "Pin.SLDPRT": info({}) });
    const { ports, record } = fakePorts({ source: zip });
    const metered = meteredReads(zip);
    const uploaded: Uint8Array[] = [];
    const upload = ports.upload;
    ports.upload = async (bucket, storagePath, bytes) => {
      uploaded.push(bytes);
      await upload(bucket, storagePath, bytes);
    };
    const outcome = await runCadPackageImport(ports, { importId: record.id, attempt: 1 }, { readFile, readEntry: metered.readEntry, limits: scaled });
    expect(outcome).toMatchObject({ status: "succeeded" });
    expect([...metered.reads].sort()).toEqual(Object.keys(sizes).sort());
    expect(uploaded).toHaveLength(3);
    for (const bytes of uploaded) expect(metered.buffers.has(bytes)).toBe(true);
    // Counts the archive and member buffers, not decompression or parser working memory or GC retention.
    expect(metered.peak()).toBe(zip.byteLength + 3 * member);
    expect(metered.peak()).toBeLessThanOrEqual(scaled.maxSourceBytes + scaled.maxMemberBytes);
  });
});

describe("assembly STEP import", () => {
  const stepRecord = {
    sourceKind: "step_assembly" as const,
    source: { id: "source-file", bucket: "job-files", path: "job/frame.step", originalName: "frame-assembly.step", sizeBytes: null },
  };

  it("splits an assembly into parts and subassemblies and points assembly versions at the upload", async () => {
    const bytes = read(path.join(STEP, "frame-assembly.step"));
    const { ports, calls, uploads, record } = fakePorts({ source: bytes, record: stepRecord });
    const outcome = await runCadPackageImport(ports, { importId: record.id, attempt: 1 }, { split: inProcess });
    expect(outcome.status).toBe("succeeded");
    const resolved = resolves(calls);
    const assemblies = resolved.filter((args) => args.p_kind === "assembly");
    const parts = resolved.filter((args) => args.p_kind === "part");
    expect(assemblies.length).toBeGreaterThan(0);
    expect(assemblies.every((args) => args.p_job_file_id === "source-file")).toBe(true);
    expect(parts.every((args) => typeof args.p_job_file_id === "string" && String(args.p_job_file_id).startsWith("file-"))).toBe(true);
    expect(parts.every((args) => /^[0-9a-f]{64}$/.test(String(args.p_geometry_signature)))).toBe(true);
    expect(uploads.size).toBe(parts.length);
    // The top-level assembly is resolved last, under the uploaded file's name.
    expect(resolved[resolved.length - 1]).toMatchObject({ p_kind: "assembly", p_filename: "frame-assembly.step" });
    expect(boms(calls).length).toBe(assemblies.length);
  });

  it("writes the same part files every time the same STEP is imported", async () => {
    const bytes = read(path.join(STEP, "frame-assembly.step"));
    const shas = async () => {
      const { ports, uploads, record } = fakePorts({ source: bytes, record: stepRecord });
      await runCadPackageImport(ports, { importId: record.id, attempt: 1 }, { split: inProcess });
      return [...uploads.keys()].sort();
    };
    const first = await shas();
    await new Promise((resolve) => setTimeout(resolve, 1100));
    expect(await shas()).toEqual(first);
  });

  it("keeps a multi-body part as one part with a split suggestion", async () => {
    const plan = await planStepAssembly(read(path.join(STEP, "flat-multibody.step")), "flat.step", { split: inProcess });
    expect(plan.nodes).toHaveLength(1);
    expect(plan.nodes[0]).toMatchObject({ kind: "part", file: { kind: "source" } });
    expect(plan.report.split_suggestions).toEqual([expect.objectContaining({ bodies: 13, suggestion: "Split into 13 parts" })]);
  });

  it("falls back to the whole file as one part when the structure cannot be read", async () => {
    const plan = await planStepAssembly(Buffer.from("not step"), "thing.step", { split: inProcess });
    expect(plan.nodes).toHaveLength(1);
    expect(plan.report.step_fallback).toMatchObject({ reason: "not_step" });
  });

  it("reads the STEP file in the sandbox, and a file that breaks its memory limit becomes one whole-file part", async () => {
    const entry = await stepSandboxEntry();
    const bytes = read(path.join(STEP, "frame-assembly.step"));
    const sandboxed = await planStepAssembly(bytes, "frame-assembly.step", {
      split: (input) => splitStepInSandbox(input, { entry, extractParts: true, timestamp: EXTRACTED_STEP_TIMESTAMP }),
    });
    const local = await planStepAssembly(bytes, "frame-assembly.step", { split: inProcess });
    expect(sandboxed.nodes.map((node) => [node.key, node.kind, node.geometrySignature])).toEqual(
      local.nodes.map((node) => [node.key, node.kind, node.geometrySignature]),
    );
    const starved = await planStepAssembly(bytes, "frame-assembly.step", {
      split: (input) => splitStepInSandbox(input, { entry, extractParts: true, memoryMb: 16, timeoutMs: 1 }),
    });
    expect(starved.nodes).toEqual([expect.objectContaining({ key: "source", kind: "part", file: { kind: "source" } })]);
    expect(starved.report.step_fallback).toMatchObject({ reason: "resource_limit" });
  }, 60_000);

  it("keeps the file whole when a hijacked reader tries to read outside its directory or connect out", async () => {
    const entry = await stepSandboxHostileEntry();
    const outsideFile = fs.realpathSync(path.resolve(__dirname, "../../package.json"));
    for (const mode of ["read", "connect", "throw"]) {
      const plan = await planStepAssembly(read(path.join(STEP, "frame-assembly.step")), "frame-assembly.step", {
        // The hostile stand-in takes its orders from the bytes it is given in place of the STEP file.
        split: () => splitStepInSandbox(new TextEncoder().encode(JSON.stringify({ mode, outsideFile, port: 9 })), { entry }),
      });
      expect(plan.nodes, mode).toEqual([expect.objectContaining({ key: "source", kind: "part", file: { kind: "source" } })]);
      expect(plan.report.step_fallback, mode).toMatchObject({ reason: "corrupt" });
    }
  }, 60_000);

  it("keeps the file whole when the sandbox cannot start, and lets any other error through", async () => {
    const bytes = read(path.join(STEP, "frame-assembly.step"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const plan = await planStepAssembly(bytes, "frame-assembly.step", {
        split: () => Promise.reject(new StepSandboxStartError("The STEP reader is missing: /app/dist/cad-import/step-sandbox-child.js")),
      });
      expect(plan.nodes).toEqual([expect.objectContaining({ key: "source", kind: "part", file: { kind: "source" } })]);
      expect(plan.report.step_fallback).toEqual({ reason: "reader_unavailable", message: "The STEP reader could not be started; the file was kept whole." });
      // Never silent: every fallback to reader_unavailable is logged as an error with its cause.
      expect(logged).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(logged.mock.calls[0]![0]))).toMatchObject({
        level: "error",
        source: "cad_import.step_sandbox_start",
        fallback: "reader_unavailable",
        message: expect.stringContaining("step-sandbox-child.js"),
      });
    } finally {
      logged.mockRestore();
    }
    await expect(planStepAssembly(bytes, "frame-assembly.step", { split: () => Promise.reject(new Error("other")) })).rejects.toThrow("other");
  });

  it("stops before any write when the STEP header carries a marking", async () => {
    const { ports, calls, record } = fakePorts({
      source: read(path.join(STEP, "frame-assembly.step")),
      record: stepRecord,
      stepMarkings: ["itar"],
    });
    expect(await runCadPackageImport(ports, { importId: record.id, attempt: 1 }, { split: inProcess })).toMatchObject({
      status: "failed",
      error: "export_control:export_marking",
    });
    // The second progress call fences the header scan.
    expect(fns(calls)).toEqual(["cad_import_progress", "cad_import_progress", "cad_import_finish"]);
  });

  it("suggests same-geometry items elsewhere in the organization without merging", async () => {
    const bytes = read(path.join(STEP, "frame-assembly.step"));
    const plan = await planStepAssembly(bytes, "frame-assembly.step", { split: inProcess });
    const signature = plan.nodes.find((node) => node.geometrySignature)!.geometrySignature!;
    const { ports, calls, record } = fakePorts({
      source: bytes,
      record: stepRecord,
      geometry: [{ signature, itemId: "older-item", itemVersionId: "older-version" }],
    });
    await runCadPackageImport(ports, { importId: record.id, attempt: 1 }, { split: inProcess });
    const report = finishOf(calls).p_report as { geometry_suggestions: Array<Record<string, unknown>> };
    expect(
      report.geometry_suggestions.some((entry) => (entry.same_geometry_item_ids as string[] | undefined)?.includes("older-item")),
    ).toBe(true);
  });

  it("finishes the import with a warning when the same-geometry lookup fails", async () => {
    const bytes = read(path.join(STEP, "frame-assembly.step"));
    const { ports, calls, record } = fakePorts({ source: bytes, record: stepRecord, geometryError: new Error("URI too long") });
    expect(await runCadPackageImport(ports, { importId: record.id, attempt: 1 }, { split: inProcess })).toMatchObject({ status: "succeeded" });
    const report = finishOf(calls).p_report as { warnings: string[] };
    expect(report.warnings.some((warning) => warning.includes("Same-geometry suggestions are missing"))).toBe(true);
  });
});
