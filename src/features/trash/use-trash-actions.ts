import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { invalidateClientWorkspaceQueries } from "@/features/quotes/use-client-workspace-data";
import {
  TRASH_RETENTION_DAYS,
  deleteItemsPermanently,
  restoreItems,
  trashItems,
  type TrashResult,
  type TrashTarget,
} from "./trash-api";

/** How long the undo toast stays after a delete. */
export const UNDO_TOAST_DURATION_MS = 8_000;

const countOf = (result: TrashTarget) => result.jobIds.length + result.projectIds.length;

function reportFailures(result: TrashResult, verb: string, names?: ReadonlyMap<string, string>) {
  if (result.failures.length === 0) return;
  const count = result.failures.length;
  const details = result.failures.map((failure) => `${names?.get(`${failure.kind}:${failure.id}`) ?? failure.id}: ${failure.message}`).join("; ");
  toast.error(`${count} ${count === 1 ? "item" : "items"} could not be ${verb}. ${details}`);
}

/** Delete (to Trash), Undo, Restore and Delete permanently for lists and the Trash view. */
export function useTrashActions() {
  const queryClient = useQueryClient();
  const refresh = useCallback(async () => {
    await invalidateClientWorkspaceQueries(queryClient);
    await queryClient.invalidateQueries({ queryKey: ["part-usage"] });
  }, [queryClient]);

  const restore = useCallback(
    async (target: TrashTarget, options: { quiet?: boolean; names?: ReadonlyMap<string, string> } = {}) => {
      const result = await restoreItems(target);
      await refresh();
      reportFailures(result, "restored", options.names);
      const restored = countOf(result);
      if (restored > 0 && !options.quiet) {
        toast.success(restored === 1 ? "Restored." : `${restored} items restored.`);
      }
      return result;
    },
    [refresh],
  );

  /** Moves items to Trash and offers Undo for {@link UNDO_TOAST_DURATION_MS}. `label` reads like "3 parts". */
  const moveToTrash = useCallback(
    async (target: TrashTarget, label: string) => {
      const result = await trashItems(target);
      await refresh();
      reportFailures(result, "deleted");
      if (countOf(result) > 0) {
        const moved: TrashTarget = { jobIds: result.jobIds, projectIds: result.projectIds };
        const count = countOf(result);
        const successLabel = count === countOf(target) ? label : label.replace(/^\d+ (.+)$/, (_, noun: string) =>
          `${count} ${count === 1 ? noun.replace(/ies$/, "y").replace(/s$/, "") : noun}`);
        toast(`${successLabel} deleted`, {
          description: `In Trash for ${TRASH_RETENTION_DAYS} days.`,
          duration: UNDO_TOAST_DURATION_MS,
          action: {
            label: "Undo",
            onClick: () => {
              void restore(moved).catch((error: unknown) => {
                toast.error(error instanceof Error ? error.message : "Undo failed.");
              });
            },
          },
        });
      }
      return result;
    },
    [refresh, restore],
  );

  const deletePermanently = useCallback(
    async (target: TrashTarget, names?: ReadonlyMap<string, string>) => {
      const result = await deleteItemsPermanently(target);
      await refresh();
      reportFailures(result, "deleted permanently", names);
      const deleted = countOf(result);
      if (deleted > 0) {
        toast.success(deleted === 1 ? "Deleted permanently." : `${deleted} items deleted permanently.`);
      }
      return result;
    },
    [refresh],
  );

  return { moveToTrash, restore, deletePermanently };
}
