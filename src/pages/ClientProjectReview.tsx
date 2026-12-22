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
import { ClientWorkspaceStateSummary, ClientWorkspaceToneBadge } from "@/components/quotes/ClientWorkspaceStateSummary";
import { RequestSummaryBadges } from "@/components/quotes/RequestSummaryBadges";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  fetchClientQuoteWorkspaceByJobIds,
  fetchJobsByProject,
  fetchProject,
} from "@/features/quotes/api/workspace-access";
import { getClientItemPresentation } from "@/features/quotes/client-presentation";
import { areQuoteOptionsLoading } from "@/features/quotes/quote-options-loading";
import {
  buildClientWorkspaceState,
  summarizeClientWorkspaceStates,
} from "@/features/quotes/client-workspace-state";
import {
  createDefaultProcurementHandoffState,
  summarizeProcurementHandoff,
} from "@/features/quotes/procurement-handoff";
import {
  summarizeSelectedQuoteOptions,
} from "@/features/quotes/selection";
import {
  getQuoteOptionsReason,
  hasPublishedQuotePackage,
  resolveWorkspaceQuoteSelection,
} from "@/features/quotes/sourcing-result";
import { QuoteReviewTiming } from "@/components/quotes/QuoteReviewTiming";
import { createReviewProjection } from "@/features/quotes/delivered-comparison";
import { formatCurrency } from "@/features/quotes/utils";
import { useReviewSession } from "@/features/quotes/use-review-session";
import { recordWorkspaceSessionDiagnostic } from "@/lib/workspace-session-diagnostics";

