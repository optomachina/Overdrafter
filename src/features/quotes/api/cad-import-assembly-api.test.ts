import { readFileSync } from "node:fs";
import path from "node:path";
import occtImportJsFactory from "occt-import-js";
import { buildCostedBom, referenceBomGroups, rollupAssembly } from "@/features/assembly-bom";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Result = { data: unknown; error: unknown };
const tables = vi.hoisted(() => ({ rows: {} as Record<string, Result>, imports: { data: [], error: null } as Result }));

function chain(result: () => Result) {
  const builder: Record<string, unknown> = {};
  let start = 0;
  let end: number | null = null;
  for (const method of ["select", "eq", "in", "not", "order", "limit"]) builder[method] = () => builder;
  let requireRoot = false;
  builder.not = (column: string) => {
    requireRoot = column === "root_item_version_id";
    return builder;
  };
  builder.range = (from: number, to: number) => {
    start = from;
    end = to;
    return builder;
  };
  const page = (): Result => {
    const full = result();
    if (requireRoot && Array.isArray(full.data)) return { ...full, data: full.data.filter((r) => r.root_item_version_id) };
    if (full.error || !Array.isArray(full.data) || end == null) return full;
    return { data: (full.data as unknown[]).slice(start, end + 1), error: null };
  };
  builder.maybeSingle = () => Promise.resolve(page());
  builder.then = (resolve: (value: Result) => unknown) => resolve(page());
  return builder;
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: (table: string) => chain(() => tables.rows[table] ?? { data: [], error: null }) },
}));
vi.mock("./shared/rpc", () => ({ untypedSupabase: { from: () => chain(() => tables.imports) } }));

import { BOM_LOOKUP_CONCURRENCY, POSTGREST_PAGE, fetchAllRows, fetchImportedAssembly, mapWithConcurrency, mergeBomLines } from "./cad-import-assembly-api";

beforeEach(() => {
  tables.rows = {};
  tables.imports = { data: [], error: null };
});

describe("mergeBomLines", () => {
  it("merges placements of one part and configuration and keeps purchased only when every placement is", () => {
    const lines = mergeBomLines([
      { itemId: "a", name: "BRACKET", partNumber: null, configuration: null, quantity: 1, purchased: false },
      { itemId: "a", name: "BRACKET", partNumber: null, configuration: null, quantity: 2, purchased: false },
      { itemId: "a", name: "BRACKET", partNumber: null, configuration: "Long", quantity: 1, purchased: false },
      { itemId: "b", name: "SCREW", partNumber: "PN", configuration: null, quantity: 4, purchased: true },
      { itemId: "b", name: "SCREW", partNumber: "PN", configuration: null, quantity: 1, purchased: false },
    ]);
    expect(lines.map((line) => [line.name, line.configuration, line.quantity, line.purchased])).toEqual([
      ["BRACKET", null, 3, false],
      ["BRACKET", "Long", 1, false],
      ["SCREW", null, 5, false],
    ]);
  });
});

