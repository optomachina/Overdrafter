import { callUntypedRpc } from "./shared/rpc";
import { ensureData } from "./shared/response";
import type { CustomOrCots } from "@/features/quotes/part-sourcing";

export async function setCustomOrCots(input: {
  selection: CustomOrCots;
  itemId?: string | null;
  jobId?: string | null;
}): Promise<{ selection: CustomOrCots; itemId?: string; jobId?: string }> {
  const { data, error } = await callUntypedRpc("api_set_custom_or_cots", {
    p_selection: input.selection,
    p_item_id: input.itemId ?? null,
    p_job_id: input.jobId ?? null,
  });
  const result = ensureData(data, error) as { selection?: unknown; itemId?: unknown; jobId?: unknown };
  if (result.selection !== "custom" && result.selection !== "cots" && result.selection !== "reference") {
    throw new Error("Expected a Custom, COTS or Reference selection to be returned.");
  }
  return {
    selection: result.selection,
    itemId: typeof result.itemId === "string" ? result.itemId : undefined,
    jobId: typeof result.jobId === "string" ? result.jobId : undefined,
  };
}
