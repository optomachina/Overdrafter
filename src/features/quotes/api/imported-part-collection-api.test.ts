import { beforeEach, describe, expect, it, vi } from "vitest";
const db = vi.hoisted(() => ({ tables: {} as Record<string, Record<string, unknown>[]>, failure: "", calls: [] as string[] }));
vi.mock("./shared/rpc", () => ({ untypedSupabase: { from: (table: string) => {
  db.calls.push(table);
  let rows = [...(db.tables[table] ?? [])];
  const orders: { column: string; ascending: boolean }[] = [];
  const query = {
    select: () => query,
    in: (column: string, values: unknown[]) => { rows = rows.filter((row) => values.includes(row[column])); return query; },
    not: (column: string) => { rows = rows.filter((row) => row[column] != null); return query; },
    order: (column: string, options?: { ascending: boolean }) => { orders.push({ column, ascending: options?.ascending ?? true }); return query; },
    range: async (from: number, to: number) => ({
      error: db.failure === table ? new Error("Read unavailable") : null,
      data: rows.sort((a, b) => {
        for (const { column, ascending } of orders) {
          const difference = String(a[column]).localeCompare(String(b[column]));
          if (difference) return ascending ? difference : -difference;
        }
        return 0;
      }).slice(from, to + 1),
    }),
  };
  return query;
} } }));
import { QueryClient } from "@tanstack/react-query";
import { applyPartTypeToCachedReads } from "@/features/quotes/part-sourcing-cache";
import type { CustomOrCots } from "@/features/quotes/part-sourcing";
import { fetchImportedPartCollection, fetchImportedRootKinds, fetchVisibleCadImportStatuses } from "./imported-part-collection-api";
const item = (id: string, kind = "part", purchased = false) => ({ id, display_name: id, kind, part_number: null, is_purchased: purchased });
const version = (id: string, itemId: string) => ({ id, item_id: itemId, source_part_id: null, job_file_id: null });
const edge = (parent: string, child: string, bought = false) => ({ id: `${parent}-${child}`, assembly_item_version_id: parent, child_item_version_id: child, is_bought_part: bought });
const imported = (job: string, root: string, created = "2026-01-01", status = "succeeded") => ({ id: `${job}-${created}`, job_id: job, root_item_version_id: root, created_at: created, status });
beforeEach(() => { db.tables = {}; db.failure = ""; db.calls = []; });

