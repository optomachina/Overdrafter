import { useImportedPartInvalidation } from "./imported-part-invalidation";
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { fetchImportedPartCollection, fetchVisibleCadImportStatuses } from "./api/imported-part-collection-api";
import { isCadPackageImportEnabled } from "./cad-package-import";
import { stableJobIds, type WorkspaceAccessScope, WORKSPACE_DETAIL_STALE_TIME_MS } from "./workspace-navigation";

export function useImportedPartCollection(jobIds: readonly string[], enabled: boolean, accessScope: WorkspaceAccessScope) {
  const ids = useMemo(() => stableJobIds([...jobIds]), [jobIds]);
  const flag = isCadPackageImportEnabled();
  const active = flag && enabled && ids.length > 0;
  const statuses = useQuery({
    queryKey: ["imported-part-status", accessScope, ids],
    queryFn: () => fetchVisibleCadImportStatuses(ids),
    enabled: active,
    retry: false,
    refetchInterval: (query) => query.state.data?.some((entry) =>
      entry.status === "queued" || entry.status === "running") ? 5_000 : false,
  });
  useImportedPartInvalidation(active ? statuses.data : undefined, accessScope);
  const query = useQuery({
    queryKey: ["imported-part-collection", accessScope, ids],
    queryFn: () => fetchImportedPartCollection(ids),
    enabled: active,
    staleTime: WORKSPACE_DETAIL_STALE_TIME_MS,
    retry: false,
  });
  return { ...query, isPending: active && query.isPending, data: flag && enabled && !query.isError ? query.data : undefined };
}
