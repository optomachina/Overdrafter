import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { getActiveClientWorkspaceGateway } from "@/features/quotes/client-workspace-fixtures";
import { buildAssemblyUsesByPartId, hasIncompleteAssemblyUsage, type AssemblySource, type PartUse } from "./part-usage";

/** One batched read of the listed assemblies' reference resolutions. */
async function loadResolutions(sourceJobFileIds: readonly string[]): Promise<Map<string, unknown>> {
  const byId = new Map<string, unknown>();
  if (sourceJobFileIds.length === 0 || getActiveClientWorkspaceGateway()) return byId;
  const { data, error } = await supabase
    .from("native_cad_conversions")
    .select("source_job_file_id, status, missing_references, reference_resolutions")
    .in("source_job_file_id", [...sourceJobFileIds]);
  if (error) throw error;
  for (const row of (data ?? []) as { source_job_file_id: string | null; status: string; missing_references: unknown; reference_resolutions: unknown }[]) {
    if (row.source_job_file_id) byId.set(row.source_job_file_id, row);
  }
  return byId;
}

export function usePartUsage(assemblies: readonly AssemblySource[], enabled = true) {
  const sourceIds = useMemo(
    () => [...new Set(assemblies.map((assembly) => assembly.sourceJobFileId).filter((id): id is string => Boolean(id)))].sort(),
    [assemblies],
  );
  const query = useQuery({
    queryKey: ["part-usage", sourceIds],
    queryFn: () => loadResolutions(sourceIds),
    enabled: enabled && sourceIds.length > 0,
    staleTime: 60_000,
  });
  const assemblyUsesByPartId = useMemo<ReadonlyMap<string, PartUse[]>>(
    () => buildAssemblyUsesByPartId(assemblies, query.data ?? new Map()),
    [assemblies, query.data],
  );
  const incomplete = hasIncompleteAssemblyUsage(assemblies, query.data ?? new Map());
  return { assemblyUsesByPartId, isIncomplete: enabled && incomplete, isLoading: query.isLoading && sourceIds.length > 0, isError: query.isError };
}
