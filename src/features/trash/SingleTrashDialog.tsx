import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { TrashDeleteDialog } from "@/components/bulk/TrashDeleteDialog";
import type { JobRecord } from "@/features/quotes/types";
import { fetchClientQuoteWorkspaceByJobIds } from "@/features/quotes/api/workspace-access";
import { isAssemblyUploadFile } from "@/features/quotes/upload-groups";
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
  const assemblies = useMemo(() => (workspace.data ?? []).flatMap((entry) => {
    const file = entry.files.find((candidate) => isAssemblyUploadFile(candidate.original_name));
    return file ? [{ id: entry.job.id, title: entry.job.title, sourceJobFileId: file.id }] : [];
  }), [workspace.data]);
  const usage = usePartUsage(assemblies, item.kind === "part");
  const uses = usage.assemblyUsesByPartId.get(item.id) ?? [];
  const loading = item.kind === "part" && (workspace.isLoading || usage.isLoading);
  const kind = item.kind === "part" && assemblies.some((assembly) => assembly.id === item.id) ? "assembly" : item.kind;
  const warning = kind === "assembly"
    ? { title: "Parts stay", body: "Deleting an assembly keeps its parts.", lines: [] }
    : item.kind === "project"
      ? { title: "Project contents", body: "Parts only in this project move to Trash with it.", lines: [] }
      : workspace.isError || usage.isError || usage.isIncomplete
        ? { title: "Assembly usage could not be checked", body: "Usage could not be fully determined; uses may be missing from this warning. Restore deleted parts from Trash.", lines: [] }
        : uses.length ? { title: "1 part is used in other assemblies", body: "The part can be restored from Trash.", lines: [{ name: item.name, detail: `is used in ${joinNames(uses.map((use) => use.assemblyTitle))}.` }] } : null;
  return <TrashDeleteDialog items={[item]} noun={{ one: kind, many: `${kind}s` }} warning={warning} isBusy={isBusy || loading} onClose={onClose} onConfirm={onConfirm} />;
}