describe("imported collection session reader", () => {
  it("handles empty/no-finished imports without loading items", async () => {
    expect(await fetchImportedPartCollection([])).toEqual([]);
    expect(db.calls).toEqual([]);
    db.tables.cad_imports = [imported("package", "root", "2026-01-01", "failed"), { ...imported("package", "root"), root_item_version_id: null }];
    expect(await fetchImportedPartCollection(["package"])).toEqual([]);
    expect(db.calls).toEqual(["cad_imports"]);
  });

  it("chooses the latest finished import per accessible job, follows nested BOMs, deduplicates items and combines both purchased markers", async () => {
    db.tables = {
      cad_imports: [imported("package", "old"), imported("package", "root", "2026-02-01", "partial"), imported("other", "other-root"), imported("hidden", "hidden-root")],
      item_versions: [version("root", "assembly"), version("other-root", "other-assembly"), version("sub", "subassembly"), version("made", "bracket"), version("made-v2", "bracket"), version("catalog", "catalog"), version("bought", "bought")],
      items: [item("assembly", "assembly"), item("other-assembly", "assembly"), item("subassembly", "assembly"), item("bracket"), item("catalog", "part", true), item("bought")],
      assembly_bom_lines: [edge("root", "sub"), edge("sub", "made"), edge("sub", "root"), edge("root", "made-v2"), edge("root", "catalog"), edge("root", "bought", true), edge("other-root", "made")],
    };
    const result = await fetchImportedPartCollection(["package", "other"]);
    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({ jobId: "package", name: "assembly" });
    expect(result[0].parts.map((part) => [part.itemId, part.purchased]).sort()).toEqual([["bought", true], ["bracket", false], ["catalog", true]]);
    expect(result[1].parts.map((part) => part.itemId)).toEqual(["bracket"]);
  });

  it("keeps a standalone part root when another import reuses it as an assembly child", async () => {
    db.tables = {
      cad_imports: [imported("part-job", "part-root"), imported("assembly-job", "assembly-root")],
      item_versions: [version("part-root", "bracket"), version("assembly-root", "assembly")],
      items: [item("bracket", "part", true), item("assembly", "assembly")],
      assembly_bom_lines: [edge("assembly-root", "part-root")],
    };
    const result = await fetchImportedPartCollection(["part-job", "assembly-job"]);
    expect(result.find((entry) => entry.jobId === "part-job")).toMatchObject({ rootKind: "part", purchased: true, parts: [] });
    expect(result.find((entry) => entry.jobId === "assembly-job")).toMatchObject({ rootKind: "assembly", purchased: false, parts: [{ itemId: "bracket", purchased: true }] });
  });

  it("reads each job's latest finished root kind without walking the BOM", async () => {
    expect(await fetchImportedRootKinds([])).toEqual(new Map());
    expect(db.calls).toEqual([]);
    db.tables = {
      cad_imports: [imported("step-assembly", "old-root"), imported("step-assembly", "assembly-root", "2026-02-01", "partial"), imported("step-part", "part-root"), imported("failed", "failed-root", "2026-01-01", "failed")],
      item_versions: [version("old-root", "old"), version("assembly-root", "gearbox"), version("part-root", "bracket"), version("failed-root", "failed")],
      items: [item("old", "part"), item("gearbox", "assembly"), item("bracket", "part"), item("failed", "assembly")],
    };
    expect(await fetchImportedRootKinds(["step-assembly", "step-part", "failed", "plain"]))
      .toEqual(new Map([["step-assembly", "assembly"], ["step-part", "part"]]));
    expect(db.calls).not.toContain("assembly_bom_lines");
  });

  it("reads only the latest status per visible job without loading BOM data", async () => {
    db.tables.cad_imports = [imported("package", "old"), imported("package", "new", "2026-02-01", "running"), imported("hidden", "hidden-root")];
    const statuses = await fetchVisibleCadImportStatuses(["package"]);
    expect(statuses).toHaveLength(1);
    expect(statuses[0]).toMatchObject({ job_id: "package", status: "running" });
    expect(db.calls).toEqual(["cad_imports"]);
    expect(await fetchVisibleCadImportStatuses([])).toEqual([]);
    db.failure = "cad_imports";
    await expect(fetchVisibleCadImportStatuses(["package"])).rejects.toThrow("Read unavailable");
  });

  it("carries distinct root and child source file IDs for previews", async () => {
    db.tables = {
      cad_imports: [imported("package", "root")],
      item_versions: [{ ...version("root", "assembly"), job_file_id: "root-native" }, { ...version("child", "bracket"), job_file_id: "child-native" }],
      items: [item("assembly", "assembly"), item("bracket")],
      assembly_bom_lines: [edge("root", "child")],
    };
    const [assembly] = await fetchImportedPartCollection(["package"]);
    expect(assembly.jobFileId).toBe("root-native");
    expect(assembly.parts[0].jobFileId).toBe("child-native");
  });

  it("pages a BOM past 1000 rows, batches hundreds of unique parts and carries existing previews", async () => {
    const count = 1001;
    db.tables = {
      cad_imports: [imported("package", "root")],
      item_versions: [version("root", "assembly"), ...Array.from({ length: count }, (_, at) => ({ ...version(`v${at}`, `p${at}`), source_part_id: at === 0 ? "preview-part" : null }))],
      items: [item("assembly", "assembly"), ...Array.from({ length: count }, (_, at) => item(`p${at}`))],
      assembly_bom_lines: Array.from({ length: count }, (_, at) => edge("root", `v${at}`)),
      cad_preview_assets: [{ id: "preview", part_id: "preview-part" }],
    };
    const result = await fetchImportedPartCollection(["package"]);
    expect(result[0].parts).toHaveLength(count);
    expect(result[0].parts.find((part) => part.itemId === "p0")?.preview?.id).toBe("preview");
    expect(db.calls.length).toBeLessThan(50);
  });

  it("omits inaccessible roots and missing children and propagates read failures for the list fallback", async () => {
    db.tables.cad_imports = [imported("package", "root")];
    expect(await fetchImportedPartCollection(["package"])).toEqual([]);
    db.tables.item_versions = [version("root", "assembly")];
    db.tables.items = [item("assembly", "assembly")];
    db.tables.assembly_bom_lines = [edge("root", "missing-child")];
    expect(await fetchImportedPartCollection(["package"])).toEqual([{ jobId: "package", name: "assembly", rootKind: "assembly", purchased: false, jobFileId: null, parts: [] }]);
    db.failure = "cad_imports";
    await expect(fetchImportedPartCollection(["package"])).rejects.toThrow("Read unavailable");
  });

  it("lets a Custom override win over the importer purchased guess", async () => {
    db.tables = {
      cad_imports: [imported("package", "root")],
      item_versions: [version("root", "assembly"), version("catalog", "catalog")],
      items: [item("assembly", "assembly"), { ...item("catalog", "part", true), custom_or_cots_override: "custom" }],
      assembly_bom_lines: [edge("root", "catalog")],
    };
    const result = await fetchImportedPartCollection(["package"]);
    expect(result[0].parts.map((part) => [part.itemId, part.purchased])).toEqual([["catalog", false]]);
  });

  it("lets a child's explicit Custom override beat a COTS parent assembly", async () => {
    db.tables = {
      cad_imports: [imported("package", "root")],
      item_versions: [version("root", "assembly"), version("sub", "subassembly"), version("made", "made"), version("plain", "plain")],
      items: [item("assembly", "assembly"), { ...item("subassembly", "assembly", true), custom_or_cots_override: "cots" }, { ...item("made"), custom_or_cots_override: "custom" }, item("plain")],
      assembly_bom_lines: [edge("root", "sub"), edge("sub", "made"), edge("sub", "plain")],
    };
    const result = await fetchImportedPartCollection(["package"]);
    expect(result[0].parts.map((part) => [part.itemId, part.purchased]).sort()).toEqual([["made", false], ["plain", true]]);
  });

  it.each<[string, CustomOrCots]>([["cots", "cots"], ["reference", "reference"], ["custom", "custom"]])(
    "replaying a subassembly change to %s on cached data matches a fresh read",
    async (_name, selection) => {
      const tables = () => ({
        cad_imports: [imported("package", "root")],
        item_versions: [version("root", "assembly"), version("sub", "gearbox"), version("inner", "inner-sub"), version("shaft", "shaft"), version("pin", "pin"), version("bolt", "bolt"), version("rod", "rod")],
        items: [item("assembly", "assembly"), item("gearbox", "assembly", selection === "custom"), item("inner-sub", "assembly"), item("shaft"), { ...item("pin"), custom_or_cots_override: "custom" }, item("bolt"), item("rod")],
        assembly_bom_lines: [edge("root", "sub"), edge("root", "rod"), edge("sub", "inner"), edge("sub", "shaft"), edge("inner", "pin"), edge("inner", "bolt")],
      });
      db.tables = tables();
      const cached = await fetchImportedPartCollection(["package"]);
      const client = new QueryClient();
      client.setQueryData(["imported-part-collection", "package"], cached);
      client.setQueryData(["imported-part-focus", "package"], cached);
      await applyPartTypeToCachedReads(client, ["gearbox"], selection);

      const changed = tables();
      changed.items = changed.items.map((row) => (row.id === "gearbox" ? { ...row, custom_or_cots_override: selection } : row));
      db.tables = changed;
      const fresh = await fetchImportedPartCollection(["package"]);
      const view = (list: typeof fresh) => list[0].parts.map((part) => [part.itemId, part.partType ?? (part.purchased ? "cots" : "custom"), part.purchased]).sort();
      expect(view(client.getQueryData(["imported-part-collection", "package"]) as typeof fresh)).toEqual(view(fresh));
      expect(view(client.getQueryData(["imported-part-focus", "package"]) as typeof fresh)).toEqual(view(fresh));
      const byId = new Map(fresh[0].parts.map((part) => [part.itemId, part]));
      expect(byId.get("pin")?.purchased).toBe(false);
      expect(byId.get("rod")?.purchased).toBe(false);
      expect(byId.get("shaft")?.purchased).toBe(selection === "cots");
    },
  );

  it("marks parts reachable by more than one route, and leaves them alone on a subassembly change", async () => {
    db.tables = {
      cad_imports: [imported("package", "root")],
      item_versions: [version("root", "assembly"), version("a", "sub-a"), version("b", "sub-b"), version("shared", "shared"), version("solo", "solo")],
      items: [item("assembly", "assembly"), item("sub-a", "assembly"), item("sub-b", "assembly", true), item("shared"), item("solo")],
      assembly_bom_lines: [edge("root", "a"), edge("root", "b"), edge("a", "shared"), edge("b", "shared"), edge("a", "solo")],
    };
    const cached = await fetchImportedPartCollection(["package"]);
    const flags = Object.fromEntries(cached[0].parts.map((part) => [part.itemId, Boolean(part.shared)]));
    expect(flags).toEqual({ shared: true, solo: false });
    const client = new QueryClient();
    client.setQueryData(["imported-part-collection"], cached);
    await applyPartTypeToCachedReads(client, ["sub-a"], "cots");
    const after = (client.getQueryData(["imported-part-collection"]) as typeof cached)[0].parts;
    expect(after.find((part) => part.itemId === "solo")?.purchased).toBe(true);
    expect(after.find((part) => part.itemId === "shared")).toEqual(cached[0].parts.find((part) => part.itemId === "shared"));
  });
});
