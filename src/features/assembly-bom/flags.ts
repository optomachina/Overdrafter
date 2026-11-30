import type { BomLine } from "./rollup";
import { cylinderDimensions, type classifyLine } from "./classify";
export type BomFlag = { kind: "consolidate" | "stock_swap"; keys: string[]; message: string };
const rods: [number, string][] = [[1/8, "1/8 in"], [3/16, "3/16 in"], [1/4, "1/4 in"], [5/16, "5/16 in"], [3/8, "3/8 in"], [1/2, "1/2 in"], [5/8, "5/8 in"], [3/4, "3/4 in"], [1, "1 in"]].map(([n, s]) => [(n as number) * 25.4, s as string]);
rods.push(...[3, 4, 5, 6, 8, 10, 12, 16, 20, 25].map(n => [n, `${n} mm`] as [number, string]));
const bars: [number, string][] = [[12.7, "1/2 in"], [19.05, "3/4 in"], [25.4, "1 in"], [38.1, "1.5 in"], [50.8, "2 in"], ...[10, 15, 20, 25, 30, 40].map(n => [n, `${n} mm`] as [number, string])];
const close = (a: number, b: number): boolean => Math.abs(a - b) <= 0.01 * Math.max(a, b);
const nearest = (size: number, options: [number, string][]): string | undefined => options.filter(([n]) => Math.abs(n - size) <= 0.3).sort((a, b) => Math.abs(a[0] - size) - Math.abs(b[0] - size))[0]?.[1];
export function bomFlags(lines: BomLine[], classes: Record<string, ReturnType<typeof classifyLine>>): BomFlag[] {
  const flags: BomFlag[] = [], makes = lines.filter(l => classes[l.key]?.class === "make" && l.metrics);
  for (let i = 0; i < makes.length; i++) for (let j = i + 1; j < makes.length; j++) {
    const a = makes[i].metrics!, b = makes[j].metrics!;
    if (close(a.volume, b.volume) && a.dims.every((d, k) => close(d, b.dims[k]))) flags.push({ kind: "consolidate", keys: [makes[i].key, makes[j].key], message: "Similar geometry may be the same part" });
  }
  for (const line of makes) {
    const m = line.metrics!, classification = classes[line.key];
    if (classification.process === "turned") {
      const cylinder = cylinderDimensions(m.dims); const size = cylinder && nearest(cylinder.d, rods);
      if (size) flags.push({ kind: "stock_swap", keys: [line.key], message: `Cut from ${size} rod stock` });
      if (/(?:\b(?:1-4-20|8-32|10-24)\b|\bM(?:[3-9]|1[0-2])\b)/i.test(line.name)) flags.push({ kind: "stock_swap", keys: [line.key], message: "Consider a catalog threaded rod/standoff instead of a machined part" });
    } else if (classification.process === "milled") {
      const [, a, b] = m.dims, size = nearest((a + b) / 2, bars);
      if (size && Math.abs(a - b) <= 0.3 && m.volume >= 0.9 * m.dims[0] * a * b) flags.push({ kind: "stock_swap", keys: [line.key], message: `Cut from ${size} bar stock` });
    }
  }
  return flags;
}
