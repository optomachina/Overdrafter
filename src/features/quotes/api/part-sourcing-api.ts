import { callUntypedRpc } from "./shared/rpc";
import { ensureData } from "./shared/response";
import type { CustomOrCots } from "@/features/quotes/part-sourcing";

// Saves for the same part run one after another, so the server stores them in the order the user made them
// and the immediate cache update can follow that same order.
let sendClock = 0;
const saveQueues = new Map<string, Promise<unknown>>();

export function setCustomOrCots(input: {
  selection: CustomOrCots;
  itemId?: string | null;
  jobId?: string | null;
}): Promise<{ selection: CustomOrCots; itemId?: string; jobId?: string; sequence?: number }> {
  const key = input.itemId ? "item:" + input.itemId : "job:" + (input.jobId ?? "");
  const previous = saveQueues.get(key) ?? Promise.resolve();
  const run = previous.catch(() => undefined).then(() => sendCustomOrCots(input));
  saveQueues.set(key, run);
  void run.catch(() => undefined).then(() => { if (saveQueues.get(key) === run) saveQueues.delete(key); });
  return run;
}

/** "sequence" counts saves in the order they were sent, so a cache update can tell which save is the newer one. */
async function sendCustomOrCots(input: {
  selection: CustomOrCots;
  itemId?: string | null;
  jobId?: string | null;
}): Promise<{ selection: CustomOrCots; itemId?: string; jobId?: string; sequence?: number }> {
  const sequence = ++sendClock;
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
    sequence,
  };
}
