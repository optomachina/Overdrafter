import type { DrawingExtractionPayload } from "../types.js";
import type { GeometryProjectionArtifact } from "./geometryProjection.js";

export const PDF_EXTRACTOR_VERSION = "worker-pdf-v3";
export const SIM_EXTRACTOR_VERSION = "worker-sim-v1";

export type ExtractionCompletionSummary = {
  missingFields: string[];
  reviewFields: string[];
  lifecycle: "partial" | "succeeded";
};

// The client metadata query reads reviewFields, while the parser tracks the
// tolerance outside the model's text fields. Preserve that review signal too.
function reviewFieldNames(extraction: DrawingExtractionPayload): string[] {
  return extraction.tightestTolerance.reviewNeeded
    ? [...extraction.reviewFields, "tightestToleranceInch"]
    : extraction.reviewFields;
}

export function summarizeExtractionOutcome(
  extraction: DrawingExtractionPayload,
): ExtractionCompletionSummary {
  const missingFields = [
    extraction.description ? null : "description",
    extraction.partNumber ? null : "partNumber",
    extraction.revision ? null : "revision",
    extraction.material.normalized || extraction.material.raw ? null : "material",
    extraction.finish.normalized || extraction.finish.raw ? null : "finish",
    extraction.tightestTolerance.valueInch !== null ||
    (extraction.tightestTolerance.raw && extraction.tightestTolerance.unit !== "unknown")
      ? null
      : "tightestToleranceInch",
  ].filter((value): value is string => Boolean(value));
  const reviewFields = reviewFieldNames(extraction).filter((field) => !missingFields.includes(field));

  return {
    missingFields,
    reviewFields,
    lifecycle:
      missingFields.length > 0 || reviewFields.length > 0 || extraction.warnings.length > 0
        ? "partial"
        : "succeeded",
  };
}

export function currentExtractorVersion(hasDrawingFile: boolean) {
  return hasDrawingFile ? PDF_EXTRACTOR_VERSION : SIM_EXTRACTOR_VERSION;
}

export function buildStoredExtractionPayload(
  extraction: DrawingExtractionPayload,
  pageCount: number,
  workerBuildVersion: string,
  geometryProjection: GeometryProjectionArtifact | null = null,
) {
  return {
    pageCount,
    workerBuildVersion,
    description: extraction.description,
    partNumber: extraction.partNumber,
    revision: extraction.revision,
    extractedDescriptionRaw: extraction.extractedDescriptionRaw,
    extractedPartNumberRaw: extraction.extractedPartNumberRaw,
    extractedRevisionRaw: extraction.extractedRevisionRaw,
    extractedFinishRaw: extraction.extractedFinishRaw,
    quoteDescription: extraction.quoteDescription,
    quoteFinish: extraction.quoteFinish,
    reviewFields: reviewFieldNames(extraction),
    debugCandidates: extraction.debugCandidates,
    modelFallbackUsed: extraction.modelFallbackUsed,
    modelName: extraction.modelName,
    modelPromptVersion: extraction.modelPromptVersion,
    fieldSelections: extraction.fieldSelections,
    modelCandidates: extraction.modelCandidates,
    material: extraction.material,
    finish: extraction.finish,
    generalTolerance: extraction.generalTolerance,
    tolerances: {
      ...(extraction.tightestTolerance.reviewNeeded ? {
        reviewNeeded: true,
        reasons: extraction.tightestTolerance.reasons,
      } : {}),
      general: extraction.generalTolerance.raw,
      tightest: extraction.tightestTolerance.raw,
      // A zero or non-finite value is never stored (it would read as tighter than any gate).
      valueInch:
        typeof extraction.tightestTolerance.valueInch === "number" &&
        Number.isFinite(extraction.tightestTolerance.valueInch) &&
        extraction.tightestTolerance.valueInch > 0
          ? extraction.tightestTolerance.valueInch
          : null,
      // OVD-976: additive JSON keys. SQL reads only tolerances.valueInch and the client reads
      // tightest/valueInch/confidence, so readers ignore these.
      unit: extraction.tightestTolerance.unit ?? null,
      drawingUnits: extraction.tightestTolerance.drawingUnits ?? null,
      confidence: extraction.tightestTolerance.confidence,
    },
    notes: extraction.notes,
    threads: extraction.threads,
    geometryProjection,
  };
}
