import { useAppSession } from "@/hooks/use-app-session";
import { createWorkspaceAccessScope } from "./workspace-navigation";
import { useQuoteSelectionQueue } from "./use-quote-selection-queue";
import { UNCONFIRMED_CHOICE } from "./api/shared/selection-outcome";

// A direct link or browser history entry can bypass the Review button.
export function useReviewSession() {
  const { user, activeMembership, isAuthInitializing } = useAppSession();
  const accessScope = createWorkspaceAccessScope({
    userId: user?.id,
    organizationId: activeMembership?.organizationId,
    role: activeMembership?.role,
  });
  const { hasUncertainChoice, isSavingAny } = useQuoteSelectionQueue(accessScope, null);
  const reviewHold = (jobIds: string[]) => {
    if (hasUncertainChoice(jobIds)) return UNCONFIRMED_CHOICE;
    return isSavingAny(jobIds) ? "Saving quote selection…" : null;
  };
  return { accessScope, user, isAuthInitializing, reviewHold };
}
