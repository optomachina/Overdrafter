/** Plain-word state label: the part sits in no live assembly or project. */
export function UnusedBadge() {
  return (
    <span className="font-mono text-[10px] uppercase text-paper-muted" title="Not used by any assembly or project">
      Unused
    </span>
  );
}

/** Square segmented control over the Parts list: every part, or only unused ones. */
export function UnusedFilter({ checked, onChange }: Readonly<{ checked: boolean; onChange: (checked: boolean) => void }>) {
  const option = (active: boolean) =>
    `min-h-9 px-3 font-mono text-[11px] uppercase tracking-[0.06em] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-paper-red ${
      active ? "bg-paper-inset text-paper-ink" : "text-paper-muted hover:bg-paper-inset"
    }`;
  return (
    <div role="group" aria-label="Usage" className="mt-3 inline-flex rounded-[2px] border border-paper-hairline bg-paper-surface">
      <button type="button" aria-pressed={!checked} className={option(!checked)} onClick={() => onChange(false)}>
        All
      </button>
      <button
        type="button"
        aria-pressed={checked}
        className={`${option(checked)} border-l border-paper-hairline`}
        onClick={() => onChange(true)}
      >
        Unused
      </button>
    </div>
  );
}
