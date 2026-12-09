import { useEffect, useRef } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { CadImportStatus } from "./api/cad-imports-api";

export type WatchedCadImport = { id: string; status: CadImportStatus };

/** Query key prefix of a part's imported root kind (Part or Assembly label in the delete dialog). */
export const IMPORTED_ROOT_KIND_QUERY_KEY = "imported-root-kind";

export async function invalidateImportedPartQueries(queryClient: QueryClient) {
  const keys = ["imported-part-collection", "job-imported-assembly", "imported-part-focus", IMPORTED_ROOT_KIND_QUERY_KEY];
  await Promise.all(keys.map((key) => queryClient.cancelQueries({ queryKey: [key] })));
  await Promise.all(keys.map((key) =>
    queryClient.invalidateQueries({ queryKey: [key] })));
}

export function useImportedPartInvalidation(imports: readonly WatchedCadImport[] | undefined, scope: string) {
  const queryClient = useQueryClient();
  const observed = useRef<{ scope: string; statuses: Map<string, CadImportStatus> }>({ scope, statuses: new Map() });
  useEffect(() => {
    if (observed.current.scope !== scope) observed.current = { scope, statuses: new Map() };
    let completed = false;
    for (const entry of imports ?? []) {
      const previous = observed.current.statuses.get(entry.id);
      // A terminal first read also refreshes cached lists that may predate this watcher.
      if (previous !== entry.status && (entry.status === "succeeded" || entry.status === "partial")) completed = true;
      observed.current.statuses.set(entry.id, entry.status);
    }
    if (completed) void invalidateImportedPartQueries(queryClient);
  }, [imports, queryClient, scope]);
}
