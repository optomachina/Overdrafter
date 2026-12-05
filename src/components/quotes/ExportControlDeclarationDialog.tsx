import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import {
  describeExportControlPromptScope,
  EXPORT_CONTROL_ANSWER_OPTIONS,
  EXPORT_CONTROL_HELP_PATH,
  getExportControlBlockMessage,
  registerExportControlDeclarationPrompter,
  type ExportControlAnswer,
  type ExportControlPromptMode,
  type ExportControlPromptScope,
} from "@/features/quotes/export-control";
import {
  exportControlAnswerToPreference,
  getSessionUserId,
  openExportControlSettings,
  saveExportControlPreference,
} from "@/features/quotes/export-control-preference";

type PendingPrompt = {
  resolve: (answer: ExportControlAnswer | null) => void;
};

const REMEMBER_SAVE_TIMEOUT_MS = 5_000;

const DECLARE_BLOCKED_MESSAGE =
  "Your answer will be recorded. The OverDrafter beta cannot quote these files, and they will not be sent to any supplier.";

/**
 * OVD-723 export-control declaration. Mounted once at the app root; the upload
 * API and the part page ask through `requestExportControlAnswer`. The answer
 * is recorded for the whole part, so the question names every file on it.
 * There is no default answer, and closing the dialog resolves null, which
 * blocks the upload or records nothing.
 */
