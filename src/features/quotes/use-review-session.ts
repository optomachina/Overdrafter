import { useSearchParams } from "react-router-dom";
import { buildAppAwareHref } from "./quote-intelligence-view-model";
import { useAppSession } from "@/hooks/use-app-session";
import { createWorkspaceAccessScope } from "./workspace-navigation";
import { useQuoteSelectionQueue } from "./use-quote-selection-queue";
import { UNCONFIRMED_CHOICE } from "./api/shared/selection-outcome";

// A direct link or browser history entry can bypass the Review button.
export function useReviewSession() {
  const [params] = useSearchParams();
  const appAwareHref = (path: string) => buildAppAwareHref(path, params.get("app") === "ios" ? "ios" : null);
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
  return { accessScope, appAwareHref, user, isAuthInitializing, reviewHold };
}
