import type { OcctReadResult } from "occt-import-js";
import { rollupAssembly, type BomLine } from "./rollup";
import { classifyLine } from "./classify";
import { matchCatalog, type CatalogMatch } from "./catalog";
import { shouldCost, type ShouldCost } from "./should-cost";
import { bomFlags, type BomFlag } from "./flags";
export type CostedBomLine = BomLine & { classification: ReturnType<typeof classifyLine>; catalog: CatalogMatch | null; shouldCost: ShouldCost | null };
export function buildCostedBom(result: OcctReadResult, buildQuantity = 1): { lines: CostedBomLine[]; flags: BomFlag[]; totals: { hardwareUsdPerBuild: number | null; shouldCostUsdPerBuildAtQty: { quantity: number; usd: number }[] } } {
  const lines = rollupAssembly(result, buildQuantity).map(line => {
    const classification = classifyLine(line);
    return { ...line, classification, catalog: matchCatalog(line), shouldCost: classification.class === "make" && classification.process ? shouldCost(line, classification.process) : null };
  });
  const hardware = lines.filter(l => l.classification.class === "hardware");
  const hardwareUsdPerBuild = hardware.every(l => l.catalog?.unitPriceUsd != null) ? hardware.reduce((sum, l) => sum + l.catalog!.unitPriceUsd! * l.quantityPerBuild, 0) : null;
  const shouldCostUsdPerBuildAtQty = [1, 10, 100].map((quantity, i) => ({ quantity, usd: Math.round(lines.reduce((sum, l) => sum + (l.shouldCost?.byQuantity[i].unitUsd ?? 0) * l.quantityPerBuild, 0) * 100) / 100 }));
  return { lines, flags: bomFlags(lines, Object.fromEntries(lines.map(l => [l.key, l.classification]))), totals: { hardwareUsdPerBuild, shouldCostUsdPerBuildAtQty } };
}
