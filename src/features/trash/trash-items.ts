import { isAssemblyUploadFile } from "@/features/quotes/upload-groups";
import { getClientItemPresentation } from "@/features/quotes/client-presentation";
import type { ArchivedJobSummary, ArchivedProjectSummary } from "@/features/quotes/types";

/** One row in Trash. archived_at is the trashed-at time (archived == trashed). */
export type TrashItem = {
  /** Unique across kinds, for selection. */
  key: string;
  id: string;
  kind: "project" | "part";
  name: string;
  meta: string;
  trashedAt: string | null;
  searchText: string;
};

export function buildTrashItems(
  jobs: readonly ArchivedJobSummary[] = [],
  projects: readonly ArchivedProjectSummary[] = [],
): TrashItem[] {
  const projectItems = projects.map((entry): TrashItem => {
    const parts = entry.partCount === 1 ? "1 part" : `${entry.partCount} parts`;
    return {
      key: `project:${entry.project.id}`,
      id: entry.project.id,
      kind: "project",
      name: entry.project.name,
      meta: `Project · ${parts}`,
      trashedAt: entry.project.archived_at,
      searchText: [entry.project.name, entry.project.description ?? ""].join(" "),
    };
  });
  const jobItems = jobs.map((entry): TrashItem => {
    const presentation = getClientItemPresentation(entry.job, entry.summary);
    return {
      key: `part:${entry.job.id}`,
      id: entry.job.id,
      kind: "part",
      name: presentation.title,
      meta: [(entry.fileNames ?? []).some(isAssemblyUploadFile) ? "Assembly" : "Part", ...entry.projectNames].join(" · "),
      trashedAt: entry.job.archived_at,
      searchText: [presentation.title, presentation.partNumber ?? "", entry.job.title, ...entry.projectNames, ...entry.job.tags].join(" "),
    };
  });
  return [...projectItems, ...jobItems].sort(
    (left, right) => (Date.parse(right.trashedAt ?? "") || 0) - (Date.parse(left.trashedAt ?? "") || 0),
  );
}

/** Every whitespace-separated term must appear, case-insensitively. An empty query matches all. */
export function matchesTrashQuery(item: Pick<TrashItem, "searchText" | "name">, query: string): boolean {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return true;
  const haystack = `${item.name} ${item.searchText}`.toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

export function filterTrashItems(items: readonly TrashItem[], query: string): TrashItem[] {
  return items.filter((item) => matchesTrashQuery(item, query));
}

export const trashHref = (query: string) => {
  const trimmed = query.trim();
  return trimmed ? `/trash?q=${encodeURIComponent(trimmed)}` : "/trash";
};
