import type { SupabaseClient } from "@supabase/supabase-js";

export type AutoApproveResult = {
  approvedCount: number;
  /** A missing requirement or an unresolved drawing is a review hold, not a failed task. */
  reviewHold: boolean;
};

export async function autoApproveJobRequirements(
  supabase: SupabaseClient,
  jobId: string,
  partId: string,
  organizationId: string,
): Promise<AutoApproveResult> {
  const { data, error } = await supabase.rpc("api_auto_approve_job_requirements", {
    p_job_id: jobId,
  });

  if (error) {
    throw error;
  }

  // A missing or malformed count fails closed; only a real integer is trusted.
  const approvedCount =
    typeof data === "number" ? data : typeof data === "string" && data.trim() !== "" ? Number(data) : Number.NaN;

  if (!Number.isInteger(approvedCount) || approvedCount < 0) {
    throw new Error(`Auto-approval returned an invalid approved requirement count for job ${jobId}.`);
  }

  // A buyer can save requirements before extraction. Read both one-to-one
  // relations in a single snapshot, even when a sibling supplied the count.
  const { data: part, error: approvedPartError } = await supabase
    .from("parts")
    .select("approved_part_requirements(id),drawing_extractions(status)")
    .eq("organization_id", organizationId)
    .eq("job_id", jobId)
    .eq("id", partId)
    .eq("approved_part_requirements.organization_id", organizationId)
    .eq("drawing_extractions.organization_id", organizationId)
    .limit(1)
    .maybeSingle();

  if (approvedPartError) {
    throw approvedPartError;
  }

  const state = part as {
    approved_part_requirements: { id: string } | null;
    drawing_extractions: { status: string } | null;
  } | null;
  const reviewHold = !state?.approved_part_requirements?.id ||
    (state.drawing_extractions !== null && state.drawing_extractions?.status !== "approved");
  return { approvedCount, reviewHold };
}
