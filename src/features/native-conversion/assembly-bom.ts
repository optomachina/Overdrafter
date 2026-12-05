import type { BomLine } from "@/features/assembly-viewer/assembly-tree";
import { referenceKey, type AssemblyReferenceReport, type ConversionStatus, type DropReason } from "./reference-report";

const CAD_EXTENSION = /\.(sldprt|sldasm|step|stp)$/i;
/** A referenced file's name as a part name: the CAD extension is dropped. */
export const displayPartName = (name: string) => name.replace(CAD_EXTENSION, "");
/** STEP product names and referenced file names match case-insensitively, without the extension. */
const stepKey = (name: string) => displayPartName(name).trim().toLowerCase();

/**
 * "in_view": evidence says it is in the exported STEP; "unknown": resolved, but nothing confirms it was exported;
 * "dropped": left out of the exported configuration; "not_found": missing or ambiguous.
 */
export type AssemblyPartState = "in_view" | "unknown" | "dropped" | "not_found";

/**
 * How far the report can say which resolved files were exported.
 * "reported": the run succeeded and the runner recorded its export check (an exported configuration or dropped
 * entries), so every resolved file it did not drop was exported. "not_reported": the run succeeded but recorded no
 * export check (an older runner). "incomplete": the run is queued, claimed or failed, so the report may be partial.
 */
export type ExportReportState = "reported" | "not_reported" | "incomplete";

export function exportReportState(
  conversion: Readonly<{ status: ConversionStatus; exportedConfiguration: string | null }>,
  report: AssemblyReferenceReport,
): ExportReportState {
  if (conversion.status !== "succeeded") return "incomplete";
  return conversion.exportedConfiguration !== null || report.dropped.length > 0 ? "reported" : "not_reported";
}

export type AssemblyBomRow = {
  key: string;
  name: string;
  jobId: string | null;
  state: AssemblyPartState;
  inView: boolean;
  /** Instances in the exported configuration; null when neither the converter nor the STEP reported a count. */
  quantity: number | null;
};

const stepCountsOf = (stepBom: readonly BomLine[] | null | undefined) => {
  const counts = new Map<string, number>();
  for (const line of stepBom ?? []) counts.set(stepKey(line.name), (counts.get(stepKey(line.name)) ?? 0) + line.quantity);
  return counts;
};

/** A resolved file is in view only with evidence: the runner's export check, or its instances in the parsed STEP. */
const resolvedState = (name: string, exportReport: ExportReportState, stepCounts: ReadonlyMap<string, number>): AssemblyPartState =>
  exportReport === "reported" || (stepCounts.get(stepKey(name)) ?? 0) > 0 ? "in_view" : "unknown";

/**
 * One row per unique referenced part: resolved first, then dropped, then not found. Dropped rows count the
 * converter's instances; in-view rows count the STEP's leaf instances when the 3D viewer has parsed it. A resolved
 * part without export evidence is "unknown" and has no quantity. stepBom must belong to this succeeded run
 * (stepBomForConversion).
 */
export function buildAssemblyBom(
  report: AssemblyReferenceReport,
  stepBom?: readonly BomLine[] | null,
  exportReport: ExportReportState = "not_reported",
): AssemblyBomRow[] {
  const stepCounts = stepCountsOf(stepBom);
  const rows: AssemblyBomRow[] = [];
  const seen = new Set<string>();
  const add = (name: string, jobId: string | null, state: AssemblyPartState, quantity: number | null) => {
    const key = referenceKey(name);
    if (seen.has(key)) return;
    seen.add(key);
    rows.push({ key, name: displayPartName(name), jobId, state, inView: state === "in_view", quantity });
  };
  for (const entry of report.found) {
    const state = resolvedState(entry.name, exportReport, stepCounts);
    add(entry.name, entry.jobId, state, state === "in_view" ? stepCounts.get(stepKey(entry.name)) ?? null : null);
  }
  for (const entry of report.dropped) add(entry.name, entry.jobId, "dropped", entry.instances);
  for (const entry of [...report.missing, ...report.ambiguous]) add(entry.name, null, "not_found", null);
  return rows;
}

