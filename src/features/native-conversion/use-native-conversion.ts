import { useQuery } from "@tanstack/react-query";
import type { JobFileRecord } from "@/features/quotes/types";
import { supabase } from "@/integrations/supabase/client";

type Conversion = {
  status: "queued" | "claimed" | "succeeded" | "failed";
  output_job_file_id: string | null;
  error: string | null;
  /** Referenced files SOLIDWORKS could not find in the job folder; they are absent from the STEP. */
  missing_references: string[] | null;
};

type ConversionResult = { conversion: Conversion | null; derivedFile: JobFileRecord | null };

export function useNativeConversion(sourceJobFileId: string | null, enabled: boolean) {
  return useQuery({
    queryKey: ["native-conversion", sourceJobFileId],
    enabled: enabled && Boolean(sourceJobFileId),
    queryFn: async (): Promise<ConversionResult> => {
      const result = await supabase.from("native_cad_conversions")
        .select("status, output_job_file_id, error, missing_references")
        .eq("source_job_file_id", sourceJobFileId as string).maybeSingle();
      if (result.error) throw result.error;
      const conversion = result.data as Conversion | null;
      if (conversion) conversion.missing_references = parseMissingReferences(conversion.missing_references);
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
