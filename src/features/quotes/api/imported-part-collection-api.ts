import type { CadImportStatus } from "./cad-imports-api";
import { untypedSupabase } from "./shared/rpc";
import { effectiveCustomOrCots, isCots, type CustomOrCots } from "@/features/quotes/part-sourcing";
import { BOM_LOOKUP_CHUNK, BOM_LOOKUP_CONCURRENCY, fetchAllRows, mapWithConcurrency } from "./cad-import-assembly-api";
import type { CadPreviewAssetRecord } from "../types";

type Query<T> = PromiseLike<{ data: T[] | null; error: unknown }> & {
  select: (columns: string) => Query<T>;
  in: (column: string, values: readonly string[]) => Query<T>;
  not: (column: string, operator: string, value: null) => Query<T>;
  order: (column: string, options?: { ascending: boolean }) => Query<T>;
  range: (from: number, to: number) => Query<T>;
};
type ImportRow = { id: string; job_id: string; root_item_version_id: string; created_at: string };
type Version = { id: string; item_id: string; source_part_id: string | null; job_file_id: string | null };
type Item = { id: string; display_name: string; part_number: string | null; kind: string; is_purchased: boolean; custom_or_cots_override: string | null };
type Bom = { assembly_item_version_id: string; child_item_version_id: string; is_bought_part: boolean };
export type ImportedCollectionPart = {
  itemId: string;
  name: string;
  partNumber: string | null;
  purchased: boolean;
  partType?: CustomOrCots;
  preview: CadPreviewAssetRecord | null;
  jobFileId?: string | null;
};
/** What decides each part's type: each version's own stored type and importer guess, and who contains whom. */
export type ImportedTypeGraph = {
  root: string;
  rootItemId: string;
  nodes: Record<string, { itemId: string; kind: string; override: string | null; purchased: boolean }>;
  children: Record<string, { child: string; bought: boolean }[]>;
};
export type ImportedCollectionAssembly = { jobId: string; name: string; rootKind: string; purchased?: boolean; jobFileId?: string | null; parts: ImportedCollectionPart[]; typeGraph?: ImportedTypeGraph };

/**
 * Works out each part's type from the graph: its own stored type wins, otherwise the importer's guess or a
 * COTS subassembly above it makes it COTS. A part reached by several routes is COTS if any route says so.
 * "overrides" are saved types not yet in the graph, so a save can be replayed without reading again.
 */
export function resolveImportedPartTypes(graph: ImportedTypeGraph, overrides: ReadonlyMap<string, CustomOrCots> = new Map()): Map<string, { partType: CustomOrCots; purchased: boolean }> {
  const resolved = new Map<string, { partType: CustomOrCots; purchased: boolean }>();
  const visited = new Set<string>();
  const visit = (id: string, inheritedPurchased: boolean) => {
    const visitKey = id + ":" + String(inheritedPurchased);
    if (visited.has(visitKey)) return;
    visited.add(visitKey);
    for (const line of graph.children[id] ?? []) {
      const node = graph.nodes[line.child];
      if (!node) continue;
      const partType = effectiveCustomOrCots({ override: overrides.get(node.itemId) ?? node.override, importedPurchased: inheritedPurchased || node.purchased || line.bought });
      const purchased = partType === "cots";
      if (node.kind !== "assembly" && node.itemId !== graph.rootItemId) {
        const merged = purchased || Boolean(resolved.get(node.itemId)?.purchased);
        resolved.set(node.itemId, { partType: merged && partType !== "reference" ? "cots" : partType, purchased: merged });
      }
      visit(line.child, purchased);
    }
  };
  visit(graph.root, false);
  return resolved;
}

function table<T>(name: string): Query<T> {
  return untypedSupabase.from(name) as unknown as Query<T>;
}
async function loadChunks<T>(ids: readonly string[], read: (chunk: string[]) => Promise<T[]>): Promise<T[]> {
  const unique = [...new Set(ids)];
  const chunks: string[][] = [];
  for (let at = 0; at < unique.length; at += BOM_LOOKUP_CHUNK) chunks.push(unique.slice(at, at + BOM_LOOKUP_CHUNK));
  return (await mapWithConcurrency(chunks, BOM_LOOKUP_CONCURRENCY, read)).flat();
}

