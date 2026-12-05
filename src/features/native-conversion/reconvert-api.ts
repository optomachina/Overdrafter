import { supabase } from "@/integrations/supabase/client";
import type { ConversionStatus } from "./reference-report";

/** The conversion's status after the request, or "unavailable" when the RPC is not deployed yet. */
export type ReconvertOutcome = ConversionStatus | "unavailable";

const missingFunction = new Set(["PGRST202", "42883"]);

/**
 * Requeues a finished native conversion (succeeded or failed) so the converter runs it again. A queued or claimed
 * conversion is returned unchanged. Throws for any error other than a missing RPC.
 */
export async function requestNativeReconversion(sourceJobFileId: string): Promise<ReconvertOutcome> {
  const { data, error } = await supabase.rpc("native_conversion_requeue", { p_source_job_file_id: sourceJobFileId });
  if (error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && missingFunction.has(code)) return "unavailable";
    throw error;
  }
  return data === "queued" || data === "claimed" || data === "succeeded" || data === "failed" ? data : "queued";
}
