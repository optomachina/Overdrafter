import { useQuery } from "@tanstack/react-query";
import { fetchImportedPartCollection } from "./api/imported-part-collection-api";
import { useImportedJobFileState } from "./use-imported-job-file";
import type { JobFileRecord } from "./types";

export function useFocusedImportedPart(jobId: string, itemId: string | null, files: readonly JobFileRecord[], enabled: boolean) {
  const focused = useQuery({
    queryKey: ["imported-part-focus", jobId],
    queryFn: () => fetchImportedPartCollection([jobId]),
    enabled: enabled && Boolean(jobId) && Boolean(itemId),
    retry: false,
  });
  const part = enabled && itemId ? focused.data?.find((entry) => entry.jobId === jobId)?.parts.find((entry) => entry.itemId === itemId) : undefined;
  const file = useImportedJobFileState(part?.jobFileId, files, enabled);
  return { part, file: file.file, isLoading: focused.isLoading, isFileLoading: file.isLoading };
}