describe("fetchImportedAssembly", () => {
  it("matches imported names to a real STEP rollup and leaves mismatches untouched", async () => {
    const occt = await occtImportJsFactory({ locateFile: (file: string) => path.resolve("node_modules/occt-import-js/dist", file) });
    const geometry = occt.ReadStepFile(new Uint8Array(readFileSync("worker/src/cad-import/fixtures/frame-assembly.step")));
    expect(geometry.success).toBe(true);
    const rollup = rollupAssembly(geometry);
    expect(rollup.some((line) => line.name === "PLATE, BASE" && line.configuration === null)).toBe(true);
    tables.imports = { data: [{ status: "succeeded", root_item_version_id: "rv" }], error: null };
    tables.rows = {
      item_versions: { data: [{ id: "v", item_id: "i" }], error: null },
      items: { data: [{ id: "i", display_name: "PLATE, BASE", custom_or_cots_override: "reference" }], error: null },
      assembly_bom_lines: { data: [{ child_item_version_id: "v", quantity: 1, configuration_name: null }], error: null },
    };
    const imported = await fetchImportedAssembly("fixture-job");
    expect(imported?.lines[0]).toMatchObject({ name: "PLATE, BASE", configuration: null, partType: "reference" });
    const excluded = buildCostedBom(geometry, 1, referenceBomGroups(imported!.lines));
    expect(excluded.lines).toHaveLength(rollup.length - 1);
    expect(excluded.lines.some((line) => line.name === "PLATE, BASE")).toBe(false);
    const mismatch = imported!.lines.map((line) => ({ ...line, name: "PLATE, BASE (renamed)" }));
    expect(buildCostedBom(geometry, 1, referenceBomGroups(mismatch)).lines).toHaveLength(rollup.length);
  });

  it("returns null when the job has no finished import with a top-level assembly", async () => {
    expect(await fetchImportedAssembly("job-1")).toBeNull();
  });

  it("throws when the import lookup fails", async () => {
    tables.imports = { data: null, error: new Error("denied") };
    await expect(fetchImportedAssembly("job-1")).rejects.toThrow("denied");
  });

  it("returns the root version's native member file for preview provenance", async () => {
    tables.imports = { data: [{ status: "succeeded", root_item_version_id: "root-version" }], error: null };
    tables.rows = {
      item_versions: { data: { item_id: "root-item", job_file_id: "native-member" }, error: null },
      items: { data: { display_name: "Synthetic assembly" }, error: null },
    };
    expect(await fetchImportedAssembly("synthetic-package")).toMatchObject({ name: "Synthetic assembly", jobFileId: "native-member" });
  });

  it("keeps only distinct missing file names, including bought parts, without paths or internal details", async () => {
    const missing = [
      { file: "folder\\candidate-8mm.SLDPRT", assembly: "internal", list_only: true },
      { file: "folder/candidate-8mm.SLDPRT" }, { file: "clip.SLDPRT", purchased: true },
      { file: "no solid", reason: "no_geometry" }, 1, null, {}, { file: 7 }, { file: "  " },
    ];
    tables.imports = { data: [{ status: "partial", root_item_version_id: "rv", report: { missing } }], error: null };
    tables.rows = {
      item_versions: { data: { item_id: "root-item" }, error: null },
      items: { data: { display_name: "Synthetic assembly" }, error: null },
    };
    expect((await fetchImportedAssembly("job-1"))?.missingFiles).toEqual(["candidate-8mm.SLDPRT", "clip.SLDPRT"]);
  });

  it("retains the earlier BOM without assigning its report to a newer rootless upload", async () => {
    tables.imports = {
      data: [
        { status: "partial", root_item_version_id: null, report: { missing: [{ file: "new.SLDPRT" }] } },
        { status: "succeeded", root_item_version_id: "rv", report: { missing: [{ file: "old.SLDPRT" }] } },
      ],
      error: null,
    };
    tables.rows = {
      item_versions: { data: { item_id: "root-item", job_file_id: "old" }, error: null },
      items: { data: { display_name: "Earlier assembly" }, error: null },
    };
    expect(await fetchImportedAssembly("job-1")).toMatchObject({
      name: "Earlier assembly", jobFileId: "old", status: "succeeded",
      missingFiles: ["old.SLDPRT"], newerPackage: { missingFiles: ["new.SLDPRT"] },
    });
  });

  it("builds the assembly, merged lines and warnings", async () => {
    tables.imports = {
      data: [{ status: "partial", root_item_version_id: "rv", configuration_name: "Lip", report: { warnings: ["w1", 7, "w2"] } }],
      error: null,
    };
    tables.rows = {
      item_versions: { data: [{ id: "cv", item_id: "ci" }], error: null },
      items: { data: [{ id: "ci", display_name: "CHILD", part_number: null }], error: null },
      assembly_bom_lines: {
        data: [
          { child_item_version_id: "cv", quantity: 2, is_bought_part: false, configuration_name: null },
          { child_item_version_id: "cv", quantity: 1, is_bought_part: false, configuration_name: null },
          { child_item_version_id: "gone", quantity: 9, is_bought_part: false, configuration_name: null },
        ],
        error: null,
      },
    };
    const assembly = await fetchImportedAssembly("job-1");
    expect(assembly?.status).toBe("partial");
    expect(assembly?.configurationName).toBe("Lip");
    expect(assembly?.warnings).toEqual(["w1", "w2"]);
    expect(assembly?.missingFiles).toEqual([]);
    expect(assembly?.lines).toHaveLength(1);
    expect(assembly?.lines[0]).toMatchObject({ name: "CHILD", quantity: 3 });
    expect(assembly?.placements).toBe(12);
  });

  it("treats a bought-part BOM line as purchased unless the item has an explicit Custom override", async () => {
    tables.imports = {
      data: [{ status: "succeeded", root_item_version_id: "rv", configuration_name: null, report: null }],
      error: null,
    };
    tables.rows = {
      item_versions: { data: [{ id: "v-bought", item_id: "i-bought" }, { id: "v-custom", item_id: "i-custom" }], error: null },
      items: {
        data: [
          { id: "i-bought", display_name: "BOUGHT", part_number: null, is_purchased: false, custom_or_cots_override: null },
          { id: "i-custom", display_name: "CUSTOM", part_number: null, is_purchased: false, custom_or_cots_override: "custom" },
        ],
        error: null,
      },
      assembly_bom_lines: {
        data: [
          { child_item_version_id: "v-bought", quantity: 1, is_bought_part: true, configuration_name: null },
          { child_item_version_id: "v-custom", quantity: 1, is_bought_part: true, configuration_name: null },
        ],
        error: null,
      },
    };
    const assembly = await fetchImportedAssembly("job-1");
    expect(assembly?.lines.map((line) => [line.name, line.purchased])).toEqual([["BOUGHT", true], ["CUSTOM", false]]);
  });

  it("pages assembly_bom_lines past the PostgREST 1000-row cap", async () => {
    tables.imports = {
      data: [{ status: "succeeded", root_item_version_id: "rv", configuration_name: null, report: null }],
      error: null,
    };
    const bom = Array.from({ length: POSTGREST_PAGE + 1 }, (_, index) => ({
      child_item_version_id: "cv",
      quantity: 1,
      is_bought_part: false,
      configuration_name: null,
      id: `line-${index}`,
    }));
    tables.rows = {
      item_versions: { data: [{ id: "cv", item_id: "ci" }], error: null },
      items: { data: [{ id: "ci", display_name: "CHILD", part_number: null }], error: null },
      assembly_bom_lines: { data: bom, error: null },
    };
    const assembly = await fetchImportedAssembly("job-1");
    expect(assembly?.lines).toHaveLength(1);
    expect(assembly?.lines[0]?.quantity).toBe(POSTGREST_PAGE + 1);
    expect(assembly?.placements).toBe(POSTGREST_PAGE + 1);
  });
});

