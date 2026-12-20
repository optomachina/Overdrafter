import { supabase } from "@/integrations/supabase/client";
import { untypedSupabase } from "./shared/rpc";
import { effectiveCustomOrCots, type CustomOrCots } from "@/features/quotes/part-sourcing";

/** One row of the imported assembly's bill of materials, merged across placements. */
export type ImportedAssemblyLine = {
  key: string;
  itemId?: string;
  name: string;
  partNumber: string | null;
  configuration: string | null;
  quantity: number;
  purchased: boolean;
  partType?: CustomOrCots;
};

export type ImportedAssembly = {
  name: string;
  jobFileId?: string | null;
  configurationName: string | null;
  status: "succeeded" | "partial";
  lines: ImportedAssemblyLine[];
  placements: number;
  warnings: string[];
  missingFiles?: string[];
  /** Present even for an empty list when a newer completed package has no single root. */
  newerPackage?: { missingFiles: string[] };
};

type OrderedImports = {
  order: (column: string, options: { ascending: boolean }) => {
    limit: (count: number) => Promise<{ data: unknown; error: unknown }>;
  };
};

type LatestImportQuery = {
  select: (columns: string) => {
    eq: (column: string, value: string) => {
      in: (column: string, values: string[]) => OrderedImports & {
        not: (column: string, operator: string, value: null) => OrderedImports;
      };
    };
  };
};

async function latestPackage(jobId: string, requireRoot = false) {
  const imports = (untypedSupabase.from("cad_imports") as LatestImportQuery)
    .select("status, root_item_version_id, configuration_name, report")
    .eq("job_id", jobId)
    .in("status", ["succeeded", "partial"]);
  const query = requireRoot ? imports.not("root_item_version_id", "is", null) : imports;
  const { data, error } = await query.order("created_at", { ascending: false }).limit(1);
  if (error) throw error;
  return Array.isArray(data) ? (data[0] as Record<string, unknown> | undefined) : undefined;
}

const MAX_WARNINGS = 20;

function readMissingFiles(report: unknown): string[] {
  if (!report || typeof report !== "object" || !("missing" in report) || !Array.isArray(report.missing)) return [];
  const files = new Set<string>();
  for (const entry of report.missing) {
    // STEP rows without geometry are component labels, not missing files.
    if (typeof entry?.file !== "string" || entry.reason === "no_geometry") continue;
    const name = entry.file.split(/[\\/]/).pop()?.trim();
    if (name && name !== "." && name !== "..") files.add(name);
  }
  return [...files];
}

function readWarnings(report: unknown): string[] {
  if (!report || typeof report !== "object") return [];
  const warnings = (report as { warnings?: unknown }).warnings;
  if (!Array.isArray(warnings)) return [];
  return warnings.filter((entry): entry is string => typeof entry === "string").slice(0, MAX_WARNINGS);
}

/** Merge BOM placements of the same part and configuration into one counted row. */
export function mergeBomLines(
  lines: ReadonlyArray<{
    itemId: string;
    name: string;
    partNumber: string | null;
    configuration: string | null;
    quantity: number;
    purchased: boolean;
    partType?: CustomOrCots;
  }>,
): ImportedAssemblyLine[] {
  const merged = new Map<string, ImportedAssemblyLine>();
  for (const line of lines) {
    const key = JSON.stringify([line.itemId, line.configuration]);
    const existing = merged.get(key);
    if (existing) {
      existing.quantity += line.quantity;
      existing.purchased = existing.purchased && line.purchased;
      if (existing.partType !== "reference") existing.partType = existing.purchased ? "cots" : "custom";
    } else {
      merged.set(key, {
        key,
        itemId: line.itemId,
        name: line.name,
        partNumber: line.partNumber,
        configuration: line.configuration,
        quantity: line.quantity,
        purchased: line.purchased,
        ...(line.partType ? { partType: line.partType } : {}),
      });
    }
  }
  return [...merged.values()].sort((a, b) => a.name.localeCompare(b.name));
}


/** One request lists at most this many version ids, so the URL stays under proxy limits. */
export const BOM_LOOKUP_CHUNK = 100;
/** At most this many version/item lookups run at once. */
export const BOM_LOOKUP_CONCURRENCY = 4;
/** PostgREST's default max rows per request. List reads page until a short page. */
export const POSTGREST_PAGE = 1000;

/** Run `work` over `items` with at most `concurrency` calls in flight. Results stay in input order. */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  work: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const limit = Math.max(1, Math.min(concurrency, items.length));
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: limit }, async () => {
      for (;;) {
        const index = next;
        next += 1;
        if (index >= items.length) return;
        out[index] = await work(items[index], index);
      }
    }),
  );
  return out;
}