/** Each job's latest succeeded or partial import that has a root. */
async function loadLatestFinishedImports(jobIds: readonly string[]): Promise<Map<string, ImportRow>> {
  const imports = await loadChunks(jobIds, (ids) => fetchAllRows<ImportRow>((from, to) =>
    table<ImportRow>("cad_imports").select("id, job_id, root_item_version_id, created_at")
      .in("job_id", ids).in("status", ["succeeded", "partial"]).not("root_item_version_id", "is", null)
      .order("created_at", { ascending: false }).order("id").range(from, to)));
  const latest = new Map<string, ImportRow>();
  for (const row of imports) if (!latest.has(row.job_id)) latest.set(row.job_id, row);
  return latest;
}

/** Batched, paged session/RLS reads restricted to the jobs already visible in this workspace. */
export async function fetchImportedPartCollection(jobIds: readonly string[]): Promise<ImportedCollectionAssembly[]> {
  const latest = await loadLatestFinishedImports(jobIds);
  if (!latest.size) return [];

  const versions = new Map<string, Version>();
  const edges = new Map<string, Bom[]>();
  let pending = [...new Set([...latest.values()].map((row) => row.root_item_version_id))];
  // Building the lists requires this BOM walk. Total requests grow with package size (accepted trade-off);
  // paging, chunks and concurrency bound each request's size and how many run at once.
  // Visit every version once, including nested subassemblies; cycles cannot grow the request set.
  while (pending.length) {
    const loaded = await loadChunks(pending, (ids) => fetchAllRows<Version>((from, to) =>
      table<Version>("item_versions").select("id, item_id, source_part_id, job_file_id").in("id", ids).order("id").range(from, to)));
    for (const version of loaded) versions.set(version.id, version);
    for (const id of pending) edges.set(id, []);
    const lines = await loadChunks(pending, (ids) => fetchAllRows<Bom>((from, to) =>
      table<Bom>("assembly_bom_lines").select("assembly_item_version_id, child_item_version_id, is_bought_part")
        .in("assembly_item_version_id", ids).order("id").range(from, to)));
    for (const line of lines) edges.get(line.assembly_item_version_id)?.push(line);
    pending = [...new Set(lines.map((line) => line.child_item_version_id))].filter((id) => !edges.has(id));
  }
  const items = new Map((await loadChunks([...versions.values()].map((version) => version.item_id), (ids) =>
    fetchAllRows<Item>((from, to) => table<Item>("items").select("id, display_name, part_number, kind, is_purchased, custom_or_cots_override")
      .in("id", ids).order("id").range(from, to)))).map((item) => [item.id, item]));
  const previews = await loadChunks([...versions.values()].flatMap((version) => version.source_part_id ? [version.source_part_id] : []),
    (ids) => fetchAllRows<CadPreviewAssetRecord>((from, to) => table<CadPreviewAssetRecord>("cad_preview_assets").select("*")
      .in("part_id", ids).order("id").range(from, to)));
  const previewByPart = new Map(previews.map((asset) => [asset.part_id, asset]));
  return [...latest.values()].flatMap((row) => {
    const root = items.get(versions.get(row.root_item_version_id)?.item_id ?? "");
    if (!root) return [];
    // Only this import's own subtree: other jobs' versions are read in the same batch but are not its business.
    const typeGraph: ImportedTypeGraph = { root: row.root_item_version_id, rootItemId: root.id, nodes: {}, children: {} };
    const reachable = [row.root_item_version_id];
    const seen = new Set(reachable);
    for (let at = 0; at < reachable.length; at += 1) {
      const versionId = reachable[at];
      const lines = edges.get(versionId) ?? [];
      typeGraph.children[versionId] = lines.map((line) => ({ child: line.child_item_version_id, bought: line.is_bought_part }));
      for (const line of lines) if (!seen.has(line.child_item_version_id)) { seen.add(line.child_item_version_id); reachable.push(line.child_item_version_id); }
    }
    for (const versionId of reachable) {
      const item = items.get(versions.get(versionId)?.item_id ?? "");
      if (item) typeGraph.nodes[versionId] = { itemId: item.id, kind: item.kind, override: item.custom_or_cots_override, purchased: item.is_purchased };
    }
    const resolved = resolveImportedPartTypes(typeGraph);
    const parts = new Map<string, ImportedCollectionPart>();
    const visited = new Set<string>();
    const visit = (id: string, inheritedPurchased: boolean) => {
      const visitKey = id + ":" + String(inheritedPurchased);
      if (visited.has(visitKey)) return;
      visited.add(visitKey);
      for (const line of edges.get(id) ?? []) {
        const version = versions.get(line.child_item_version_id);
        const item = items.get(version?.item_id ?? "");
        if (!item || !version) continue;
        const partType = effectiveCustomOrCots({
          override: item.custom_or_cots_override,
          importedPurchased: inheritedPurchased || item.is_purchased || line.is_bought_part,
        });
        const type = resolved.get(item.id);
        if (item.kind !== "assembly" && item.id !== root.id && type) {
          const existing = parts.get(item.id);
          parts.set(item.id, { itemId: item.id, name: item.display_name, partNumber: item.part_number,
            jobFileId: version.job_file_id, ...(type.partType === "reference" ? { partType: type.partType } : {}), purchased: type.purchased, preview: previewByPart.get(version.source_part_id ?? "") ?? existing?.preview ?? null });
        }
        visit(version.id, partType === "cots");
      }
    };
    visit(row.root_item_version_id, false);
    return [{ jobId: row.job_id, name: root.display_name, rootKind: root.kind, purchased: isCots({ override: root.custom_or_cots_override, importedPurchased: root.is_purchased }), jobFileId: versions.get(row.root_item_version_id)?.job_file_id ?? null, parts: [...parts.values()], typeGraph }];
  });
}

