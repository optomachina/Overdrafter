import { useQuery } from "@tanstack/react-query";
import { fetchImportedJobFile } from "./api/imported-job-file-api";
import type { JobFileRecord } from "./types";

export function useImportedJobFile(id: string | null | undefined, files: readonly JobFileRecord[], enabled: boolean) {
  return useImportedJobFileState(id, files, enabled).file;
}

export function useImportedJobFileState(id: string | null | undefined, files: readonly JobFileRecord[], enabled: boolean) {
  const existing = files.find((file) => file.id === id);
  const query = useQuery({
    queryKey: ["imported-job-file", id],
    queryFn: () => fetchImportedJobFile(id!),
    enabled: enabled && Boolean(id) && !existing,
    retry: false,
  });
  return {
    file: enabled ? existing ?? (query.isError ? null : query.data) ?? null : null,
    isLoading: enabled && Boolean(id) && !existing && query.isLoading,
  };
}
