import { describe, expect, it } from "vitest";
import { derivePartNextAction, type PartNextActionInput } from "./part-next-action";

const base: PartNextActionInput = {
  isAssembly: false,
  jobStatus: "ready_to_quote",
  archived: false,
  quoteStatus: "not_requested",
  blockerReasons: [],
  hasQuoteOptions: false,
  missingFiles: 0,
  madeParts: null,
  sourcingIssue: null,
  quoteAvailable: true,
  quoteUnavailableReason: "Automatic quote collection is not enabled for this organization.",
};

describe("derivePartNextAction (OVD-1227)", () => {
  it.each([
    ["ready", {}, "request_quote", "Request quotes"],
    ["missing assembly files", { missingFiles: 2 }, "upload_missing_files", "Upload missing files"],
    ["quotes in", { hasQuoteOptions: true, quoteStatus: "requesting" }, "compare_quotes", "Compare quotes"],
    ["received", { quoteStatus: "received" }, "compare_quotes", "Compare quotes"],
    ["quoting", { quoteStatus: "requesting" }, "quote_in_progress", null],
    ["queued", { quoteStatus: "queued" }, "quote_in_progress", null],
    ["assembly", { isAssembly: true, madeParts: 18 }, "review_parts", "Review parts"],
    ["sourcing issue", { sourcingIssue: "Confirm milling or turning" }, "resolve_request", "Resolve"],
    ["failed", { quoteStatus: "failed" }, "retry_quote", "Retry quote"],
    ["closed", { jobStatus: "closed" }, "closed", null],
    ["trash", { archived: true }, "closed", null],
    ["quote gate closed", { quoteAvailable: false }, "quote_unavailable", null],
  ] as const)("%s", (_label, patch, kind, actionLabel) => {
    const action = derivePartNextAction({ ...base, ...patch });
    expect(action.kind).toBe(kind);
    expect(action.actionLabel).toBe(actionLabel);
  });

  it("always gives Needs specification review a button, even when quoting is unavailable", () => {
    for (const quoteAvailable of [true, false]) {
      const action = derivePartNextAction({
        ...base,
        jobStatus: "needs_spec_review",
        quoteAvailable,
        sourcingIssue: "A STEP model is required",
        blockerReasons: ["Add material before requesting a quote."],
      });
      expect(action).toEqual({
        kind: "review_specification",
        line: "Needs specification review.",
        actionLabel: "Review specification",
      });
    }
  });

  it("leads a blocked request with its first blocker", () => {
    const action = derivePartNextAction({ ...base, blockerReasons: ["Add material before requesting a quote."] });
    expect(action.line).toBe("Add material before requesting a quote.");
    expect(action.actionLabel).toBe("Review specification");
  });

  it("counts the made parts an assembly still needs reviewed", () => {
    expect(derivePartNextAction({ ...base, isAssembly: true, madeParts: 1 }).line).toBe("Review the 1 made part before quoting.");
    expect(derivePartNextAction({ ...base, isAssembly: true, madeParts: null }).line).toBe("Review the assembly's parts before quoting.");
  });
});
