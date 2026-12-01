import { useQuery } from "@tanstack/react-query";
import type { JobFileRecord } from "@/features/quotes/types";
import { supabase } from "@/integrations/supabase/client";

export type DropReason = "suppressed" | "excluded" | "failed_load";
/** A referenced file SOLIDWORKS had but left out of the STEP (suppressed, envelope, or not loaded). */
export type DroppedReference = { name: string; reason: DropReason; instances: number };

type Conversion = {
  status: "queued" | "claimed" | "succeeded" | "failed";
  output_job_file_id: string | null;
  error: string | null;
  /** Referenced files SOLIDWORKS could not find in the job folder; they are absent from the STEP. */
  missing_references: string[] | null;
  /** The configuration SOLIDWORKS exported, when the runner reported it. */
  exportedConfiguration: string | null;
  droppedReferences: DroppedReference[];
};

type ConversionRow = Omit<Conversion, "exportedConfiguration" | "droppedReferences"> & {
  exported_configuration?: unknown;
  reference_resolutions?: unknown;
};

type ConversionResult = { conversion: Conversion | null; derivedFile: JobFileRecord | null };

const BASE_COLUMNS = "status, output_job_file_id, error, missing_references";

export async function loadConversion(sourceJobFileId: string): Promise<ConversionRow | null> {
  const query = (columns: string) => supabase.from("native_cad_conversions").select(columns)
    .eq("source_job_file_id", sourceJobFileId).maybeSingle();
  let result = await query(`${BASE_COLUMNS}, exported_configuration, reference_resolutions`);
  // Before the export-report migration is applied the new columns do not exist; keep the preview working.
  if (result.error?.code === "42703") result = await query(BASE_COLUMNS);
  if (result.error) throw result.error;
  return result.data as unknown as ConversionRow | null;
}

export function useNativeConversion(sourceJobFileId: string | null, enabled: boolean) {
  return useQuery({
    queryKey: ["native-conversion", sourceJobFileId],
    enabled: enabled && Boolean(sourceJobFileId),
    queryFn: async (): Promise<ConversionResult> => {
      const row = await loadConversion(sourceJobFileId as string);
      const conversion: Conversion | null = row ? {
        status: row.status,
        output_job_file_id: row.output_job_file_id,
        error: row.error,
        missing_references: parseMissingReferences(row.missing_references),
        exportedConfiguration: parseExportedConfiguration(row.exported_configuration),
        droppedReferences: parseDroppedReferences(row.reference_resolutions),
      } : null;
      let derivedFile: JobFileRecord | null = null;
      if (conversion?.status === "succeeded" && conversion.output_job_file_id) {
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

export function parseMissingReferences(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.trim() !== "") : [];
}

export function parseExportedConfiguration(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

const dropReasons: readonly string[] = ["suppressed", "excluded", "failed_load"];

/** The 'dropped' entries of reference_resolutions; malformed entries are skipped, never thrown. */
export function parseDroppedReferences(value: unknown): DroppedReference[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): DroppedReference[] => {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return [];
    const { name, status, reason, instances } = entry as Record<string, unknown>;
    if (status !== "dropped" || typeof name !== "string" || name.trim() === "" || typeof reason !== "string" || !dropReasons.includes(reason)
      || typeof instances !== "number" || !Number.isInteger(instances) || instances < 1) return [];
    return [{ name, reason: reason as DropReason, instances }];
  });
}
