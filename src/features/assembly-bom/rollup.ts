import type { OcctNode, OcctReadResult } from "occt-import-js";
import { combineMetrics, meshMetrics, type MeshMetrics } from "./geometry";
import { findPartNumber } from "./catalog";
export type BomLine = { key: string; name: string; partNumber: string | null; configuration: string | null; quantityPerBuild: number; quantity: number; meshIndices: number[]; metrics: MeshMetrics | null };
export function productName(raw: string): { name: string; configuration: string | null } {
  const i = raw.lastIndexOf("_");
  const suffix = raw.slice(i + 1);
  return i > 0 && /^\S{1,40}$/.test(suffix) ? { name: raw.slice(0, i), configuration: suffix } : { name: raw, configuration: null };
}
export function rollupAssembly(result: OcctReadResult, buildQuantity = 1): BomLine[] {
  if (!Number.isInteger(buildQuantity) || buildQuantity < 1) throw new RangeError("buildQuantity must be an integer >= 1");
  const lines = new Map<string, BomLine>(); let unnamed = 0;
  const visit = (node: OcctNode): void => {
    if (!node.meshes.length) { node.children.forEach(visit); return; }
    const raw = node.name?.trim() || `Part ${++unnamed}`;
    const existing = lines.get(raw);
    if (existing) { existing.quantityPerBuild++; existing.quantity += buildQuantity; return; }
    const { name, configuration } = productName(raw);
    const meshes = node.meshes.map(i => result.meshes[i]).filter((m): m is NonNullable<typeof m> => Boolean(m));
    lines.set(raw, { key: raw, name, configuration, partNumber: findPartNumber(raw)?.partNumber ?? null, quantityPerBuild: 1, quantity: buildQuantity, meshIndices: [...node.meshes], metrics: meshes.length ? combineMetrics(meshes.map(meshMetrics)) : null });
  };
  visit(result.root);
  return [...lines.values()].sort((a, b) => a.name.localeCompare(b.name));
}
const normalize = (s: string): string => s.trim().toLowerCase().replace(/\s+/g, " ");
export function compareToReference(lines: BomLine[], reference: { name: string; quantity: number }[]): { matched: boolean; rows: { name: string; ours: number | null; reference: number | null; ok: boolean }[] } {
  const used = new Set<number>();
  const rows = reference.map(ref => {
    const target = normalize(ref.name);
    const index = lines.findIndex((line, i) => !used.has(i) && (normalize(line.name) === target || (line.partNumber && normalize(line.partNumber) === target) || normalize(productName(line.name).name) === target || normalize(line.name).startsWith(`${target}_`)));
    if (index < 0) return { name: ref.name, ours: null, reference: ref.quantity, ok: false };
    used.add(index); const ours = lines[index].quantityPerBuild;
    return { name: ref.name, ours, reference: ref.quantity, ok: ours === ref.quantity };
  });
  lines.forEach((line, i) => { if (!used.has(i)) rows.push({ name: line.name, ours: line.quantityPerBuild, reference: null, ok: false }); });
  return { matched: rows.every(row => row.ok), rows };
}
