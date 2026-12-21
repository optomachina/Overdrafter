import { TrashDeleteDialog } from "@/components/bulk/TrashDeleteDialog";
import { PartThumbnail } from "@/components/PartThumbnail";
import { STATUS_TONE } from "@/components/quotes/status-tone";
import { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  ArrowRight,
  Filter as FilterIcon,
  Loader2,
  PanelRightClose,
  PanelRightOpen,
  Pencil,
} from "lucide-react";
import { AuthBootstrapScreen } from "@/components/auth/AuthBootstrapScreen";
import { ProjectMembersDialog } from "@/components/chat/ProjectMembersDialog";
import { PromptComposer } from "@/components/chat/PromptComposer";
import { WorkspaceAccountMenu } from "@/components/chat/WorkspaceAccountMenu";
import { QuoteSourcingToggle } from "@/components/quotes/QuoteSelectionFunctionBar";
import { buildScopedPreset, getPresetMode, type QuotePresetScope } from "@/features/quotes/selection";
import { ClientQuoteDecisionPanel } from "@/components/quotes/ClientQuoteDecisionPanel";
import { CadImportProgressCard } from "@/components/quotes/CadImportProgressCard";
import { ClientSourcingResultPanel } from "@/components/quotes/ClientSourcingResultPanel";
import { ProjectNameDialog } from "@/components/projects/ProjectNameDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { QuoteIntelligenceShell } from "@/components/quote-intelligence/QuoteIntelligenceShell";
import { WorkspaceUploadControl } from "@/components/quote-intelligence/WorkspaceUploadControl";
import { useWorkspaceNotifications } from "@/features/notifications/use-workspace-notifications";
import { getClientItemPresentation, realPartDescription } from "@/features/quotes/client-presentation";
import { formatTolerance } from "@/features/quotes/format-part-fields";
import { buildProjectAssigneeBadgeModel } from "@/features/quotes/project-assignee";
import { UploadResumeBanner } from "@/features/quotes/UploadResumeBanner";
import { buildAppAwareHref } from "@/features/quotes/quote-intelligence-view-model";
import { areQuoteOptionsLoading } from "@/features/quotes/quote-options-loading";
import { buildQuoteRequestViewModel } from "@/features/quotes/quote-request";
import { getQuoteRequestStatusBadgeClassName } from "@/features/quotes/quote-request-status-badge";
import {
  getQuoteOptionsReason,
  hasPublishedQuotePackage,
  type ClientSourcingResult,
} from "@/features/quotes/sourcing-result";
import { getVendorDisplayName } from "@/features/quotes/vendor-colors";
import type { ClientQuoteRequestStatus } from "@/features/quotes/types";
import {
  clientFilterOptions,
  useClientProjectController,
} from "@/features/quotes/use-client-project-controller";
import { formatStatusLabel } from "@/features/quotes/utils";
import type { VendorName } from "@/integrations/supabase/types";
import { isOrderReviewEnabled } from "@/lib/order-review-flag";
import { createCadPreviewSourceFromJobFile } from "@/lib/cad-preview";
import { cn } from "@/lib/utils";

function formatDateLabel(value: string | null | undefined) {
  if (!value) {
    return "Unknown";
  }

  const parsed = Date.parse(value);

  if (Number.isNaN(parsed)) {
    return "Unknown";
  }

  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
  }).format(new Date(parsed));
}

function formatPropertyValue(value: string | null | undefined) {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : "—";
}

function formatQuoteQuantitiesLabel(values: number[] | null | undefined) {
  return values && values.length > 0 ? values.join(", ") : "—";
}

function formatCurrencyLabel(value: number | null | undefined) {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return "—";
  }

  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(value);
}

function formatPercentageLabel(value: number) {
  return `${Math.round(value)}%`;
}

