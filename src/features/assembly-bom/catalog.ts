import type { BomLine } from "./rollup";
export type CatalogMatch = { vendor: "mcmaster" | "misumi"; partNumber: string; url: string; confidence: "high" | "medium"; unitPriceUsd: number | null; priceSource: string | null; priceAsOf: string | null; needsReview: boolean; reason: string };
export function findPartNumber(name: string): Pick<CatalogMatch, "vendor" | "partNumber" | "confidence"> | null {
  const mc = name.match(/(?:^|[^A-Za-z0-9])(\d{4,5}[A-Z]\d{1,4})(?=$|[^A-Za-z0-9])/);
  if (mc) return { vendor: "mcmaster", partNumber: mc[1], confidence: "high" };
  const misumi = name.match(/(?:^|[^A-Za-z0-9])([A-Z]{2,6}\d*(?:-\d+)+|HBLFSN\d+)(?=$|[^A-Za-z0-9])/);
  return misumi ? { vendor: "misumi", partNumber: misumi[1], confidence: "medium" } : null;
}
export const PRICE_SNAPSHOT: Record<string, { unitPriceUsd: number; source: string; asOf: string }> = {};
export function matchCatalog(line: Pick<BomLine, "name">): CatalogMatch | null {
  const match = findPartNumber(line.name);
  if (!match) return null;
  const price = PRICE_SNAPSHOT[match.partNumber];
  return { ...match, url: match.vendor === "mcmaster" ? `https://www.mcmaster.com/${match.partNumber}/` : `https://us.misumi-ec.com/vona2/result/?Keyword=${encodeURIComponent(match.partNumber)}`, unitPriceUsd: price?.unitPriceUsd ?? null, priceSource: price?.source ?? null, priceAsOf: price?.asOf ?? null, needsReview: match.confidence !== "high" || !price, reason: !price ? "Catalog price not on file" : match.confidence !== "high" ? "Confirm catalog match" : "Catalog match and price on file" };
}
