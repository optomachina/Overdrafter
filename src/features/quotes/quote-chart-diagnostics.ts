import type { QuoteDataStatus, QuoteDiagnostics } from "@/features/quotes/types";

const QUOTE_CHART_DEBUG_STORAGE_KEY = "overdrafter.quoteChartDebug";

function isQuoteChartDebugEnabled(): boolean {
  if (import.meta.env.DEV && import.meta.env.MODE !== "test") {
    return true;
  }

  if (typeof window === "undefined") {
    return false;
  }

  try {
    return window.localStorage.getItem(QUOTE_CHART_DEBUG_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export function logQuoteFetchDiagnostics(input: {
  quoteDataStatus: QuoteDataStatus;
  diagnostics: Pick<QuoteDiagnostics,
    "rawQuoteRowCount" | "rawOfferCount" | "plottableOfferCount" | "excludedOfferCount"
  >;
}): void {
  if (!isQuoteChartDebugEnabled()) {
    return;
  }

  // Full diagnostics can include supplier details. Keep this projection explicit.
  console.groupCollapsed("[quote-chart] fetch");
  console.log({
    quoteDataStatus: input.quoteDataStatus,
    rawQuoteRowCount: input.diagnostics.rawQuoteRowCount,
    rawOfferCount: input.diagnostics.rawOfferCount,
    plottableOfferCount: input.diagnostics.plottableOfferCount,
    excludedOfferCount: input.diagnostics.excludedOfferCount,
  });
  console.groupEnd();
}

export function logQuoteChartPointDiagnostics(input: {
  pointCount: number;
  optionCount: number;
}): void {
  if (!isQuoteChartDebugEnabled()) {
    return;
  }

  console.groupCollapsed("[quote-chart] render");
  console.log({ pointCount: input.pointCount, optionCount: input.optionCount });
  console.groupEnd();
}