export function ExportControlDeclarationDialogHost() {
  const pendingRef = useRef<PendingPrompt | null>(null);
  // Who was signed in when the question opened. A remembered answer is saved for that user only.
  const askedAsRef = useRef<Promise<string | null>>(Promise.resolve(null));
  const [open, setOpen] = useState(false);
  const [answer, setAnswer] = useState<ExportControlAnswer | null>(null);
  const [mode, setMode] = useState<ExportControlPromptMode>("upload");
  const [scope, setScope] = useState<ExportControlPromptScope>({});
  const [remember, setRemember] = useState(false);
  const [saving, setSaving] = useState(false);

  const settle = useCallback((value: ExportControlAnswer | null) => {
    const pending = pendingRef.current;
    pendingRef.current = null;
    setOpen(false);
    setAnswer(null);
    setRemember(false);
    pending?.resolve(value);
  }, []);

  /**
   * Confirms the chosen answer and, if asked, saves it as the ITAR setting. The save finishes
   * (or fails, or times out) before the upload goes on. Saves are queued in order (see the preference
   * module), so one that times out here still cannot overtake a later change made in Settings.
   * The answer is used either way, but only for the question that was answered: if another question
   * replaced this one while the save ran, this answer is dropped.
   */
  const confirm = useCallback(
    async (value: ExportControlAnswer) => {
      const answered = pendingRef.current;
      const preference = mode === "upload" && remember ? exportControlAnswerToPreference(value) : null;
      if (preference) {
        setSaving(true);
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const askedAs = await askedAsRef.current;
          // A replacement prompt cancels this one. Do not start a remember-save for a question
          // that is no longer on screen (for example if askedAs was still pending).
          if (pendingRef.current !== answered) {
            return;
          }
          await Promise.race([
            saveExportControlPreference(preference, askedAs),
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => reject(new Error("Saving the setting timed out.")), REMEMBER_SAVE_TIMEOUT_MS);
            }),
          ]);
        } catch {
          toast.error("Your answer was applied, but we could not confirm it was saved to Settings. Check Settings before relying on it.");
        } finally {
          if (timer) clearTimeout(timer);
          setSaving(false);
        }
      }
      if (answered === null || pendingRef.current !== answered) return;
      settle(value);
    },
    [mode, remember, settle],
  );

  /** Cancels this upload (nothing is created) and opens the ITAR setting. */
  const chooseInSettings = useCallback(() => {
    settle(null);
    // Let the dialog finish closing before the slide-over takes focus.
    setTimeout(openExportControlSettings, 0);
  }, [settle]);

  useEffect(() => {
    const unregister = registerExportControlDeclarationPrompter(
      (nextMode, nextScope) =>
        new Promise<ExportControlAnswer | null>((resolve) => {
          // A second prompt while one is open cancels the first.
          pendingRef.current?.resolve(null);
          pendingRef.current = { resolve };
          askedAsRef.current = getSessionUserId();
          setAnswer(null);
          setRemember(false);
          setMode(nextMode === "declare" ? "declare" : "upload");
          setScope(nextScope ?? {});
          setOpen(true);
        }),
    );

    return () => {
      unregister();
      pendingRef.current?.resolve(null);
      pendingRef.current = null;
    };
  }, []);

  const blocked = answer === "controlled" || answer === "unsure";
  const declaring = mode === "declare";
  let confirmLabel = blocked ? "Stop upload" : "Continue upload";
  if (declaring) confirmLabel = "Save answer";
  const rememberable = answer === "not_controlled" || answer === "controlled";
  let rememberHint = "Choose an answer to turn this on. You can change it any time in Settings.";
  if (answer === "unsure") {
    rememberHint = "\"I'm not sure\" can't be remembered, so you will be asked again next time.";
  } else if (answer === "not_controlled") {
    rememberHint = "Future uploads skip this question and are treated as not ITAR. Change it any time in Settings.";
  } else if (answer === "controlled") {
    rememberHint =
      "Future uploads skip this question and are treated as ITAR, which the beta can't accept. Change it any time in Settings.";
  }
  const scopeSentence = describeExportControlPromptScope(scope);
  const multipleParts = (scope.fileSetCount ?? 1) > 1;

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !saving) settle(null);
      }}
    >
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {multipleParts
              ? "Are any of these files export-controlled?"
              : "Are any files on this part export-controlled?"}
          </DialogTitle>
          <DialogDescription>
            {scopeSentence ? `${scopeSentence} ` : null}
            {multipleParts
              ? "It is recorded for each of those parts and covers every file on them: files already uploaded and any you add later."
              : "Your answer covers every file on this part: files already uploaded and any you add later."}{" "}
            The OverDrafter beta does not accept ITAR, EAR-controlled (other than EAR99),
            CUI, or distribution-limited technical data.
            {declaring ? " Quotes for this part stay on hold until you answer." : " Answer before uploading."}
          </DialogDescription>
        </DialogHeader>

        <fieldset className="space-y-2">
          <legend className="sr-only">Export-control classification</legend>
          {EXPORT_CONTROL_ANSWER_OPTIONS.map((option) => (
            <label
              key={option.value}
              className={cn(
                "flex cursor-pointer gap-3 rounded-md border border-paper-hairline p-3 text-sm",
                answer === option.value && "border-foreground",
              )}
            >
              <input
                type="radio"
                name="export-control-answer"
                value={option.value}
                checked={answer === option.value}
                onChange={() => setAnswer(option.value)}
                className="mt-1"
              />
              <span>
                <span className="block font-medium">{option.label}</span>
                <span className="block text-paper-muted">{option.description}</span>
              </span>
            </label>
          ))}
        </fieldset>

        {blocked ? (
          <p role="alert" className="text-sm text-destructive">
            {declaring ? DECLARE_BLOCKED_MESSAGE : getExportControlBlockMessage("export_declaration_not_clean")}
          </p>
        ) : null}

        {!declaring ? (
          <div className="space-y-1 text-sm">
            <label className={cn("flex items-start gap-2", rememberable ? "cursor-pointer" : "opacity-60")}>
              <input
                type="checkbox"
                checked={remember && rememberable}
                disabled={!rememberable}
                onChange={(event) => setRemember(event.target.checked)}
                className="mt-1"
              />
              <span>
                <span className="block font-medium">Remember my answer</span>
                <span className="block text-xs text-paper-muted">
                  {rememberHint}
                </span>
              </span>
            </label>
            <button
              type="button"
              disabled={saving}
              className="text-xs underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              onClick={chooseInSettings}
            >
              Set this once in Settings instead (cancels this upload)
            </button>
          </div>
        ) : null}

        <p className="text-xs text-paper-muted">
          Files that carry export-control markings are held for review after upload.{" "}
          <a className="underline" href={EXPORT_CONTROL_HELP_PATH}>
            Beta terms
          </a>
        </p>

        <DialogFooter>
          <Button type="button" variant="outline" disabled={saving} onClick={() => settle(null)}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={answer === null || saving}
            onClick={() => (answer ? void confirm(answer) : settle(null))}
          >
            {saving ? "Saving…" : confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