/** Load every row of a PostgREST list, paging past the default 1000-row cap. Pages are stable when the query orders by a unique key. */
export async function fetchAllRows<T>(
  page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: unknown }>,
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += POSTGREST_PAGE) {
    const { data, error } = await page(from, from + POSTGREST_PAGE - 1);
    if (error) throw error;
    const rows = data ?? [];
    out.push(...rows);
    if (rows.length < POSTGREST_PAGE) return out;
  }
}

/**
 * The top-level assembly the latest finished import of this job recorded, with its bill of
 * materials. Reads only tables the signed-in user can already see (RLS); `null` when the job has
 * no finished import with a single top-level assembly.
 */
export async function fetchImportedAssembly(jobId: string): Promise<ImportedAssembly | null> {
  if (import.meta.env.DEV || import.meta.env.MODE === "test") {
    const { getFixtureImportedAssembly } = await import("@/features/quotes/imported-assembly-fixture");
    const fixture = getFixtureImportedAssembly(jobId);
    if (fixture !== undefined) return fixture;
  }
  const latest = await latestPackage(jobId);
  if (!latest) return null;
  // Retain the previous BOM when a newer package has multiple roots. Its
  // missing-file report belongs to that package, not the displayed assembly.
  const fallback = latest.root_item_version_id == null;
  const row = fallback ? await latestPackage(jobId, true) : latest;
  if (!row || typeof row.root_item_version_id !== "string") return null;
  const rootVersionId = row.root_item_version_id;

  const root = await supabase.from("item_versions").select("item_id, job_file_id").eq("id", rootVersionId).maybeSingle();
  if (root.error) throw root.error;
  if (!root.data) return null;
  const rootItem = await supabase.from("items").select("display_name").eq("id", root.data.item_id).maybeSingle();
  if (rootItem.error) throw rootItem.error;

  const bomRows = await fetchAllRows<{
    child_item_version_id: string;
    quantity: number;
    is_bought_part: boolean;
    configuration_name: string | null;
  }>((from, to) =>
    supabase
      .from("assembly_bom_lines")
      .select("child_item_version_id, quantity, is_bought_part, configuration_name")
      .eq("assembly_item_version_id", rootVersionId)
      .order("id")
      .range(from, to),
  );

  const childVersionIds = [...new Set(bomRows.map((line) => line.child_item_version_id))];
  const names = new Map<string, { itemId: string; name: string; partNumber: string | null; override: string | null; isPurchased: boolean }>();
  // Chunked so a large assembly never builds a request URL a proxy would refuse.
  // Lookups for different chunks run in parallel, capped so a huge BOM cannot open hundreds of requests at once.
  const chunks: string[][] = [];
  for (let at = 0; at < childVersionIds.length; at += BOM_LOOKUP_CHUNK) {
    chunks.push(childVersionIds.slice(at, at + BOM_LOOKUP_CHUNK));
  }
  const loaded = await mapWithConcurrency(chunks, BOM_LOOKUP_CONCURRENCY, async (ids) => {
    const versions = await supabase.from("item_versions").select("id, item_id").in("id", ids);
    if (versions.error) throw versions.error;
    const itemIds = [...new Set(versions.data.map((version) => version.item_id))];
    const items = await supabase.from("items").select("id, display_name, part_number, is_purchased, custom_or_cots_override").in("id", itemIds);
    if (items.error) throw items.error;
    return versions.data.flatMap((version) => {
      const item = items.data.find((entry) => entry.id === version.item_id);
      return item ? [{ versionId: version.id, itemId: item.id, name: item.display_name, partNumber: item.part_number, override: item.custom_or_cots_override, isPurchased: item.is_purchased }] : [];
    });
  });
  for (const row of loaded.flat()) names.set(row.versionId, { itemId: row.itemId, name: row.name, partNumber: row.partNumber, override: row.override, isPurchased: row.isPurchased });

  const lines = mergeBomLines(
    bomRows.flatMap((line) => {
      const child = names.get(line.child_item_version_id);
      return child
        ? [{
            itemId: child.itemId,
            name: child.name,
            partNumber: child.partNumber,
            configuration: line.configuration_name,
            quantity: line.quantity,
            purchased: effectiveCustomOrCots({ override: child.override, importedPurchased: child.isPurchased || line.is_bought_part }) === "cots",
            partType: effectiveCustomOrCots({ override: child.override, importedPurchased: child.isPurchased || line.is_bought_part }),
          }]
        : [];
    }),
  );
  return {
    name: rootItem.data?.display_name ?? "Imported assembly",
    jobFileId: root.data.job_file_id ?? null,
    configurationName: typeof row.configuration_name === "string" ? row.configuration_name : null,
    status: row.status === "partial" ? "partial" : "succeeded",
    lines,
    placements: bomRows.reduce((sum, line) => sum + line.quantity, 0),
    warnings: readWarnings(row.report),
    missingFiles: readMissingFiles(row.report),
    ...(fallback ? { newerPackage: { missingFiles: readMissingFiles(latest.report) } } : {}),
  };
}
