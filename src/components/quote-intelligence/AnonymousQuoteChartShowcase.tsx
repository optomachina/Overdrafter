import { Component, lazy, Suspense, useEffect, useRef, useState } from "react";
import type { ErrorInfo, ReactNode } from "react";
import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  anonymousHomeDefaultQuote,
  anonymousHomeExamplePart,
  anonymousHomeExampleQuotes,
  anonymousHomeFastestQuote,
  anonymousHomeLowestPriceQuote,
} from "@/components/quote-intelligence/anonymous-home-example";
import { formatCurrency } from "@/features/quotes/utils";
import { cn } from "@/lib/utils";

const ClientQuoteComparisonChart = lazy(() =>
  import("@/components/quotes/ClientQuoteComparisonChart").then((module) => ({
    default: module.ClientQuoteComparisonChart,
  })),
);

type AnonymousQuoteChartShowcaseProps = {
  readonly selection: typeof anonymousHomeDefaultQuote;
  readonly onSelect: (quote: typeof anonymousHomeDefaultQuote) => void;
  readonly onGetStarted: () => void;
};

type QuoteChartErrorBoundaryProps = {
  children: ReactNode;
};

type QuoteChartErrorBoundaryState = {
  hasError: boolean;
};

class QuoteChartErrorBoundary extends Component<QuoteChartErrorBoundaryProps, QuoteChartErrorBoundaryState> {
  state: QuoteChartErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): QuoteChartErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Anonymous quote comparison chart failed to load", error, info.componentStack);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex h-[320px] items-center justify-center border border-ws-border-subtle bg-ws-inset px-6 text-center sm:h-[420px]">
          <p className="max-w-sm text-[13px] leading-[1.6] text-muted-foreground">
            The interactive chart is temporarily unavailable. You can still compare and select every illustrative
            option below.
          </p>
        </div>
      );
    }

    return this.props.children;
  }
}

