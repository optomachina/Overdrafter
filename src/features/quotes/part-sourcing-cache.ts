import type { QueryClient } from "@tanstack/react-query";
import type { ImportedAssembly } from "@/features/quotes/api/cad-import-assembly-api";
import { resolveImportedPartTypes, type ImportedCollectionAssembly } from "@/features/quotes/api/imported-part-collection-api";
import type { CustomOrCots } from "@/features/quotes/part-sourcing";

const latestAppliedSequence = new Map<string, number>();

/**
 * Shows a saved part type straight away in the cached assembly and imported-part reads. The refetch that
 * follows a save can arrive many seconds later on a busy page, so the rows and counts would otherwise
 * keep the old type until then. The refetch still runs and replaces this with the stored value. "sequence" is
 * the save's send order from setCustomOrCots; an older save finishing late is not shown over a newer one.
 */
export async function applyPartTypeToCachedReads(queryClient: QueryClient, itemIds: Iterable<string>, selection: CustomOrCots, sequence?: number): Promise<void> {
  const requested = [...new Set(itemIds)];
  if (requested.length === 0) return;
  // A read that started before the save could otherwise land afterwards and put the old type back.
  const keys = ["job-imported-assembly", "imported-part-focus", "imported-part-collection"];
  const inFlight = queryClient.getQueryCache().findAll({ predicate: (query) => keys.includes(String(query.queryKey[0])) && query.state.fetchStatus === "fetching" });
  await Promise.all(keys.map((key) => queryClient.cancelQueries({ queryKey: [key] })));
  restartReads(queryClient, inFlight);
  // Checked only now, right before writing: another save may have been shown while the reads were cancelling.
  const ids = new Set(requested.filter((id) => {
    if (sequence === undefined) return true;
    if (sequence < (latestAppliedSequence.get(id) ?? 0)) return false;
    latestAppliedSequence.set(id, sequence);
    return true;
  }));
  if (ids.size === 0) return;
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

// Long enough that a bulk save of many parts cancels and restarts the reads once, not once per part.
const RESTART_DELAY_MS = 1000;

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
      ...(ids.has(graph.rootItemId) ? { purchased: selection === "cots" } : {}),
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
