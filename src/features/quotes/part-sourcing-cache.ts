import type { QueryClient } from "@tanstack/react-query";
import type { ImportedAssembly } from "@/features/quotes/api/cad-import-assembly-api";
import { resolveImportedPartTypes, type ImportedCollectionAssembly } from "@/features/quotes/api/imported-part-collection-api";
import type { CustomOrCots } from "@/features/quotes/part-sourcing";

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
  const inFlight = queryClient.getQueryCache().findAll({ predicate: (query) => keys.includes(String(query.queryKey[0])) && query.state.fetchStatus === "fetching" });
  await Promise.all(keys.map((key) => queryClient.cancelQueries({ queryKey: [key] })));
  restartReads(queryClient, inFlight);
  const purchased = selection === "cots";
  queryClient.setQueriesData<ImportedAssembly | null>({ queryKey: ["job-imported-assembly"] }, (old) =>
    old ? { ...old, lines: old.lines.map((line) => (line.itemId && ids.has(line.itemId) ? { ...line, partType: selection, purchased } : line)) } : old,
  );
  const updateCollections = (old: ImportedCollectionAssembly[] | undefined) => replayCollection(old, ids, selection);
  queryClient.setQueriesData<ImportedCollectionAssembly[]>({ queryKey: ["imported-part-focus"] }, updateCollections);
  queryClient.setQueriesData<ImportedCollectionAssembly[]>({ queryKey: ["imported-part-collection"] }, updateCollections);
}

const restarts = new WeakMap<QueryClient, { timer: ReturnType<typeof setTimeout>; queries: Set<Query> }>();
type Query = ReturnType<ReturnType<QueryClient["getQueryCache"]>["findAll"]>[number];

/**
 * Reads cancelled to keep a stale answer out are started again once saves go quiet, so another job's view
 * or a first load is never left without its refresh. Several saves in a row restart them once.
 */
function restartReads(queryClient: QueryClient, queries: Query[]): void {
  if (queries.length === 0) return;
  const pending = restarts.get(queryClient);
  if (pending) clearTimeout(pending.timer);
  const all = pending?.queries ?? new Set<Query>();
  for (const query of queries) all.add(query);
  const timer = setTimeout(() => {
    restarts.delete(queryClient);
    for (const query of all) void query.fetch().catch(() => undefined);
  }, RESTART_DELAY_MS);
  restarts.set(queryClient, { timer, queries: all });
}

const RESTART_DELAY_MS = 150;

/**
 * Replays saved types on a cached collection the way the read works them out, so a subassembly change
 * reaches the parts under it, including parts reachable by several routes.
 */
function replayCollection(assemblies: ImportedCollectionAssembly[] | undefined, ids: ReadonlySet<string>, selection: CustomOrCots): ImportedCollectionAssembly[] | undefined {
  return assemblies?.map((assembly) => {
    const graph = assembly.typeGraph;
    if (!graph) {
      return { ...assembly, parts: assembly.parts.map((part) => (ids.has(part.itemId) ? { ...part, partType: selection, purchased: selection === "cots" } : part)) };
    }
    const touched = Object.values(graph.nodes).some((node) => ids.has(node.itemId));
    if (!touched) return assembly;
    const nodes = Object.fromEntries(Object.entries(graph.nodes).map(([versionId, node]) => [versionId, ids.has(node.itemId) ? { ...node, override: selection } : node]));
    const typeGraph = { ...graph, nodes };
    const resolved = resolveImportedPartTypes(typeGraph);
    return {
      ...assembly,
      typeGraph,
      parts: assembly.parts.map((part) => {
        const type = resolved.get(part.itemId);
        return type ? { ...part, partType: type.partType, purchased: type.purchased } : part;
      }),
    };
  });
}

type CachedPartDetail = { job?: { id: string; custom_or_cots_override?: string | null } | null };

/** Same immediate update for a plain-upload part, whose type is stored on its job. */
export async function applyJobPartTypeToCachedReads(queryClient: QueryClient, jobId: string, selection: CustomOrCots): Promise<void> {
  await queryClient.cancelQueries({ queryKey: ["part-detail", jobId] });
  queryClient.setQueriesData<CachedPartDetail>({ queryKey: ["part-detail", jobId] }, (old) =>
    old?.job ? { ...old, job: { ...old.job, custom_or_cots_override: selection } } : old,
  );
}
