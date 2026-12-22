import { useReviewReceiptMismatch } from "@/features/quotes/use-quote-selection-queue";
import { useRevealOnRequest } from "@/hooks/use-reveal-on-request";
import { STATUS_TONE } from "@/components/quotes/status-tone";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Navigate, useNavigate, useParams } from "react-router-dom";
import { Loader2, MoveLeft, MoveRight } from "lucide-react";
import { AuthBootstrapScreen } from "@/components/auth/AuthBootstrapScreen";
import { QuoteIntelligenceShell } from "@/components/quote-intelligence/QuoteIntelligenceShell";
import { ProcurementHandoffPanel } from "@/components/quotes/ProcurementHandoffPanel";
import { RequestSummaryBadges } from "@/components/quotes/RequestSummaryBadges";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  fetchClientQuoteWorkspaceByJobIds,
} from "@/features/quotes/api/workspace-access";
import { getClientItemPresentation } from "@/features/quotes/client-presentation";
import {
  createDefaultProcurementHandoffState,
  summarizeProcurementHandoff,
} from "@/features/quotes/procurement-handoff";
import {
  getQuoteSelectionPrompt,
  hasPublishedQuotePackage,
  resolveWorkspaceQuoteSelection,
} from "@/features/quotes/sourcing-result";
import { formatCurrency, formatLeadTime } from "@/features/quotes/utils";
import { useReviewSession } from "@/features/quotes/use-review-session";
import { recordWorkspaceSessionDiagnostic } from "@/lib/workspace-session-diagnostics";

