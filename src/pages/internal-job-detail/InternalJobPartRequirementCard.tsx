import { STATUS_TONE } from "@/components/quotes/status-tone";
import { useState } from "react";
import { parseRequestQuantityText, QUANTITY_FORMAT_ERROR } from "@/features/quotes/single-quantity";
import { validateRequestedQuoteQuantitiesInput, QUOTE_QUANTITIES_FORMAT_ERROR } from "@/features/quotes/request-intake";
import { AlertTriangle, CheckCircle2, FileUp } from "lucide-react";
import { CadModelThumbnail } from "@/components/CadModelThumbnail";
import { RfqLineItemMetadataFields } from "@/components/quotes/RfqLineItemMetadataFields";
import { RequestServiceIntentFields } from "@/components/quotes/RequestServiceIntentFields";
import { RequestSummaryBadges } from "@/components/quotes/RequestSummaryBadges";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { requestedServicesSupportQuoteFields } from "@/features/quotes/service-intent";
import type {
  ApprovedPartRequirement,
  PartAggregate,
  RequirementFieldDisplaySource,
  WorkQueueRecord,
} from "@/features/quotes/types";
import { normalizeApprovedRequirementDraft } from "@/features/quotes/request-scenarios";
import {
  formatStatusLabel,
  formatVendorName,
  normalizeDrawingExtraction,
  resolveRequirementField,
} from "@/features/quotes/utils";
import { isStepPreviewableFile } from "@/lib/cad-preview";
import { INTERNAL_JOB_DETAIL_VENDORS } from "./internal-job-detail-view-model";

type InternalJobPartRequirementCardProps = {
  cadPreviewSource: ReturnType<typeof import("@/lib/cad-preview").createCadPreviewSourceFromJobFile> | null;
  disabled: boolean;
  draft: ApprovedPartRequirement;
  onDraftChange: (updater: (current: ApprovedPartRequirement) => ApprovedPartRequirement) => void;
  onDraftQuantityChange: (quantity: string) => void;
  onQuoteQuantityInputChange: (value: string) => void;
  onQuoteQuantityInputCommit: () => void;
  part: PartAggregate;
  partQueueTasks: WorkQueueRecord[];
  quoteQuantityInput: string;
  quantityInput?: string;
  showInternalDiagnostics: boolean;
};

function extractionSourceLabel(selectedBy: "parser" | "model" | "review") {
  switch (selectedBy) {
    case "model":
      return "AI-assisted";
    case "review":
      return "manual review";
    default:
      return "parser";
  }
}

function renderExtractionSource(selectedBy: "parser" | "model" | "review") {
  const label = extractionSourceLabel(selectedBy);

  if (selectedBy === "model") {
    return <span aria-label="AI-assisted">{label}</span>;
  }

  return label;
}

function draftSourceLabel(source: RequirementFieldDisplaySource) {
  switch (source) {
    case "client":
      return "client request";
    case "approved_user":
      return "approved user value";
    case "approved_auto":
      return "approved auto value";
    default:
      return "fresher extraction";
  }
}

function formatQueueDate(value: string | null) {
  if (!value) {
    return "Not set";
  }

  return new Date(value).toLocaleString();
}

function formatJson(value: unknown) {
  return JSON.stringify(value, null, 2);
}

