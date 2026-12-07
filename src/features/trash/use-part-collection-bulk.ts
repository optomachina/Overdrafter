// Bulk actions for the Parts and Assemblies lists: delete to Trash with shared-use warnings, add to
// project, and the Unused flag. Kept out of ClientParts.tsx so the page only wires it in.
import { useCallback, useMemo } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { BulkDeleteWarning, BulkListItem } from "@/components/bulk/BulkSelectList";
import { assignJobToProject } from "@/features/quotes/api/projects-api";
import type { PartCollectionItem } from "@/features/quotes/quote-intelligence-view-model";
import type { ClientQuoteWorkspaceItem } from "@/features/quotes/types";
import { isAssemblyUploadFile } from "@/features/quotes/upload-groups";
import { invalidateClientWorkspaceQueries } from "@/features/quotes/use-client-workspace-data";
import { isPartUnused, joinNames, type AssemblySource } from "./part-usage";
import { usePartUsage } from "./use-part-usage";
import { useTrashActions } from "./use-trash-actions";

export type PartCollectionScope = "parts" | "assemblies";
export type BulkPartRow = PartCollectionItem & BulkListItem;

const NOUNS = {
  parts: { one: "part", many: "parts" },
  assemblies: { one: "assembly", many: "assemblies" },
} as const;

export function usePartCollectionBulk({
  scope,
  collection,
  workspaceItems,
  projectIdsByJobId,
  onCreateProject,
}: {
  scope: PartCollectionScope;
  collection: readonly PartCollectionItem[];
  workspaceItems: readonly ClientQuoteWorkspaceItem[] | undefined;
  projectIdsByJobId: ReadonlyMap<string, readonly string[]>;
  onCreateProject: (jobIds: string[]) => Promise<unknown>;
}) {
  const queryClient = useQueryClient();
  const { moveToTrash } = useTrashActions();
  const noun = NOUNS[scope];

  const titlesById = useMemo(() => new Map(collection.map((item) => [item.id, item.title])), [collection]);
  const assemblies = useMemo<AssemblySource[]>(() => {
    const filesByJobId = new Map((workspaceItems ?? []).map((item) => [item.job.id, item.files]));
    return collection
      .filter((item) => item.kind === "part" && item.isAssembly)
      .flatMap((item) => {
        // An imported root carries its own version's file id; a filename search could pick a child subassembly first.
        const sourceJobFileId = item.importedRoot
          ? item.previewJobFileId ?? null
          : filesByJobId.get(item.id)?.find((file) => isAssemblyUploadFile(file.original_name))?.id ?? null;
        return item.importedRoot && !sourceJobFileId ? [] : [{ id: item.id, title: item.title, sourceJobFileId }];
      });
  }, [collection, workspaceItems]);
  const { assemblyUsesByPartId, isLoading: isUsageLoading, isError: isUsageError, isIncomplete: isUsageIncomplete } = usePartUsage(assemblies);

  /** Parts no live assembly or project uses. Empty while usage loads, so no row flashes Unused. */
  const unusedIds = useMemo(() => {
    if (isUsageLoading || isUsageError || isUsageIncomplete) return new Set<string>();
    return new Set(
      collection
        .filter((item) => item.kind === "part" && !item.importedItemId && !item.isAssembly)
        .filter((item) => isPartUnused(item.id, assemblyUsesByPartId, projectIdsByJobId))
        .map((item) => item.id),
    );
  }, [assemblyUsesByPartId, collection, isUsageLoading, isUsageError, isUsageIncomplete, projectIdsByJobId]);

  const toBulkRow = useCallback(
    (item: PartCollectionItem): BulkPartRow => ({ ...item, name: item.title, meta: item.projectNames[0] ?? null, selectable: !item.importedItemId }),
    [],
  );

  const getDeleteWarning = useCallback(
    (items: BulkPartRow[]): BulkDeleteWarning | null => {
      if (isUsageLoading || isUsageError || isUsageIncomplete) return {
        title: "Assembly usage could not be checked",
        body: "Usage could not be fully determined; uses may be missing from this warning. Restore deleted parts from Trash.",
        lines: [],
      };
      const selected = new Set(items.map((item) => item.id));
      if (scope === "parts") {
        const lines = items.flatMap((item) => {
          const uses = (assemblyUsesByPartId.get(item.id) ?? []).filter((use) => !selected.has(use.assemblyId));
          return uses.length > 0
            ? [{ name: item.title, detail: `is used in ${joinNames(uses.map((use) => use.assemblyTitle))}.` }]
            : [];
        });
        if (lines.length === 0) return null;
        return {
          title: lines.length === 1 ? "1 part is used in other assemblies" : `${lines.length} parts are used in other assemblies`,
          body: "The part can be restored from Trash.",
          lines,
        };
      }
      // Assemblies: parts always stay. Name the ones another live assembly also uses.
      const shared = new Map<string, string[]>();
      for (const [partId, uses] of assemblyUsesByPartId) {
        if (!uses.some((use) => selected.has(use.assemblyId))) continue;
        const others = uses.filter((use) => !selected.has(use.assemblyId)).map((use) => use.assemblyTitle);
        if (others.length > 0) shared.set(partId, others);
      }
      const lines = [...shared].map(([partId, others]) => ({
        name: titlesById.get(partId) ?? "Part",
        detail: `stays, and is also in ${joinNames(others)}.`,
      }));
      if (lines.length === 0) return null;
      return {
        title: lines.length === 1 ? "1 part is used in other assemblies" : `${lines.length} parts are used in other assemblies`,
        body: "Deleting an assembly keeps its parts. Parts that no assembly or project uses are marked Unused on Parts.",
        lines,
      };
    },
    [assemblyUsesByPartId, isUsageError, isUsageIncomplete, isUsageLoading, scope, titlesById],
  );

  const onDelete = useCallback(
    async (items: BulkPartRow[]) => {
      const jobIds = items.filter((item) => item.kind === "part" && !item.importedItemId).map((item) => item.id);
      const projectIds = items.filter((item) => item.kind === "project_group").map((item) => item.id);
      const count = jobIds.length + projectIds.length;
      if (count === 0) return;
      await moveToTrash({ jobIds, projectIds }, `${count} ${count === 1 ? noun.one : noun.many}`);
    },
    [moveToTrash, noun],
  );

  const onAddToProject = useCallback(
    async (items: BulkPartRow[], projectId: string) => {
      const jobIds = items.filter((item) => item.kind === "part" && !item.importedItemId).map((item) => item.id);
      if (jobIds.length === 0) return;
      await Promise.all(jobIds.map((jobId) => assignJobToProject({ jobId, projectId })));
      await invalidateClientWorkspaceQueries(queryClient);
      toast.success(`Added ${jobIds.length} ${jobIds.length === 1 ? noun.one : noun.many} to the project.`);
    },
    [noun, queryClient],
  );

  const onCreateProjectFromRows = useCallback(
    (items: BulkPartRow[]) => {
      const jobIds = items.filter((item) => item.kind === "part" && !item.importedItemId).map((item) => item.id);
      return jobIds.length ? onCreateProject(jobIds) : Promise.resolve();
    },
    [onCreateProject],
  );

  return {
    noun,
    toBulkRow,
    unusedIds,
    getDeleteWarning,
    onDelete,
    onAddToProject,
    onCreateProject: onCreateProjectFromRows,
  };
}
