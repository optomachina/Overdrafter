import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ClientQuoteSelectionOption } from "@/features/quotes/selection";
import type { ClientQuoteWorkspaceItem } from "@/features/quotes/types";
import { summarizeLinkedPartQuote, summarizeLinkedPartQuotes } from "./linked-part-quotes";

const resolveMock = vi.fn();
vi.mock("@/features/quotes/sourcing-result", () => ({
  resolveWorkspaceQuoteSelection: (item: unknown) => resolveMock(item),
}));

const option = (key: string, unitPriceUsd: number, extra: Partial<ClientQuoteSelectionOption> = {}) =>
  ({ key, unitPriceUsd, requestedQuantity: 10, isSelectable: true, excluded: false, ...extra }) as ClientQuoteSelectionOption;
const item = (id: string) => ({ job: { id } }) as unknown as ClientQuoteWorkspaceItem;

describe("summarizeLinkedPartQuote", () => {
  beforeEach(() => {
    resolveMock.mockReset();
  });

  it("prefers the part's selected option", () => {
    const selected = option("b", 9, { requestedQuantity: 100 });
    resolveMock.mockReturnValue({ options: [option("a", 4), selected], selectedOption: selected });
    expect(summarizeLinkedPartQuote(item("job-1"))).toEqual({ unitPriceUsd: 9, source: "selected", optionCount: 2, quotedQuantity: 100 });
  });

  it("falls back to the lowest selectable, non-excluded option", () => {
    resolveMock.mockReturnValue({
      options: [option("a", 7), option("b", 3, { isSelectable: false }), option("c", 2, { excluded: true }), option("d", 5)],
      selectedOption: null,
    });
    expect(summarizeLinkedPartQuote(item("job-1"))).toEqual({ unitPriceUsd: 5, source: "lowest", optionCount: 2, quotedQuantity: 10 });
  });

  it("leaves the quoted quantity unknown rather than guessing one", () => {
    const selected = option("a", 4, { requestedQuantity: 0 });
    resolveMock.mockReturnValue({ options: [selected], selectedOption: selected });
    expect(summarizeLinkedPartQuote(item("job-1"))?.quotedQuantity).toBeNull();
    resolveMock.mockReturnValue({ options: [option("b", 4, { requestedQuantity: Number.NaN })], selectedOption: null });
    expect(summarizeLinkedPartQuote(item("job-1"))?.quotedQuantity).toBeNull();
  });

  it("returns nothing when there is no real price", () => {
    resolveMock.mockReturnValue({ options: [option("a", 0), option("b", Number.NaN)], selectedOption: null });
    expect(summarizeLinkedPartQuote(item("job-1"))).toBeNull();
  });

  it("maps only priced jobs", () => {
    resolveMock.mockImplementation((value: ClientQuoteWorkspaceItem) =>
      value.job.id === "job-1" ? { options: [option("a", 4)], selectedOption: null } : { options: [], selectedOption: null });
    expect([...summarizeLinkedPartQuotes([item("job-1"), item("job-2")]).keys()]).toEqual(["job-1"]);
  });
});
