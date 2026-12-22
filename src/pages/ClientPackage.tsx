import { STATUS_TONE } from "@/components/quotes/status-tone";
import { useEffect, useMemo, useState } from "react";
import { getUserFacingErrorMessage } from "@/lib/error-message";
import { Link, Navigate, useNavigate, useParams } from "react-router-dom";
import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CheckCircle2, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { AppShell } from "@/components/app/AppShell";
import { RequestedQuantityFilter } from "@/components/quotes/RequestedQuantityFilter";
import { RequestSummaryBadges } from "@/components/quotes/RequestSummaryBadges";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Textarea } from "@/components/ui/textarea";
import { EmailVerificationPrompt } from "@/components/EmailVerificationPrompt";
import { AuthBootstrapScreen } from "@/components/auth/AuthBootstrapScreen";
import { useAppSession } from "@/hooks/use-app-session";
import { resendSignupConfirmation } from "@/features/quotes/api/session-access";
import { UNCONFIRMED_CHOICE } from "@/features/quotes/api/shared/selection-outcome";
import type { ClientPackageAggregate } from "@/features/quotes/types";
import {
  confirmQuoteSelection, type PackageReceipt, packageReceiptKey, supersedePendingReceipt, useQuoteSelectionQueue,
} from "@/features/quotes/use-quote-selection-queue";
import { createWorkspaceAccessScope } from "@/features/quotes/workspace-navigation";
import { fetchClientPackage, selectQuoteOption } from "@/features/quotes/api/workspace-access";
import {
  collectRequestedQuantities,
  groupByRequestedQuantity,
  resolveRequestedQuantitySelection,
  type RequestedQuantityFilterValue,
} from "@/features/quotes/request-scenarios";
import { isEmailConfirmationRequired } from "@/lib/auth-status";
import { supabase } from "@/integrations/supabase/client";
import { recordWorkspaceSessionDiagnostic } from "@/lib/workspace-session-diagnostics";
import { formatCurrency, formatLeadTime, optionLabelForKind } from "@/features/quotes/utils";

const refreshedQuoteMessage = "This option needs a refreshed quote before it can be selected. Please contact the estimating team.";

function getSelectionButtonLabel(isSelected: boolean, hasSourceOffer: boolean, hasSelection: boolean) {
  if (isSelected) return hasSourceOffer ? "Save decision note" : "Selected";
  return hasSelection ? "Select another option" : "Select this option";
}

function matchesReceipt(expected: PackageReceipt, data?: ClientPackageAggregate) {
  const latest = data?.selections[0];
  return data?.job.id === expected.jobId && data.package.id === expected.package_id &&
    latest?.id === expected.id && latest.package_id === expected.package_id &&
    latest.option_id === expected.option_id && (latest.note ?? "") === expected.note;
}

