import { useCallback, useEffect, useRef, useState } from "react";
import { STATUS_TONE } from "@/components/quotes/status-tone";
import { cn } from "@/lib/utils";
import {
  fetchExportControlPreference,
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

  useEffect(() => {
    let cancelled = false;
    fetchExportControlPreference()
      .then((value) => {
        if (!cancelled) setPreference(value);
      })
      .catch(() => {
        if (!cancelled) setLoadError(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // The slide-over is still animating in when this mounts, so wait a beat before scrolling.
  useEffect(() => {
    if (!highlight) return;
    const timer = setTimeout(() => {
      const card = cardRef.current;
      if (!card) return;
      card.scrollIntoView?.({ block: "center", behavior: "smooth" });
      card.querySelector<HTMLInputElement>("input[type=radio]:checked, input[type=radio]")?.focus({ preventScroll: true });
    }, 250);
    return () => clearTimeout(timer);
  }, [highlight]);

  const choose = useCallback(
    async (next: ExportControlPreference) => {
      if (isSaving || next === preference) return;
      setIsSaving(true);
      setSaveError(null);
      setSavedNotice(false);
      try {
        await saveExportControlPreference(next);
        setPreference(next);
        setSavedNotice(true);
      } catch {
        setSaveError("Your ITAR setting could not be saved. Try again.");
      } finally {
        setIsSaving(false);
      }
    },
    [isSaving, preference],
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