export function AnonymousQuoteChartShowcase({ onGetStarted, selection, onSelect }: AnonymousQuoteChartShowcaseProps) {
  const selectedKey = selection.key;
  const [pointerKey, setPointerKey] = useState<string | null>(null);
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const previewKey = pointerKey ?? focusedKey;
  const [shouldLoadChart, setShouldLoadChart] = useState(false);
  const chartHostRef = useRef<HTMLDivElement>(null);
  const activeQuote = anonymousHomeExampleQuotes.find((quote) => quote.key === previewKey) ?? selection;
  const isPreviewing = activeQuote.key !== selectedKey;
  const savingsVersusFastest = anonymousHomeFastestQuote.totalPriceUsd - activeQuote.totalPriceUsd;
  const daysFasterThanLowest =
    anonymousHomeLowestPriceQuote.leadTimeBusinessDays - activeQuote.leadTimeBusinessDays;

  useEffect(() => {
    const chartHost = chartHostRef.current;
    if (!chartHost) {
      return;
    }

    if (typeof IntersectionObserver === "undefined") {
      setShouldLoadChart(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setShouldLoadChart(true);
          observer.disconnect();
        }
      },
      { rootMargin: "320px" },
    );

    observer.observe(chartHost);
    return () => observer.disconnect();
  }, []);

  return (
    <section id="comparison" className="border-t border-border pt-8" aria-labelledby="quote-chart-showcase-heading">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="ws-section-label">Illustrative beta comparison · sample data</p>
          <h2 id="quote-chart-showcase-heading" className="mt-3 font-display text-2xl font-bold leading-tight tracking-tight sm:text-3xl">
            Multiple quotes. One obvious tradeoff.
          </h2>
        </div>
        <p className="text-sm text-muted-foreground">Select a point or supplier to compare.</p>
      </div>

      <div className="mt-6 border border-border bg-card">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3 font-mono text-xs sm:px-6">
          <span>{anonymousHomeExamplePart.partNumber} · {anonymousHomeExamplePart.revision} · {anonymousHomeExamplePart.requestedQuantity} pcs</span>
          <span className="text-muted-foreground">Sample prices · not live quotes</span>
        </div>
        <div className="grid lg:grid-cols-[1.25fr_1fr]">
          <div className="min-w-0 py-2 sm:p-4">
            <div ref={chartHostRef}>
              {shouldLoadChart ? (
                <QuoteChartErrorBoundary>
                  <Suspense fallback={<div className="h-[320px] bg-ws-inset sm:h-[420px]" />}>
                    <ClientQuoteComparisonChart
                      options={anonymousHomeExampleQuotes}
                      selectedKey={selectedKey}
                      hoveredKey={previewKey}
                      partId="homepage-example"
                      diagnosticsEnabled={false}
                      colorMode="monochrome"
                      onSelect={onSelect}
                      onHover={setPointerKey}
                    />
                  </Suspense>
                </QuoteChartErrorBoundary>
              ) : (
                <div className="h-[320px] bg-ws-inset sm:h-[420px]" aria-hidden="true" />
              )}
            </div>
          </div>

          <div className="flex flex-col border-t border-border lg:border-l lg:border-t-0">
            <div className="grid grid-cols-[1fr_56px_80px] gap-1 border-b border-border px-3 py-3 font-mono text-[11px] uppercase tracking-wider text-muted-foreground sm:px-6">
              <span>Supplier</span>
              <span className="text-right">Days</span>
              <span className="text-right">Total</span>
            </div>
            {anonymousHomeExampleQuotes.map((quote) => {
              const isSelected = quote.key === selectedKey;
              return (
                <button
                  key={quote.key}
                  type="button"
                  aria-label={`Select ${quote.supplier} example`}
                  aria-describedby={`offer-${quote.key}`}
                  aria-pressed={isSelected}
                  className={cn(
                    "grid min-h-14 flex-1 grid-cols-[1fr_56px_80px] items-center gap-1 border-b border-border px-3 text-left text-xs last:border-b-0 hover:bg-accent focus-visible:outline-offset-[-3px] sm:px-6 sm:text-sm",
                    isSelected && "bg-accent font-semibold",
                  )}
                  onClick={() => onSelect(quote)}
                  onFocus={() => setFocusedKey(quote.key)}
                  onBlur={() => setFocusedKey(null)}
                  onMouseEnter={() => setPointerKey(quote.key)}
                  onMouseLeave={() => setPointerKey(null)}
                >
                  <span className="flex items-center gap-2">
                    {isSelected && <Check aria-hidden="true" className="size-4 shrink-0 text-paper-red" />}
                    {quote.supplier}
                  </span>
                  <span id={`offer-${quote.key}`} className="contents font-mono">
                    <span className="text-right">{quote.leadTimeBusinessDays}<span className="sr-only"> working days, </span></span>
                    <span className="text-right">{formatCurrency(quote.totalPriceUsd)}</span>
                  </span>
                </button>
              );
            })}
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-5 border-t border-border p-4 sm:p-6">
          <div aria-live="polite" aria-atomic="true" className="flex flex-wrap items-center gap-x-12 gap-y-3">
            <div>
              <p className="ws-section-label">{isPreviewing ? "Previewing example" : "Selected example"}</p>
              <h3 className="mt-2 text-lg font-semibold">{activeQuote.supplier}</h3>
              <p className="mt-1 font-mono text-sm">
                {formatCurrency(activeQuote.totalPriceUsd)} · <span>{activeQuote.leadTimeBusinessDays} working days</span>
              </p>
            </div>
            <div className="space-y-1 text-sm text-muted-foreground">
              <p>{savingsVersusFastest ? `${formatCurrency(savingsVersusFastest)} less than the fastest option` : "Fastest example"}</p>
              <p>{daysFasterThanLowest ? `${daysFasterThanLowest} working days faster than the lowest price option` : "Lowest price"}</p>
            </div>
          </div>
          <Button type="button" className="min-h-11" onClick={onGetStarted}>Compare your quotes</Button>
        </div>
      </div>
    </section>
  );
}
