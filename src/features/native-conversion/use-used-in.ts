import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { parseReferenceResolutions } from "./reference-report";
import { parseExportedConfiguration } from "./use-native-conversion";

/** One assembly whose native conversion references the part. */
export type UsedInAssembly = {
  jobId: string;
  name: string;
  configuration: string | null;
  /** Set only when the reference entry recorded it (dropped entries carry the configuration's instance count). */
  instances: number | null;
  dropped: boolean;
};

/** A conversion row that references the part, before the viewer's readable job names are applied. */
export type UsedInConversion = Omit<UsedInAssembly, "name">;

export const usedInQueryKey = (jobId: string | null) => ["native-conversion-used-in", jobId] as const;
export const USED_IN_COLUMNS = "job_id, exported_configuration, reference_resolutions";
/** For a database the dropped-references migration has not reached. */
export const LEGACY_USED_IN_COLUMNS = "job_id, reference_resolutions";
const missingColumn = new Set(["42703", "PGRST204"]);
const isMissingColumn = (error: unknown) => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && missingColumn.has(code);
};

/** Conversions (other than the part's own) whose reference_resolutions name this job; one row per assembly job. */
export function parseUsedInRows(rows: unknown, jobId: string): UsedInConversion[] {
  if (!Array.isArray(rows)) return [];
  const byJobId = new Map<string, UsedInConversion>();
  for (const row of rows) {
    if (typeof row !== "object" || row === null) continue;
    const value = row as Record<string, unknown>;
    const assemblyJobId = typeof value.job_id === "string" ? value.job_id : null;
    if (!assemblyJobId || assemblyJobId === jobId || byJobId.has(assemblyJobId)) continue;
    const entry = parseReferenceResolutions(value.reference_resolutions).find((resolution) => resolution.jobId === jobId);
    if (!entry) continue;
    byJobId.set(assemblyJobId, {
      jobId: assemblyJobId,
      configuration: parseExportedConfiguration(value.exported_configuration),
      instances: entry.instances,
      dropped: entry.status === "dropped",
    });
  }
  return [...byJobId.values()];
}

/** Reads the referencing conversions; a database without reference_resolutions has no usage to report. */
export async function loadUsedIn(jobId: string): Promise<UsedInConversion[]> {
  // PostgREST jsonb containment: any element of reference_resolutions with this jobId.
  const select = (columns: string) => supabase.from("native_cad_conversions")
    .select(columns)
    .contains("reference_resolutions", JSON.stringify([{ jobId }]))
    .limit(100);
  let result = await select(USED_IN_COLUMNS);
  if (result.error && isMissingColumn(result.error)) result = await select(LEGACY_USED_IN_COLUMNS);
  if (result.error) {
    if (isMissingColumn(result.error)) return [];
    throw result.error;
  }
  return parseUsedInRows(result.data, jobId);
}

export function useUsedIn(jobId: string | null, enabled: boolean) {
  return useQuery({
    queryKey: usedInQueryKey(jobId),
    enabled: enabled && Boolean(jobId),
    queryFn: () => loadUsedIn(jobId as string),
  });
}

/** Keeps only assemblies the viewer can read, named from the jobs they already have; others are never shown. */
export function resolveUsedIn(
  conversions: readonly UsedInConversion[],
  namesByJobId: ReadonlyMap<string, string>,
): UsedInAssembly[] {
  return conversions.flatMap((conversion) => {
    const name = namesByJobId.get(conversion.jobId);
    return name ? [{ ...conversion, name }] : [];
  });
}