/**
 * Root item kind of each job's latest finished import, without walking the BOM. Jobs with no
 * finished import are absent. Used where only the Part/Assembly label is needed (Trash).
 */
export async function fetchImportedRootKinds(jobIds: readonly string[]): Promise<Map<string, string>> {
  const latest = await loadLatestFinishedImports(jobIds);
  if (!latest.size) return new Map();
  const versions = new Map((await loadChunks([...latest.values()].map((row) => row.root_item_version_id), (ids) => fetchAllRows<Version>((from, to) =>
    table<Version>("item_versions").select("id, item_id, source_part_id, job_file_id").in("id", ids).order("id").range(from, to))))
    .map((version) => [version.id, version.item_id]));
  const kinds = new Map((await loadChunks([...versions.values()], (ids) => fetchAllRows<Pick<Item, "id" | "kind">>((from, to) =>
    table<Pick<Item, "id" | "kind">>("items").select("id, kind").in("id", ids).order("id").range(from, to))))
    .map((item) => [item.id, item.kind]));
  const result = new Map<string, string>();
  for (const [jobId, row] of latest) {
    const kind = kinds.get(versions.get(row.root_item_version_id) ?? "");
    if (kind) result.set(jobId, kind);
  }
  return result;
}

export type VisibleCadImportStatus = { id: string; job_id: string; status: CadImportStatus };

/** Status-only session/RLS reads; never walks the BOM while waiting for imports. */
export async function fetchVisibleCadImportStatuses(jobIds: readonly string[]): Promise<VisibleCadImportStatus[]> {
  const rows = await loadChunks(jobIds, (ids) => fetchAllRows<VisibleCadImportStatus>((from, to) =>
    table<VisibleCadImportStatus>("cad_imports").select("id, job_id, status")
      .in("job_id", ids).order("created_at", { ascending: false }).order("id").range(from, to)));
  const latest = new Map<string, VisibleCadImportStatus>();
  for (const row of rows) if (!latest.has(row.job_id)) latest.set(row.job_id, row);
  return [...latest.values()];
}
