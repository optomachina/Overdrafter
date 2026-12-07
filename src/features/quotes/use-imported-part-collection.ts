import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { fetchImportedPartCollection } from "./api/imported-part-collection-api";
import { isCadPackageImportEnabled } from "./cad-package-import";
import { stableJobIds, type WorkspaceAccessScope, WORKSPACE_DETAIL_STALE_TIME_MS } from "./workspace-navigation";

export function useImportedPartCollection(jobIds: readonly string[], enabled: boolean, accessScope: WorkspaceAccessScope) {
  const ids = useMemo(() => stableJobIds([...jobIds]), [jobIds]);
  const flag = isCadPackageImportEnabled();
  const query = useQuery({
    queryKey: ["imported-part-collection", accessScope, ids],
    queryFn: () => fetchImportedPartCollection(ids),
    enabled: flag && enabled && ids.length > 0,
    staleTime: WORKSPACE_DETAIL_STALE_TIME_MS,
    retry: false,
  });
  return { ...query, data: flag && enabled && !query.isError ? query.data : undefined };
}
