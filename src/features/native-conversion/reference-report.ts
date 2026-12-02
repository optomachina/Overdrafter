// Parses what the converter recorded about a native assembly's referenced files and turns it into one report.
// reference_resolutions (server, recorded while the runner resolves after its claim) is the primary source;
// missing_references (runner, recorded on completion) is what SOLIDWORKS actually failed to load. 'dropped' entries
// (runner, recorded before completion) are files SOLIDWORKS had but left out of the STEP in the exported configuration.
// See docs/native-cad-converter.md, "Reference resolution" and "Dropped references and the exported configuration".

export type ConversionStatus = "queued" | "claimed" | "succeeded" | "failed";
export type ReferenceTier = "project" | "owner";
export type DropReason = "suppressed" | "excluded" | "failed_load";
/** Owner-tier candidates carry no ids: the viewer may not be able to open the uploader's other jobs. */
export type ReferenceCandidate = { jobFileId: string | null; jobId: string | null; projectIds: string[]; fileName: string; createdAt: string };
export type ReferenceResolution = {
  name: string;
  status: "resolved" | "missing" | "ambiguous" | "dropped";
  tier: ReferenceTier | null;
  jobFileId: string | null;
  jobId: string | null;
  candidates: ReferenceCandidate[];
  /** Bare names of the files that reference this one; null when the converter did not record them. */
  referencedBy: string[] | null;
  /** Set only for 'dropped': why no instance was exported, and how many instances the configuration has. */
  reason: DropReason | null;
  instances: number | null;
};
export type ReferenceReportEntry = Omit<ReferenceResolution, "status" | "reason" | "instances"> & {
  /** Found in the owner's projects, but SOLIDWORKS still could not load it. */
  notLoaded: boolean;
};
/** A file SOLIDWORKS had but left out of the STEP, so it is not in the 3D view. */
export type DroppedReportEntry = Pick<ReferenceResolution, "name" | "tier" | "jobFileId" | "jobId" | "referencedBy"> & {
  reason: DropReason;
  instances: number;
};
export type AssemblyReferenceReport = {
  needed: number;
  found: ReferenceReportEntry[];
  missing: ReferenceReportEntry[];
  ambiguous: ReferenceReportEntry[];
  dropped: DroppedReportEntry[];
};
export type ReferenceConversion = {
  status: ConversionStatus;
  missing_references?: unknown;
  reference_resolutions?: unknown;
};

const MAX_ENTRIES = 4000;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value : null);
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => text(item) !== null) : [];
/** The runner records bare file names; tolerate a stored path by keeping its last segment. */
const baseName = (name: string) => name.split(/[\\/]/).pop()?.trim() ?? "";
export const referenceKey = (name: string) => baseName(name).toLowerCase();

function parseCandidate(value: unknown): ReferenceCandidate | null {
  if (!isRecord(value)) return null;
  const fileName = text(value.fileName);
  if (!fileName) return null;
  const jobFileId = text(value.jobFileId), jobId = text(value.jobId);
  // Ids only count as a pair; a half-identified candidate is shown without a link.
  const linked = jobFileId !== null && jobId !== null;
  return {
    jobFileId: linked ? jobFileId : null,
    jobId: linked ? jobId : null,
    fileName,
    projectIds: strings(value.projectIds),
    createdAt: text(value.createdAt) ?? "",
  };
}

const dropReasons = new Set<unknown>(["suppressed", "excluded", "failed_load"]);
const isInstanceCount = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 1;

function parseResolution(value: unknown): ReferenceResolution | null {
  if (!isRecord(value)) return null;
  const name = text(value.name);
  const status = value.status;
  if (!name || (status !== "resolved" && status !== "missing" && status !== "ambiguous" && status !== "dropped")) return null;
  const dropped = status === "dropped";
  // A dropped entry without a known reason or instance count is malformed, not a guess.
  if (dropped && (!dropReasons.has(value.reason) || !isInstanceCount(value.instances))) return null;
  const tier = value.tier === "project" || value.tier === "owner" ? value.tier : null;
  const candidates = Array.isArray(value.candidates)
    ? value.candidates.map(parseCandidate).filter((candidate): candidate is ReferenceCandidate => candidate !== null)
    : [];
  return {
    name: baseName(name),
    status,
    tier,
    jobFileId: text(value.jobFileId),
    jobId: text(value.jobId),
    candidates,
    referencedBy: Array.isArray(value.referencedBy) ? strings(value.referencedBy).map(baseName) : null,
    reason: dropped ? value.reason as DropReason : null,
    instances: dropped ? value.instances as number : null,
  };
}

