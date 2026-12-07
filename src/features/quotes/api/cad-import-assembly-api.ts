import { supabase } from "@/integrations/supabase/client";
import { untypedSupabase } from "./shared/rpc";

/** One row of the imported assembly's bill of materials, merged across placements. */
export type ImportedAssemblyLine = {
  key: string;
  name: string;
  partNumber: string | null;
  configuration: string | null;
  quantity: number;
  purchased: boolean;
};

export type ImportedAssembly = {
  name: string;
  configurationName: string | null;
  status: "succeeded" | "partial";
  lines: ImportedAssemblyLine[];
  placements: number;
  warnings: string[];
};

type LatestImportQuery = {
  select: (columns: string) => {
    eq: (column: string, value: string) => {
      in: (column: string, values: string[]) => {
        not: (column: string, operator: string, value: null) => {
          order: (column: string, options: { ascending: boolean }) => {
            limit: (count: number) => Promise<{ data: unknown; error: unknown }>;
          };
        };
      };
    };
  };
};

const MAX_WARNINGS = 20;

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
  }>,
): ImportedAssemblyLine[] {
  const merged = new Map<string, ImportedAssemblyLine>();
  for (const line of lines) {
    const key = JSON.stringify([line.itemId, line.configuration]);
    const existing = merged.get(key);
    if (existing) {
      existing.quantity += line.quantity;
      existing.purchased = existing.purchased && line.purchased;
    } else {
      merged.set(key, {
        key,
        name: line.name,
        partNumber: line.partNumber,
        configuration: line.configuration,
        quantity: line.quantity,
        purchased: line.purchased,
      });
    }
  }
  return [...merged.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The top-level assembly the latest finished import of this job recorded, with its bill of
 * materials. Reads only tables the signed-in user can already see (RLS); `null` when the job has
 * no finished import with a single top-level assembly.
 */
export async function fetchImportedAssembly(jobId: string): Promise<ImportedAssembly | null> {
  const { data: imports, error: importError } = await (untypedSupabase.from("cad_imports") as LatestImportQuery)
    .select("status, root_item_version_id, configuration_name, report")
    .eq("job_id", jobId)
    .in("status", ["succeeded", "partial"])
    .not("root_item_version_id", "is", null)
    .order("created_at", { ascending: false })
    .limit(1);
  if (importError) throw importError;
  const row = Array.isArray(imports) ? (imports[0] as Record<string, unknown> | undefined) : undefined;
  if (!row || typeof row.root_item_version_id !== "string") return null;
  const rootVersionId = row.root_item_version_id;

  const root = await supabase.from("item_versions").select("item_id").eq("id", rootVersionId).maybeSingle();
  if (root.error) throw root.error;
  if (!root.data) return null;
  const rootItem = await supabase.from("items").select("display_name").eq("id", root.data.item_id).maybeSingle();
  if (rootItem.error) throw rootItem.error;

  const bom = await supabase
    .from("assembly_bom_lines")
    .select("child_item_version_id, quantity, is_bought_part, configuration_name")
    .eq("assembly_item_version_id", rootVersionId);
  if (bom.error) throw bom.error;

  const childVersionIds = [...new Set(bom.data.map((line) => line.child_item_version_id))];
  const names = new Map<string, { itemId: string; name: string; partNumber: string | null }>();
  // Chunked so a large assembly never builds a request URL a proxy would refuse.
  for (let at = 0; at < childVersionIds.length; at += 100) {
    const versions = await supabase.from("item_versions").select("id, item_id").in("id", childVersionIds.slice(at, at + 100));
    if (versions.error) throw versions.error;
    const itemIds = [...new Set(versions.data.map((version) => version.item_id))];
    const items = await supabase.from("items").select("id, display_name, part_number").in("id", itemIds);
    if (items.error) throw items.error;
    for (const version of versions.data) {
      const item = items.data.find((entry) => entry.id === version.item_id);
      if (item) names.set(version.id, { itemId: item.id, name: item.display_name, partNumber: item.part_number });
    }
  }

  const lines = mergeBomLines(
    bom.data.flatMap((line) => {
      const child = names.get(line.child_item_version_id);
      return child
        ? [{ ...child, configuration: line.configuration_name, quantity: line.quantity, purchased: line.is_bought_part }]
        : [];
    }),
  );
  return {
    name: rootItem.data?.display_name ?? "Imported assembly",
    configurationName: typeof row.configuration_name === "string" ? row.configuration_name : null,
    status: row.status === "partial" ? "partial" : "succeeded",
    lines,
    placements: bom.data.reduce((sum, line) => sum + line.quantity, 0),
    warnings: readWarnings(row.report),
  };
}
