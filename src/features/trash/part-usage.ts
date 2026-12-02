// Which live assemblies and projects use each part. Assembly membership comes from the native
// conversion's reference_resolutions (resolved and dropped entries carry the part's jobId); project
// membership from the workspace's part-to-project map. Trashed assemblies and projects are not in the
// workspace lists, so they never count as a use.
import { parseReferenceResolutions } from "@/features/native-conversion/reference-report";

export type AssemblySource = { id: string; title: string; sourceJobFileId: string | null };
export type PartUse = { assemblyId: string; assemblyTitle: string };

export function buildAssemblyUsesByPartId(
  assemblies: readonly AssemblySource[],
  resolutionsBySourceFileId: ReadonlyMap<string, unknown>,
): ReadonlyMap<string, PartUse[]> {
  const uses = new Map<string, PartUse[]>();
  for (const assembly of assemblies) {
    if (!assembly.sourceJobFileId) continue;
    const seen = new Set<string>();
    const data = resolutionsBySourceFileId.get(assembly.sourceJobFileId);
    const raw = data && typeof data === "object" && !Array.isArray(data) ? (data as { reference_resolutions?: unknown }).reference_resolutions : data;
    for (const resolution of parseReferenceResolutions(raw)) {
      const partId = resolution.jobId;
      // A dropped file is still in the assembly, only left out of the exported configuration.
      if ((resolution.status !== "resolved" && resolution.status !== "dropped") || !partId) continue;
      if (partId === assembly.id || seen.has(partId)) continue;
      seen.add(partId);
      const list = uses.get(partId) ?? [];
      list.push({ assemblyId: assembly.id, assemblyTitle: assembly.title });
      uses.set(partId, list);
    }
  }
  return uses;
}

/** A part is Unused when no live assembly and no live project holds it. Hardware is not special-cased. */
export function isPartUnused(
  partId: string,
  assemblyUsesByPartId: ReadonlyMap<string, readonly PartUse[]>,
  projectIdsByJobId: ReadonlyMap<string, readonly string[]>,
): boolean {
  return (assemblyUsesByPartId.get(partId)?.length ?? 0) === 0 && (projectIdsByJobId.get(partId)?.length ?? 0) === 0;
}

/** "A", "A and B", "A, B and C". */
export function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** Missing conversion data means the absence of a known use is not evidence of no use. */
export function hasIncompleteAssemblyUsage(assemblies: readonly AssemblySource[], resolutions: ReadonlyMap<string, unknown>): boolean {
  return assemblies.some(({ sourceJobFileId }) => {
    const data = sourceJobFileId ? resolutions.get(sourceJobFileId) : null;
    const conversion = data && typeof data === "object" && !Array.isArray(data) ? data as { status?: unknown; missing_references?: unknown; reference_resolutions?: unknown } : null;
    const raw = conversion ? conversion.reference_resolutions : data;
    if (conversion && (conversion.status !== "succeeded" || !Array.isArray(conversion.missing_references) || conversion.missing_references.length > 0)) return true;
    if (!Array.isArray(raw) || (raw.length === 0 && !conversion)) return true;
    const parsed = parseReferenceResolutions(raw);
    return parsed.length !== raw.length || parsed.some((entry) =>
      (entry.status !== "resolved" && entry.status !== "dropped") || !entry.jobId,
    );
  });
}