function getSourcingResultBadge(result: ClientSourcingResult | null) {
  if (!result) {
    return {
      className: "border border-border bg-accent text-muted-foreground",
      label: "Reviewing",
    };
  }

  if (result.outcome === "live_offers_available") {
    return {
      className: STATUS_TONE.state,
      label: `${result.liveOfferCount} live`,
    };
  }

  if (result.outcome === "provider_recommendations_available") {
    const providerNoun = result.recommendations.length === 1 ? "provider" : "providers";
    return {
      className: STATUS_TONE.state,
      label: `${result.recommendations.length} ${providerNoun}`,
    };
  }

  return {
    className: STATUS_TONE.state,
    label: "Action needed",
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function readSpecSnapshotString(
  snapshot: Record<string, unknown> | null,
  key: string,
) {
  const value = snapshot?.[key];
  return typeof value === "string" ? value : null;
}

function readSpecSnapshotNumber(
  snapshot: Record<string, unknown> | null,
  key: string,
) {
  const value = snapshot?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

type ProjectInspectorItem = {
  label: string;
  value: string;
};

type ProjectSummaryPartRow = {
  jobId: string;
  label: string;
  spendUsd: number;
  sharePercent: number;
  hasSelection: boolean;
  isCriticalPath: boolean;
};

type ProjectSummaryModel = {
  totalSpendUsd: number;
  criticalPathDays: number | null;
  criticalPathLabel: string | null;
  quotedCount: number;
  selectedCount: number;
  hiddenCount: number;
  totalCount: number;
  unquotedCount: number;
  pendingSelectionCount: number;
  quotedPercent: number;
  selectedPercent: number;
  spendRows: ProjectSummaryPartRow[];
  dominantSpendLabel: string | null;
  dominantSpendPercent: number | null;
};

type ProjectSummaryPanelProps = {
  summary: ProjectSummaryModel;
  isLoading: boolean;
  loadFailed: boolean;
};

function formatPartCountLabel(count: number, suffix = "part") {
  return `${count} ${suffix}${count === 1 ? "" : "s"}`;
}

function buildProjectSummaryStatCards(summary: ProjectSummaryModel) {
  const selectedCountLabel = formatPartCountLabel(summary.selectedCount);
  const totalPartLabel = formatPartCountLabel(summary.totalCount);
  const emptySpend = summary.hiddenCount ? "No visible selections" : "No selections yet";
  const emptySchedule = summary.hiddenCount ? "No visible lead times" : "No selected lead times yet";

  return [
    {
      label: summary.hiddenCount ? "Visible spend" : "Total spend",
      value: formatCurrencyLabel(summary.totalSpendUsd),
      caption: summary.selectedCount > 0 ? `${selectedCountLabel} selected` : emptySpend,
    },
    {
      label: summary.hiddenCount ? "Visible critical path" : "Critical path",
      value: summary.criticalPathDays === null ? "—" : `${summary.criticalPathDays} bd`,
      caption: summary.criticalPathLabel ? `Driven by ${summary.criticalPathLabel}` : emptySchedule,
    },
    {
      label: "Quoted",
      value: formatPercentageLabel(summary.quotedPercent),
      caption: `${summary.quotedCount} of ${totalPartLabel}`,
    },
    {
      label: summary.hiddenCount ? "Visible selections" : "Selections made",
      value: formatPercentageLabel(summary.selectedPercent),
      caption: `${summary.selectedCount} of ${totalPartLabel}`,
    },
  ];
}

function projectSelectionStatus(summary: ProjectSummaryModel) {
  if (summary.hiddenCount > 0) {
    return {
      label: `${summary.hiddenCount} hidden`,
      callout: "Switch to All sourcing to include hidden selections in spend and schedule.",
    };
  }
  if (summary.quotedCount === 0) {
    return {
      label: "No quotes to select",
      callout: "No parts are quoted yet, so there is nothing to select.",
    };
  }
  const pending = summary.pendingSelectionCount;
  if (pending > 0) {
    const subject = formatPartCountLabel(pending, "quoted part");
    return {
      label: formatPartCountLabel(pending, "pending selection"),
      callout: `${subject}${pending === 1 ? " still needs" : " still need"} a selected option.`,
    };
  }
  return {
    label: "All selections made",
    callout: "A selection has been made for every quoted part.",
  };
}

function buildProjectSummaryBadgeModel(summary: ProjectSummaryModel, isLoading: boolean) {
  if (isLoading) {
    return {
      quoteCoverage: {
        className: "border border-border bg-muted text-muted-foreground",
        label: "Loading quote coverage…",
      },
      selectionCoverage: {
        className: "border border-border bg-muted text-muted-foreground",
        label: "Loading selections…",
      },
    };
  }

  const isEmpty = summary.totalCount === 0;

  if (isEmpty) {
    return {
      quoteCoverage: {
        className: "border border-border bg-muted text-muted-foreground",
        label: "No parts",
      },
      selectionCoverage: {
        className: "border border-border bg-muted text-muted-foreground",
        label: "No selections",
      },
    };
  }

  return {
    quoteCoverage:
      summary.unquotedCount > 0
        ? {
            className: STATUS_TONE.state,
            label: `${formatPartCountLabel(summary.unquotedCount)} unquoted`,
          }
        : {
            className: STATUS_TONE.state,
            label: "All parts quoted",
          },
    selectionCoverage: {
      className: summary.quotedCount === 0 && summary.hiddenCount === 0
        ? "border border-border bg-muted text-muted-foreground"
        : STATUS_TONE.state,
      label: projectSelectionStatus(summary).label,
    },
  };
}

function buildProjectSummaryCallouts(summary: ProjectSummaryModel) {
  if (summary.totalCount === 0) {
    return ["No active parts in this project. Add parts to start quoting."];
  }

  const quoteCallout =
    summary.unquotedCount > 0
      ? `${formatPartCountLabel(summary.unquotedCount)}${summary.unquotedCount === 1 ? " has" : " have"} not been quoted yet.`
      : "Every part in this project has at least one quote.";
  const emptySchedule = summary.hiddenCount
    ? "No lead time is available for the visible selections."
    : "Select at least one quote option to establish the current project critical path.";

  return [
    quoteCallout,
    projectSelectionStatus(summary).callout,
    summary.criticalPathLabel && summary.criticalPathDays !== null
      ? `${summary.criticalPathLabel} sets the schedule at ${summary.criticalPathDays} business days.`
      : emptySchedule,
  ];
}

function renderSpendDistributionLabel(row: ProjectSummaryPartRow) {
  if (row.isCriticalPath) {
    return "Critical path";
  }

  if (row.hasSelection) {
    return "Selected";
  }

  return "No selection";
}

function ProjectSummaryStatCards({ statCards }: Readonly<{ statCards: ReturnType<typeof buildProjectSummaryStatCards> }>) {
  return (
    <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-4">
      {statCards.map((card) => (
        <div key={card.label} className="rounded-xl border border-border bg-muted p-4">
          <p className="text-[11px] uppercase tracking-[0.18em] text-muted-foreground">{card.label}</p>
          <p className="mt-2 text-2xl font-semibold tracking-[-0.03em] text-foreground">{card.value}</p>
          <p className="mt-2 text-sm text-muted-foreground">{card.caption}</p>
        </div>
      ))}
    </div>
  );
}

function ProjectSummarySpendDistribution({ summary }: Readonly<{ summary: ProjectSummaryModel }>) {
  return (
    <div className="rounded-xl border border-border bg-muted p-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-sm font-medium text-foreground">Spend distribution</p>
          <p className="text-sm text-muted-foreground">Selected quote share by part.</p>
        </div>
        {summary.dominantSpendLabel && summary.dominantSpendPercent !== null ? (
          <p className="text-sm text-muted-foreground">
            {summary.dominantSpendLabel} is {formatPercentageLabel(summary.dominantSpendPercent)} of spend
          </p>
        ) : null}
      </div>

      {summary.spendRows.length > 0 ? (
        <div className="mt-4 space-y-3">
          {summary.spendRows.map((row) => (
            <div key={row.jobId} className="space-y-2">
              <div className="flex items-center justify-between gap-3 text-sm">
                <div className="min-w-0">
                  <p className="truncate font-medium text-foreground">{row.label}</p>
                  <p className="text-xs text-muted-foreground">{renderSpendDistributionLabel(row)}</p>
                </div>
                <div className="text-right">
                  <p className="font-medium text-foreground">{formatCurrencyLabel(row.spendUsd)}</p>
                  <p className="text-xs text-muted-foreground">{formatPercentageLabel(row.sharePercent)}</p>
                </div>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-accent">
                <div
                  className="h-full rounded-full bg-foreground"
                  style={{ width: `${Math.max(row.sharePercent, 4)}%` }}
                />
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="mt-4 rounded-xl border border-dashed border-border bg-muted p-4 text-sm text-muted-foreground">
          {summary.hiddenCount ? "No selected quotes are visible in this view." : "Select quote options to unlock spend distribution."}
        </div>
      )}
    </div>
  );
}

function ProjectSummaryCallouts({ callouts }: Readonly<{ callouts: string[] }>) {
  return (
    <div className="rounded-xl border border-border bg-muted p-4">
      <p className="text-sm font-medium text-foreground">Summary callouts</p>
      <div className="mt-4 space-y-3 text-sm text-foreground">
        {callouts.map((callout) => (
          <p key={callout}>{callout}</p>
        ))}
      </div>
    </div>
  );
}

function ProjectSummaryPanel({ summary, isLoading, loadFailed }: Readonly<ProjectSummaryPanelProps>) {
  const statCards = buildProjectSummaryStatCards(summary);
  const badges = buildProjectSummaryBadgeModel(summary, isLoading);
  const callouts = buildProjectSummaryCallouts(summary);

  return (
    <section className="rounded-lg border border-ws-border-subtle bg-ws-card p-4" aria-label="Project summary">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-[11px] uppercase tracking-[0.18em] text-muted-foreground">Project summary</p>
          <h2 className="mt-1 text-lg font-semibold tracking-[-0.02em] text-foreground">
            Budget, coverage, and schedule at a glance
          </h2>
        </div>
        {!isLoading && !loadFailed && <div className="flex flex-wrap items-center gap-2">
          <Badge className={badges.quoteCoverage.className}>{badges.quoteCoverage.label}</Badge>
          <Badge className={badges.selectionCoverage.className}>{badges.selectionCoverage.label}</Badge>
        </div>}
      </div>

      {loadFailed || isLoading ? (
        <p role={loadFailed ? "alert" : "status"} className="mt-4 text-sm text-muted-foreground">
          {loadFailed ? "Unable to load project parts. Please try again." : "Loading project parts…"}
        </p>
      ) : (
        <>
          <ProjectSummaryStatCards statCards={statCards} />
          <div className="mt-4 grid gap-4 xl:grid-cols-[minmax(0,1.3fr)_minmax(18rem,0.7fr)]">
            <ProjectSummarySpendDistribution summary={summary} />
            <ProjectSummaryCallouts callouts={callouts} />
          </div>
        </>
      )}
    </section>
  );
}

type ProjectInspectorContentProps = Readonly<{
  focusedJobId: string | null;
  focusedWorkspaceItem: ReturnType<typeof useClientProjectController>["focusedWorkspaceItem"];
  focusedInspectorModel: {
    description: string;
    partNumber: string;
    properties: ProjectInspectorItem[];
    project: ProjectInspectorItem[];
    quoteBadge: {
      label: string;
      status: ClientQuoteRequestStatus;
    } | null;
  } | null;
  focusedVendorPreferences: ReturnType<typeof useClientProjectController>["focusedVendorPreferences"];
  focusedVendorPreferencesErrorMessage: string | null;
  isVendorPreferenceLoading: boolean;
  isSavingVendorPreferences: boolean;
  onSetProjectVendorPreferences: (input: {
    jobId: string;
    includedVendors: VendorName[];
    excludedVendors: VendorName[];
  }) => Promise<void>;
  onSetJobVendorPreferences: (input: {
    jobId: string;
    includedVendors: VendorName[];
    excludedVendors: VendorName[];
  }) => Promise<void>;
  onClear: () => void;
  onOpenPartWorkspace: () => void;
}>;

type VendorPreferenceSelection = "default" | "pinned" | "excluded";
type VendorPreferenceScope = "project" | "job";
type VendorPreferenceTone = "default" | "pinned" | "excluded";

type VendorPreferenceState = {
  includedVendors: VendorName[];
  excludedVendors: VendorName[];
};

const vendorPreferenceSelectionOptions: Array<{
  label: string;
  ariaSuffix: string;
  selection: VendorPreferenceSelection;
  tone: VendorPreferenceTone;
}> = [
  { label: "Default", ariaSuffix: "default", selection: "default", tone: "default" },
  { label: "Pin", ariaSuffix: "pin", selection: "pinned", tone: "pinned" },
  { label: "Exclude", ariaSuffix: "exclude", selection: "excluded", tone: "excluded" },
];

function resolveVendorPreferenceSelection(input: {
  vendor: VendorName;
  includedVendors: VendorName[];
  excludedVendors: VendorName[];
}): VendorPreferenceSelection {
  if (input.includedVendors.includes(input.vendor)) {
    return "pinned";
  }

  if (input.excludedVendors.includes(input.vendor)) {
    return "excluded";
  }

  return "default";
}

function applyVendorPreferenceSelection(input: {
  vendor: VendorName;
  nextSelection: VendorPreferenceSelection;
  includedVendors: VendorName[];
  excludedVendors: VendorName[];
}): {
  includedVendors: VendorName[];
  excludedVendors: VendorName[];
} {
  const included = input.includedVendors.filter((vendor) => vendor !== input.vendor);
  const excluded = input.excludedVendors.filter((vendor) => vendor !== input.vendor);

  if (input.nextSelection === "pinned") {
    included.push(input.vendor);
  }

  if (input.nextSelection === "excluded") {
    excluded.push(input.vendor);
  }

  return {
    includedVendors: [...new Set(included)].sort((left, right) => left.localeCompare(right)),
    excludedVendors: [...new Set(excluded)].sort((left, right) => left.localeCompare(right)),
  };
}

function getPreferenceButtonClassName(isActive: boolean, tone: VendorPreferenceTone) {
  if (!isActive) {
    return "h-7 rounded-full border-border bg-transparent px-2.5 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground";
  }

  if (tone === "pinned") {
    return `h-7 px-2.5 text-[11px] ${STATUS_TONE.badge}`;
  }

  if (tone === "excluded") {
    return `h-7 px-2.5 text-[11px] ${STATUS_TONE.badge}`;
  }

  return "h-7 rounded-full border-border bg-accent px-2.5 text-[11px] text-foreground hover:bg-accent";
}

type VendorPreferenceScopeCardProps = Readonly<{
  availableVendors: VendorName[];
  ariaPrefix: "Project" | "Part";
  heading: string;
  isSavingVendorPreferences: boolean;
  preferences: VendorPreferenceState;
  scope: VendorPreferenceScope;
  onUpdateVendorPreferences: (input: {
    scope: VendorPreferenceScope;
    vendor: VendorName;
    selection: VendorPreferenceSelection;
  }) => Promise<void>;
}>;

function VendorPreferenceScopeCard({
  availableVendors,
  ariaPrefix,
  heading,
  isSavingVendorPreferences,
  preferences,
  scope,
  onUpdateVendorPreferences,
}: VendorPreferenceScopeCardProps) {
  return (
    <div className="space-y-2 rounded-lg border border-border bg-muted p-3">
      <p className="text-[11px] uppercase tracking-[0.14em] text-muted-foreground">{heading}</p>
      {availableVendors.map((vendor) => {
        const selection = resolveVendorPreferenceSelection({
          vendor,
          includedVendors: preferences.includedVendors,
          excludedVendors: preferences.excludedVendors,
        });

        return (
          <div key={`${scope}-${vendor}`} className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-foreground">{getVendorDisplayName(vendor)}</span>
            <div className="flex flex-wrap items-center gap-1.5">
              {vendorPreferenceSelectionOptions.map((option) => (
                <Button
                  key={`${scope}-${vendor}-${option.selection}`}
                  type="button"
                  variant="outline"
                  className={getPreferenceButtonClassName(selection === option.selection, option.tone)}
                  disabled={isSavingVendorPreferences}
                  onClick={() => {
                    void onUpdateVendorPreferences({
                      scope,
                      vendor,
                      selection: option.selection,
                    });
                  }}
                  aria-label={`${ariaPrefix} ${getVendorDisplayName(vendor)} ${option.ariaSuffix}`}
                >
                  {option.label}
                </Button>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

type VendorPreferencePanelProps = Readonly<{
  availableVendors: VendorName[];
  errorMessage: string | null;
  isSavingVendorPreferences: boolean;
  isVendorPreferenceLoading: boolean;
  jobVendorPreferences: VendorPreferenceState;
  projectVendorPreferences: VendorPreferenceState;
  onUpdateVendorPreferences: (input: {
    scope: VendorPreferenceScope;
    vendor: VendorName;
    selection: VendorPreferenceSelection;
  }) => Promise<void>;
}>;

function VendorPreferencePanel({
  availableVendors,
  errorMessage,
  isSavingVendorPreferences,
  isVendorPreferenceLoading,
  jobVendorPreferences,
  projectVendorPreferences,
  onUpdateVendorPreferences,
}: VendorPreferencePanelProps) {
  if (isVendorPreferenceLoading) {
    return <p className="text-xs text-muted-foreground">Loading vendor preference controls…</p>;
  }

  if (errorMessage) {
    return <p className={`text-xs ${STATUS_TONE.error}`}>{errorMessage}</p>;
  }

  if (availableVendors.length === 0) {
    return <p className="text-xs text-muted-foreground">No client quote vendors are enabled for this organization.</p>;
  }

  return (
    <div className="space-y-4">
      <VendorPreferenceScopeCard
        availableVendors={availableVendors}
        ariaPrefix="Project"
        heading="Project defaults"
        isSavingVendorPreferences={isSavingVendorPreferences}
        preferences={projectVendorPreferences}
        scope="project"
        onUpdateVendorPreferences={onUpdateVendorPreferences}
      />
      <VendorPreferenceScopeCard
        availableVendors={availableVendors}
        ariaPrefix="Part"
        heading="This part override"
        isSavingVendorPreferences={isSavingVendorPreferences}
        preferences={jobVendorPreferences}
        scope="job"
        onUpdateVendorPreferences={onUpdateVendorPreferences}
      />
    </div>
  );
}

function ProjectInspectorContent({
  focusedJobId,
  focusedWorkspaceItem,
  focusedInspectorModel,
  focusedVendorPreferences,
  focusedVendorPreferencesErrorMessage,
  isVendorPreferenceLoading,
  isSavingVendorPreferences,
  onSetProjectVendorPreferences,
  onSetJobVendorPreferences,
  onClear,
  onOpenPartWorkspace,
}: ProjectInspectorContentProps) {
  const availableVendors = focusedVendorPreferences?.availableVendors ?? [];
  const projectVendorPreferences = focusedVendorPreferences?.projectVendorPreferences ?? {
    includedVendors: [] as VendorName[],
    excludedVendors: [] as VendorName[],
    updatedAt: null,
  };
  const jobVendorPreferences = focusedVendorPreferences?.jobVendorPreferences ?? {
    includedVendors: [] as VendorName[],
    excludedVendors: [] as VendorName[],
    updatedAt: null,
  };

  const updateVendorPreferences = async (input: {
    scope: VendorPreferenceScope;
    vendor: VendorName;
    selection: VendorPreferenceSelection;
  }) => {
    if (!focusedJobId) {
      return;
    }

    try {
      if (input.scope === "project") {
        const nextState = applyVendorPreferenceSelection({
          vendor: input.vendor,
          nextSelection: input.selection,
          includedVendors: projectVendorPreferences.includedVendors,
          excludedVendors: projectVendorPreferences.excludedVendors,
        });

        await onSetProjectVendorPreferences({
          jobId: focusedJobId,
          includedVendors: nextState.includedVendors,
          excludedVendors: nextState.excludedVendors,
        });
        return;
      }

      const nextState = applyVendorPreferenceSelection({
        vendor: input.vendor,
        nextSelection: input.selection,
        includedVendors: jobVendorPreferences.includedVendors,
        excludedVendors: jobVendorPreferences.excludedVendors,
      });

      await onSetJobVendorPreferences({
        jobId: focusedJobId,
        includedVendors: nextState.includedVendors,
        excludedVendors: nextState.excludedVendors,
      });
    } catch {
      return;
    }
  };

  return (
    <>
      <div className="flex items-start justify-between gap-3 border-b border-border pb-4">
        <div className="space-y-1">
          <p className="text-[11px] uppercase tracking-[0.18em] text-muted-foreground">Inspector</p>
          {focusedJobId && focusedWorkspaceItem ? (
            <>
              <h2 className="text-lg font-semibold tracking-[-0.02em] text-foreground">
                {focusedInspectorModel?.partNumber ??
                  focusedWorkspaceItem.part?.approvedRequirement?.part_number ??
                  focusedWorkspaceItem.summary?.partNumber ??
                  focusedWorkspaceItem.part?.name ??
                  focusedWorkspaceItem.job.title}
              </h2>
              <p className="text-sm text-muted-foreground">
                {focusedInspectorModel?.description ??
                  realPartDescription(focusedWorkspaceItem.part?.approvedRequirement?.description) ??
                  realPartDescription(focusedWorkspaceItem.summary?.description) ??
                  focusedWorkspaceItem.part?.name ??
                  "Quick preview for the selected part."}
              </p>
            </>
          ) : (
            <>
              <h2 className="text-lg font-semibold tracking-[-0.02em] text-foreground">No part selected</h2>
              <p className="text-sm text-muted-foreground">
                Select a row in the ledger to inspect that part without leaving the project workspace.
              </p>
            </>
          )}
        </div>
        {focusedJobId ? (
          <Button
            type="button"
            variant="ghost"
            className="h-8 rounded-full px-3 text-foreground hover:bg-accent hover:text-foreground"
            onClick={onClear}
          >
            Clear
          </Button>
        ) : null}
      </div>

      <div className="mt-4 space-y-3">
        <details open className="overflow-hidden rounded-lg border border-border bg-muted">
          <summary className="cursor-pointer list-none px-4 py-3 text-sm font-medium text-foreground marker:content-none">
            Properties
          </summary>
          <div className="border-t border-border px-4 py-3 text-sm text-muted-foreground">
            {focusedInspectorModel ? (
              <div className="space-y-2">
                {focusedInspectorModel.properties.map((item) => (
                  <div
                    key={item.label}
                    className="flex items-start justify-between gap-4 border-b border-border pb-2 last:border-0 last:pb-0"
                  >
                    <span className="text-muted-foreground">{item.label}</span>
                    <span className="text-right font-medium text-foreground">{item.value}</span>
                  </div>
                ))}
              </div>
            ) : (
              "Properties details appear here after you select a part."
            )}
          </div>
        </details>

        <details open className="overflow-hidden rounded-lg border border-border bg-muted">
          <summary className="cursor-pointer list-none px-4 py-3 text-sm font-medium text-foreground marker:content-none">
            Project
          </summary>
          <div className="border-t border-border px-4 py-3 text-sm text-muted-foreground">
            {focusedInspectorModel ? (
              <div className="space-y-4">
                <div className="space-y-2">
                  {focusedInspectorModel.project.map((item) => (
                    <div
                      key={item.label}
                      className="flex items-start justify-between gap-4 border-b border-border pb-2 last:border-0 last:pb-0"
                    >
                      <span className="text-muted-foreground">{item.label}</span>
                      <span className="text-right font-medium text-foreground">{item.value}</span>
                    </div>
                  ))}
                </div>

                {focusedInspectorModel.quoteBadge ? (
                  <div className="space-y-2">
                    <p className="text-[11px] uppercase tracking-[0.18em] text-muted-foreground">Quote status</p>
                    <Badge className={getQuoteRequestStatusBadgeClassName(focusedInspectorModel.quoteBadge.status)}>
                      {focusedInspectorModel.quoteBadge.label}
                    </Badge>
                  </div>
                ) : null}

                <div className="space-y-2">
                  <p className="text-[11px] uppercase tracking-[0.18em] text-muted-foreground">Vendor preferences</p>
                  <VendorPreferencePanel
                    availableVendors={availableVendors}
                    errorMessage={focusedVendorPreferencesErrorMessage}
                    isSavingVendorPreferences={isSavingVendorPreferences}
                    isVendorPreferenceLoading={isVendorPreferenceLoading}
                    jobVendorPreferences={jobVendorPreferences}
                    projectVendorPreferences={projectVendorPreferences}
                    onUpdateVendorPreferences={updateVendorPreferences}
                  />
                </div>

                <Button
                  type="button"
                  variant="outline"
                  className="w-full rounded-full border-border bg-transparent text-foreground hover:bg-accent"
                  onClick={onOpenPartWorkspace}
                >
                  Full workspace
                </Button>
              </div>
            ) : (
              "Project details appear here after you select a part."
            )}
          </div>
        </details>
      </div>
    </>
  );
}

const ClientProject = () => {
  const [searchParams] = useSearchParams();
  const appMode = searchParams.get("app") === "ios" ? "ios" : null;
  const appAwareHref = (href: string) => buildAppAwareHref(href, appMode);
  const {
    activePreset,
    activeFilter,
    activeMembership,
    archivedJobsQuery,
    archivedProjectsQuery,
    archiveProjectMutation,
    canManageMembers,
    filteredJobs,
    dissolveProjectMutation,
    handleAddPartSubmit,
    handleClearFocusedJob,
    handleDeleteArchivedParts,
    handleInviteProjectMember,
    handleOpenJobDrawer,
    handleRemoveProjectMember,
    handleRequestProjectQuotes,
    handleSelectQuoteOption,
    handleSetJobVendorPreferences,
    handleSetProjectVendorPreferences,
    handleToggleInspector,
    handleUnarchivePart,
    navigate,
    newJobFilePicker,
    optionsByJobId,
    projectCollaborationUnavailable,
    projectId,
    projectInvitesQuery,
    projectJobs,
    projectJobsQuery,
    projectMembershipsQuery,
    projectName,
    projectQuery,
    projectWorkspaceItemsQuery,
    projectPartCount,
    requestProjectQuotesMutation,
    automaticQuoteCollectionEnabled,
    canDissolveProject,
    canRenameProject,
    isQuoteCollectionModeLoading,
    isVerifiedAuth,
    setActiveFilter,
    setProjectName,
    setShowAddPart,
    setShowArchive,
    setShowDissolve,
    setShowMembers,
    setShowRename,
    selectedOptionsByJobId,
    showAddPart,
    showArchive,
    showDissolve,
    showMembers,
    showRename,
    signOut,
    sourcingResultsByJobId,
    summariesByJobId,
    updateProjectMutation,
    user,
    accessibleJobs,
    isAuthInitializing,
    isInspectorOpen,
    workspaceItemsByJobId,
    workspaceAccessScope,
    projectAssigneeLookupReady,
    projectAssigneesByUserId,
    projectJobMembershipsByCompositeKey,
    focusedJobId,
    focusedQuoteDataMessage,
    focusedQuoteDataStatus,
    focusedQuoteDiagnostics,
    focusedQuoteOptions,
    focusedRequestedByDate,
    focusedSelectedOption,
    isSavingProjectSelection,
    uncertainProjectChoice,
    projectSelectionNeedsRefresh,
    previousSelectionUnavailable,
    focusedVendorPreferences,
    focusedVendorPreferencesErrorMessage,
    focusedSourcingResult,
    focusedWorkspaceItem,
    isMobile,
    isPlatformAdmin,
    isSavingVendorPreferences,
    isVendorPreferenceLoading,
    mobileDrawerOpen,
    setMobileDrawerOpen,
  } = useClientProjectController();
  const sourcingEnabled = import.meta.env.VITE_ENABLE_PROJECT_SOURCING_SCOPE === "1";
  const [globalView, setGlobalView] = useState<string | null>(null);
  const projectKey = JSON.stringify([workspaceAccessScope, projectId]);
  // The router reuses this page across projects. Forget All sourcing on every departure.
  if (globalView !== null && globalView !== projectKey) {
    setGlobalView(null);
  }
  const scope = globalView === projectKey ? "global" : "domestic";
  const changeScope = (next: QuotePresetScope) => setGlobalView(next === "global" ? projectKey : null);
  const usOnly = sourcingEnabled && scope === "domestic";
  const [isFilterPanelOpen, setIsFilterPanelOpen] = useState(false);
  const [projectSearch, setProjectSearch] = useState("");
  const cadPreviewSourcesByJobId = useMemo(() => {
    const sources = new Map<string, ReturnType<typeof createCadPreviewSourceFromJobFile>>();
    workspaceItemsByJobId.forEach((item, jobId) => {
      if (item.part?.cadFile) {
        sources.set(jobId, createCadPreviewSourceFromJobFile(item.part.cadFile));
      }
    });
    return sources;
  }, [workspaceItemsByJobId]);

  // The dialog always starts from, and on close returns to, the saved name.
  const handleRenameDialogOpenChange = (open: boolean) => {
    setProjectName(projectQuery.data?.name ?? "");
    setShowRename(open);
  };

  const notificationCenter = useWorkspaceNotifications({
    accessScope: workspaceAccessScope,
    isPlatformAdmin,
    jobIds: accessibleJobs.map((job) => job.id),
    role: activeMembership?.role,
    userId: user?.id,
  });

  const quoteRequestViewModelsByJobId = useMemo(
    () =>
      new Map(
        projectJobs.map((job) => {
          const workspaceItem = workspaceItemsByJobId.get(job.id) ?? null;

          return [
            job.id,
            buildQuoteRequestViewModel({
              job,
              part: workspaceItem?.part ?? null,
              latestQuoteRequest: workspaceItem?.latestQuoteRequest ?? null,
              latestQuoteRun: workspaceItem?.latestQuoteRun ?? null,
            }),
          ] as const;
        }),
      ),
    [projectJobs, workspaceItemsByJobId],
  );

  const projectAssigneeBadgesByJobId = useMemo(() => {
    if (!projectAssigneeLookupReady) {
      return new Map<string, ReturnType<typeof buildProjectAssigneeBadgeModel>>();
    }

    // Until a dedicated part-assignee relation exists, the ledger uses
    // project_jobs.created_by as the minimum safe per-row assignee source.
    return new Map(
      projectJobs.map((job) => {
        const projectJobMembership =
          projectJobMembershipsByCompositeKey?.get(`${projectId}:${job.id}`) ?? null;
        const assigneeProfile =
          projectJobMembership && projectAssigneesByUserId
            ? projectAssigneesByUserId.get(projectJobMembership.created_by) ?? null
            : null;

        return [job.id, buildProjectAssigneeBadgeModel(assigneeProfile)] as const;
      }),
    );
  }, [
    projectAssigneeLookupReady,
    projectAssigneesByUserId,
    projectId,
    projectJobMembershipsByCompositeKey,
    projectJobs,
  ]);

  const projectRequestableJobIds = useMemo(
    () =>
      projectJobs
        .map((job) => [job.id, quoteRequestViewModelsByJobId.get(job.id) ?? null] as const)
        .filter(
          (entry): entry is readonly [string, NonNullable<typeof entry[1]>] =>
            Boolean(entry[1]) &&
            entry[1]!.action.kind === "request" &&
            !entry[1]!.action.disabled,
        )
        .map(([jobId]) => jobId),
    [projectJobs, quoteRequestViewModelsByJobId],
  );

  const projectQuoteRequestSummary = useMemo(
    () =>
      Array.from(quoteRequestViewModelsByJobId.values()).reduce(
        (summary, model) => {
          switch (model.status) {
            case "queued":
            case "requesting":
              summary.requesting += 1;
              break;
            case "received":
              summary.received += 1;
              break;
            case "failed":
            case "canceled":
              summary.needsAttention += 1;
              break;
            case "not_requested":
            default:
              summary.notRequested += 1;
              break;
          }

          return summary;
        },
        {
          received: 0,
          requesting: 0,
          notRequested: 0,
          needsAttention: 0,
        },
      ),
    [quoteRequestViewModelsByJobId],
  );

  const projectSummaryPanel = useMemo<ProjectSummaryModel>(() => {
    const partRows = projectJobs.map((job) => {
      const workspaceItem = workspaceItemsByJobId.get(job.id) ?? null;
      const summary = workspaceItem?.summary ?? summariesByJobId.get(job.id) ?? null;
      const presentation = getClientItemPresentation(job, summary);
      const stored = selectedOptionsByJobId[job.id];
      const hidden = usOnly && stored != null && stored.geographicOrigin !== "domestic";
      const selectedOption = hidden ? null : stored ?? null;
      const selectedSpendUsd = selectedOption?.totalPriceUsd ?? null;
      const selectedLeadTimeBusinessDays = selectedOption?.leadTimeBusinessDays ?? null;
      const hasSelection = selectedOption !== null;
      const hasQuotes = (optionsByJobId[job.id]?.length ?? 0) > 0;

      return {
        jobId: job.id,
        label: presentation.partNumber ?? presentation.title,
        hidden,
        selectedSpendUsd,
        selectedLeadTimeBusinessDays,
        hasQuotes,
        hasSelection,
      };
    });

    const totalCount = partRows.length;
    const quotedCount = partRows.filter((row) => row.hasQuotes).length;
    const selectedRows = partRows.filter((row) => row.hasSelection && row.selectedSpendUsd !== null);
    const selectedCount = selectedRows.length;
    const totalSpendUsd = selectedRows.reduce((sum, row) => sum + (row.selectedSpendUsd ?? 0), 0);
    const criticalPathRow = selectedRows.reduce<typeof selectedRows[number] | null>((current, row) => {
      if (row.selectedLeadTimeBusinessDays === null || row.selectedLeadTimeBusinessDays === undefined) {
        return current;
      }

      if (!current || (current.selectedLeadTimeBusinessDays ?? -1) < row.selectedLeadTimeBusinessDays) {
        return row;
      }

      return current;
    }, null);
    const spendRows = selectedRows
      .map<ProjectSummaryPartRow>((row) => ({
        jobId: row.jobId,
        label: row.label,
        spendUsd: row.selectedSpendUsd ?? 0,
        sharePercent: totalSpendUsd > 0 ? ((row.selectedSpendUsd ?? 0) / totalSpendUsd) * 100 : 0,
        hasSelection: row.hasSelection,
        isCriticalPath: criticalPathRow?.jobId === row.jobId,
      }))
      .sort((left, right) => right.spendUsd - left.spendUsd || left.label.localeCompare(right.label));
    const dominantSpendRow = spendRows[0] ?? null;

    return {
      totalSpendUsd,
      hiddenCount: partRows.filter((row) => row.hidden).length,
      criticalPathDays: criticalPathRow?.selectedLeadTimeBusinessDays ?? null,
      criticalPathLabel: criticalPathRow?.label ?? null,
      quotedCount,
      selectedCount,
      totalCount,
      unquotedCount: Math.max(totalCount - quotedCount, 0),
      pendingSelectionCount: Math.max(quotedCount - selectedCount, 0),
      quotedPercent: totalCount > 0 ? (quotedCount / totalCount) * 100 : 0,
      selectedPercent: totalCount > 0 ? (selectedCount / totalCount) * 100 : 0,
      spendRows,
      dominantSpendLabel: dominantSpendRow?.label ?? null,
      dominantSpendPercent: dominantSpendRow?.sharePercent ?? null,
    };
  }, [
    optionsByJobId,
    projectJobs,
    usOnly,
    selectedOptionsByJobId,
    summariesByJobId,
    workspaceItemsByJobId,
  ]);

  const activeFilterOption = useMemo(
    () => clientFilterOptions.find((filter) => filter.id === activeFilter) ?? clientFilterOptions[0],
    [activeFilter],
  );

  const visibleJobs = useMemo(() => {
    const query = projectSearch.trim().toLowerCase();
    if (!query) {
      return filteredJobs;
    }

    return filteredJobs.filter((job) => {
      const workspaceItem = workspaceItemsByJobId.get(job.id) ?? null;
      const summary = workspaceItem?.summary ?? summariesByJobId.get(job.id) ?? null;
      const presentation = getClientItemPresentation(job, summary);
      return [presentation.title, presentation.description, job.title, job.description]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(query);
    });
  }, [filteredJobs, projectSearch, summariesByJobId, workspaceItemsByJobId]);


  const focusedInspectorModel = useMemo(() => {
    if (!focusedJobId || !focusedWorkspaceItem) {
      return null;
    }

    const job = focusedWorkspaceItem.job;
    const part = focusedWorkspaceItem.part;
    const summary = focusedWorkspaceItem.summary;
    const approvedRequirement = part?.approvedRequirement ?? null;
    const clientRequirement = part?.clientRequirement ?? null;
    const specSnapshot = asRecord(approvedRequirement?.spec_snapshot);
    const quoteRequestViewModel = quoteRequestViewModelsByJobId.get(focusedJobId) ?? null;

    const partNumber =
      approvedRequirement?.part_number ??
      clientRequirement?.partNumber ??
      summary?.partNumber ??
      part?.name ??
      job.title;
    const description =
      realPartDescription(approvedRequirement?.description) ??
      realPartDescription(clientRequirement?.description) ??
      realPartDescription(summary?.description) ??
      part?.name ??
      job.title;
    const material = clientRequirement?.material ?? approvedRequirement?.material ?? null;
    const finish =
      clientRequirement?.finish ??
      approvedRequirement?.finish ??
      readSpecSnapshotString(specSnapshot, "quoteFinish") ??
      null;
    const threads =
      readSpecSnapshotString(specSnapshot, "threads") ?? readSpecSnapshotString(specSnapshot, "thread") ?? null;
    const specSnapshotToleranceLabel = readSpecSnapshotString(specSnapshot, "tightest_tolerance");
    const rawToleranceValue =
      clientRequirement?.tightestToleranceInch ??
      approvedRequirement?.tightest_tolerance_inch ??
      readSpecSnapshotNumber(specSnapshot, "tightest_tolerance");
    const formattedTolerance = formatTolerance(rawToleranceValue);
    const tightestTolerance =
      formattedTolerance !== "—"
        ? formattedTolerance
        : formatPropertyValue(specSnapshotToleranceLabel);

    const quoteBadge = quoteRequestViewModel
      ? {
          label: quoteRequestViewModel.label,
          status: quoteRequestViewModel.status,
        }
      : null;

    return {
      description,
      partNumber,
      properties: [
        { label: "Material", value: formatPropertyValue(material) },
        { label: "Finish", value: formatPropertyValue(finish) },
        { label: "Threads", value: formatPropertyValue(threads) },
        { label: "Tightest tolerance", value: tightestTolerance },
        { label: "Part number", value: formatPropertyValue(partNumber) },
        { label: "Description", value: formatPropertyValue(description) },
      ],
      project: [
        { label: "Project", value: formatPropertyValue(projectQuery.data?.name ?? projectName ?? "Project") },
        { label: "Project parts", value: String(projectPartCount) },
        {
          label: "Quote quantities",
          value: formatQuoteQuantitiesLabel(
            summary?.requestedQuoteQuantities ??
              clientRequirement?.quoteQuantities ??
              approvedRequirement?.quote_quantities,
          ),
        },
        {
          label: "Need by",
          value: formatPropertyValue(
            summary?.requestedByDate ??
              clientRequirement?.requestedByDate ??
              approvedRequirement?.requested_by_date,
          ),
        },
      ],
      quoteBadge,
    };
  }, [
    focusedJobId,
    focusedWorkspaceItem,
    projectPartCount,
    projectName,
    projectQuery.data?.name,
    quoteRequestViewModelsByJobId,
  ]);

  const hasHiddenChoices = projectSummaryPanel.hiddenCount > 0;
  const checkingChoice = projectJobsQuery.isFetching || projectWorkspaceItemsQuery.isFetching;
  const pendingMessage = isSavingProjectSelection ? "Saving quote choice…" : "Checking saved quotes…";
  const holdReview = uncertainProjectChoice || isSavingProjectSelection || projectSelectionNeedsRefresh;
  const reviewDisabled = holdReview || hasHiddenChoices || !Object.values(selectedOptionsByJobId).some(Boolean);

  if (isAuthInitializing && (!user || !isVerifiedAuth)) {
    return <AuthBootstrapScreen message="Restoring your project workspace." />;
  }

  if (!user) {
    return null;
  }

  return (
    <>
      <QuoteIntelligenceShell
        title={projectQuery.data?.name ?? "Project"}
        titleAsHeading={false}
        foundingBetaAccess={{
          organizationId: projectQuery.data?.organization_id,
          userId: user.id,
          enabled: isVerifiedAuth,
        }}
        uploadSlot={
          <WorkspaceUploadControl
            inputRef={newJobFilePicker.inputRef}
            accept={newJobFilePicker.accept}
            onChange={newJobFilePicker.handleFileInputChange}
            onOpen={newJobFilePicker.openFilePicker}
            inputAriaLabel="Create new job from files"
          />
        }
        accountSlot={
          <WorkspaceAccountMenu
            notificationCenter={notificationCenter}
            user={user}
            compact
            activeMembership={activeMembership}
            onSignOut={signOut}
            onSignedOut={() => navigate(appAwareHref("/"), { replace: true })}
            archivedProjects={archivedProjectsQuery.data}
            archivedJobs={archivedJobsQuery.data}
            isArchiveLoading={archivedProjectsQuery.isLoading || archivedJobsQuery.isLoading}
            onUnarchivePart={handleUnarchivePart}
            onDeleteArchivedParts={handleDeleteArchivedParts}
          />
        }
      >
        <div className="mx-auto flex w-full max-w-[1380px] flex-1 flex-col gap-6 px-6 pb-10 pt-4">
          <UploadResumeBanner projectId={projectId} appMode={appMode} />
          <div>
            <div className="flex items-center gap-2">
              <h1
                className="text-[28px] font-semibold tracking-[-0.02em] text-foreground"
                onDoubleClick={canRenameProject ? () => handleRenameDialogOpenChange(true) : undefined}
              >
                {projectQuery.data?.name ?? "Project"}
              </h1>
              {canRenameProject ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="Rename project"
                  title="Rename project"
                  className="h-8 w-8 text-muted-foreground hover:text-foreground"
                  onClick={() => handleRenameDialogOpenChange(true)}
                >
                  <Pencil className="h-4 w-4" aria-hidden="true" />
                </Button>
              ) : null}
            </div>
            <p className="mt-2 text-sm text-muted-foreground">
              Review every part in this project from a single dense ledger view.
            </p>

            <div className="mt-4 flex flex-wrap items-center gap-2">
              {uncertainProjectChoice && (
                <output id="project-review-order-reason" className="text-sm text-muted-foreground">
                  A quote change could not be confirmed. Changes and supplier links for that part are paused.
                </output>
              )}
              {holdReview && !uncertainProjectChoice ? (
                <output id="project-review-order-reason" className="text-sm text-muted-foreground">
                  {isSavingProjectSelection || checkingChoice ? pendingMessage : (
                    <>
                      Confirm the saved quote before continuing.
                      <Button
                        variant="link"
                        onClick={() => {
                          void projectJobsQuery.refetch();
                          void projectWorkspaceItemsQuery.refetch();
                        }}
                      >
                        Refresh saved choice
                      </Button>
                    </>
                  )}
                </output>
              ) : null}
              {isOrderReviewEnabled() ? (
                <>
                  <Button
                    onClick={() => navigate(appAwareHref(`/projects/${projectId}/review`))}
                    disabled={reviewDisabled}
                    aria-describedby={reviewDisabled ? "project-review-order-reason" : undefined}
                  >
                    Review order
                  </Button>
                  {reviewDisabled && !holdReview ? (
                    <span id="project-review-order-reason" className="text-sm text-muted-foreground">
                      {hasHiddenChoices ? "Switch to All sourcing to review saved choices." : getQuoteOptionsReason({
                        loadFailed: projectJobsQuery.isLoadingError || projectWorkspaceItemsQuery.isLoadingError,
                        loading: areQuoteOptionsLoading(projectJobsQuery, projectWorkspaceItemsQuery),
                        hasPublishedPackage: Array.from(workspaceItemsByJobId.values()).some(hasPublishedQuotePackage),
                      })}
                    </span>
                  ) : null}
                </>
              ) : null}
              <Badge className="border border-border bg-accent text-foreground">Parts: {projectPartCount}</Badge>
              {projectQuoteRequestSummary.received > 0 ? (
                <Badge className={getQuoteRequestStatusBadgeClassName("received")}>
                  Quoted: {projectQuoteRequestSummary.received}
                </Badge>
              ) : null}
              {projectQuoteRequestSummary.requesting > 0 ? (
                <Badge className={getQuoteRequestStatusBadgeClassName("requesting")}>
                  Requesting: {projectQuoteRequestSummary.requesting}
                </Badge>
              ) : null}
              {projectQuoteRequestSummary.notRequested > 0 ? (
                <Badge className={getQuoteRequestStatusBadgeClassName("not_requested")}>
                  Not requested: {projectQuoteRequestSummary.notRequested}
                </Badge>
              ) : null}
              {projectQuoteRequestSummary.needsAttention > 0 ? (
                <Badge className={getQuoteRequestStatusBadgeClassName("failed")}>
                  Needs attention: {projectQuoteRequestSummary.needsAttention}
                </Badge>
              ) : null}
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-2">
              {!projectCollaborationUnavailable ? (
                <Button type="button" className="rounded-full" onClick={() => setShowAddPart(true)}>
                  <ArrowRight className="mr-2 h-4 w-4" />
                  Add parts
                </Button>
              ) : null}
              <Button
                type="button"
                className="rounded-full"
                disabled={
                  requestProjectQuotesMutation.isPending
                  || isQuoteCollectionModeLoading
                  || !automaticQuoteCollectionEnabled
                  || projectRequestableJobIds.length === 0
                }
                onClick={() => {
                  void handleRequestProjectQuotes(projectRequestableJobIds);
                }}
              >
                {requestProjectQuotesMutation.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                {(() => {
                  if (isQuoteCollectionModeLoading) {
                    return "Loading quote access…";
                  }

                  if (!automaticQuoteCollectionEnabled) {
                    return "Automatic quote access required";
                  }

                  if (projectRequestableJobIds.length === 0) {
                    return "Request quotes";
                  }

                  const quoteSuffix =
                    projectRequestableJobIds.length === 1 ? "" : "s";
                  return `Request ${projectRequestableJobIds.length} quote${quoteSuffix}`;
                })()}
              </Button>
              <Button
                type="button"
                variant="outline"
                className="rounded-full border-border bg-transparent text-foreground hover:bg-accent"
                onClick={() => setShowMembers(true)}
              >
                Share
              </Button>
              {canDissolveProject ? (
                <>
                  <Button
                    type="button"
                    variant="outline"
                    className="rounded-full border-border bg-transparent text-foreground hover:bg-accent"
                    onClick={() => setShowArchive(true)}
                  >
                    Move to Trash
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    className="rounded-full border-border bg-transparent text-foreground hover:bg-accent"
                    onClick={() => setShowDissolve(true)}
                  >
                    Dissolve project
                  </Button>
                </>
              ) : null}
            </div>
          </div>

          <div className="rounded-lg border border-ws-border-subtle bg-ws-card p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex flex-1 flex-wrap items-center gap-2">
                <label className="sr-only" htmlFor="project-parts-search">
                  Search project parts
                </label>
                <input
                  id="project-parts-search"
                  type="search"
                  value={projectSearch}
                  onChange={(event) => setProjectSearch(event.target.value)}
                  placeholder="Search project parts"
                  className="h-10 min-w-[12rem] flex-1 rounded-full border border-border bg-transparent px-3 text-sm text-foreground outline-none placeholder:text-muted-foreground focus:border-paper-red focus:ring-1 focus:ring-paper-red"
                />
                <Button
                  type="button"
                  variant="outline"
                  aria-expanded={isFilterPanelOpen}
                  aria-pressed={activeFilter !== "all"}
                  className={cn(
                    "rounded-full border-border bg-transparent text-foreground hover:bg-accent",
                    (isFilterPanelOpen || activeFilter !== "all") && "border-border bg-accent",
                  )}
                  onClick={() => setIsFilterPanelOpen((current) => !current)}
                >
                  <FilterIcon className="mr-2 h-4 w-4" />
                  {activeFilter === "all" ? "Filter" : `Filter: ${activeFilterOption.label}`}
                </Button>
                {isFilterPanelOpen ? (
                  clientFilterOptions.map((filter) => (
                    <Button
                      key={filter.id}
                      type="button"
                      variant="outline"
                      className={cn(
                        "rounded-full border-border bg-transparent text-foreground hover:bg-accent",
                        activeFilter === filter.id && "border-border bg-accent",
                      )}
                      onClick={() => setActiveFilter(filter.id)}
                    >
                      {filter.label}
                    </Button>
                  ))
                ) : activeFilter !== "all" ? (
                  <Badge className="border border-border bg-accent text-foreground">
                    {activeFilterOption.label}
                  </Badge>
                ) : null}
              </div>
              <Button
                type="button"
                variant="outline"
                aria-label={isInspectorOpen ? "Hide inspector" : "Show inspector"}
                className="rounded-full border-border bg-transparent text-foreground hover:bg-accent"
                onClick={handleToggleInspector}
              >
                {isInspectorOpen ? (
                  <PanelRightClose className="h-4 w-4" />
                ) : (
                  <PanelRightOpen className="h-4 w-4" />
                )}
              </Button>
            </div>
          </div>

          {sourcingEnabled ? (
            <div className="flex items-center gap-2 text-sm">
              <QuoteSourcingToggle scope={scope} onScopeChange={changeScope} />
              <span>{usOnly ? "US only" : "All sourcing"}</span>
              {hasHiddenChoices ? (
                <output className="text-muted-foreground">Some saved choices are hidden.</output>
              ) : null}
            </div>
          ) : null}
          <ProjectSummaryPanel
            summary={projectSummaryPanel}
            isLoading={areQuoteOptionsLoading(projectJobsQuery, projectWorkspaceItemsQuery)}
            loadFailed={projectJobsQuery.isLoadingError || projectWorkspaceItemsQuery.isLoadingError}
          />

          <div className="flex flex-col gap-4 xl:flex-row xl:items-start">
            <div className="min-w-0 flex-1 space-y-5">
              <div className="overflow-x-auto rounded-lg border border-ws-border-subtle bg-ws-card">
                {projectJobsQuery.isLoadingError || projectWorkspaceItemsQuery.isLoadingError ? (
                  <div role="alert" className="px-6 py-12 text-center text-muted-foreground">
                    Unable to load project parts. Please try again.
                  </div>
                ) : areQuoteOptionsLoading(projectJobsQuery, projectWorkspaceItemsQuery) ? (
                  <div className="flex min-h-[240px] items-center justify-center">
                    <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                  </div>
                ) : visibleJobs.length === 0 ? (
                  <div className="px-6 py-12 text-center text-muted-foreground">
                    {projectJobs.length === 0
                      ? "No active parts in this project. Parts moved to Trash do not appear here."
                      : "No parts match the current search or filter."}
                  </div>
                ) : (
                  <Table className="w-full min-w-[832px] text-foreground">
                  <TableHeader>
                    <TableRow className="border-border hover:bg-transparent">
                      <TableHead className="h-10 w-[72px] px-4 py-2 text-[11px] uppercase tracking-[0.18em] text-muted-foreground">
                        Preview
                      </TableHead>
                      <TableHead className="h-10 px-5 py-2 text-[11px] uppercase tracking-[0.18em] text-muted-foreground">
                        Part Number
                      </TableHead>
                      <TableHead className="h-10 px-4 py-2 text-[11px] uppercase tracking-[0.18em] text-muted-foreground">
                        Description
                      </TableHead>
                      <TableHead className="h-10 px-2 py-2 text-center text-[11px] uppercase tracking-[0.18em] text-muted-foreground">
                        CAD
                      </TableHead>
                      <TableHead className="h-10 px-2 py-2 text-center text-[11px] uppercase tracking-[0.18em] text-muted-foreground">
                        DWG
                      </TableHead>
                      <TableHead className="h-10 px-2 py-2 text-[11px] uppercase tracking-[0.18em] text-muted-foreground">
                        Quote
                      </TableHead>
                      <TableHead className="h-10 px-2 py-2 text-[11px] uppercase tracking-[0.18em] text-muted-foreground">
                        Sourcing
                      </TableHead>
                      <TableHead className="h-10 px-2 py-2 text-[11px] uppercase tracking-[0.18em] text-muted-foreground">
                        Assignee
                      </TableHead>
                      <TableHead className="h-10 py-2 pl-2 pr-5 text-right text-[11px] uppercase tracking-[0.18em] text-muted-foreground">
                        Creation Date
                      </TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {visibleJobs.map((job) => {
                      const workspaceItem = workspaceItemsByJobId.get(job.id) ?? null;
                      const summary = workspaceItem?.summary ?? summariesByJobId.get(job.id) ?? null;
                      const presentation = getClientItemPresentation(job, summary);
                      const quoteRequestViewModel = quoteRequestViewModelsByJobId.get(job.id) ?? null;
                      const quoteStatusLabel = quoteRequestViewModel?.label ?? formatStatusLabel(job.status);
                      const quoteStatusClassName = getQuoteRequestStatusBadgeClassName(
                        quoteRequestViewModel?.status ?? "not_requested",
                      );
                      const sourcingResultBadge = getSourcingResultBadge(
                        sourcingResultsByJobId[job.id] ?? null,
                      );
                      const partNumber =
                        workspaceItem?.part?.approvedRequirement?.part_number ?? presentation.partNumber ?? "—";
                      const description =
                        realPartDescription(workspaceItem?.part?.approvedRequirement?.description) ??
                        (presentation.hasDescription ? presentation.description : job.title);
                      const assigneeBadge = projectAssigneeBadgesByJobId.get(job.id) ?? null;
                      const isSelected = focusedJobId === job.id;

                      return (
                        <TableRow
                          key={job.id}
                          aria-selected={isSelected}
                          data-state={isSelected ? "selected" : "idle"}
                          className={cn(
                            "cursor-pointer border-border transition-colors",
                            isSelected
                              ? "bg-accent shadow-[inset_3px_0_0_var(--accent-red)] hover:bg-accent"
                              : "hover:bg-muted",
                          )}
                          onClick={() => handleOpenJobDrawer(job.id)}
                          onDoubleClick={() => navigate(appAwareHref(`/parts/${job.id}`))}
                        >
                          <TableCell className="w-[72px] px-4 py-2.5">
                            <span aria-hidden="true" className="flex h-10 w-10 items-center justify-center overflow-hidden rounded-[2px] border border-ws-border-subtle bg-ws-card text-muted-foreground">
                              <PartThumbnail asset={workspaceItem?.part?.cadPreview ?? null} source={cadPreviewSourcesByJobId.get(job.id)} />
                            </span>
                          </TableCell>
                          <TableCell className="w-[18%] max-w-[220px] px-5 py-2.5">
                            <p className="truncate text-[13px] font-medium text-foreground">{partNumber}</p>
                          </TableCell>
                          <TableCell className="max-w-[420px] px-4 py-2.5">
                            <p className="truncate text-[13px] text-foreground">{description}</p>
                            <CadImportProgressCard jobId={job.id} className="mt-2" />
                          </TableCell>
                          <TableCell className="w-px whitespace-nowrap px-2 py-2.5 text-center">
                            <Badge
                              className={
                                workspaceItem?.part?.cadFile
                                  ? STATUS_TONE.badge
                                  : "border border-border bg-accent text-muted-foreground"
                              }
                            >
                              {workspaceItem?.part?.cadFile ? "Yes" : "No"}
                            </Badge>
                          </TableCell>
                          <TableCell className="w-px whitespace-nowrap px-2 py-2.5 text-center">
                            <Badge
                              className={
                                workspaceItem?.part?.drawingFile
                                  ? STATUS_TONE.badge
                                  : "border border-border bg-accent text-muted-foreground"
                              }
                            >
                              {workspaceItem?.part?.drawingFile ? "Yes" : "No"}
                            </Badge>
                          </TableCell>
                          <TableCell className="w-px whitespace-nowrap px-2 py-2.5">
                            <Badge className={quoteStatusClassName}>{quoteStatusLabel}</Badge>
                          </TableCell>
                          <TableCell className="w-px whitespace-nowrap px-2 py-2.5">
                            <Badge className={sourcingResultBadge.className}>
                              {sourcingResultBadge.label}
                            </Badge>
                          </TableCell>
                          <TableCell className="w-px whitespace-nowrap px-2 py-2.5">
                            {assigneeBadge ? (
                              assigneeBadge.isUnassigned ? (
                                <div className="flex items-center gap-2 text-[13px] text-muted-foreground">
                                  <span
                                    aria-hidden="true"
                                    className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-dashed border-border bg-muted text-[11px] font-semibold text-muted-foreground"
                                  >
                                    —
                                  </span>
                                  <span>Unassigned</span>
                                </div>
                              ) : (
                                <div className="flex justify-center">
                                  <span
                                    className={cn(
                                      "inline-flex h-7 w-7 items-center justify-center rounded-full border text-[11px] font-semibold uppercase tracking-[0.08em] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]",
                                      assigneeBadge.colorClassName,
                                    )}
                                    title={assigneeBadge.displayName}
                                    aria-label={`${assigneeBadge.displayName} assignee`}
                                  >
                                    {assigneeBadge.initials ?? "?"}
                                  </span>
                                </div>
                              )
                            ) : (
                              <span
                                aria-hidden="true"
                                className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-dashed border-border bg-muted text-[11px] font-semibold text-muted-foreground"
                              >
                                —
                              </span>
                            )}
                          </TableCell>
                          <TableCell className="w-px whitespace-nowrap py-2.5 pl-2 pr-5 text-right text-[13px] text-muted-foreground">
                            {formatDateLabel(job.created_at)}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                  </Table>
                )}
              </div>

              {focusedJobId ? (
                <div className="space-y-3 border-t border-border pt-5">
                  {!focusedSourcingResult ? (
                    <output className="block border border-border bg-muted px-4 py-3 text-sm text-muted-foreground">
                      Reviewing sourcing options from current requirements…
                    </output>
                  ) : null}
                  {focusedSourcingResult?.outcome === "unsupported_package" ? (
                    <ClientSourcingResultPanel result={focusedSourcingResult} />
                  ) : null}
                  <ClientQuoteDecisionPanel
                    className="rounded-[4px]"
                    title="Quote comparison"
                    description="Compare the selected project part by the same price-and-working-day decision surface used in Parts and Quotes."
                    options={focusedQuoteOptions}
                    selectedOption={focusedSelectedOption}
                    previousSelectionUnavailable={previousSelectionUnavailable}
                    onSelect={handleSelectQuoteOption}
                    requestedByDate={focusedRequestedByDate}
                    quoteDataStatus={focusedQuoteDataStatus}
                    quoteDataMessage={focusedQuoteDataMessage}
                    quoteDiagnostics={focusedQuoteDiagnostics}
                    activePreset={sourcingEnabled ? buildScopedPreset(getPresetMode(activePreset), scope) : activePreset}
                    onScopeChange={sourcingEnabled ? changeScope : undefined}
                    headerActions={sourcingEnabled ? (
                      <QuoteSourcingToggle
                        scope={scope}
                        onScopeChange={changeScope}
                        domesticAriaLabel="Comparison sourcing: US only"
                        globalAriaLabel="Comparison sourcing: All sourcing"
                      />
                    ) : undefined}
                    emptyState="No quote options are available for this project part yet."
                  />
                  {focusedSourcingResult && focusedSourcingResult.outcome !== "unsupported_package" ? (
                    <ClientSourcingResultPanel result={focusedSourcingResult} />
                  ) : null}
                </div>
              ) : null}
            </div>

            {isInspectorOpen && !isMobile ? (
              <aside
                aria-label="Project inspector"
                className="w-full shrink-0 rounded-lg border border-ws-border-subtle bg-ws-card p-4 xl:sticky xl:top-4 xl:w-[320px]"
              >
                <ProjectInspectorContent
                  focusedJobId={focusedJobId}
                  focusedWorkspaceItem={focusedWorkspaceItem}
                  focusedInspectorModel={focusedInspectorModel}
                  focusedVendorPreferences={focusedVendorPreferences}
                  focusedVendorPreferencesErrorMessage={focusedVendorPreferencesErrorMessage}
                  isVendorPreferenceLoading={isVendorPreferenceLoading}
                  isSavingVendorPreferences={isSavingVendorPreferences}
                  onSetProjectVendorPreferences={handleSetProjectVendorPreferences}
                  onSetJobVendorPreferences={handleSetJobVendorPreferences}
                  onClear={handleClearFocusedJob}
                  onOpenPartWorkspace={() => {
                    if (focusedJobId) {
                      navigate(appAwareHref(`/parts/${focusedJobId}`));
                    }
                  }}
                />
              </aside>
            ) : null}
          </div>
        </div>
      </QuoteIntelligenceShell>

      {isInspectorOpen && isMobile ? (
        <Sheet open={mobileDrawerOpen} onOpenChange={setMobileDrawerOpen}>
          <SheetContent
            side="bottom"
            className="h-[min(85vh,42rem)] overflow-y-auto border-border bg-ws-card px-4 pb-6 pt-10 text-foreground sm:max-w-none"
          >
            <SheetHeader className="sr-only">
              <SheetTitle>Project inspector</SheetTitle>
              <SheetDescription>Inspect the currently selected part inside the project workspace.</SheetDescription>
            </SheetHeader>
            <ProjectInspectorContent
              focusedJobId={focusedJobId}
              focusedWorkspaceItem={focusedWorkspaceItem}
              focusedInspectorModel={focusedInspectorModel}
              focusedVendorPreferences={focusedVendorPreferences}
              focusedVendorPreferencesErrorMessage={focusedVendorPreferencesErrorMessage}
              isVendorPreferenceLoading={isVendorPreferenceLoading}
              isSavingVendorPreferences={isSavingVendorPreferences}
              onSetProjectVendorPreferences={handleSetProjectVendorPreferences}
              onSetJobVendorPreferences={handleSetJobVendorPreferences}
              onClear={handleClearFocusedJob}
              onOpenPartWorkspace={() => {
                if (focusedJobId) {
                  navigate(appAwareHref(`/parts/${focusedJobId}`));
                }
              }}
            />
          </SheetContent>
        </Sheet>
      ) : null}

      <Dialog open={showAddPart} onOpenChange={setShowAddPart}>
        <DialogContent className="border-border bg-ws-overlay text-foreground">
          <DialogHeader>
            <DialogTitle>Add part</DialogTitle>
            <DialogDescription className="text-muted-foreground">
              Create a new draft directly inside this project.
            </DialogDescription>
          </DialogHeader>
          <PromptComposer
            isSignedIn={Boolean(user)}
            isVerifiedAuth={isVerifiedAuth}
            organizationId={projectQuery.data?.organization_id}
            userId={user?.id}
            onSubmit={handleAddPartSubmit}
          />
        </DialogContent>
      </Dialog>

      <ProjectNameDialog
        open={showRename}
        onOpenChange={handleRenameDialogOpenChange}
        title="Rename project"
        description="Update the project name shown throughout this project workspace."
        value={projectName}
        onValueChange={setProjectName}
        submitLabel="Save"
        isPending={updateProjectMutation.isPending}
        isSubmitDisabled={projectName.trim().length === 0}
        onSubmit={() => updateProjectMutation.mutate(projectName.trim())}
      />

      <TrashDeleteDialog items={showArchive ? [{ id: projectId, name: projectQuery.data?.name ?? "Project" }] : null}
        noun={{ one: "project", many: "projects" }}
        warning={{ title: "Project contents", body: "Parts only in this project move to Trash with it.", lines: [] }}
        isBusy={archiveProjectMutation.isPending} onClose={() => setShowArchive(false)}
        onConfirm={() => archiveProjectMutation.mutate()} />

      <Dialog open={showDissolve} onOpenChange={setShowDissolve}>
        <DialogContent className="border-border bg-ws-overlay text-foreground">
          <DialogHeader>
            <DialogTitle>Dissolve project</DialogTitle>
            <DialogDescription className="text-muted-foreground">
              This deletes the project and leaves its parts in the main Parts list.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              className="border-border bg-transparent text-foreground hover:bg-accent"
              onClick={() => setShowDissolve(false)}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={dissolveProjectMutation.isPending}
              onClick={() => dissolveProjectMutation.mutate()}
            >
              {dissolveProjectMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Dissolve"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ProjectMembersDialog
        open={showMembers}
        onOpenChange={setShowMembers}
        currentUserId={user.id}
        memberships={projectMembershipsQuery.data ?? []}
        invites={projectInvitesQuery.data ?? []}
        canManage={canManageMembers}
        onInvite={handleInviteProjectMember}
        onRemoveMembership={handleRemoveProjectMember}
      />
    </>
  );
};

export default ClientProject;
