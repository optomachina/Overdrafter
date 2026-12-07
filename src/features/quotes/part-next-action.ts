import type { ClientQuoteRequestStatus, JobRecord } from "@/features/quotes/types";

/**
 * OVD-1227: the one next step the part or assembly page leads with, derived from state the page already has.
 * Each kind names what its button does; a null `actionLabel` is a state with nothing to press.
 */
export type PartNextActionKind =
  | "upload_missing_files"
  | "compare_quotes"
  | "quote_in_progress"
  | "review_parts"
  | "resolve_request"
  | "review_specification"
  | "retry_quote"
  | "request_quote"
  | "quote_unavailable"
  | "closed";

export type PartNextAction = Readonly<{
  kind: PartNextActionKind;
  line: string;
  actionLabel: string | null;
}>;

export type PartNextActionInput = Readonly<{
  isAssembly: boolean;
  jobStatus: JobRecord["status"] | null;
  archived: boolean;
  quoteStatus: ClientQuoteRequestStatus | null;
  blockerReasons: readonly string[];
  hasQuoteOptions: boolean;
  /** Missing or ambiguous files a native assembly references. */
  missingFiles: number;
  /** Made (non-purchased) BOM lines of an imported assembly; null when there is no imported BOM. */
  madeParts: number | null;
  /** Sourcing found the request unquotable as entered (`unsupported_package`): its title. */
  sourcingIssue: string | null;
  /** The existing quote gate: access verified and enabled. */
  quoteAvailable: boolean;
  quoteUnavailableReason: string;
}>;

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

export function derivePartNextAction(input: PartNextActionInput): PartNextAction {
  const subject = input.isAssembly ? "assembly" : "part";

  if (input.archived) {
    return { kind: "closed", line: `This ${subject} is in Trash.`, actionLabel: null };
  }
  if (input.missingFiles > 0) {
    return {
      kind: "upload_missing_files",
      line: `${plural(input.missingFiles, "referenced file")} missing.`,
      actionLabel: "Upload missing files",
    };
  }
  if (input.hasQuoteOptions || input.quoteStatus === "received") {
    return { kind: "compare_quotes", line: "Quotes are in.", actionLabel: "Compare quotes" };
  }
  if (input.quoteStatus === "queued" || input.quoteStatus === "requesting") {
    return { kind: "quote_in_progress", line: "Quote in progress. Vendors are pricing it now.", actionLabel: null };
  }
  if (input.isAssembly) {
    return {
      kind: "review_parts",
      line: input.madeParts === null
        ? "Review the assembly's parts before quoting."
        : `Review the ${plural(input.madeParts, "made part")} before quoting.`,
      actionLabel: "Review parts",
    };
  }
  if (input.jobStatus === "closed" || input.jobStatus === "client_selected") {
    return { kind: "closed", line: "This part is closed to new quote requests.", actionLabel: null };
  }
  // "Needs specification review" always leads to the request details, whatever else is open.
  if (input.jobStatus === "needs_spec_review") {
    return { kind: "review_specification", line: "Needs specification review.", actionLabel: "Review specification" };
  }
  if (input.sourcingIssue) {
    return { kind: "resolve_request", line: input.sourcingIssue, actionLabel: "Resolve" };
  }
  if (input.blockerReasons.length > 0) {
    return { kind: "review_specification", line: input.blockerReasons[0]!, actionLabel: "Review specification" };
  }
  if (!input.quoteAvailable) {
    return { kind: "quote_unavailable", line: input.quoteUnavailableReason, actionLabel: null };
  }
  if (input.quoteStatus === "failed" || input.quoteStatus === "canceled") {
    return { kind: "retry_quote", line: "The last quote request did not finish.", actionLabel: "Retry quote" };
  }
  return { kind: "request_quote", line: "Ready to quote.", actionLabel: "Request quotes" };
}
