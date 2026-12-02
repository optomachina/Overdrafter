import type { BomLine } from "@/features/assembly-viewer/assembly-tree";
import { referenceKey, type AssemblyReferenceReport } from "./reference-report";

const CAD_EXTENSION = /\.(sldprt|sldasm|step|stp)$/i;
/** A referenced file's name as a part name: the CAD extension is dropped. */
export const displayPartName = (name: string) => name.replace(CAD_EXTENSION, "");
/** STEP product names and referenced file names match case-insensitively, without the extension. */
const stepKey = (name: string) => displayPartName(name).trim().toLowerCase();

export type AssemblyBomRow = {
  key: string;
  name: string;
  jobId: string | null;
  inView: boolean;
  /** Instances in the exported configuration; null when neither the converter nor the STEP reported a count. */
  quantity: number | null;
};

/**
 * One row per unique referenced part: in view first, then dropped, then not found. Dropped rows count the
 * converter's instances; in-view rows count the STEP's leaf instances when the 3D viewer has parsed it.
 */
export function buildAssemblyBom(report: AssemblyReferenceReport, stepBom?: readonly BomLine[] | null): AssemblyBomRow[] {
  const stepCounts = new Map<string, number>();
  for (const line of stepBom ?? []) {
    stepCounts.set(stepKey(line.name), (stepCounts.get(stepKey(line.name)) ?? 0) + line.quantity);
  }
  const rows: AssemblyBomRow[] = [];
  const seen = new Set<string>();
  const add = (name: string, jobId: string | null, inView: boolean, quantity: number | null) => {
    const key = referenceKey(name);
    if (seen.has(key)) return;
    seen.add(key);
    rows.push({ key, name: displayPartName(name), jobId, inView, quantity });
  };
  for (const entry of report.found) add(entry.name, entry.jobId, true, stepCounts.get(stepKey(entry.name)) ?? null);
  for (const entry of report.dropped) add(entry.name, entry.jobId, false, entry.instances);
  for (const entry of [...report.missing, ...report.ambiguous]) add(entry.name, null, false, null);
  return rows;
}
