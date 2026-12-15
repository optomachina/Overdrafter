import type { QueryClient } from "@tanstack/react-query";
import type { ImportedAssembly } from "@/features/quotes/api/cad-import-assembly-api";
import type { ImportedCollectionAssembly, ImportedCollectionPart } from "@/features/quotes/api/imported-part-collection-api";
import { effectiveCustomOrCots, type CustomOrCots } from "@/features/quotes/part-sourcing";

let saveClock = 0;
const latestAppliedSave = new Map<string, number>();

/**
 * Marks the start of a save so a slower earlier save that finishes later cannot put its old value back
 * over a newer one. Pass the returned tokens to applyPartTypeToCachedReads when the save completes.
 */
export function beginPartTypeSave(itemIds: Iterable<string>): Map<string, number> {
  const tokens = new Map<string, number>();
  for (const id of itemIds) tokens.set(id, ++saveClock);
  return tokens;
}

/**
 * Shows a saved part type straight away in the cached assembly and imported-part reads. The refetch that
 * follows a save can arrive many seconds later on a busy page, so the rows and counts would otherwise
 * keep the old type until then. The refetch still runs and replaces this with the stored value.
 */
export async function applyPartTypeToCachedReads(queryClient: QueryClient, itemIds: Iterable<string>, selection: CustomOrCots, tokens?: Map<string, number>): Promise<void> {
  const ids = new Set([...itemIds].filter((id) => {
    const token = tokens?.get(id);
    if (token === undefined) return true;
    if (token < (latestAppliedSave.get(id) ?? 0)) return false;
    latestAppliedSave.set(id, token);
    return true;
  }));
  if (ids.size === 0) return;
  // A read that started before the save could otherwise land afterwards and put the old type back.
  const keys = ["job-imported-assembly", "imported-part-focus", "imported-part-collection"];
  // A first read with nothing cached yet is restarted after it is cancelled, so its view does not stay empty.
  const firstReads = queryClient.getQueryCache().findAll({ predicate: (query) => keys.includes(String(query.queryKey[0])) && query.state.data === undefined && query.state.fetchStatus === "fetching" });
  await Promise.all(keys.map((key) => queryClient.cancelQueries({ queryKey: [key] })));
  for (const query of firstReads) void query.fetch().catch(() => undefined);
  const purchased = selection === "cots";
  queryClient.setQueriesData<ImportedAssembly | null>({ queryKey: ["job-imported-assembly"] }, (old) =>
    old ? { ...old, lines: old.lines.map((line) => (line.itemId && ids.has(line.itemId) ? { ...line, partType: selection, purchased } : line)) } : old,
  );
  const updateCollections = (old: ImportedCollectionAssembly[] | undefined) =>
    old?.map((assembly) => ({ ...assembly, parts: assembly.parts.map((part) => replayPartType(part, ids, selection)) }));
  queryClient.setQueriesData<ImportedCollectionAssembly[]>({ queryKey: ["imported-part-focus"] }, updateCollections);
  queryClient.setQueriesData<ImportedCollectionAssembly[]>({ queryKey: ["imported-part-collection"] }, updateCollections);
}

/**
 * A part takes its type from its own stored value or, failing that, from the subassembly above it, so a
 * change to a subassembly reaches every part under it. The lineage kept on each part lets that be replayed
 * here the same way the collection read works it out.
 */
function replayPartType(part: ImportedCollectionPart, ids: ReadonlySet<string>, selection: CustomOrCots): ImportedCollectionPart {
  const lineage = part.lineage;
  const underChanged = Boolean(lineage?.some((step) => ids.has(step.itemId)));
  if (!ids.has(part.itemId) && !underChanged) return part;
  if (!lineage) return { ...part, partType: selection, purchased: selection === "cots" };
  // Its own saved type wins on every route. Under a changed subassembly it may sit on several routes with
  // different answers, so it is left for the refetch rather than guessed.
  if (part.shared && !ids.has(part.itemId)) return part;
  let inheritedPurchased = false;
  for (const step of lineage) {
    inheritedPurchased = effectiveCustomOrCots({ override: ids.has(step.itemId) ? selection : step.override, importedPurchased: inheritedPurchased || step.imported }) === "cots";
  }
  const override = ids.has(part.itemId) ? selection : part.override;
  const partType = effectiveCustomOrCots({ override, importedPurchased: inheritedPurchased || Boolean(part.imported) });
  return {
    ...part,
    override,
    partType,
    purchased: partType === "cots",
    lineage: lineage.map((step) => (ids.has(step.itemId) ? { ...step, override: selection } : step)),
  };
}

type CachedPartDetail = { job?: { id: string; custom_or_cots_override?: string | null } | null };

/** Same immediate update for a plain-upload part, whose type is stored on its job. */
export async function applyJobPartTypeToCachedReads(queryClient: QueryClient, jobId: string, selection: CustomOrCots): Promise<void> {
  await queryClient.cancelQueries({ queryKey: ["part-detail", jobId] });
  queryClient.setQueriesData<CachedPartDetail>({ queryKey: ["part-detail", jobId] }, (old) =>
    old?.job ? { ...old, job: { ...old.job, custom_or_cots_override: selection } } : old,
  );
}