describe("mapWithConcurrency", () => {
  it("keeps order and never has more work in flight than the cap", async () => {
    let inFlight = 0;
    let peak = 0;
    const items = Array.from({ length: 10 }, (_, index) => index);
    const out = await mapWithConcurrency(items, 3, async (item) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => { setTimeout(resolve, 5); });
      inFlight -= 1;
      return item * 2;
    });
    expect(out).toEqual(items.map((item) => item * 2));
    expect(peak).toBeLessThanOrEqual(3);
    expect(peak).toBe(3);
  });

  it("returns an empty list without calling work, and caps a larger request to the item count", async () => {
    const work = vi.fn(async (item: number) => item);
    expect(await mapWithConcurrency([], 4, work)).toEqual([]);
    expect(work).not.toHaveBeenCalled();
    expect(await mapWithConcurrency([7], 8, work)).toEqual([7]);
    expect(work).toHaveBeenCalledTimes(1);
  });

  it("is used by the assembly loader so a 4-way cap is the published bound", () => {
    expect(BOM_LOOKUP_CONCURRENCY).toBe(4);
  });
});

describe("fetchAllRows", () => {
  it("requests another page when the first page is full, including a list longer than 1000", async () => {
    const rows = Array.from({ length: POSTGREST_PAGE + 1 }, (_, index) => index);
    const ranges: Array<[number, number]> = [];
    const loaded = await fetchAllRows<number>(async (from, to) => {
      ranges.push([from, to]);
      return { data: rows.slice(from, to + 1), error: null };
    });
    expect(loaded).toHaveLength(POSTGREST_PAGE + 1);
    expect(loaded[0]).toBe(0);
    expect(loaded[POSTGREST_PAGE]).toBe(POSTGREST_PAGE);
    expect(ranges).toEqual([
      [0, POSTGREST_PAGE - 1],
      [POSTGREST_PAGE, POSTGREST_PAGE * 2 - 1],
    ]);
  });
});
