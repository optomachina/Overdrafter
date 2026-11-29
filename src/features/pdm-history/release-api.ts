import { supabase } from "@/integrations/supabase/client";
import type { HistoryVersion } from "./api";

const messages: Record<string, string> = {
  pdm_item_write_denied: "You don't have permission to change this part.",
  pdm_release_requires_pending_approval: "Submit this version for approval before releasing.",
  pdm_version_state_transition: "That change isn't allowed from the current state.",
  pdm_released_version_locked: "Released versions can't be changed.",
};
export function releaseErrorMessage(error: unknown): string {
  const message = typeof error === "object" && error !== null && "message" in error ? String(error.message) : "";
  return Object.entries(messages).find(([code]) => message.includes(code))?.[1] ?? "Couldn't update this version. Try again.";
}
export async function canEditVersion(version: HistoryVersion): Promise<boolean> {
  const { data, error } = await supabase.rpc("pdm_version_writable", { p_item_id: version.item_id, p_job_file_id: version.job_file_id as string, p_organization_id: version.organization_id });
  if (error) throw error;
  return data;
}
export async function previewNextReleaseLabel(itemId: string): Promise<string> {
  const { data, error } = await supabase.rpc("pdm_next_revision_label", { p_item_id: itemId, p_scheme: "alpha" });
  if (error) throw error;
  return data;
}
async function transition(id: string, state: string, previous: string[]) {
  const { data, error } = await supabase.from("item_versions").update({ state }).eq("id", id).in("state", previous).select("id").maybeSingle();
  if (error) throw error;
  if (!data) throw new Error("pdm_version_state_transition");
}
export const submitForApproval = (id: string) => transition(id, "pending_approval", ["work_in_progress"]);
export const returnToWorkInProgress = (id: string) => transition(id, "work_in_progress", ["pending_approval"]);
export const markObsolete = (id: string) => transition(id, "obsolete", ["work_in_progress", "pending_approval"]);
export async function releaseVersion(id: string): Promise<void> {
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError) throw authError;
  if (!user) throw new Error("pdm_item_write_denied");
  const { error } = await supabase.rpc("pdm_release_item_version", { p_version_id: id, p_created_by: user.id });
  if (error) throw error;
}
