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
 * change made in another tab or device counts, together with the id of the
 * user it belongs to. Throws when it cannot be read.
 */
export async function fetchExportControlPreferenceForUser(): Promise<{
  preference: ExportControlPreference;
  userId: string | null;
}> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Reading the export-control setting timed out.")), PREFERENCE_READ_TIMEOUT_MS);
    });
    const { data, error } = await Promise.race([supabase.auth.getUser(), timeout]);
    if (error) throw error;
    if (!data.user) throw new Error("You must be signed in to read this setting.");
    return {
      preference: parseExportControlPreference(data.user.user_metadata?.[EXPORT_CONTROL_PREFERENCE_METADATA_KEY]),
      userId: typeof data.user.id === "string" ? data.user.id : null,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function fetchExportControlPreference(): Promise<ExportControlPreference> {
  return (await fetchExportControlPreferenceForUser()).preference;
}

/** Like fetch, but any failure means `ask`, so an unreadable setting never skips the question. */
export async function readExportControlPreferenceOrAsk(): Promise<{
  preference: ExportControlPreference;
  userId: string | null;
}> {
  try {
    return await fetchExportControlPreferenceForUser();
  } catch {
    return { preference: "ask", userId: null };
  }
}

/**
 * The user id of the session this tab holds right now (a local read), or null when unknown.
 * Used to notice that the signed-in user changed (another tab switched accounts) between a read
 * or a question and the upload or save that depends on it.
 */
export async function getSessionUserId(): Promise<string | null> {
  try {
    const { data } = await supabase.auth.getSession();
    const id = data?.session?.user?.id;
    return typeof id === "string" && id.length > 0 ? id : null;
  } catch {
    return null;
  }
}

export const EXPORT_CONTROL_PREFERENCE_SAVE_TIMEOUT_MS = 8_000;

const SAVE_TIMEOUT_MESSAGE = "Saving the setting timed out.";

function waitWithTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

// Saves run one at a time, in the order they were asked for. Each write is bounded: a hung
// auth update cannot stall later saves. A write that finishes after its timeout is checked
// against the latest requested value, so it cannot silently overwrite a newer choice.
let saveQueue: Promise<unknown> = Promise.resolve();
let saveGeneration = 0;
let latestIntent: {
  preference: ExportControlPreference;
  expectedUserId?: string | null;
  generation: number;
} | null = null;

/**
 * Saves the preference for the signed-in user only; the auth server applies it to the session's own user.
 * With `expectedUserId`, refuses to save when the session now belongs to someone else.
 */
export function saveExportControlPreference(preference: ExportControlPreference, expectedUserId?: string | null): Promise<void> {
  const generation = ++saveGeneration;
  latestIntent = { preference, expectedUserId, generation };

  const run = saveQueue
    .catch(() => undefined)
    .then(async () => {
      if (expectedUserId !== undefined && (await getSessionUserId()) !== expectedUserId) {
        throw new Error("The signed-in user changed, so the setting was not saved.");
      }
      const write = supabase.auth.updateUser({
        data: { [EXPORT_CONTROL_PREFERENCE_METADATA_KEY]: preference },
      });
      try {
        const { error } = await waitWithTimeout(write, EXPORT_CONTROL_PREFERENCE_SAVE_TIMEOUT_MS, SAVE_TIMEOUT_MESSAGE);
        if (error) throw error;
      } catch (error) {
        void write
          .then(async (result) => {
            if (result?.error) return;
            const intent = latestIntent;
            if (!intent || intent.generation === generation) return;
            await saveExportControlPreference(intent.preference, intent.expectedUserId);
          })
          .catch(() => undefined);
        throw error;
      }
    });
  saveQueue = run;
  return run;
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
