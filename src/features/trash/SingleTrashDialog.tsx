import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { TrashDeleteDialog } from "@/components/bulk/TrashDeleteDialog";
import type { JobRecord } from "@/features/quotes/types";
import { fetchClientQuoteWorkspaceByJobIds } from "@/features/quotes/api/workspace-access";
import { fetchImportedRootKinds } from "@/features/quotes/api/imported-part-collection-api";
import { isCadPackageImportEnabled } from "@/features/quotes/cad-package-import";
import { IMPORTED_ROOT_KIND_QUERY_KEY } from "@/features/quotes/imported-part-invalidation";
import { findNativeAssemblyFile, isAssemblyPart } from "@/features/quotes/part-structure";
import { usePartUsage } from "./use-part-usage";
import { joinNames } from "./part-usage";

export function SingleTrashDialog({ item, jobs, isBusy, onClose, onConfirm }: {
  item: { id: string; name: string; kind: "part" | "assembly" | "project" };
  jobs: readonly JobRecord[]; isBusy: boolean; onClose: () => void; onConfirm: () => void;
}) {
  const ids = useMemo(() => jobs.map((job) => job.id).sort(), [jobs]);
  const workspace = useQuery({
    queryKey: ["single-trash-usage", ids],
    queryFn: () => fetchClientQuoteWorkspaceByJobIds(ids),
    enabled: item.kind === "part" && ids.length > 0,
  });
  const importedRootKind = useQuery({
    // Refreshed with the imported lists when an import finishes, so an open dialog relabels the part.
    queryKey: [IMPORTED_ROOT_KIND_QUERY_KEY, item.id],
    queryFn: async () => (await fetchImportedRootKinds([item.id])).get(item.id) ?? null,
    enabled: item.kind === "part" && isCadPackageImportEnabled(),
    retry: false,
  });
  // Usage comes from native conversions, so only a native assembly file can be a usage source.
  const assemblies = useMemo(() => (workspace.data ?? []).flatMap((entry) => {
    const file = findNativeAssemblyFile(entry.files);
    return file ? [{ id: entry.job.id, title: entry.job.title, sourceJobFileId: file.id }] : [];
  }), [workspace.data]);
  const ownFiles = useMemo(
    () => workspace.data?.find((entry) => entry.job.id === item.id)?.files ?? [],
    [workspace.data, item.id],
  );
  const usage = usePartUsage(assemblies, item.kind === "part");
  const uses = usage.assemblyUsesByPartId.get(item.id) ?? [];
  const loading = item.kind === "part" && (workspace.isLoading || usage.isLoading || importedRootKind.isLoading);
  const kind = item.kind === "part" && isAssemblyPart({
    importedRootKind: importedRootKind.data,
    fileNames: ownFiles.map((file) => file.original_name),
    stepStructures: ownFiles.map((file) => file.step_structure),
  }) ? "assembly" : item.kind;
  const warning = kind === "assembly"
    ? { title: "Parts stay", body: "Deleting an assembly keeps its parts.", lines: [] }
    : item.kind === "project"
      ? { title: "Project contents", body: "Parts only in this project move to Trash with it.", lines: [] }
      : workspace.isError || usage.isError || usage.isIncomplete
        ? { title: "Assembly usage could not be checked", body: "Usage could not be fully determined; uses may be missing from this warning. Restore deleted parts from Trash.", lines: [] }
        : uses.length ? { title: "1 part is used in other assemblies", body: "The part can be restored from Trash.", lines: [{ name: item.name, detail: `is used in ${joinNames(uses.map((use) => use.assemblyTitle))}.` }] } : null;
  return <TrashDeleteDialog items={[item]} noun={{ one: kind, many: `${kind}s` }} warning={warning} isBusy={isBusy || loading} onClose={onClose} onConfirm={onConfirm} />;
}
