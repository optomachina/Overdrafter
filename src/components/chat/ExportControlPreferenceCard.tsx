import { useCallback, useEffect, useRef, useState } from "react";
import { STATUS_TONE } from "@/components/quotes/status-tone";
import { cn } from "@/lib/utils";
import {
  fetchExportControlPreference,
  fetchExportControlPreferenceForUser,
  saveExportControlPreference,
  type ExportControlPreference,
} from "@/features/quotes/export-control-preference";

export const EXPORT_CONTROL_SETTINGS_ELEMENT_ID = "account-settings-export-control";

const OPTIONS: ReadonlyArray<{ value: ExportControlPreference; label: string; description: string }> = [
  {
    value: "ask",
    label: "Ask me on every upload",
    description: "You answer the export-control question each time you upload files.",
  },
  {
    value: "itar",
    label: "I work with ITAR parts",
    description:
      "Uploads are treated as export-controlled without asking. The OverDrafter beta cannot accept those files, so uploads stop.",
  },
  {
    value: "not_itar",
    label: "I don't work with ITAR parts",
    description:
      "Uploads are treated as not export-controlled without asking: not ITAR, EAR99 or not subject to the EAR, and no CUI or distribution-limited technical data.",
  },
];

type ExportControlPreferenceCardProps = {
  /** True while the card was just opened from a link, so it is scrolled to and outlined. */
  highlight?: boolean;
};

/** The ITAR setting in the account Settings slide-over. Stored per signed-in user. */
export function ExportControlPreferenceCard({ highlight = false }: ExportControlPreferenceCardProps) {
  const [preference, setPreference] = useState<ExportControlPreference | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);

  // Load on mount and again whenever the tab regains focus, so a change made in another
  // tab or on another device shows here instead of a stale choice. Never while a save is in flight.
  const isSavingRef = useRef(false);
  // The user this displayed value was loaded for. Saves are bound to that user, so a switch
  // in another tab cannot write this choice onto a different account.
  const loadedUserIdRef = useRef<string | null>(null);
  // Every read and every save takes a number. Only the newest read may show its result, so an older
  // read that finishes late can never replace a newer value or the result of a save.
  const sequenceRef = useRef(0);
  useEffect(() => {
    let cancelled = false;
    const load = () => {
      if (isSavingRef.current) return;
      const mine = ++sequenceRef.current;
      fetchExportControlPreferenceForUser()
        .then(({ preference: value, userId }) => {
          if (cancelled || mine !== sequenceRef.current) return;
          if (typeof userId !== "string" || userId.length === 0) {
            loadedUserIdRef.current = null;
            setLoadError(true);
            return;
          }
          loadedUserIdRef.current = userId;
          setPreference(value);
          setLoadError(false);
        })
        .catch(() => {
          if (!cancelled && mine === sequenceRef.current) {
            loadedUserIdRef.current = null;
            setLoadError(true);
          }
        });
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") load();
    };
    load();
    window.addEventListener("focus", load);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", load);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  // The slide-over is still animating in when this mounts, so wait a beat before scrolling.
  // Runs again once the choices are enabled, so focus can land on a radio.
  const loaded = preference !== null;
  useEffect(() => {
    if (!highlight) return;
    const timer = setTimeout(() => {
      const card = cardRef.current;
      if (!card) return;
      card.scrollIntoView?.({ block: "center", behavior: "smooth" });
      if (loaded) {
        card.querySelector<HTMLInputElement>("input[type=radio]:checked, input[type=radio]")?.focus({ preventScroll: true });
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [highlight, loaded]);

  const choose = useCallback(
    async (next: ExportControlPreference) => {
      if (isSavingRef.current || next === preference) return;
      isSavingRef.current = true;
      sequenceRef.current += 1;
      setIsSaving(true);
      setSaveError(null);
      setSavedNotice(false);
      try {
        const expectedUserId = loadedUserIdRef.current;
        if (typeof expectedUserId !== "string" || expectedUserId.length === 0) {
          throw new Error("The signed-in user changed, so the setting was not saved.");
        }
        await saveExportControlPreference(next, expectedUserId);
        // Show what the server holds, not what we hoped to write, in case another device saved after us.
        const stored = await fetchExportControlPreferenceForUser().catch(
          async () => ({ preference: await fetchExportControlPreference().catch(() => next), userId: expectedUserId }),
        );
        if (stored.userId && stored.userId !== expectedUserId) {
          loadedUserIdRef.current = stored.userId;
          setPreference(stored.preference);
          setSaveError("The signed-in user changed. This is the setting for the account that is signed in now.");
          return;
        }
        setPreference(stored.preference);
        if (stored.preference === next) {
          setSavedNotice(true);
        } else {
          setSaveError("Your ITAR setting was changed from another session. Choose again if this isn't what you want.");
        }
      } catch (error) {
        const changed = error instanceof Error && error.message.includes("signed-in user changed");
        if (changed) {
          try {
            const stored = await fetchExportControlPreferenceForUser();
            if (stored.userId) loadedUserIdRef.current = stored.userId;
            setPreference(stored.preference);
            setSaveError("The signed-in user changed. This is the setting for the account that is signed in now.");
          } catch {
            setSaveError("The signed-in user changed, so the setting was not saved.");
          }
        } else if (error instanceof Error && error.message.includes("timed out")) {
          setSaveError("Saving the setting timed out. Try again.");
        } else {
          setSaveError("Your ITAR setting could not be saved. Try again.");
        }
      } finally {
        isSavingRef.current = false;
        setIsSaving(false);
      }
    },
    [preference],
  );

  const disabled = preference === null || isSaving;

  return (
    <div
      ref={cardRef}
      id={EXPORT_CONTROL_SETTINGS_ELEMENT_ID}
      data-highlighted={highlight ? "true" : undefined}
      className={cn(
        "rounded-surface-lg border border-border bg-muted p-4 transition-shadow",
        highlight && "border-foreground ring-2 ring-foreground/60",
      )}
    >
      <p className="text-[11px] font-medium uppercase tracking-[0.18em] text-foreground">ITAR and export control</p>
      <p className="mt-3 text-sm leading-6 text-foreground">
        Choose once how uploads answer the export-control question. This applies to your account only.
      </p>
      {loadError ? (
        <p role="alert" className={`mt-3 text-sm ${STATUS_TONE.error}`}>
          Your ITAR setting could not be loaded. Uploads will keep asking until it loads.
        </p>
      ) : (
        <fieldset className="mt-3 space-y-2" disabled={disabled}>
          <legend className="sr-only">ITAR and export-control preference</legend>
          {OPTIONS.map((option) => (
            <label
              key={option.value}
              className={cn(
                "flex cursor-pointer gap-3 rounded-md border border-border p-3 text-sm",
                preference === option.value && "border-foreground",
                disabled && "cursor-default opacity-80",
              )}
            >
              <input
                type="radio"
                name="export-control-preference"
                value={option.value}
                checked={preference === option.value}
                onChange={() => void choose(option.value)}
                className="mt-1"
              />
              <span>
                <span className="block font-medium text-foreground">{option.label}</span>
                <span className="block text-muted-foreground">{option.description}</span>
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {saveError ? (
        <p role="alert" className={`mt-2 text-sm ${STATUS_TONE.error}`}>
          {saveError}
        </p>
      ) : null}
      {savedNotice ? (
        <p role="status" className="mt-2 text-xs text-muted-foreground">
          Saved.
        </p>
      ) : null}
    </div>
  );
}