const ClientProjectReview = () => {
  const { projectId = "" } = useParams();
  const navigate = useNavigate();
  const { user, isAuthInitializing, accessScope, appAwareHref, reviewHold } = useReviewSession();
  const [projection] = useState(createReviewProjection);
  const [handoffState, setHandoffState] = useState(createDefaultProcurementHandoffState);
  const { requestCount, headingRef, requestReveal } = useRevealOnRequest();
  const projectQuery = useQuery({
    queryKey: ["review-project", projectId, accessScope],
    queryFn: () => fetchProject(projectId),
    enabled: Boolean(user),
  });
  const projectJobsQuery = useQuery({
    queryKey: ["review-project-jobs", projectId, accessScope],
    queryFn: () => fetchJobsByProject(projectId),
    enabled: Boolean(user),
  });

  const projectJobs = useMemo(() => projectJobsQuery.data ?? [], [projectJobsQuery.data]);

  const workspaceQuery = useQuery({
    queryKey: ["project-review-workspace", projectJobs.map((job) => job.id), accessScope],
    queryFn: () => fetchClientQuoteWorkspaceByJobIds(projectJobs.map((job) => job.id)),
    enabled: Boolean(user) && projectJobs.length > 0,
  });

  const selectedLineItems = useMemo(() => {
    const items = workspaceQuery.data ?? [];

    return items.map((item) => {
      const { options, selectedOption } = resolveWorkspaceQuoteSelection(item);

      return {
        item,
        selectedOption,
        workspaceState: buildClientWorkspaceState({
          job: item.job,
          summary: item.summary,
          part: item.part,
          options,
          selectedOption,
          requestedByDate: item.summary?.requestedByDate ?? item.job.requested_by_date ?? null,
          requireSelection: true,
        }),
      };
    });
  }, [workspaceQuery.data]);

  const selectionSummary = useMemo(
    () => summarizeSelectedQuoteOptions(selectedLineItems.map((lineItem) => lineItem.selectedOption)),
    [selectedLineItems],
  );
  const workspaceStateSummary = useMemo(
    () => summarizeClientWorkspaceStates(selectedLineItems.map((lineItem) => lineItem.workspaceState)),
    [selectedLineItems],
  );
  const quoteOptionsFailed = projectJobsQuery.isLoadingError || workspaceQuery.isLoadingError;
  const isHandoffUnavailable = quoteOptionsFailed || selectionSummary.selectedCount === 0;
  const quoteOptionsReason = getQuoteOptionsReason({
    loadFailed: quoteOptionsFailed,
    loading: areQuoteOptionsLoading(projectJobsQuery, workspaceQuery),
    hasPublishedPackage: (workspaceQuery.data ?? []).some(hasPublishedQuotePackage),
    promptSuffix: ".",
  });
  const handoffSummary = useMemo(() => summarizeProcurementHandoff(handoffState), [handoffState]);

  const reviewIds = projectJobs.map((job) => job.id);
  const mismatch = useReviewReceiptMismatch(accessScope, reviewIds, workspaceQuery.data);

  if (isAuthInitializing) {
    return <AuthBootstrapScreen message="Restoring your review session." />;
  }

  if (!user) {
    recordWorkspaceSessionDiagnostic(
      "warn",
      "client-project-review.redirect.unauthenticated",
      "Redirecting to sign-in after startup auth resolution completed without a user.",
      {
        projectId,
      },
    );
    return <Navigate to="/?auth=signin" replace />;
  }

  const pending = reviewHold(reviewIds);
  const hold = pending ?? (mismatch ? "Confirm the saved quote before continuing." : null);
  return (
    <QuoteIntelligenceShell title={projectQuery.data?.name ?? "Review"} titleAsHeading={false}>
      <div className="flex w-full max-w-[1100px] flex-col gap-6">
        {hold ? (
          <section className="space-y-4 rounded-[26px] border border-border bg-ws-card p-6">
            <h1 className="text-lg font-semibold">Review on hold</h1>
            <output className="block text-sm text-muted-foreground">{hold}</output>
            {!pending && mismatch ? (
              <Button type="button" disabled={workspaceQuery.isFetching} onClick={() => void workspaceQuery.refetch()}>
                Refresh saved choice
              </Button>
            ) : null}
            <Button type="button" variant="outline" onClick={() => navigate(appAwareHref(`/projects/${projectId}`))}>
              <MoveLeft className="mr-2 h-4 w-4" />
              Back to edit
            </Button>
          </section>
        ) : areQuoteOptionsLoading(projectJobsQuery, workspaceQuery) ? (
          <div className="flex min-h-[320px] items-center justify-center">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            <output className="ml-2 text-sm text-muted-foreground">Loading quote options…</output>
          </div>
        ) : (
          <>
            <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
              <div>
                <p className="text-xs uppercase tracking-[0.18em] text-muted-foreground">Review</p>
                <h1 className="mt-2 text-3xl font-semibold tracking-tight text-foreground">
                  {projectQuery.data?.name ?? "Project"}
                </h1>
                <p className="mt-2 text-sm text-muted-foreground">
                  Final review of selected vendors, delivery timing, project totals, and procurement handoff details before OverDrafter follow-up.
                </p>
              </div>

              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  className="rounded-full border-border bg-transparent text-foreground hover:bg-accent"
                  onClick={() => navigate(appAwareHref(`/projects/${projectId}`))}
                >
                  <MoveLeft className="mr-2 h-4 w-4" />
                  Back to edit
                </Button>
                <Button type="button" className="rounded-full" onClick={requestReveal}
                  disabled={isHandoffUnavailable}
                >
                  Review handoff
                  <MoveRight className="ml-2 h-4 w-4" />
                </Button>
              </div>
            </div>

            {isHandoffUnavailable ? (
              <p className="text-sm text-muted-foreground">
                {quoteOptionsReason}
              </p>
            ) : null}

            <section className="grid gap-3 md:grid-cols-4">
              <div className="rounded-[22px] border border-border bg-ws-card px-4 py-4">
                <p className="text-[10px] uppercase tracking-[0.18em] text-muted-foreground">Selected total</p>
                <p className="mt-2 text-2xl font-semibold text-foreground">{formatCurrency(selectionSummary.totalPriceUsd)}</p>
              </div>
              <div className="rounded-[22px] border border-border bg-ws-card px-4 py-4">
                <p className="text-[10px] uppercase tracking-[0.18em] text-muted-foreground">Selected lines</p>
                <p className="mt-2 text-2xl font-semibold text-foreground">{selectionSummary.selectedCount}</p>
              </div>
              <div className="rounded-[22px] border border-border bg-ws-card px-4 py-4">
                <p className="text-[10px] uppercase tracking-[0.18em] text-muted-foreground">Domestic</p>
                <p className="mt-2 text-2xl font-semibold text-foreground">{selectionSummary.domesticCount}</p>
              </div>
              <div className="rounded-[22px] border border-border bg-ws-card px-4 py-4">
                <p className="text-[10px] uppercase tracking-[0.18em] text-muted-foreground">Foreign / unknown</p>
                <p className="mt-2 text-2xl font-semibold text-foreground">
                  {selectionSummary.foreignCount + selectionSummary.unknownCount}
                </p>
              </div>
            </section>

            <section className="grid gap-3 md:grid-cols-3">
              <div className="rounded-[22px] border border-border bg-card px-4 py-4 text-foreground">
                <p className="text-[10px] uppercase tracking-[0.18em] text-muted-foreground">Ready</p>
                <p className="mt-2 text-2xl font-semibold text-foreground">{workspaceStateSummary.ready}</p>
              </div>
              <div className="rounded-[22px] border border-border bg-card px-4 py-4 text-foreground">
                <p className="text-[10px] uppercase tracking-[0.18em] text-muted-foreground">Warning</p>
                <p className="mt-2 text-2xl font-semibold text-foreground">{workspaceStateSummary.warning}</p>
              </div>
              <div className="rounded-[22px] border border-border bg-card px-4 py-4 text-foreground">
                <p className="text-[10px] uppercase tracking-[0.18em] text-muted-foreground">Blocked</p>
                <p className="mt-2 text-2xl font-semibold text-foreground">{workspaceStateSummary.blocked}</p>
              </div>
            </section>

            <section className="rounded-[26px] border border-border bg-ws-card p-6">
              <p className="text-xs uppercase tracking-[0.18em] text-muted-foreground">Line items</p>
              <div className="mt-4 space-y-3">
                {selectedLineItems.map(({ item, selectedOption, workspaceState }) => {
                  const presentation = getClientItemPresentation(item.job, item.summary);

                  return (
                    <div key={item.job.id} className="rounded-2xl border border-border bg-muted px-4 py-4">
                      <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                        <div>
                          <p className="text-sm font-semibold text-foreground">{presentation.title}</p>
                          <RequestSummaryBadges
                            requestedServiceKinds={item.summary?.requestedServiceKinds ?? []}
                            quantity={item.summary?.quantity ?? item.part?.quantity ?? null}
                            requestedQuoteQuantities={item.summary?.requestedQuoteQuantities ?? []}
                            requestedByDate={item.summary?.requestedByDate ?? null}
                            className="mt-3"
                          />
                          <div className="mt-3 flex flex-wrap items-center gap-2">
                            <ClientWorkspaceToneBadge
                              tone={workspaceState.tone}
                              className="tracking-normal normal-case"
                            />
                            <p className="text-xs text-muted-foreground">{workspaceState.selection.label}</p>
                          </div>
                        </div>
                        {selectedOption ? (
                          <div className="text-left lg:text-right">
                            <p className="text-sm font-semibold text-foreground">{selectedOption.vendorLabel}</p>
                            <p className="mt-1 text-sm text-muted-foreground">
                              {formatCurrency(selectedOption.totalPriceUsd)}
                            </p>
                            <QuoteReviewTiming option={selectedOption} projection={projection} />
                            <div className="mt-2 flex flex-wrap gap-2 lg:justify-end">
                              <Badge className="border border-border bg-accent text-foreground">
                                {selectedOption.domesticStatus === "domestic"
                                  ? "USA"
                                  : selectedOption.domesticStatus === "foreign"
                                    ? "Foreign"
                                    : "Unknown"}
                              </Badge>
                            </div>
                          </div>
                        ) : (
                          <p className="text-sm text-muted-foreground">No quote selected.</p>
                        )}
                      </div>
                      <ClientWorkspaceStateSummary
                        state={workspaceState}
                        className="mt-4"
                        maxReasons={2}
                      />
                    </div>
                  );
                })}
              </div>
            </section>

            <ProcurementHandoffPanel
              scopeLabel="project"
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
                  Complete shipping, billing, and contact details so OverDrafter can coordinate manual release.
                </p>
                {handoffSummary.missingFields.length > 0 ? (
                  <p className={`mt-4 text-sm ${STATUS_TONE.text}`}>
                    Missing: {handoffSummary.missingFields.join(", ")}.
                  </p>
                ) : (
                  <p className={`mt-4 text-sm ${STATUS_TONE.text}`}>
                    Shipping, billing, and contact details are ready for manual release coordination. OverDrafter will
                    follow up outside this screen; no manufacturing payment is collected here.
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

export default ClientProjectReview;
