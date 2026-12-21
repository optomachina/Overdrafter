import { useMutationState } from "@tanstack/react-query";
import type { ClientQuoteSelectionOption } from "./selection";

// Projects, Parts and Quotes share the same write order for a buyer and part.
// Keep the cache subscription broad so changing routes only needs a new render.
export function useQuoteSelectionQueue(accessScope: string, jobId: string | null | undefined) {
  const selectionKey = ["quote-selection", accessScope, jobId] as const;
  const selectionScope = JSON.stringify(selectionKey);
  const selections = useMutationState({
    filters: { mutationKey: ["quote-selection"], status: "pending" },
    select: (mutation) => ({
      scope: mutation.options.scope?.id,
      key: (mutation.state.variables as ClientQuoteSelectionOption | null)?.key ?? null,
    }),
  });
  const pendingSelection = selections.filter((choice) => choice.scope === selectionScope).at(-1);
  const isSavingAny = (jobIds: readonly string[]) =>
    selections.length > 0 && jobIds.some((id) => {
      const scope = JSON.stringify(["quote-selection", accessScope, id]);
      return selections.some((choice) => choice.scope === scope);
    });
  return { selectionKey, selectionScope, pendingSelection, isSavingAny };
}

// An offer may expire while it waits behind a slower write.
export function assertQuoteStillValid(option: ClientQuoteSelectionOption) {
  if (option.validUntil != null && !(Date.parse(option.validUntil) >= Date.now())) {
    throw new Error("This quote has expired. Choose another quote.");
  }
}