/** Malformed entries are dropped; a later entry for the same name (case-insensitive) wins. Never throws. */
export function parseReferenceResolutions(value: unknown): ReferenceResolution[] {
  if (!Array.isArray(value)) return [];
  const byKey = new Map<string, ReferenceResolution>();
  for (const entry of value.slice(0, MAX_ENTRIES)) {
    const parsed = parseResolution(entry);
    if (!parsed) continue;
    const key = referenceKey(parsed.name);
    byKey.delete(key);
    byKey.set(key, parsed);
  }
  return [...byKey.values()];
}

/** Unique bare file names (case-insensitive); non-strings are dropped. Never throws. */
export function parseMissingReferences(value: unknown): string[] {
  const byKey = new Map<string, string>();
  for (const name of strings(Array.isArray(value) ? value.slice(0, MAX_ENTRIES) : [])) {
    const bare = baseName(name);
    if (bare && !byKey.has(referenceKey(bare))) byKey.set(referenceKey(bare), bare);
  }
  return [...byKey.values()];
}

const entry = ({ name, tier, jobFileId, jobId, candidates, referencedBy }: ReferenceResolution, notLoaded = false): ReferenceReportEntry =>
  ({ name, tier, jobFileId, jobId, candidates, referencedBy, notLoaded });
const missingOnly = (name: string): ReferenceReportEntry =>
  ({ name, tier: null, jobFileId: null, jobId: null, candidates: [], referencedBy: null, notLoaded: false });
const droppedEntry = ({ name, tier, jobFileId, jobId, referencedBy, reason, instances }: ReferenceResolution): DroppedReportEntry =>
  ({ name, tier, jobFileId, jobId, referencedBy, reason: reason as DropReason, instances: instances as number });

/**
 * reference_resolutions is the primary source. When it is empty (conversions finished before reference resolution
 * existed) the report falls back to missing_references. A resolved name that missing_references still lists stays
 * missing (the file was found but SOLIDWORKS could not load it). While a run is claimed, or after it failed, the
 * resolutions belong to that run and missing_references to an earlier one, so missing_references is only used as
 * the fallback. A dropped name is listed only as dropped: it has one entry in reference_resolutions, and the
 * missing_references fallback skips every recorded name.
 */
export function buildAssemblyReferenceReport(conversion: ReferenceConversion | null | undefined): AssemblyReferenceReport {
  const report: AssemblyReferenceReport = { needed: 0, found: [], missing: [], ambiguous: [], dropped: [] };
  if (!conversion) return report;
  const resolutions = parseReferenceResolutions(conversion.reference_resolutions);
  const missingNames = parseMissingReferences(conversion.missing_references);
  const sameRun = resolutions.length === 0 || (conversion.status !== "claimed" && conversion.status !== "failed");
  const notLoaded = new Set(sameRun ? missingNames.map(referenceKey) : []);
  for (const resolution of resolutions) {
    if (resolution.status === "dropped") report.dropped.push(droppedEntry(resolution));
    else if (resolution.status === "ambiguous") report.ambiguous.push(entry(resolution));
    else if (resolution.status === "missing") report.missing.push(entry(resolution));
    else if (notLoaded.has(referenceKey(resolution.name))) report.missing.push(entry(resolution, true));
    else report.found.push(entry(resolution));
  }
  if (sameRun) {
    const recorded = new Set(resolutions.map((resolution) => referenceKey(resolution.name)));
    for (const name of missingNames) if (!recorded.has(referenceKey(name))) report.missing.push(missingOnly(name));
  }
  report.needed = report.found.length + report.missing.length + report.ambiguous.length + report.dropped.length;
  return report;
}

export const isConversionInProgress = (status: ConversionStatus | null | undefined) => status === "queued" || status === "claimed";

/** The panel shows any recorded entry, and "Checking references…" while a run is queued or claimed. */
export const shouldShowReferenceReport = (status: ConversionStatus | null | undefined, report: AssemblyReferenceReport) =>
  report.needed > 0 || isConversionInProgress(status);
