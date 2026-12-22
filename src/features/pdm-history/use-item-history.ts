import { useQuery } from "@tanstack/react-query";
import { fetchBomLines, fetchItemHistoryByJobFile } from "./api";

export function useItemHistory(jobFileId: string | null, itemId?: string) {
  return useQuery({
    queryKey: ["item-history", jobFileId, itemId],
    enabled: Boolean(jobFileId),
    queryFn: () => fetchItemHistoryByJobFile(jobFileId as string, itemId),
  });
}
export function useBomLines(versionIds: string[], enabled: boolean) {
  return useQuery({ queryKey: ["bom-lines", versionIds], enabled: enabled && versionIds.length > 0, queryFn: () => fetchBomLines(versionIds) });
}
