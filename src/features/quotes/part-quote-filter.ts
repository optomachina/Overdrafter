import type { PartCollectionItem } from "@/features/quotes/quote-intelligence-view-model";

export type PartQuoteFilter = "all" | "needs" | "quoted";

export const PART_QUOTE_FILTER_PARAM = "quote";

/** Reads `?quote=needs|quoted`; anything else is All. */
export function parsePartQuoteFilter(value: string | null): PartQuoteFilter {
  return value === "needs" || value === "quoted" ? value : "all";
}

/**
 * Keeps rows matching the quote state. A part is Quoted when `quotedJobIds` (real vendor options or a selected
 * option, see summarizeLinkedPartQuotes) has it, else it needs a quote. Project groups are left out of both
 * Needs quote and Quoted and appear only under All: a project's part count can include parts outside the viewer's
 * loaded jobs, so its quote state cannot be told from the rows this list has.
 */
export function filterPartsByQuoteState<T extends Pick<PartCollectionItem, "id" | "kind" | "importedItemId">>(
  items: readonly T[],
  filter: PartQuoteFilter,
  quotedJobIds: ReadonlySet<string> | ReadonlyMap<string, unknown>,
): T[] {
  if (filter === "all") return [...items];
  return items.filter((item) => item.kind === "part" && !item.importedItemId && quotedJobIds.has(item.id) === (filter === "quoted"));
}
