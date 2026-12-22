import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";

type Row<T extends keyof Database["public"]["Tables"]> = Database["public"]["Tables"][T]["Row"];
export type HistoryVersion = Row<"item_versions"> & { revision: Row<"item_revisions"> | null; cadName: string | null; drawingName: string | null };
export type ItemHistory = { item: Row<"items">; versions: HistoryVersion[] };
export type BomLine = Row<"assembly_bom_lines"> & { child: Pick<Row<"item_versions">, "item_id" | "version_number" | "state">; item: Pick<Row<"items">, "display_name" | "part_number"> };

export async function fetchItemHistoryByJobFile(jobFileId: string, expectedItemId?: string): Promise<ItemHistory | null> {
  // Version numbers are local to one item. Several components may share the same source file.
  async function associatedItem(column: "job_file_id" | "drawing_file_id") {
    let query = supabase.from("item_versions").select("item_id").eq(column, jobFileId);
    if (expectedItemId !== undefined) query = query.eq("item_id", expectedItemId);
    const match = await query.order("version_number", { ascending: false }).limit(1).maybeSingle();
    if (match.error) throw match.error;
    return match.data?.item_id;
  }

  const itemId = await associatedItem("job_file_id") ?? await associatedItem("drawing_file_id");
  if (!itemId) return null;
  const [itemResult, versionsResult, revisionsResult] = await Promise.all([
    supabase.from("items").select("*").eq("id", itemId).single(),
    supabase.from("item_versions").select("*").eq("item_id", itemId).order("version_number", { ascending: false }),
    supabase.from("item_revisions").select("*").eq("item_id", itemId).order("created_at", { ascending: false }),
  ]);
  if (itemResult.error) throw itemResult.error;
  if (versionsResult.error) throw versionsResult.error;
  if (revisionsResult.error) throw revisionsResult.error;
  const versions = versionsResult.data;
  const ids = [...new Set(versions.flatMap((v) => [v.job_file_id, v.drawing_file_id]).filter((id): id is string => Boolean(id)))];
  const names = new Map<string, string>();
  if (ids.length) {
    const files = await supabase.from("job_files").select("id, original_name").in("id", ids);
    if (files.error) throw files.error;
    files.data.forEach((file) => names.set(file.id, file.original_name));
  }
  return { item: itemResult.data, versions: versions.map((version) => {
    const revisions = revisionsResult.data.filter((revision) => revision.item_version_id === version.id);
    const revision = revisions.find((entry) => entry.scheme === "alpha") ?? revisions.find((entry) => entry.scheme === "numeric") ?? null;
    return { ...version, revision, cadName: names.get(version.job_file_id ?? "") ?? null, drawingName: names.get(version.drawing_file_id ?? "") ?? null };
  }) };
}

export async function fetchBomLines(versionIds: string[]): Promise<BomLine[]> {
  if (!versionIds.length) return [];
  const lines = await supabase.from("assembly_bom_lines").select("*").in("assembly_item_version_id", versionIds);
  if (lines.error) throw lines.error;
  const childIds = [...new Set(lines.data.map((line) => line.child_item_version_id))];
  if (!childIds.length) return [];
  const children = await supabase.from("item_versions").select("id, item_id, version_number, state").in("id", childIds);
  if (children.error) throw children.error;
  const itemIds = [...new Set(children.data.map((child) => child.item_id))];
  if (!itemIds.length) throw new Error("BOM child versions are unavailable.");
  const items = await supabase.from("items").select("id, display_name, part_number").in("id", itemIds);
  if (items.error) throw items.error;
  return lines.data.map((line) => {
    const child = children.data.find((entry) => entry.id === line.child_item_version_id);
    const item = items.data.find((entry) => entry.id === child?.item_id);
    if (!child || !item) throw new Error("BOM child details are unavailable.");
    return { ...line, child, item };
  });
}

export type BomEntry = { key: string; name: string; partNumber: string | null; configuration: string | null; quantity: number; versions: { version: number; quantity: number }[] };
function aggregate(lines: readonly BomLine[]): Map<string, BomEntry> {
  const result = new Map<string, BomEntry>();
  for (const line of lines) {
    const key = JSON.stringify([line.child.item_id, line.configuration_name]);
    let entry = result.get(key);
    if (!entry) {
      entry = { key, name: line.item.display_name, partNumber: line.item.part_number, configuration: line.configuration_name, quantity: 0, versions: [] };
      result.set(key, entry);
    }
    entry.quantity += line.quantity;
    const version = entry.versions.find((v) => v.version === line.child.version_number);
    if (version) version.quantity += line.quantity;
    else entry.versions.push({ version: line.child.version_number, quantity: line.quantity });
  }
  for (const entry of result.values()) entry.versions.sort((a, b) => a.version - b.version);
  return result;
}
export function diffBom(aLines: readonly BomLine[], bLines: readonly BomLine[]) {
  const before = aggregate(aLines);
  const after = aggregate(bLines);
  const added: BomEntry[] = [];
  const removed: BomEntry[] = [];
  const changed: { from: BomEntry; to: BomEntry }[] = [];
  let unchanged = 0;
  for (const [key, from] of before) {
    const to = after.get(key);
    if (!to) removed.push(from);
    else if (from.quantity !== to.quantity || JSON.stringify(from.versions) !== JSON.stringify(to.versions)) changed.push({ from, to });
    else unchanged++;
  }
  for (const [key, to] of after) if (!before.has(key)) added.push(to);
  return { added, removed, changed, unchanged };
}
