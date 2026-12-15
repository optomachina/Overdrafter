export type CustomOrCots = "custom" | "cots" | "reference";

export const COTS_QUOTE_BLOCKER = "This part is marked COTS and is not sent for fabrication quotes.";
export const REFERENCE_QUOTE_BLOCKER = "This part is marked Reference and is not sent for fabrication quotes.";
export const REFERENCE_QUOTE_ERROR_CODE = "reference_parts_are_not_quoted";
export const COTS_QUOTE_ERROR_CODE = "cots_parts_are_not_quoted";

/** Importer guess or a previous row, overridden by an explicit user selection. */
export function effectiveCustomOrCots(input: {
  override?: string | null;
  importedPurchased?: boolean | null;
}): CustomOrCots {
  if (input.override === "custom" || input.override === "cots" || input.override === "reference") return input.override;
  return input.importedPurchased ? "cots" : "custom";
}

export function isCots(input: { override?: string | null; importedPurchased?: boolean | null }): boolean {
  return effectiveCustomOrCots(input) === "cots";
}

export function isReference(input: { override?: string | null; importedPurchased?: boolean | null }): boolean {
  return effectiveCustomOrCots(input) === "reference";
}

export function readCustomOrCotsOverride(value: unknown): CustomOrCots | null {
  if (!value || typeof value !== "object") return null;
  const override = (value as { custom_or_cots_override?: unknown }).custom_or_cots_override;
  return override === "custom" || override === "cots" || override === "reference" ? override : null;
}

export function isCotsQuoteError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return message.includes(COTS_QUOTE_ERROR_CODE);
}

export function isReferenceQuoteError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return message.includes(REFERENCE_QUOTE_ERROR_CODE);
}