export function InternalJobPartRequirementCard({
  cadPreviewSource,
  disabled,
  draft,
  onDraftChange,
  onDraftQuantityChange,
  onQuoteQuantityInputChange,
  onQuoteQuantityInputCommit,
  part,
  partQueueTasks,
  quoteQuantityInput,
  quantityInput = String(draft.quantity),
  showInternalDiagnostics,
}: InternalJobPartRequirementCardProps) {
  const [quantityTouched, setQuantityTouched] = useState(false);
  const invalidQuantity = parseRequestQuantityText(quantityInput) === null;
  const showQuantityError = invalidQuantity && (quantityTouched || quantityInput.trim().length > 0);
  const [quoteQuantitiesTouched, setQuoteQuantitiesTouched] = useState(false);
  const quotes = validateRequestedQuoteQuantitiesInput(quoteQuantityInput, draft.quantity);
  const quoteError = quotes.invalidTokens.length > 0 ? quotes.error ?? QUOTE_QUANTITIES_FORMAT_ERROR : null;
  const showQuoteError = Boolean(quoteError) && quoteQuantitiesTouched;
  const extraction = normalizeDrawingExtraction(part.extraction, part.id);
  const reviewFields = extraction.reviewFields ?? [];
  const toleranceAlreadyCounted = reviewFields.some((field) =>
    ["tolerances", "tightestTolerance", "tightestToleranceInch"].includes(field),
  );
  const reviewFieldCount = reviewFields.length + Number(extraction.tightestTolerance.reviewNeeded && !toleranceAlreadyCounted);
  const currentDraft = draft;
  const cadPreviewable = part.cadFile ? isStepPreviewableFile(part.cadFile.original_name) : false;
  const showQuoteFields = requestedServicesSupportQuoteFields(currentDraft.requestedServiceKinds);
  const descriptionResolution = resolveRequirementField(part, "description", extraction);
  const partNumberResolution = resolveRequirementField(part, "partNumber", extraction);
  const revisionResolution = resolveRequirementField(part, "revision", extraction);
  const finishResolution = resolveRequirementField(part, "finish", extraction);
  const descriptionSelectedBy = extraction.fieldSelections?.description ?? "parser";
  const partNumberSelectedBy = extraction.fieldSelections?.partNumber ?? "parser";
  const revisionSelectedBy = extraction.fieldSelections?.revision ?? "parser";
  const materialSelectedBy = extraction.fieldSelections?.material ?? "parser";
  const finishSelectedBy = extraction.fieldSelections?.finish ?? "parser";
  const extractedFinishRaw = extraction.rawFields.finish.raw ?? extraction.finish.raw ?? null;
  const finishUsesRawField = Boolean(extraction.rawFields.finish.raw);
  const finishReviewNeeded = finishUsesRawField
    ? extraction.rawFields.finish.reviewNeeded
    : extraction.finish.reviewNeeded;
  const finishConfidence = finishUsesRawField
    ? extraction.rawFields.finish.confidence
    : extraction.finish.confidence;
  const descriptionInputId = `${part.id}-description-input`;
  const partNumberInputId = `${part.id}-part-number-input`;
  const revisionInputId = `${part.id}-revision-input`;
  const quantityInputId = `${part.id}-quantity-input`;
  const quoteQuantitiesInputId = `${part.id}-quote-quantities-input`;
  const requestedByDateInputId = `${part.id}-requested-by-date-input`;
  const materialInputId = `${part.id}-material-input`;
  const finishInputId = `${part.id}-finish-input`;
  const tightestToleranceInputId = `${part.id}-tightest-tolerance-inch-input`;
  const processSelectedBy = extraction.fieldSelections?.process ?? "parser";
  const extractionProvenanceRows = [
    {
      field: "Description",
      selectedBy: descriptionSelectedBy,
      confidence: extraction.rawFields.description.confidence,
      reviewNeeded: extraction.rawFields.description.reviewNeeded,
    },
    {
      field: "Part number",
      selectedBy: partNumberSelectedBy,
      confidence: extraction.rawFields.partNumber.confidence,
      reviewNeeded: extraction.rawFields.partNumber.reviewNeeded,
    },
    {
      field: "Revision",
      selectedBy: revisionSelectedBy,
      confidence: extraction.rawFields.revision.confidence,
      reviewNeeded: extraction.rawFields.revision.reviewNeeded,
    },
    {
      field: "Material",
      selectedBy: materialSelectedBy,
      confidence: extraction.material.confidence,
      reviewNeeded: extraction.material.reviewNeeded,
    },
    {
      field: "Finish",
      selectedBy: finishSelectedBy,
      confidence: finishConfidence,
      reviewNeeded: finishReviewNeeded,
    },
    {
      field: "Process",
      selectedBy: processSelectedBy,
      confidence: null,
      reviewNeeded: false,
    },
  ] as const;
  const queueTasksToRender = partQueueTasks.slice(0, 5);
  const hasMorePartQueueTasks = partQueueTasks.length > queueTasksToRender.length;
  const approvedSnapshot = part.approvedRequirement?.spec_snapshot ?? null;

  return (
    <div className="rounded-3xl border border-border bg-muted p-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-lg font-medium">{part.name}</p>
          <div className="mt-2 flex flex-wrap gap-2 text-xs">
            <Badge variant="secondary" className="border border-border bg-accent text-foreground">
              CAD: {part.cadFile?.original_name ?? "Missing"}
            </Badge>
            <Badge variant="secondary" className="border border-border bg-accent text-foreground">
              Drawing: {part.drawingFile?.original_name ?? "Missing"}
            </Badge>
            <Badge variant="secondary" className="border border-primary/20 bg-primary/10 text-primary">
              Extraction: {formatStatusLabel(extraction.status)}
            </Badge>
          </div>
          <RequestSummaryBadges
            requestedServiceKinds={currentDraft.requestedServiceKinds}
            quantity={currentDraft.quantity}
            requestedQuoteQuantities={currentDraft.quoteQuantities}
            requestedByDate={currentDraft.requestedByDate}
            className="mt-3"
          />
        </div>
        {extraction.warnings.length > 0 ? (
          <div className="inline-flex items-center gap-2 rounded-full border border-border bg-accent px-3 py-1 text-xs text-foreground">
            <AlertTriangle className="h-3.5 w-3.5" />
            {extraction.warnings.length} warning(s)
          </div>
        ) : (
          <div className="inline-flex items-center gap-2 rounded-full border border-border bg-accent px-3 py-1 text-xs text-foreground">
            <CheckCircle2 className="h-3.5 w-3.5" />
            No blocking warnings
          </div>
        )}
      </div>

      <div className="mt-5 grid gap-5 xl:grid-cols-[13rem_1fr]">
        <div className="space-y-3">
          {part.cadFile ? (
            cadPreviewable && cadPreviewSource ? (
              <CadModelThumbnail source={cadPreviewSource} className="h-52 w-full" />
            ) : (
              <div className="flex h-52 flex-col items-center justify-center rounded-[1.6rem] border border-border bg-muted px-4 text-center">
                <div className="rounded-full border border-border bg-accent p-3">
                  <FileUp className="h-6 w-6 text-primary" />
                </div>
                <p className="mt-4 text-sm font-medium text-foreground">CAD attached</p>
                <p className="mt-2 text-xs text-muted-foreground">{part.cadFile.original_name}</p>
                <p className="mt-3 text-xs text-muted-foreground">
                  Interactive preview is currently enabled for `.step` and `.stp`.
                </p>
              </div>
            )
          ) : (
            <div className="flex h-52 flex-col items-center justify-center rounded-[1.6rem] border border-dashed border-border bg-muted px-4 text-center">
              <div className="rounded-full border border-border bg-accent p-3">
                <AlertTriangle className="h-6 w-6 text-foreground" />
              </div>
              <p className="mt-4 text-sm font-medium text-foreground">CAD missing</p>
              <p className="mt-2 text-xs text-muted-foreground">Upload a STEP file to generate a reusable thumbnail.</p>
            </div>
          )}

          <div className="rounded-2xl border border-border bg-accent p-3 text-xs text-muted-foreground">
            <p className="font-medium text-foreground">Source files</p>
            <p className="mt-2 truncate">CAD: {part.cadFile?.original_name ?? "Missing"}</p>
            <p className="mt-1 truncate">Drawing: {part.drawingFile?.original_name ?? "Missing"}</p>
          </div>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <div className="md:col-span-2">
            <RequestServiceIntentFields
              value={{
                requestedServiceKinds: currentDraft.requestedServiceKinds,
                primaryServiceKind: currentDraft.primaryServiceKind,
                serviceNotes: currentDraft.serviceNotes,
              }}
              onChange={(next) =>
                onDraftChange((current) =>
                  normalizeApprovedRequirementDraft({
                    ...current,
                    ...next,
                  }),
                )
              }
              disabled={disabled}
              tone="internal"
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor={descriptionInputId}>Description</Label>
            <Input
              id={descriptionInputId}
              className="border-border bg-muted"
              value={currentDraft.description ?? ""}
              disabled={disabled}
              onChange={(event) =>
                onDraftChange((current) => ({
                  ...current,
                  description: event.target.value || null,
                }))
              }
            />
            <p className="text-xs text-muted-foreground">
              Extracted raw: {extraction.rawFields.description.raw || "Not found"}
              {extraction.rawFields.description.reviewNeeded
                ? ` • review needed (${Math.round(extraction.rawFields.description.confidence * 100)}%)`
                : ""}
              {" • source: "}
              {renderExtractionSource(descriptionSelectedBy)}
            </p>
            {descriptionResolution.staleAuto && descriptionResolution.approvedValue ? (
              <p className="text-xs text-foreground">
                Showing {draftSourceLabel(descriptionResolution.source)} instead of stale auto-approved value:{" "}
                {descriptionResolution.approvedValue}
              </p>
            ) : null}
          </div>
          <div className="space-y-2">
            <Label htmlFor={partNumberInputId}>Part number</Label>
            <Input
              id={partNumberInputId}
              className="border-border bg-muted"
              value={currentDraft.partNumber ?? ""}
              disabled={disabled}
              onChange={(event) =>
                onDraftChange((current) => ({
                  ...current,
                  partNumber: event.target.value || null,
                }))
              }
            />
            <p className="text-xs text-muted-foreground">
              Extracted raw: {extraction.rawFields.partNumber.raw || "Not found"}
              {extraction.rawFields.partNumber.reviewNeeded
                ? ` • review needed (${Math.round(extraction.rawFields.partNumber.confidence * 100)}%)`
                : ""}
              {" • source: "}
              {renderExtractionSource(partNumberSelectedBy)}
            </p>
            {partNumberResolution.staleAuto && partNumberResolution.approvedValue ? (
              <p className="text-xs text-foreground">
                Showing {draftSourceLabel(partNumberResolution.source)} instead of stale auto-approved value:{" "}
                {partNumberResolution.approvedValue}
              </p>
            ) : null}
          </div>
          <div className="space-y-2">
            <Label htmlFor={revisionInputId}>Revision</Label>
            <Input
              id={revisionInputId}
              className="border-border bg-muted"
              value={currentDraft.revision ?? ""}
              disabled={disabled}
              onChange={(event) =>
                onDraftChange((current) => ({
                  ...current,
                  revision: event.target.value || null,
                }))
              }
            />
            <p className="text-xs text-muted-foreground">
              Extracted raw: {extraction.rawFields.revision.raw || "Not found"}
              {extraction.rawFields.revision.reviewNeeded
                ? ` • review needed (${Math.round(extraction.rawFields.revision.confidence * 100)}%)`
                : ""}
              {" • source: "}
              {renderExtractionSource(revisionSelectedBy)}
            </p>
            {revisionResolution.staleAuto && revisionResolution.approvedValue ? (
              <p className="text-xs text-foreground">
                Showing {draftSourceLabel(revisionResolution.source)} instead of stale auto-approved value:{" "}
                {revisionResolution.approvedValue}
              </p>
            ) : null}
          </div>
          <div className="space-y-2">
            <Label htmlFor={quantityInputId}>Quantity</Label>
            {showQuoteFields ? (
              <>
                <Input
                  id={quantityInputId}
                  inputMode="numeric"
                  className="border-border bg-muted"
                  value={quantityInput}
                  disabled={disabled}
                  onChange={(event) => {
                    setQuantityTouched(false);
                    onDraftQuantityChange(event.target.value);
                  }}
                  onBlur={() => setQuantityTouched(true)}
                  aria-invalid={invalidQuantity || undefined}
                  aria-describedby={showQuantityError ? `${quantityInputId}-error` : undefined}
                />
                {showQuantityError ? <p id={`${quantityInputId}-error`} role="alert" className="text-xs text-destructive">{QUANTITY_FORMAT_ERROR}</p> : null}
              </>
            ) : (
              <p className="rounded-2xl border border-border bg-accent px-4 py-3 text-sm text-muted-foreground">
                Hidden for non-quote services.
              </p>
            )}
          </div>
          <div className="space-y-2">
            <Label htmlFor={quoteQuantitiesInputId}>Quote quantities</Label>
            {showQuoteFields ? (
              <>
                <Input
                  id={quoteQuantitiesInputId}
                  className="border-border bg-muted"
                  value={quoteQuantityInput}
                  disabled={disabled}
                  placeholder="1/10/100"
                  onChange={(event) => {
                    setQuoteQuantitiesTouched(false);
                    onQuoteQuantityInputChange(event.target.value);
                  }}
                  onBlur={() => {
                    setQuoteQuantitiesTouched(true);
                    onQuoteQuantityInputCommit();
                  }}
                  aria-invalid={Boolean(quoteError) || undefined}
                  aria-describedby={showQuoteError ? `${quoteQuantitiesInputId}-error` : undefined}
                />
                {showQuoteError ? <p id={`${quoteQuantitiesInputId}-error`} role="alert" className="text-xs text-destructive">{quoteError}</p> : null}
                <p className="text-xs text-muted-foreground">Use slash-delimited quantities like 1/10/100.</p>
              </>
            ) : (
              <p className="rounded-2xl border border-border bg-accent px-4 py-3 text-sm text-muted-foreground">
                Hidden for non-quote services.
              </p>
            )}
          </div>
          <div className="space-y-2">
            <Label htmlFor={requestedByDateInputId}>Requested by</Label>
            <Input
              id={requestedByDateInputId}
              type="date"
              className="border-border bg-muted"
              value={currentDraft.requestedByDate ?? ""}
              disabled={disabled}
              onChange={(event) =>
                onDraftChange((current) => ({
                  ...current,
                  requestedByDate: event.target.value || null,
                }))
              }
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor={materialInputId}>Material</Label>
            <Input
              id={materialInputId}
              className="border-border bg-muted"
              value={currentDraft.material ?? ""}
              disabled={disabled}
              onChange={(event) =>
                onDraftChange((current) => ({
                  ...current,
                  material: event.target.value,
                }))
              }
            />
            <p className="text-xs text-muted-foreground">
              Extracted: {extraction.material.normalized || extraction.material.raw || "Not found"}
              {extraction.material.reviewNeeded
                ? ` • review needed (${Math.round(extraction.material.confidence * 100)}%)`
                : ""}
              {" • source: "}
              {renderExtractionSource(materialSelectedBy)}
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor={finishInputId}>Finish</Label>
            <Input
              id={finishInputId}
              className="border-border bg-muted"
              value={currentDraft.finish ?? ""}
              disabled={disabled}
              onChange={(event) =>
                onDraftChange((current) => ({
                  ...current,
                  finish: event.target.value || null,
                }))
              }
            />
            <p className="text-xs text-muted-foreground">
              Extracted raw: {extractedFinishRaw || "Not found"}
              {finishReviewNeeded ? ` • review needed (${Math.round(finishConfidence * 100)}%)` : ""}
              {" • source: "}
              {renderExtractionSource(finishSelectedBy)}
            </p>
            {finishResolution.staleAuto && finishResolution.approvedValue ? (
              <p className="text-xs text-foreground">
                Showing {draftSourceLabel(finishResolution.source)} instead of stale auto-approved value:{" "}
                {finishResolution.approvedValue}
              </p>
            ) : null}
          </div>
          <div className="space-y-2">
            <Label htmlFor={tightestToleranceInputId}>Tightest tolerance (inches)</Label>
            <Input
              id={tightestToleranceInputId}
              type="number"
              step="0.0001"
              className="border-border bg-muted"
              value={currentDraft.tightestToleranceInch ?? ""}
              disabled={disabled}
              onChange={(event) =>
                onDraftChange((current) => ({
                  ...current,
                  tightestToleranceInch: event.target.value ? Number(event.target.value) : null,
                }))
              }
            />
            <p className="text-xs text-muted-foreground">Extracted: {extraction.tightestTolerance.raw || "Not found"}</p>
            {extraction.tightestTolerance.reviewNeeded ? (
              <p className="text-xs text-foreground">
                {extraction.tightestTolerance.hint ?? "Review needed"}
              </p>
            ) : null}
          </div>
        </div>
      </div>

      <div className="mt-5 rounded-2xl border border-border bg-accent p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-sm font-medium text-foreground">RFQ metadata</p>
            <p className="mt-1 text-xs text-muted-foreground">
              Shared client-safe metadata plus internal release controls live on the same line-item model.
            </p>
          </div>
        </div>
        <div className="mt-4">
          <RfqLineItemMetadataFields
            idPrefix={`internal-${part.id}`}
            value={{
              shipping: currentDraft.shipping,
              certifications: currentDraft.certifications,
              sourcing: currentDraft.sourcing,
              release: currentDraft.release,
            }}
            mode="internal"
            disabled={disabled}
            onChange={(next) =>
              onDraftChange((current) =>
                normalizeApprovedRequirementDraft({
                  ...current,
                  ...next,
                }),
              )
            }
          />
        </div>
      </div>

      <div className="mt-5">
        <Label>Applicable vendors</Label>
        <div className="mt-3 grid gap-3 md:grid-cols-2 xl:grid-cols-4">
          {INTERNAL_JOB_DETAIL_VENDORS.map((vendor) => {
            const checked = currentDraft.applicableVendors.includes(vendor);

            return (
              <label
                key={vendor}
                className="flex items-center gap-3 rounded-2xl border border-border bg-accent px-4 py-3 text-sm"
              >
                <Checkbox
                  checked={checked}
                  disabled={disabled}
                  onCheckedChange={(nextChecked) =>
                    onDraftChange((current) => ({
                      ...current,
                      applicableVendors: nextChecked
                        ? [...current.applicableVendors, vendor]
                        : current.applicableVendors.filter((item) => item !== vendor),
                    }))
                  }
                />
                <span>{formatVendorName(vendor)}</span>
              </label>
            );
          })}
        </div>
      </div>

      {extraction.evidence.length > 0 ? (
        <div className="mt-5 rounded-2xl border border-border bg-accent p-4">
          <p className="text-sm font-medium">Evidence highlights</p>
          <div className="mt-3 space-y-2 text-sm text-muted-foreground">
            {extraction.evidence.slice(0, 3).map((item, index) => (
              <div key={`${item.field}-${index}`}>
                <span className="font-medium text-foreground">{item.field}</span>
                {`: page ${item.page}, confidence ${(item.confidence * 100).toFixed(0)}%, "${item.snippet}"`}
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {extraction.warnings.length > 0 ? (
        <div className="mt-5 rounded-2xl border border-border bg-accent p-4 text-sm text-foreground">
          {extraction.warnings.map((warning) => (
            <p key={warning}>{warning}</p>
          ))}
        </div>
      ) : null}

      {showInternalDiagnostics ? (
        <div className="mt-5 rounded-2xl border border-border bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-medium text-foreground">Internal extraction diagnostics</p>
            <Badge variant="secondary" className="border border-border bg-accent text-foreground">
              Internal only
            </Badge>
          </div>
          <div className="mt-3 grid gap-2 text-xs text-muted-foreground sm:grid-cols-2 lg:grid-cols-3">
            <p>Extractor version: {part.extraction?.extractor_version ?? "Unknown"}</p>
            <p>Worker build: {extraction.workerBuildVersion ?? "Unknown"}</p>
            <p>Model fallback: {extraction.model?.fallbackUsed ? "Yes" : "No"}</p>
            <p>Model: {extraction.model?.name ?? "Not recorded"}</p>
            <p>Model prompt: {extraction.model?.promptVersion ?? "Not recorded"}</p>
            <p>Review fields: {reviewFieldCount}</p>
          </div>
          <div className="mt-4 overflow-hidden rounded-xl border border-border">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="bg-accent text-foreground">
                <tr>
                  <th className="px-3 py-2 font-medium">Field</th>
                  <th className="px-3 py-2 font-medium">Source</th>
                  <th className="px-3 py-2 font-medium">Confidence</th>
                  <th className="px-3 py-2 font-medium">Review needed</th>
                </tr>
              </thead>
              <tbody>
                {extractionProvenanceRows.map((row) => (
                  <tr key={row.field} className="border-t border-border text-foreground">
                    <td className="px-3 py-2">{row.field}</td>
                    <td className="px-3 py-2">{renderExtractionSource(row.selectedBy)}</td>
                    <td className="px-3 py-2">
                      {row.confidence === null ? "n/a" : `${Math.round(row.confidence * 100)}%`}
                    </td>
                    <td className="px-3 py-2">{row.reviewNeeded ? "Yes" : "No"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-4">
            <p className="text-xs font-medium text-foreground">Approved spec snapshot</p>
            {approvedSnapshot ? (
              <pre className="mt-2 max-h-52 overflow-auto rounded-xl border border-border bg-muted p-3 text-[11px] text-foreground">
                {formatJson(approvedSnapshot)}
              </pre>
            ) : (
              <p className="mt-2 text-xs text-muted-foreground">No snapshot recorded on the approved requirement.</p>
            )}
          </div>
          <div className="mt-4">
            <p className="text-xs font-medium text-foreground">Part queue activity</p>
            {queueTasksToRender.length > 0 ? (
              <div className="mt-2 space-y-2">
                {queueTasksToRender.map((task) => (
                  <div key={task.id} className="rounded-xl border border-border bg-muted p-3 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="font-medium text-foreground">{formatStatusLabel(task.task_type)}</p>
                      <Badge variant="secondary" className="border border-border bg-accent text-foreground">
                        {formatStatusLabel(task.status)}
                      </Badge>
                    </div>
                    <div className="mt-2 grid gap-1 text-muted-foreground sm:grid-cols-2">
                      <p>Attempts: {task.attempts}</p>
                      <p>Created: {formatQueueDate(task.created_at)}</p>
                      <p>Updated: {formatQueueDate(task.updated_at)}</p>
                      <p>Available: {formatQueueDate(task.available_at)}</p>
                      <p>Locked by: {task.locked_by ?? "Not locked"}</p>
                      <p>Locked at: {formatQueueDate(task.locked_at)}</p>
                    </div>
                    {task.last_error ? (
                      <p className={`mt-2 rounded-lg border border-border px-2 py-1 ${STATUS_TONE.error}`}>
                        Last error: {task.last_error}
                      </p>
                    ) : null}
                    <details className="mt-2 text-foreground">
                      <summary className="cursor-pointer text-xs text-foreground">Queue payload</summary>
                      <pre className="mt-2 max-h-40 overflow-auto rounded-lg border border-border bg-muted p-2 text-[11px] text-muted-foreground">
                        {formatJson(task.payload)}
                      </pre>
                    </details>
                  </div>
                ))}
                {hasMorePartQueueTasks ? (
                  <p className="text-xs text-muted-foreground">
                    Showing the latest {queueTasksToRender.length} tasks for this part.
                  </p>
                ) : null}
              </div>
            ) : (
              <p className="mt-2 text-xs text-muted-foreground">No worker queue tasks recorded for this part yet.</p>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
