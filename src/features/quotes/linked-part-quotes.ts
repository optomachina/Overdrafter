import type { ClientQuoteWorkspaceItem } from "@/features/quotes/types";
import type { ClientQuoteSelectionOption } from "@/features/quotes/selection";
import { resolveClientVisibleWorkspaceQuoteSelection } from "@/features/quotes/sourcing-result";

/** One real quote price for a part, as the part page would show it. Never estimated. */
export type LinkedPartQuote = {
  unitPriceUsd: number;
  /** The option's own quoted total at `quotedQuantity`; null when the quote carries no usable total. Never unit × qty. */
  totalPriceUsd: number | null;
  /** "selected": the part's stored quote choice; "lowest": the cheapest of `optionCount` live options. */
  source: "selected" | "lowest";
  optionCount: number;
  /** The quantity the price was quoted at; null when the quote does not say. A price only holds at this quantity. */
  quotedQuantity: number | null;
};

const isPrice = (value: number) => Number.isFinite(value) && value > 0;
const quantityOf = (value: unknown) => (typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null);
const isAvailable = (option: ClientQuoteSelectionOption) => option.isSelectable && !option.excluded && isPrice(option.unitPriceUsd);
const toQuote = (option: ClientQuoteSelectionOption, source: LinkedPartQuote["source"], optionCount: number): LinkedPartQuote => ({
  unitPriceUsd: option.unitPriceUsd,
  totalPriceUsd: isPrice(option.totalPriceUsd) ? option.totalPriceUsd : null,
  source,
  optionCount,
  quotedQuantity: quantityOf(option.requestedQuantity),
});

/** The job's quote tables could not be read, so "no quote" would be a guess. */
export const isQuoteDataUnavailable = (item: ClientQuoteWorkspaceItem) => item.quoteDataStatus === "schema_unavailable";

/**
 * The selected quote option when the part has one, else the lowest unit price among options the buyer could
 * still select. Only options the part page shows are considered: published package options, else trusted, current
 * live offers (see resolveClientVisibleWorkspaceQuoteSelection). A part with no such option is left out, so callers
 * show it as needing a quote.
 */
export function summarizeLinkedPartQuote(item: ClientQuoteWorkspaceItem, now: Date = new Date()): LinkedPartQuote | null {
  if (isQuoteDataUnavailable(item)) return null;
  const { options, selectedOption } = resolveClientVisibleWorkspaceQuoteSelection(item, now);
  const available = options.filter(isAvailable);
  if (selectedOption && isAvailable(selectedOption)) return toQuote(selectedOption, "selected", available.length);
  if (available.length === 0) return null;
  const lowest = available.reduce((best, option) => (option.unitPriceUsd < best.unitPriceUsd ? option : best));
  return toQuote(lowest, "lowest", available.length);
}

export function summarizeLinkedPartQuotes(items: readonly ClientQuoteWorkspaceItem[], now: Date = new Date()): Map<string, LinkedPartQuote> {
  const quotes = new Map<string, LinkedPartQuote>();
  for (const item of items) {
    const quote = summarizeLinkedPartQuote(item, now);
    if (quote) quotes.set(item.job.id, quote);
  }
  return quotes;
}

/** Jobs whose quote data could not be read: shown as unavailable rather than as needing a quote. */
export function unavailableQuoteJobIds(items: readonly ClientQuoteWorkspaceItem[]): Set<string> {
  return new Set(items.filter(isQuoteDataUnavailable).map((item) => item.job.id));
}
