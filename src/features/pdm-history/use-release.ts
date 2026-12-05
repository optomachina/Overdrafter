import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { HistoryVersion } from "./api";
import { canEditVersion, markObsolete, previewNextReleaseLabel, releaseErrorMessage, releaseVersion, returnToWorkInProgress, submitForApproval } from "./release-api";

export function useWritable(version: HistoryVersion | undefined) {
  return useQuery({ queryKey: ["version-writable", version?.id, version?.job_file_id], enabled: Boolean(version), queryFn: () => canEditVersion(version!) });
}
export function useReleasePreview(itemId: string | undefined, enabled: boolean) {
  return useQuery({ queryKey: ["release-preview", itemId], enabled: enabled && Boolean(itemId), queryFn: () => previewNextReleaseLabel(itemId!), staleTime: 0 });
}
export function useVersionActions() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ action, id }: { action: "submit" | "return" | "obsolete" | "release"; id: string }) => {
      const operations = { submit: submitForApproval, return: returnToWorkInProgress, obsolete: markObsolete, release: releaseVersion };
      return operations[action](id);
    },
    onSuccess: async (_data, { action }) => {
      await Promise.all([client.invalidateQueries({ queryKey: ["item-history"] }), client.invalidateQueries({ queryKey: ["release-preview"] })]);
      const messages = { submit: "Submitted for approval.", return: "Returned to work in progress.", obsolete: "Version marked obsolete.", release: "Version released." };
      toast.success(messages[action]);
    },
    onError: (error) => toast.error(releaseErrorMessage(error)),
  });
}
