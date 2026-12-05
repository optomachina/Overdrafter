import { useMemo } from "react";
import type { ArchivedJobSummary, ArchivedProjectSummary } from "@/features/quotes/types";
import { buildTrashItems, filterTrashItems } from "./trash-items";

/** How many trashed items match a search the main lists no longer show. Zero for a blank query. */
export function useTrashMatchCount(
  jobs: readonly ArchivedJobSummary[] | undefined,
  projects: readonly ArchivedProjectSummary[] | undefined,
  query: string,
): number {
  const items = useMemo(() => buildTrashItems(jobs, projects), [jobs, projects]);
  return useMemo(() => (query.trim() ? filterTrashItems(items, query).length : 0), [items, query]);
}
