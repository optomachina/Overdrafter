import { MessageSquareLock, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { realPartDescription } from "@/features/quotes/client-presentation";
import { getQuoteRequestStatusBadgeClassName } from "@/features/quotes/quote-request-status-badge";
import { requestedServicesSupportQuoteFields } from "@/features/quotes/service-intent";
import type {
  ClientQuoteRequestStatus,
  DrawingExtractionData,
  JobPartSummary,
  PartAggregate,
  QuoteRequestRecord,
  QuoteRunRecord,
} from "@/features/quotes/types";
import type { ClientQuoteSelectionOption } from "@/features/quotes/selection";
import { formatStatusLabel } from "@/features/quotes/utils";
import { cn } from "@/lib/utils";

type ClientQuoteRequestStatusCardProps = {
  status: ClientQuoteRequestStatus;
  tone: "ready" | "warning" | "danger" | "blocked";
  label: string;
  detail: string;
  actionLabel?: string | null;
  actionDisabled?: boolean;
  blockerReasons?: string[];
  isBusy?: boolean;
  onAction?: (() => void) | null;
  className?: string;
  heading?: string;
  /** `compact` (OVD-1227): the right-rail summary with the state as a plain mono word. */
  density?: "comfortable" | "compact";
  /** Compact only: hide the state word when the page header already shows it. */
  showLabel?: boolean;
};

type MetadataValue = {
  label: string;
  value: string;
  tone?: "default" | "muted";
};

function MetadataGroup({
  title,
  values,
}: {
  title: string;
  values: MetadataValue[];
}) {
  return (
    <div className="rounded-[22px] border border-border bg-muted p-4">
      <p className="text-[10px] uppercase tracking-[0.18em] text-muted-foreground">{title}</p>
      <dl className="mt-3 space-y-3">
        {values.map((entry) => (
          <div key={entry.label} className="flex items-start justify-between gap-4">
            <dt className="text-xs text-muted-foreground">{entry.label}</dt>
            <dd className={cn("max-w-[60%] text-right text-sm text-foreground", entry.tone === "muted" && "text-muted-foreground")}>
              {entry.value}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function formatMaybeString(value: string | null | undefined, fallback = "Not available") {
  return value && value.trim().length > 0 ? value : fallback;
}

function formatMaybeNumber(value: number | null | undefined, fallback = "Not available") {
  return value === null || value === undefined || Number.isNaN(value) ? fallback : String(value);
}

// Every tone shares one neutral surface (DESIGN.md: state is a plain word, not a color), so `tone` is unused here.
export function ClientQuoteRequestStatusCard({
  status,
  label,
  detail,
  actionLabel,
  actionDisabled = false,
  blockerReasons = [],
  isBusy = false,
  onAction,
  className,
  heading = "Automatic quote status",
  density = "comfortable",
  showLabel = true,
}: ClientQuoteRequestStatusCardProps) {
  const isActionUnavailable = isBusy || actionDisabled;
  const compact = density === "compact";

  return (
    <section
      aria-label={compact ? heading : undefined}
      className={cn(
        compact ? "rounded-[2px] border border-border p-3" : "rounded-surface-lg border border-border bg-accent p-4",
        className,
      )}
    >
      <div className={cn("flex flex-col", compact ? "gap-2" : "gap-3")}>
        <div aria-live="polite" aria-atomic="true" className={cn("flex flex-col", compact ? "gap-1.5" : "gap-3")}>
          <div className="flex flex-wrap items-center gap-2">
            {compact ? (
              <>
                <p className="font-mono text-[10px] font-medium uppercase tracking-[0.1em] text-muted-foreground">{heading}</p>
                {showLabel ? (
                  <span className="ml-auto rounded-[2px] border border-border px-1.5 py-0.5 font-mono text-[11px] uppercase tracking-[0.08em] text-foreground">
                    <span className="sr-only">Quote </span>{label}
                  </span>
                ) : null}
              </>
            ) : (
              <>
                <Badge className={cn(getQuoteRequestStatusBadgeClassName(status), "tracking-normal normal-case")}>
                  Quote {label}
                </Badge>
                <p className="text-sm font-medium text-foreground">{heading}</p>
              </>
            )}
          </div>
          {isBusy ? (
            <div aria-label="Submitting…" className="flex flex-col gap-2">
              <div className="h-3 w-3/4 animate-pulse rounded-full bg-muted-foreground" />
              <div className="h-3 w-1/2 animate-pulse rounded-full bg-muted-foreground" />
            </div>
          ) : status === "failed" ? (
            <p role="alert" className="text-sm text-foreground">{detail}</p>
          ) : (
            <p className={cn("text-foreground", compact ? "text-[13px] leading-5" : "text-sm")}>{detail}</p>
          )}
        </div>
        {onAction && actionLabel ? (
          <div>
            <Button
              type="button"
              variant={compact ? "outline" : "default"}
              className={compact ? "h-11 rounded-[2px] border-border bg-transparent px-3 font-mono text-[11px] uppercase tracking-[0.08em] md:h-8" : "rounded-full"}
              disabled={isActionUnavailable}
              aria-disabled={isActionUnavailable ? "true" : undefined}
              aria-label={actionLabel === "Quote" ? "Quote this part" : undefined}
              onClick={onAction}
            >
              {actionLabel}
            </Button>
          </div>
        ) : null}
      </div>
      {blockerReasons.length > 0 ? (
        <div className={cn("flex flex-wrap gap-2", compact ? "mt-2" : "mt-4")}>
          {blockerReasons.map((reason) => (
            <Badge key={reason} className={cn("border border-border bg-muted text-foreground", compact && "rounded-[2px] font-normal")}>
              {reason}
            </Badge>
          ))}
        </div>
      ) : null}
    </section>
  );
}

export function ClientMetadataPanel({
  summary,
  part,
  extraction,
  quoteOptions,
}: {
  summary: JobPartSummary | null;
  part: PartAggregate | null;
  extraction: DrawingExtractionData | null;
  quoteOptions: readonly ClientQuoteSelectionOption[];
}) {
  const approved = part?.approvedRequirement ?? null;
  const liveDfmSignalCount = quoteOptions.reduce((count, option) => count + (option.notes ? 1 : 0), 0);
  const showQuoteFields = requestedServicesSupportQuoteFields(summary?.requestedServiceKinds);

  return (
    <div className="space-y-4">
      <MetadataGroup
        title="Part definition"
        values={[
          { label: "Part number", value: formatMaybeString(summary?.partNumber ?? approved?.part_number) },
          { label: "Revision", value: formatMaybeString(summary?.revision ?? approved?.revision) },
          {
            label: "Description",
            value: formatMaybeString(realPartDescription(summary?.description) ?? realPartDescription(approved?.description)),
          },
          { label: "Quantity", value: formatMaybeNumber(summary?.quantity ?? approved?.quantity) },
          {
            label: "Quote quantities",
            value: showQuoteFields && (summary?.requestedQuoteQuantities ?? approved?.quote_quantities ?? []).length > 0
              ? (summary?.requestedQuoteQuantities ?? approved?.quote_quantities ?? []).join(", ")
              : "Not available",
          },
          {
            label: "Need by",
            value: showQuoteFields
              ? formatMaybeString(summary?.requestedByDate ?? approved?.requested_by_date)
              : "Not available",
          },
        ]}
      />

      <MetadataGroup
        title="Manufacturing details"
        values={[
          { label: "Material", value: formatMaybeString(approved?.material ?? extraction?.material.normalized ?? extraction?.material.raw) },
          { label: "Finish", value: formatMaybeString(approved?.finish ?? extraction?.finish.normalized ?? extraction?.finish.raw) },
          {
            label: "Process",
            value: formatMaybeString(
              typeof approved?.spec_snapshot === "object" && approved?.spec_snapshot && "process" in approved.spec_snapshot
                ? String((approved.spec_snapshot as Record<string, unknown>).process ?? "")
                : null,
            ),
          },
          {
            label: "Tightest tolerance",
            value: approved?.tightest_tolerance_inch !== null && approved?.tightest_tolerance_inch !== undefined
              ? `${approved.tightest_tolerance_inch} in`
              : extraction?.tightestTolerance.raw ?? "Not available",
          },
          { label: "CAD file", value: part?.cadFile?.original_name ?? "Missing", tone: part?.cadFile ? "default" : "muted" },
          { label: "Drawing file", value: part?.drawingFile?.original_name ?? "Missing", tone: part?.drawingFile ? "default" : "muted" },
        ]}
      />

      <MetadataGroup
        title="Extraction signals"
        values={[
          { label: "Extraction status", value: extraction ? formatStatusLabel(extraction.status) : "Pending extraction" },
          { label: "Warnings", value: extraction?.warnings.length ? String(extraction.warnings.length) : "0" },
          { label: "Evidence snippets", value: extraction?.evidence.length ? String(extraction.evidence.length) : "0" },
          { label: "Live DFM notes", value: String(liveDfmSignalCount) },
          {
            label: "Future metadata",
            value: "Placeholder for revision-control and release-gate signals",
            tone: "muted",
          },
        ]}
      />
    </div>
  );
}

export function ClientDfmPanel({
  quoteOptions,
}: {
  quoteOptions: readonly ClientQuoteSelectionOption[];
}) {
  const dfmNotes = quoteOptions
    .flatMap((option) =>
      (option.notes ?? "")
        .split("\n")
        .map((note) => note.trim())
        .filter(Boolean)
        .map((note) => ({ option, note })),
    )
    .slice(0, 6);

  return (
    <div className="space-y-4">
      <section className="rounded-[22px] border border-border bg-muted p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-sm font-medium text-foreground">Design-for-manufacturing signals</p>
            <p className="mt-2 text-sm text-muted-foreground">
              Future vendor and internal DFM summaries can drop into this panel without changing the surrounding workspace.
            </p>
          </div>
          <Sparkles className="h-4 w-4 text-muted-foreground" />
        </div>
      </section>

      {dfmNotes.length > 0 ? (
        <div className="space-y-3">
          {dfmNotes.map(({ option, note }, index) => (
            <section key={`${option.key}:${index}`} className="rounded-[22px] border border-border bg-muted p-4">
              <div className="flex flex-wrap items-center gap-2">
                <Badge className="border border-border bg-accent text-foreground">{option.vendorLabel}</Badge>
                <Badge className="border border-border bg-accent text-foreground">Qty {option.requestedQuantity}</Badge>
              </div>
              <p className="mt-3 text-sm text-foreground">{note}</p>
            </section>
          ))}
        </div>
      ) : (
        <section className="rounded-[22px] border border-dashed border-border bg-muted p-5">
          <p className="text-sm font-medium text-foreground">No DFM issues surfaced yet</p>
          <p className="mt-2 text-sm text-muted-foreground">
            TODO: drop normalized vendor DFM findings and internal review cues into this card when those client-safe signals are available.
          </p>
        </section>
      )}
    </div>
  );
}

export function ClientReadOnlyChatPanel({
  partLabel,
  latestQuoteRequest,
  latestQuoteRun,
}: {
  partLabel: string;
  latestQuoteRequest: QuoteRequestRecord | null;
  latestQuoteRun: QuoteRunRecord | null;
}) {
  const prompts = [
    `Summarize the current quote status for ${partLabel}.`,
    `What artifact is still missing for ${partLabel}?`,
    `Explain the current revision and requested quantities.`,
  ];

  return (
    <div className="space-y-4">
      <section className="rounded-[22px] border border-border bg-muted p-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-sm font-medium text-foreground">Ask about this part</p>
            <p className="mt-2 text-sm text-muted-foreground">
              Chat is contextual here, not the primary workspace. This read-only tab shows the kinds of questions the future assistant surface should answer.
            </p>
          </div>
          <MessageSquareLock className="h-4 w-4 text-muted-foreground" />
        </div>
      </section>

      <section className="rounded-[22px] border border-border bg-muted p-4">
        <p className="text-[10px] uppercase tracking-[0.18em] text-muted-foreground">Suggested prompts</p>
        <div className="mt-3 space-y-2">
          {prompts.map((prompt) => (
            <div key={prompt} className="rounded-2xl border border-border bg-ws-base px-4 py-3 text-sm text-foreground">
              {prompt}
            </div>
          ))}
        </div>
      </section>

      <section className="rounded-[22px] border border-border bg-muted p-4">
        <p className="text-[10px] uppercase tracking-[0.18em] text-muted-foreground">Current context</p>
        <div className="mt-3 space-y-2 text-sm text-muted-foreground">
          <p>Latest request: {latestQuoteRequest ? formatStatusLabel(latestQuoteRequest.status) : "Not requested"}</p>
          <p>Latest run: {latestQuoteRun ? formatStatusLabel(latestQuoteRun.status) : "No run yet"}</p>
        </div>
      </section>
    </div>
  );
}
