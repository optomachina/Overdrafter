import type { ClientQuoteWorkspaceItem } from "@/features/quotes/types";
import { resolveWorkspaceQuoteSelection } from "@/features/quotes/sourcing-result";

/** One real quote price for a part, as the part page would show it. Never estimated. */
export type LinkedPartQuote = {
  unitPriceUsd: number;
  /** "selected": the part's stored quote choice; "lowest": the cheapest of `optionCount` live options. */
  source: "selected" | "lowest";
  optionCount: number;
  /** The quantity the price was quoted at; null when the quote does not say. A unit price only holds at this quantity. */
  quotedQuantity: number | null;
};

const isPrice = (value: number) => Number.isFinite(value) && value > 0;
const quantityOf = (value: unknown) => (typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null);

/**
 * The selected quote option when the part has one, else the lowest unit price among options the buyer could
 * still select. A part with no such option is left out, so callers show it as needing a quote.
 */
export function summarizeLinkedPartQuote(item: ClientQuoteWorkspaceItem): LinkedPartQuote | null {
  const { options, selectedOption } = resolveWorkspaceQuoteSelection(item);
  const available = options.filter((option) => option.isSelectable && !option.excluded && isPrice(option.unitPriceUsd));
  if (selectedOption && isPrice(selectedOption.unitPriceUsd)) {
    return {
      unitPriceUsd: selectedOption.unitPriceUsd,
      source: "selected",
      optionCount: available.length,
      quotedQuantity: quantityOf(selectedOption.requestedQuantity),
    };
  }
  if (available.length === 0) return null;
  const lowest = available.reduce((best, option) => (option.unitPriceUsd < best.unitPriceUsd ? option : best));
  return {
    unitPriceUsd: lowest.unitPriceUsd,
    source: "lowest",
    optionCount: available.length,
    quotedQuantity: quantityOf(lowest.requestedQuantity),
  };
}

export function summarizeLinkedPartQuotes(items: readonly ClientQuoteWorkspaceItem[]): Map<string, LinkedPartQuote> {
  const quotes = new Map<string, LinkedPartQuote>();
  for (const item of items) {
    const quote = summarizeLinkedPartQuote(item);
    if (quote) quotes.set(item.job.id, quote);
  }
  return quotes;
}
