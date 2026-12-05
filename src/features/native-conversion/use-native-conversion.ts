import { useQuery } from "@tanstack/react-query";
import type { JobFileRecord } from "@/features/quotes/types";
import { supabase } from "@/integrations/supabase/client";
import {
  parseMissingReferences,
  parseReferenceResolutions,
  type ConversionStatus,
  type DropReason,
  type ReferenceResolution,
} from "./reference-report";

/** A referenced file SOLIDWORKS had but left out of the STEP (suppressed, envelope, or not loaded). */
export type DroppedReference = { name: string; reason: DropReason; instances: number };

export type NativeConversion = {
  status: ConversionStatus;
  output_job_file_id: string | null;
  error: string | null;
  missing_references: string[];
  reference_resolutions: ReferenceResolution[];
  /** The configuration SOLIDWORKS exported, when the runner reported it. */
  exportedConfiguration: string | null;
  droppedReferences: DroppedReference[];
};

type ConversionResult = { conversion: NativeConversion | null; derivedFile: JobFileRecord | null };

export const nativeConversionQueryKey = (sourceJobFileId: string | null) => ["native-conversion", sourceJobFileId] as const;
export const NATIVE_CONVERSION_COLUMNS = "status, output_job_file_id, error, missing_references, reference_resolutions, exported_configuration";
/** The columns before exported_configuration existed, for a database the dropped-references migration has not reached. */
export const REFERENCE_NATIVE_CONVERSION_COLUMNS = "status, output_job_file_id, error, missing_references, reference_resolutions";
/** The columns before reference_resolutions existed, for a database the reference-resolution migration has not reached. */
export const LEGACY_NATIVE_CONVERSION_COLUMNS = "status, output_job_file_id, error, missing_references";
const COLUMN_FALLBACKS = [NATIVE_CONVERSION_COLUMNS, REFERENCE_NATIVE_CONVERSION_COLUMNS, LEGACY_NATIVE_CONVERSION_COLUMNS];
const missingColumn = new Set(["42703", "PGRST204"]);
const isMissingColumn = (error: unknown) => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && missingColumn.has(code);
};
const statuses = new Set<unknown>(["queued", "claimed", "succeeded", "failed"]);

/** Typed view of a native_cad_conversions row; reference JSON is parsed defensively and never throws. */
export function parseNativeConversion(row: unknown): NativeConversion | null {
  if (typeof row !== "object" || row === null) return null;
  const value = row as Record<string, unknown>;
  if (!statuses.has(value.status)) return null;
  const resolutions = parseReferenceResolutions(value.reference_resolutions);
  return {
    status: value.status as ConversionStatus,
    output_job_file_id: typeof value.output_job_file_id === "string" ? value.output_job_file_id : null,
    error: typeof value.error === "string" ? value.error : null,
    missing_references: parseMissingReferences(value.missing_references),
    reference_resolutions: resolutions,
    exportedConfiguration: parseExportedConfiguration(value.exported_configuration),
    droppedReferences: droppedReferences(resolutions),
  };
}

/** Reads the conversion row, dropping the newest columns one migration at a time until the database accepts them. */
export async function loadConversion(sourceJobFileId: string): Promise<unknown> {
  const select = (columns: string) => supabase.from("native_cad_conversions")
    .select(columns)
    .eq("source_job_file_id", sourceJobFileId).maybeSingle();
  let result = await select(COLUMN_FALLBACKS[0]);
  for (const columns of COLUMN_FALLBACKS.slice(1)) {
    if (!result.error || !isMissingColumn(result.error)) break;
    result = await select(columns);
  }
  if (result.error) throw result.error;
  return result.data;
}

export function useNativeConversion(sourceJobFileId: string | null, enabled: boolean) {
  return useQuery({
    queryKey: nativeConversionQueryKey(sourceJobFileId),
    enabled: enabled && Boolean(sourceJobFileId),
    queryFn: async (): Promise<ConversionResult> => {
      const conversion = parseNativeConversion(await loadConversion(sourceJobFileId as string));
      let derivedFile: JobFileRecord | null = null;
      // A reconversion keeps the last output until the new run completes, so load it in any status.
      if (conversion?.output_job_file_id) {
        const fileResult = await supabase.from("job_files").select("*")
          .eq("id", conversion.output_job_file_id).maybeSingle();
        if (fileResult.error) throw fileResult.error;
        derivedFile = fileResult.data as JobFileRecord | null;
      }
      return { conversion, derivedFile };
    },
    refetchInterval: (query) => {
      const status = query.state.data?.conversion?.status;
      return status === "queued" || status === "claimed" ? 15_000 : false;
    },
  });
}

export function parseExportedConfiguration(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

const droppedReferences = (resolutions: readonly ReferenceResolution[]): DroppedReference[] =>
  resolutions.flatMap(({ name, status, reason, instances }) =>
    status === "dropped" && reason && instances ? [{ name, reason, instances }] : []);

/** The 'dropped' entries of reference_resolutions; malformed entries are skipped, never thrown. */
export function parseDroppedReferences(value: unknown): DroppedReference[] {
  return droppedReferences(parseReferenceResolutions(value));
}