const ClientPackage = () => {
  const navigate = useNavigate();
  const params = useParams();
  const packageId = params.packageId ?? "";
  const queryClient = useQueryClient();
  const { user, activeMembership, isVerifiedAuth, signOut, isAuthInitializing } = useAppSession();
  const accessScope = createWorkspaceAccessScope({
    userId: user?.id,
    organizationId: activeMembership?.organizationId,
    role: activeMembership?.role,
  });
  const [draft, setDraft] = useState<{ packageId: string; accessScope: string; text: string } | null>(null);
  const selectionNote = draft?.packageId === packageId && draft.accessScope === accessScope ? draft.text : "";
  const [isRefreshingVerification, setIsRefreshingVerification] = useState(false);
  const [isResendingVerification, setIsResendingVerification] = useState(false);
  const [activeRequestedQuantity, setActiveRequestedQuantity] =
    useState<RequestedQuantityFilterValue | null>(null);

  const packageKey = ["client-package", packageId, accessScope] as const;
  const packageQuery = useQuery({
    queryKey: packageKey,
    queryFn: () => fetchClientPackage(packageId),
    enabled: Boolean(packageId && user),
  });

  const jobId = packageQuery.data?.job.id;
  const { selectionKey, selectionScope, pendingSelection, uncertainChoice, assertConfirmed, recordUncertainSave } =
    useQuoteSelectionQueue(accessScope, jobId);
  const receiptKey = useMemo(() => packageReceiptKey(accessScope, packageId), [accessScope, packageId]);
  const { data: expected } = useQuery<PackageReceipt | null>({
    queryKey: receiptKey, queryFn: skipToken, gcTime: Infinity,
  });
  const needsVerification = Boolean(expected && (!packageQuery.isSuccess || packageQuery.fetchStatus !== "idle" ||
    !matchesReceipt(expected, packageQuery.data)));
  useEffect(() => {
    if (!expected || needsVerification) return;
    queryClient.setQueryData<PackageReceipt | null>(receiptKey, (current) =>
      current?.id === expected.id ? null : current,
    );
  }, [expected, needsVerification, queryClient, receiptKey]);
  const latestSelection = uncertainChoice || needsVerification ? null : packageQuery.data?.selections[0] ?? null;
  const selectedOption = useMemo(
    () =>
      latestSelection
        ? packageQuery.data?.options.find((option) => option.id === latestSelection.option_id) ?? null
        : null,
    [latestSelection, packageQuery.data?.options],
  );
  const requestQuantities = useMemo(
    () =>
      collectRequestedQuantities(
        [
          packageQuery.data?.job.requested_quote_quantities,
          packageQuery.data?.options.map((option) => option.requested_quantity),
        ],
        packageQuery.data?.job.requested_quote_quantities?.[0] ?? null,
      ),
    [packageQuery.data?.job.requested_quote_quantities, packageQuery.data?.options],
  );
  const visibleOptions = useMemo(() => {
    if (!packageQuery.data) {
      return [];
    }

    if (activeRequestedQuantity === "all" || activeRequestedQuantity === null) {
      return packageQuery.data.options;
    }

    return packageQuery.data.options.filter((option) => option.requested_quantity === activeRequestedQuantity);
  }, [activeRequestedQuantity, packageQuery.data]);
  const visibleOptionGroups = useMemo(() => {
    if (visibleOptions.length === 0) {
      return [];
    }

    if (activeRequestedQuantity === "all") {
      return groupByRequestedQuantity(
        visibleOptions.map((option) => ({
          ...option,
          requestedQuantity: option.requested_quantity,
        })),
      );
    }

    return [
      {
        requestedQuantity:
          typeof activeRequestedQuantity === "number"
            ? activeRequestedQuantity
            : visibleOptions[0]?.requested_quantity ?? 1,
        items: visibleOptions.map((option) => ({
          ...option,
          requestedQuantity: option.requested_quantity,
        })),
      },
    ];
  }, [activeRequestedQuantity, visibleOptions]);
  const requestSummaryQuantity =
    requestQuantities[0] ?? packageQuery.data?.job.requested_quote_quantities?.[0] ?? null;

  useEffect(() => {
    setActiveRequestedQuantity((current) =>
      resolveRequestedQuantitySelection({
        availableQuantities: requestQuantities,
        currentSelection: current,
        preferredQuantity: selectedOption?.requested_quantity ?? requestSummaryQuantity,
        allowAll: true,
      }),
    );
  }, [requestQuantities, requestSummaryQuantity, selectedOption?.requested_quantity]);

  const handleRefreshVerification = async () => {
    setIsRefreshingVerification(true);

    try {
      const { data, error } = await supabase.auth.getUser();

      if (error) {
        throw error;
      }

      if (!data.user) {
        throw new Error("Open the confirmation link from your email first.");
      }

      if (isEmailConfirmationRequired(data.user)) {
        throw new Error("Email confirmation has not completed yet.");
      }

      await queryClient.invalidateQueries({ queryKey: ["app-session"] });
      toast.success("Email verified.");
    } catch (error: unknown) {
      toast.error(error instanceof Error ? error.message : "Unable to refresh verification status.");
    } finally {
      setIsRefreshingVerification(false);
    }
  };

  const handleResendVerification = async () => {
    if (!user?.email) {
      toast.error("No email is available for this account.");
      return;
    }

    setIsResendingVerification(true);

    try {
      await resendSignupConfirmation(user.email);
      toast.success(`Confirmation email resent to ${user.email}.`);
    } catch (error: unknown) {
      toast.error(error instanceof Error ? error.message : "Unable to resend confirmation email.");
    } finally {
      setIsResendingVerification(false);
    }
  };

  const selectMutation = useMutation({
    // A cached publication for this job must not replace a pending save's callbacks.
    mutationKey: [...selectionKey, packageId],
    scope: { id: selectionScope },
    mutationFn: ({ optionId, note }: { optionId: string; noteOnly: boolean; note: string }) => {
      assertConfirmed();
      if (queryClient.getQueryData(receiptKey)) throw new Error("Refresh to verify the saved quote.");
      const option = packageQuery.data?.options.find((candidate) => candidate.id === optionId);
      if (!jobId || !option?.source_vendor_quote_offer_id) {
        throw new Error(refreshedQuoteMessage);
      }

      return selectQuoteOption({
        packageId,
        optionId,
        note,
      });
    },
    onSuccess: async (result, variables) => {
      if (!jobId || !result) return;
      const receipt = { id: result, package_id: packageId, option_id: variables.optionId };
      const saved = { ...receipt, jobId, note: variables.note };
      supersedePendingReceipt(queryClient, accessScope, jobId, receipt);
      queryClient.setQueryData(receiptKey, saved);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["packages"] }),
        confirmQuoteSelection(queryClient, accessScope, jobId),
      ]);
      const read = queryClient.getQueryState<ClientPackageAggregate>(packageKey);
      if (read?.status === "success" && !read.isInvalidated && read.fetchStatus === "idle" &&
          matchesReceipt(saved, read.data) && queryClient.isMutating({ mutationKey: selectionKey }) === 1) {
        toast.success(variables.noteOnly ? "Decision note saved." : "Quote option selected.");
      }
    },
    onError: (error: Error) => {
      recordUncertainSave(error);
      toast.error(error.message || "Failed to select quote option.");
    },
  });
  const saving = !uncertainChoice && (selectMutation.isPending || Boolean(pendingSelection));
  const changesPaused = !jobId || !isVerifiedAuth || uncertainChoice || saving || needsVerification;
  const verifyButton = needsVerification && !uncertainChoice && !saving ? (
    <Button variant="outline" disabled={packageQuery.isFetching} onClick={() => void packageQuery.refetch()}>
      Refresh to verify the saved quote
    </Button>
  ) : null;

  if (isAuthInitializing) {
    return <AuthBootstrapScreen message="Restoring your package session." />;
  }

  if (!user) {
    recordWorkspaceSessionDiagnostic(
      "warn",
      "client-package.redirect.unauthenticated",
      "Redirecting to sign-in after startup auth resolution completed without a user.",
      {
        packageId,
      },
    );
    return <Navigate to="/?auth=signin" replace />;
  }

  if (packageQuery.isLoading) {
    return (
      <AppShell title="Loading package" subtitle="Collecting the published quote package and client options.">
        <div className="flex min-h-[40vh] items-center justify-center">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
        </div>
      </AppShell>
    );
  }

  if (packageQuery.isError || !packageQuery.data) {
    return (
      <AppShell title="Package unavailable" subtitle="The requested client package could not be loaded.">
        <Card className="border-destructive/30 bg-destructive/10">
          <CardContent className="p-6 text-sm text-destructive">
            {getUserFacingErrorMessage(packageQuery.error, "Unknown error")}
            {verifyButton}
          </CardContent>
        </Card>
      </AppShell>
    );
  }

  const data = packageQuery.data;

  const handleChangeEmail = async () => {
    try {
      await signOut();
      navigate("/?auth=signup", { replace: true });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to sign out.");
    }
  };

  return (
    <AppShell
      title={data.job.title}
      subtitle={
        data.package.client_summary ||
        "Review your curated CNC machining options and choose the best fit for cost, speed, or overall value."
      }
      actions={
        <Button asChild variant="outline" className="border-border bg-accent">
          <Link to="/">
            <ArrowLeft className="mr-2 h-4 w-4" />
            Back to dashboard
          </Link>
        </Button>
      }
    >
      {!isVerifiedAuth && user?.email ? (
        <section className="mb-8">
          <EmailVerificationPrompt
            email={user.email}
            isRefreshing={isRefreshingVerification}
            isResending={isResendingVerification}
            onRefreshSession={() => {
              void handleRefreshVerification();
            }}
            onResend={() => {
              void handleResendVerification();
            }}
            onChangeEmail={() => {
              void handleChangeEmail();
            }}
          />
        </section>
      ) : null}

      <section className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-border bg-accent md:grid-cols-4">
        <div className="bg-ws-inset px-4 py-3">
          <p className="text-[10px] uppercase tracking-widest text-foreground">Published</p>
          <p className="mt-1 text-xl font-bold tracking-tight text-foreground">
            {new Date(data.package.published_at).toLocaleDateString()}
          </p>
        </div>
        <div className="bg-ws-inset px-4 py-3">
          <p className="text-[10px] uppercase tracking-widest text-foreground">Options</p>
          <p className="mt-1 text-xl font-bold tracking-tight text-foreground">
            {data.options.length}
          </p>
        </div>
        <div className="bg-ws-inset px-4 py-3">
          <p className="text-[10px] uppercase tracking-widest text-foreground">Best Price</p>
          <p className={`mt-1 text-xl font-bold tracking-tight ${STATUS_TONE.text}`}>
            {data.options.length > 0
              ? formatCurrency(Math.min(...data.options.map((o) => o.published_price_usd)))
              : "—"}
          </p>
        </div>
        <div className="bg-ws-inset px-4 py-3">
          <p className="text-[10px] uppercase tracking-widest text-foreground">Status</p>
          <div className="mt-1">
            {uncertainChoice ? (
              <p className="text-sm font-semibold">Unconfirmed</p>
            ) : saving ? (
              <p role="status" className="text-sm font-semibold">Saving quote selection…</p>
            ) : needsVerification ? (
              <p role="status" className="text-sm font-semibold">Waiting for confirmation</p>
            ) : latestSelection ? (
              <div className={`inline-flex items-center gap-1.5 text-sm font-semibold ${STATUS_TONE.text}`}>
                <CheckCircle2 className="h-4 w-4" />
                Selected
              </div>
            ) : (
              <p className={`text-sm font-semibold ${STATUS_TONE.text}`}>Awaiting selection</p>
            )}
          </div>
        </div>
      </section>

      <RequestSummaryBadges
        requestedServiceKinds={data.job.requested_service_kinds ?? []}
        quantity={requestSummaryQuantity}
        requestedQuoteQuantities={requestQuantities}
        requestedByDate={data.job.requested_by_date}
        className="mt-4"
      />

      <section className="mt-8 grid gap-6 xl:grid-cols-[1.1fr_0.9fr]">
        <div className="space-y-6">
          <RequestedQuantityFilter
            quantities={requestQuantities}
            value={activeRequestedQuantity}
            onChange={setActiveRequestedQuantity}
          />
          {visibleOptions.length === 0 ? (
            <Card className="border-border bg-muted">
              <CardContent className="p-6 text-sm text-muted-foreground">
                No published options are available for qty {activeRequestedQuantity}.
              </CardContent>
            </Card>
          ) : (
            visibleOptionGroups.map((group) => (
              <div key={group.requestedQuantity} className="space-y-4">
                {activeRequestedQuantity === "all" ? (
                  <div className="flex items-center justify-between rounded-2xl border border-border bg-accent px-4 py-3">
                    <p className="text-sm font-medium text-foreground">Qty {group.requestedQuantity}</p>
                    <p className="text-xs text-muted-foreground">
                      {group.items.length} option{group.items.length === 1 ? "" : "s"}
                    </p>
                  </div>
                ) : null}
                {group.items.map((option) => {
                  const isSelected = !saving && option.id === latestSelection?.option_id;
                  return (
                    <Card key={option.id} className={isSelected ? "border-primary bg-muted" : "border-border bg-muted"}>
                      <CardHeader className="flex flex-col items-start justify-between gap-4 sm:flex-row">
                        <div>
                          <div className="flex flex-wrap gap-2">
                            {isSelected ? <span className="rounded-full bg-primary px-2 py-0.5 font-mono text-[11px] uppercase tracking-wide text-primary-foreground">Selected</span> : null}
                            <Badge className="border border-border bg-accent text-foreground">
                              {optionLabelForKind(option.option_kind)}
                            </Badge>
                            <Badge className="border border-border bg-accent text-foreground">
                              Qty {option.requested_quantity}
                            </Badge>
                          </div>
                          <CardTitle className="mt-4 break-words text-2xl">{option.label}</CardTitle>
                        </div>
                        <div className="sm:text-right">
                          <p className="text-3xl font-semibold">{formatCurrency(option.published_price_usd)}</p>
                          <p className="mt-1 text-sm text-muted-foreground">{formatLeadTime(option.lead_time_business_days)}</p>
                        </div>
                      </CardHeader>
                      <CardContent className="space-y-4">
                        <p className="text-sm text-muted-foreground">
                          {option.comparison_summary || "Curated from the internal vendor comparison."}
                        </p>
                        {!option.source_vendor_quote_offer_id ? (
                          <p id={`quote-refresh-${option.id}`} className="text-sm text-muted-foreground">
                            {refreshedQuoteMessage}
                          </p>
                        ) : null}
                        <Button
                          className="w-full rounded-full"
                          onClick={() => selectMutation.mutate({ optionId: option.id, noteOnly: isSelected, note: selectionNote.trim() })}
                          disabled={!option.source_vendor_quote_offer_id || changesPaused ||
                            (isSelected && (!selectionNote.trim() || selectionNote.trim() === (latestSelection?.note ?? "").trim()))}
                          aria-pressed={isSelected}
                          aria-describedby={!option.source_vendor_quote_offer_id ? `quote-refresh-${option.id}` : undefined}
                        >
                          {saving ? (
                            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                          ) : (
                            <CheckCircle2 className="mr-2 h-4 w-4" />
                          )}
                          {saving ? "Saving…" : getSelectionButtonLabel(isSelected, Boolean(option.source_vendor_quote_offer_id), Boolean(latestSelection))}
                        </Button>
                      </CardContent>
                    </Card>
                  );
                })}
              </div>
            ))
          )}
        </div>

        <div className="space-y-6">
          <Card className="border-border bg-accent">
            <CardHeader>
              <CardTitle>Decision notes</CardTitle>
            </CardHeader>
            <CardContent>
              <Textarea
                aria-label="Decision notes"
                value={selectionNote}
                onChange={(event) => setDraft({ packageId, accessScope, text: event.target.value })}
                disabled={changesPaused}
                className="min-h-32 border-border bg-muted"
                placeholder="Optional delivery, commercial, or approval notes for this selection."
              />
            </CardContent>
          </Card>

          {uncertainChoice ? (
            <p role="status" className="text-sm text-foreground">{UNCONFIRMED_CHOICE}</p>
          ) : saving ? null : needsVerification ? verifyButton : latestSelection ? (
            <Card className="border-border bg-muted">
              <CardHeader>
                <CardTitle className={STATUS_TONE.text}>Selection received</CardTitle>
              </CardHeader>
              <CardContent className={`space-y-2 text-sm ${STATUS_TONE.text}`}>
                {selectedOption ? (
                  <p className="font-mono">
                    {selectedOption.label} · {formatCurrency(selectedOption.published_price_usd)} · Qty {selectedOption.requested_quantity}
                  </p>
                ) : null}
                <p>Submitted on {new Date(latestSelection.created_at).toLocaleString()}</p>
                <p>{latestSelection.note || "No note was provided with the selection."}</p>
              </CardContent>
            </Card>
          ) : (
            <Card className="border-border bg-muted">
              <CardHeader>
                <CardTitle>What happens next</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-sm text-muted-foreground">
                <p>Your selection is recorded against this published package.</p>
                <p>The estimating team will confirm the underlying quote lane and continue the downstream order workflow.</p>
              </CardContent>
            </Card>
          )}
        </div>
      </section>
    </AppShell>
  );
};

export default ClientPackage;
