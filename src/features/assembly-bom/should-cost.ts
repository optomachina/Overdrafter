import type { BomLine } from "./rollup";
import { cylinderDimensions, type Process } from "./classify";
export type Material = { key: string; label: string; densityGPerCm3: number; usdPerKg: number; mrrCm3PerMin: number };
// Density, raw material prices, and removal rates are rough estimating heuristics.
export const MATERIALS: Record<string, Material> = Object.fromEntries([
  ["aluminum_6061", "Aluminum 6061", 2.70, 6.5, 30], ["aluminum_5052", "Aluminum 5052 sheet", 2.68, 7, 30], ["steel_1018", "Steel 1018", 7.87, 2.5, 8], ["stainless_304", "Stainless 304", 8, 7, 4], ["hdpe", "HDPE", 0.95, 5, 60], ["nylon", "Nylon", 1.14, 9, 50], ["acetal", "Acetal", 1.41, 9, 50], ["abs", "ABS", 1.05, 6, 55],
].map(([key, label, densityGPerCm3, usdPerKg, mrrCm3PerMin]) => [key, { key, label, densityGPerCm3, usdPerKg, mrrCm3PerMin }])) as Record<string, Material>;
export function guessMaterial(name: string, process: Process | null = null): Material {
  const rules: [RegExp, string][] = [[/\bhdpe\b/i, "hdpe"], [/\bnylon\b/i, "nylon"], [/\b(delrin|acetal|pom)\b/i, "acetal"], [/\babs\b/i, "abs"], [/\b(stainless|304|316)\b/i, "stainless_304"], [/\b(steel|1018|a36|ts)\b|\bts\s?\d/i, "steel_1018"], [/\b(aluminum|aluminium|6061|al)\b/i, "aluminum_6061"]];
  return MATERIALS[rules.find(([pattern]) => pattern.test(name))?.[1] ?? (process === "sheet_metal" ? "aluminum_5052" : "aluminum_6061")];
}
export type ShouldCost = { process: Process; material: string; stock: { kind: "plate" | "bar" | "rod" | "sheet"; dimsMm: [number, number, number] }; stockMassKg: number; machiningMinutes: number; setupMinutes: number; byQuantity: { quantity: number; unitUsd: number }[]; assumptions: string[] };
export function shouldCost(line: BomLine, process: Process, quantities = [1, 10, 100], rates = { shopUsdPerHour: 90, setupMinutes: 45, materialMarkup: 1.3, margin: 1.25 }): ShouldCost | null {
  const m = line.metrics; if (!m) return null;
  const material = guessMaterial(line.name, process), dims = m.dims;
  let stock: ShouldCost["stock"], stockVolume: number, machiningMinutes: number, setupMinutes = rates.setupMinutes;
  const assumptions = ["Dimensions and mesh measurements are in millimeters.", "Material, density, price and removal rates are estimates.", "Stock material includes markup and total cost includes margin."];
  if (process === "sheet_metal") {
    const t = m.area > 0 ? 2 * m.volume / m.area : 0, blankArea = m.area / 2 * 1.15;
    stock = { kind: "sheet", dimsMm: [blankArea > 0 ? Math.sqrt(blankArea) : 0, blankArea > 0 ? Math.sqrt(blankArea) : 0, t] };
    // Formed parts (taller than a flat blank) are assumed to have four bends, like a tray or box.
    const bends = dims[2] > 5 * t ? 4 : 0, cutLengthMm = 4 * Math.sqrt(blankArea) * 1.5;
    stockVolume = blankArea * t; machiningMinutes = 3 + cutLengthMm / 2000 + bends * 1.5; setupMinutes = 30 + bends * 10;
    assumptions.push("Sheet blank uses half the surface area plus 15% nesting; thickness is 2 × volume / area.",
      "Laser cutting runs 2000 mm/min over 1.5 times the blank perimeter, plus 3 minutes handling.",
      `Bends are not measured: ${bends} assumed at 1.5 minutes each plus 10 minutes setup each; base setup 30 minutes.`);
  } else if (process === "weldment") {
    // Tube or bar stock bought by weight; fabrication time is a flat cut/fit/weld allowance.
    stock = { kind: "bar", dimsMm: [...dims] as [number, number, number] }; stockVolume = m.volume * 1.1;
    machiningMinutes = 90; setupMinutes = 60;
    assumptions.push("Weldment stock is part volume plus 10% drop; cut, fit and weld take 90 minutes with 60 minutes setup.");
  } else {
    if (process === "turned") {
      const cylinder = cylinderDimensions(dims) ?? { d: dims[1], length: dims[0] };
      const d = cylinder.d + 3, length = cylinder.length + 6;
      stock = { kind: "rod", dimsMm: [length, d, d] }; stockVolume = Math.PI / 4 * d * d * length;
      assumptions.push("Rod diameter includes 3 mm allowance and length includes 6 mm; turning removes material at 1.5 times the baseline rate.");
    } else {
      // Thin plates are cut from plate stock at (about) their thickness; everything else gets 3 mm per side.
      const stockDims = [dims[0] + 6, dims[1] + 6, dims[2] <= 13 ? dims[2] + 0.5 : dims[2] + 6] as [number, number, number];
      stock = { kind: dims[0] >= 3 * dims[1] ? "bar" : "plate", dimsMm: stockDims }; stockVolume = stockDims[0] * stockDims[1] * stockDims[2];
      assumptions.push(dims[2] <= 13 ? "Plate stock at part thickness plus 0.5 mm, 3 mm allowance around the outline." : "Milled stock has 3 mm allowance on every side.");
    }
    machiningMinutes = Math.max(0, stockVolume - m.volume) / 1000 / (material.mrrCm3PerMin * (process === "turned" ? 1.5 : 1)) + m.area / 10000 + 5;
    assumptions.push("Finishing uses 10 minutes per 1000 cm² and handling takes 5 minutes.");
  }
  const stockMassKg = stockVolume / 1000 * material.densityGPerCm3 / 1000;
  return { process, material: material.key, stock, stockMassKg, machiningMinutes, setupMinutes, byQuantity: quantities.map(quantity => ({ quantity, unitUsd: Math.round(((setupMinutes * rates.shopUsdPerHour / 60 / quantity + machiningMinutes * rates.shopUsdPerHour / 60 + stockMassKg * material.usdPerKg * rates.materialMarkup) * rates.margin) * 100) / 100 })), assumptions };
}
