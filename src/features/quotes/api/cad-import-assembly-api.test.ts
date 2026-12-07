import { beforeEach, describe, expect, it, vi } from "vitest";

type Result = { data: unknown; error: unknown };
const tables = vi.hoisted(() => ({ rows: {} as Record<string, Result>, imports: { data: [], error: null } as Result }));

function chain(result: () => Result) {
  const builder: Record<string, unknown> = {};
  for (const method of ["select", "eq", "in", "not", "order", "limit"]) builder[method] = () => builder;
  builder.maybeSingle = () => Promise.resolve(result());
  builder.then = (resolve: (value: Result) => unknown) => resolve(result());
  return builder;
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: (table: string) => chain(() => tables.rows[table] ?? { data: [], error: null }) },
}));
vi.mock("./shared/rpc", () => ({ untypedSupabase: { from: () => chain(() => tables.imports) } }));

import { BOM_LOOKUP_CONCURRENCY, fetchImportedAssembly, mapWithConcurrency, mergeBomLines } from "./cad-import-assembly-api";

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
  it("returns null when the job has no finished import with a top-level assembly", async () => {
    expect(await fetchImportedAssembly("job-1")).toBeNull();
  });

  it("throws when the import lookup fails", async () => {
    tables.imports = { data: null, error: new Error("denied") };
    await expect(fetchImportedAssembly("job-1")).rejects.toThrow("denied");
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
    expect(assembly?.lines).toHaveLength(1);
    expect(assembly?.lines[0]).toMatchObject({ name: "CHILD", quantity: 3 });
    expect(assembly?.placements).toBe(12);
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