/** The 3D viewer's STEP counts, tagged with the converted STEP (job file) they were read from. */
export type KeyedStepBom = Readonly<{ outputJobFileId: string; bom: readonly BomLine[] }>;

/**
 * STEP counts only describe the reference report of the run that produced that STEP. A reconversion writes a new
 * output file, and while a run is queued, claimed or failed the report may belong to a different run than the STEP
 * on screen, so counts from any other output, or outside a succeeded run, are discarded rather than combined.
 */
export function stepBomForConversion(
  keyed: KeyedStepBom | null | undefined,
  conversion: Readonly<{ status: ConversionStatus; output_job_file_id: string | null }> | null | undefined,
): readonly BomLine[] | null {
  if (!keyed || !conversion || conversion.status !== "succeeded" || !conversion.output_job_file_id) return null;
  return keyed.outputJobFileId === conversion.output_job_file_id ? keyed.bom : null;
}

export type AssemblyTreeNode = {
  /** Unique per position in the tree: a part used by two subassemblies appears under both. */
  id: string;
  key: string;
  name: string;
  jobId: string | null;
  state: AssemblyPartState;
  dropReason: DropReason | null;
  children: AssemblyTreeNode[];
};

type TreeEntry = Omit<AssemblyTreeNode, "id" | "children"> & { parents: string[] | null };

/**
 * Nests each referenced file under the referenced subassemblies that reference it (referencedBy). An entry is top
 * level when it has no recorded parents, or when any parent is not itself in the report (the root assembly, or a
 * parent the converter did not record). States follow buildAssemblyBom. A cycle is cut where it would repeat an ancestor, and an entry reachable only
 * through a cycle falls back to top level, so every entry appears at least once.
 */
export function buildAssemblyPartTree(
  report: AssemblyReferenceReport,
  stepBom?: readonly BomLine[] | null,
  exportReport: ExportReportState = "not_reported",
): AssemblyTreeNode[] {
  const stepCounts = stepCountsOf(stepBom);
  const entries = new Map<string, TreeEntry>();
  const add = (name: string, jobId: string | null, state: AssemblyPartState, dropReason: DropReason | null, referencedBy: string[] | null) => {
    const key = referenceKey(name);
    if (entries.has(key)) return;
    entries.set(key, { key, name: displayPartName(name), jobId, state, dropReason, parents: referencedBy?.map(referenceKey) ?? null });
  };
  for (const entry of report.found) add(entry.name, entry.jobId, resolvedState(entry.name, exportReport, stepCounts), null, entry.referencedBy);
  for (const entry of report.dropped) add(entry.name, entry.jobId, "dropped", entry.reason, entry.referencedBy);
  for (const entry of [...report.missing, ...report.ambiguous]) add(entry.name, null, "not_found", null, entry.referencedBy);

  const childrenOf = new Map<string, string[]>();
  const roots: string[] = [];
  for (const entry of entries.values()) {
    const parents = (entry.parents ?? []).filter((parent) => parent !== entry.key);
    const known = [...new Set(parents.filter((parent) => entries.has(parent)))];
    if (parents.length === 0 || known.length < parents.length) roots.push(entry.key);
    for (const parent of known) childrenOf.set(parent, [...(childrenOf.get(parent) ?? []), entry.key]);
  }

  const placed = new Set<string>();
  const build = (key: string, path: readonly string[]): AssemblyTreeNode => {
    placed.add(key);
    const { name, jobId, state, dropReason } = entries.get(key) as TreeEntry;
    const ancestors = [...path, key];
    const children = (childrenOf.get(key) ?? []).filter((child) => !ancestors.includes(child)).map((child) => build(child, ancestors));
    return { id: ancestors.join("/"), key, name, jobId, state, dropReason, children };
  };
  const tree = roots.map((key) => build(key, []));
  for (const key of entries.keys()) if (!placed.has(key)) tree.push(build(key, []));
  return tree;
}
