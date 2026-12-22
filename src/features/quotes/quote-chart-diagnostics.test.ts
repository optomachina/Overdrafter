import { afterEach, describe, expect, it, vi } from "vitest";
import { logQuoteChartPointDiagnostics, logQuoteFetchDiagnostics } from "./quote-chart-diagnostics";

const key = "overdrafter.quoteChartDebug";
const counts = { rawQuoteRowCount: 6, rawOfferCount: 7, plottableOfferCount: 2, excludedOfferCount: 5 };
const data = {
  partId: "private-part",
  organizationId: "private-organization",
  quoteDataStatus: "available" as const,
  quoteDataMessage: "private message",
  rawQuoteRows: [{ raw_payload: { sourceText: "private note" } }],
  diagnostics: { ...counts, excludedOffers: [{ vendorKey: "private" }], excludedReasonCounts: [] },
  points: [{ x: 3, y: 12.34, key: "private-option" }],
  options: [{ quoteUrl: "https://example.invalid/private" }],
  pointCount: 1,
  optionCount: 1,
};

function watchConsole() {
  const start = vi.spyOn(console, "groupCollapsed").mockImplementation(() => {});
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const end = vi.spyOn(console, "groupEnd").mockImplementation(() => {});
  return { start, log, end };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  localStorage.removeItem(key);
});

describe("quote chart diagnostics", () => {
  it("only logs status and counts, even with extra fields on the input", () => {
    const { start, log, end } = watchConsole();
    localStorage.setItem(key, "true");
    logQuoteFetchDiagnostics(data);
    logQuoteChartPointDiagnostics(data);
    expect(start.mock.calls).toEqual([["[quote-chart] fetch"], ["[quote-chart] render"]]);
    expect(log.mock.calls).toStrictEqual([
      [{ quoteDataStatus: "available", ...counts }],
      [{ pointCount: 1, optionCount: 1 }],
    ]);
    expect(end).toHaveBeenCalledTimes(2);
  });

  it("stays silent without explicit opt-in or if storage is unavailable", () => {
    const { start, log, end } = watchConsole();
    logQuoteFetchDiagnostics(data);
    localStorage.setItem(key, "1");
    logQuoteChartPointDiagnostics(data);
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("denied"); });
    logQuoteFetchDiagnostics(data);
    logQuoteChartPointDiagnostics(data);
    expect(start).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
    expect(end).not.toHaveBeenCalled();
  });

  it("keeps zero counts visible in development without the storage flag", () => {
    const { log } = watchConsole();
    vi.stubEnv("DEV", true);
    vi.stubEnv("MODE", "development");
    logQuoteChartPointDiagnostics({ ...data, pointCount: 0, optionCount: 0 });
    expect(log.mock.calls).toStrictEqual([[{ pointCount: 0, optionCount: 0 }]]);
  });
});
