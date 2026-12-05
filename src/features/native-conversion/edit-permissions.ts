import { useQuery } from "@tanstack/react-query";
import { isFixtureModeEnabled } from "@/features/quotes/client-workspace-fixtures";
import { supabase } from "@/integrations/supabase/client";

export type EditPermissions = { canEditJob: boolean; editableProjectId: string | null };
const denied: EditPermissions = { canEditJob: false, editableProjectId: null };
const normalizeIds = (ids: readonly string[]) => [...new Set(ids)].sort((a, b) => a.localeCompare(b));

/** Read the effective permissions, including the database's internal-user rule. */
export async function fetchEditPermissions(jobId: string, projectIds: readonly string[]): Promise<EditPermissions> {
  const ids = normalizeIds(projectIds);
  const [job, ...projects] = await Promise.all([
    supabase.rpc("user_can_edit_job", { p_job_id: jobId }),
    ...ids.map((id) => supabase.rpc("user_can_edit_project", { p_project_id: id })),
  ]);
  return {
    canEditJob: !job.error && job.data === true,
    editableProjectId: ids.find((_, index) => !projects[index].error && projects[index].data === true) ?? null,
  };
}

export function useEditPermissions(userId: string | undefined, jobId: string | null | undefined, projectIds: readonly string[]): EditPermissions {
  const ids = normalizeIds(projectIds);
  const enabled = Boolean(userId && jobId) && !isFixtureModeEnabled();
  const query = useQuery({
    queryKey: ["assembly-edit-permissions", userId, jobId, ids],
    queryFn: () => fetchEditPermissions(jobId as string, ids),
    enabled,
    retry: false,
  });
  return enabled && query.isSuccess ? query.data : denied;
}
