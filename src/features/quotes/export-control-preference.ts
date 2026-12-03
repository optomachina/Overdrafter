import { toast } from "sonner";
import { requestAccountSettingsPanel } from "@/components/chat/account-settings-request";
import { supabase } from "@/integrations/supabase/client";
import type { ExportControlAnswer } from "@/features/quotes/export-control";

/**
 * A remembered answer to the OVD-723 upload question, stored on the signed-in
 * user (auth `user_metadata`), which only that user can change.
 *
 * - `ask`: the default. Every upload asks, as before.
 * - `itar`: the user works with ITAR parts. Uploads are answered `controlled`,
 *   exactly as if the user had picked "Export-controlled" in the popup.
 * - `not_itar`: the user does not. Uploads are answered `not_controlled`,
 *   exactly as if the user had picked "Not export-controlled".
 *
 * The answer is still sent through the same path as a popup answer, so the
 * server declaration and its upload checks are unchanged. Anything missing,
 * unknown, or unreadable means `ask`.
 */
export type ExportControlPreference = "ask" | "itar" | "not_itar";

export const EXPORT_CONTROL_PREFERENCE_METADATA_KEY = "export_control_preference";
export const EXPORT_CONTROL_SETTINGS_SECTION = "export-control";

const PREFERENCE_READ_TIMEOUT_MS = 5_000;
const INDICATOR_TOAST_ID = "export-control-preference-indicator";

export function parseExportControlPreference(value: unknown): ExportControlPreference {
  return value === "itar" || value === "not_itar" ? value : "ask";
}

/** The popup answer a preference stands for, or null when the user must be asked. */
export function exportControlPreferenceToAnswer(
  preference: ExportControlPreference,
): Extract<ExportControlAnswer, "controlled" | "not_controlled"> | null {
  if (preference === "itar") return "controlled";
  if (preference === "not_itar") return "not_controlled";
  return null;
}

/** The preference a popup answer can be remembered as. "I'm not sure" is never remembered. */
export function exportControlAnswerToPreference(answer: ExportControlAnswer | null): ExportControlPreference | null {
  if (answer === "controlled") return "itar";
  if (answer === "not_controlled") return "not_itar";
  return null;
}

/**
 * Reads the preference from the auth server (not the cached session), so a
 * change made in another tab or device counts. Throws when it cannot be read.
 */
export async function fetchExportControlPreference(): Promise<ExportControlPreference> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Reading the export-control setting timed out.")), PREFERENCE_READ_TIMEOUT_MS);
    });
    const { data, error } = await Promise.race([supabase.auth.getUser(), timeout]);
    if (error) throw error;
    if (!data.user) throw new Error("You must be signed in to read this setting.");
    return parseExportControlPreference(data.user.user_metadata?.[EXPORT_CONTROL_PREFERENCE_METADATA_KEY]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Like fetch, but any failure means `ask`, so an unreadable setting never skips the question. */
export async function readExportControlPreferenceOrAsk(): Promise<ExportControlPreference> {
  try {
    return await fetchExportControlPreference();
  } catch {
    return "ask";
  }
}

/** Saves the preference for the signed-in user only; the auth server applies it to the session's own user. */
export async function saveExportControlPreference(preference: ExportControlPreference): Promise<void> {
  const { error } = await supabase.auth.updateUser({
    data: { [EXPORT_CONTROL_PREFERENCE_METADATA_KEY]: preference },
  });
  if (error) throw error;
}

export function openExportControlSettings(): void {
  const handled = requestAccountSettingsPanel({ section: EXPORT_CONTROL_SETTINGS_SECTION });
  if (!handled) {
    toast.error("Open Settings from your account menu to change the ITAR setting.");
  }
}

/** Why an upload stopped when the saved setting says the user works with ITAR parts. */
export const ITAR_PREFERENCE_BLOCK_MESSAGE =
  "Upload stopped. Your Settings say you work with ITAR parts, and the OverDrafter beta does not accept ITAR files. Nothing was uploaded. You can change this in Settings, under ITAR and export control.";

/**
 * The visible note that an upload was answered from Settings instead of asked.
 * For `itar` the upload stops with its own message (ITAR_PREFERENCE_BLOCK_MESSAGE),
 * so only `not_itar` needs a separate note.
 */
export function announceExportControlPreference(preference: ExportControlPreference): void {
  if (preference !== "not_itar") return;
  toast.info("Treated as non-ITAR.", {
    id: INDICATOR_TOAST_ID,
    description: "Your Settings say you don't work with ITAR parts.",
    action: { label: "Change in Settings", onClick: openExportControlSettings },
  });
}