const ClientPartReview = () => {
  const { jobId = "" } = useParams();
  const navigate = useNavigate();
  const { user, isAuthInitializing, accessScope, appAwareHref, reviewHold } = useReviewSession();
  const [handoffState, setHandoffState] = useState(createDefaultProcurementHandoffState);
  const { requestCount, headingRef, requestReveal } = useRevealOnRequest();

  const workspaceQuery = useQuery({
    queryKey: ["part-review", jobId, accessScope],
    queryFn: async () => {
      const [item] = await fetchClientQuoteWorkspaceByJobIds([jobId]);
      return item ?? null;
    },
    enabled: Boolean(user) && Boolean(jobId),
  });

  const selectedOption = useMemo(() => {
    const workspaceItem = workspaceQuery.data;

    if (!workspaceItem?.part) {
      return null;
    }

    return resolveWorkspaceQuoteSelection(workspaceItem).selectedOption;
  }, [workspaceQuery.data]);

  const handoffSummary = useMemo(() => summarizeProcurementHandoff(handoffState), [handoffState]);

  const reviewIds = [jobId];
  const mismatch = useReviewReceiptMismatch(accessScope, reviewIds, workspaceQuery.data ? [workspaceQuery.data] : []);

  if (isAuthInitializing) {
    return <AuthBootstrapScreen message="Restoring your review session." />;
  }

  if (!user) {
    recordWorkspaceSessionDiagnostic(
      "warn",
      "client-part-review.redirect.unauthenticated",
      "Redirecting to sign-in after startup auth resolution completed without a user.",
      {
        jobId,
      },
    );
    return <Navigate to="/?auth=signin" replace />;
  }

  const partName = workspaceQuery.data
    ? getClientItemPresentation(workspaceQuery.data.job, workspaceQuery.data.summary).title
    : null;

  const pending = reviewHold(reviewIds);
  const hold = pending ?? (mismatch ? "Confirm the saved quote before continuing." : null);
  return (
    <QuoteIntelligenceShell title={partName ?? "Review"} titleAsHeading={false}>
      <div className="flex w-full max-w-[960px] flex-col gap-6">
        {hold ? (
          <section className="space-y-4 rounded-[26px] border border-border bg-ws-card p-6">
            <h1 className="text-lg font-semibold">Review on hold</h1>
            <output className="block text-sm text-muted-foreground">{hold}</output>
            {!pending && mismatch ? (
              <Button type="button" disabled={workspaceQuery.isFetching} onClick={() => void workspaceQuery.refetch()}>
                Refresh saved choice
              </Button>
            ) : null}
            <Button type="button" variant="outline" onClick={() => navigate(appAwareHref(`/parts/${jobId}`))}>
              <MoveLeft className="mr-2 h-4 w-4" />
              Back to edit
            </Button>
          </section>
        ) : workspaceQuery.isLoading ? (
          <div className="flex min-h-[320px] items-center justify-center">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        ) : !workspaceQuery.data ? (
          <div className="rounded-[26px] border border-border bg-ws-card px-6 py-12 text-center text-muted-foreground">
            This review page could not be loaded.
          </div>
        ) : (
          <>
            <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
              <div>
                <p className="text-xs uppercase tracking-[0.18em] text-muted-foreground">Review</p>
                <h1 className="mt-2 text-3xl font-semibold tracking-tight text-foreground">
                  {getClientItemPresentation(workspaceQuery.data.job, workspaceQuery.data.summary).title}
                </h1>
                <p className="mt-2 text-sm text-muted-foreground">
                  Confirm the selected quote and capture shipping, billing, and PO handoff details before OverDrafter follow-up.
                </p>
                <RequestSummaryBadges
                  requestedServiceKinds={workspaceQuery.data.summary?.requestedServiceKinds ?? []}
                  quantity={workspaceQuery.data.summary?.quantity ?? workspaceQuery.data.part?.quantity ?? null}
                  requestedQuoteQuantities={workspaceQuery.data.summary?.requestedQuoteQuantities ?? []}
                  requestedByDate={workspaceQuery.data.summary?.requestedByDate ?? null}
                  className="mt-4"
                />
              </div>

              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  className="rounded-full border-border bg-transparent text-foreground hover:bg-accent"
                  onClick={() => navigate(appAwareHref(`/parts/${jobId}`))}
                >
                  <MoveLeft className="mr-2 h-4 w-4" />
                  Back to edit
                </Button>
                <Button
                  type="button"
                  className="rounded-full"
                  onClick={requestReveal}
                  disabled={!selectedOption}
                >
                  Review handoff
                  <MoveRight className="ml-2 h-4 w-4" />
                </Button>
              </div>
            </div>

            <section className="rounded-[26px] border border-border bg-ws-card p-6">
              <div className="grid gap-5 xl:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)]">
                <div>
                  <p className="text-xs uppercase tracking-[0.18em] text-muted-foreground">Selected option</p>
                  {selectedOption ? (
                    <div className="mt-4 rounded-2xl border border-border bg-muted px-4 py-4">
                      <p className="text-sm font-semibold text-foreground">{selectedOption.vendorLabel}</p>
                      <div className="mt-3 flex flex-wrap gap-2">
                        <Badge className="border border-border bg-accent text-foreground">
                          Qty {selectedOption.requestedQuantity}
                        </Badge>
                        <Badge className="border border-border bg-accent text-foreground">
                          {selectedOption.domesticStatus === "domestic"
                            ? "USA"
                            : selectedOption.domesticStatus === "foreign"
                              ? "Foreign"
                              : "Unknown"}
                        </Badge>
                      </div>
                      <p className="mt-4 text-sm text-muted-foreground">
                        {selectedOption.resolvedDeliveryDate ?? formatLeadTime(selectedOption.leadTimeBusinessDays)}
                      </p>
                    </div>
                  ) : (
                    <p className="mt-4 text-sm text-muted-foreground">
                      No current quote is selected. {getQuoteSelectionPrompt(hasPublishedQuotePackage(workspaceQuery.data))}.
                    </p>
                  )}
                </div>

                <div className="space-y-4">
                  <div className="rounded-2xl border border-border bg-muted px-4 py-4">
                    <p className="text-[10px] uppercase tracking-[0.18em] text-muted-foreground">Price</p>
                    <p className="mt-2 text-2xl font-semibold text-foreground">
                      {selectedOption ? formatCurrency(selectedOption.totalPriceUsd) : "No quote selected"}
                    </p>
                    <p className="mt-3 text-sm text-muted-foreground">
                      {selectedOption
                        ? selectedOption.resolvedDeliveryDate ?? formatLeadTime(selectedOption.leadTimeBusinessDays)
                        : "Select a quote on the part page to review pricing and delivery timing here."}
                    </p>
                  </div>

                  <div className="rounded-2xl border border-border bg-muted px-4 py-4">
                    <p className="text-[10px] uppercase tracking-[0.18em] text-muted-foreground">Request context</p>
                    <p className="mt-2 text-sm text-foreground">
                      {workspaceQuery.data.job.description ?? "No freeform request text provided."}
                    </p>
                  </div>
                </div>
              </div>
            </section>

            <ProcurementHandoffPanel
              scopeLabel="part"
              value={handoffState}
              onChange={setHandoffState}
            />

            {requestCount > 0 ? (
              <section aria-labelledby="release-check-heading" className="rounded-[26px] border border-border bg-ws-card p-6">
                <p className="text-xs uppercase tracking-[0.18em] text-muted-foreground">Release check</p>
                <h2 ref={headingRef} tabIndex={-1} id="release-check-heading" className="mt-2 scroll-mt-6 text-xl font-semibold text-foreground">
                  {handoffSummary.ready ? "Ready for OverDrafter follow-up" : "More procurement detail is still needed"}
                </h2>
                <p className="mt-3 text-sm text-foreground">
                  This route packages the selected quote with procurement handoff details. No payment is collected and no order is placed here.
                </p>
                {handoffSummary.missingFields.length > 0 ? (
                  <p className={`mt-4 text-sm ${STATUS_TONE.text}`}>
                    Missing: {handoffSummary.missingFields.join(", ")}.
                  </p>
                ) : (
                  <p className={`mt-4 text-sm ${STATUS_TONE.text}`}>
                    Shipping, billing, and contact details are ready for manual release coordination.
                  </p>
                )}
              </section>
            ) : null}
          </>
        )}
      </div>
    </QuoteIntelligenceShell>
  );
};

export default ClientPartReview;
