import { ChevronDown, CircleDashed, Info, Sparkles } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";

export type ActivityLogEntry = {
  id: string;
  label: string;
  detail?: string | null;
  occurredAt?: string | null;
  tone?: "default" | "active" | "attention";
};

type ActivityLogProps = {
  entries: readonly ActivityLogEntry[];
  className?: string;
  title?: string;
  emptyState?: string;
  /** `compact` (OVD-1227): hairline rows inside a tab that already names the panel. */
  density?: "comfortable" | "compact";
};

function toneClasses(tone: ActivityLogEntry["tone"]): string {
  switch (tone) {
    case "active":
      return "border-border bg-card text-foreground";
    case "attention":
      return "border-border bg-card text-foreground";
    case "default":
    default:
      return "border-border bg-muted text-foreground";
  }
}

function toneIcon(tone: ActivityLogEntry["tone"]) {
  switch (tone) {
    case "active":
      return Sparkles;
    case "attention":
      return Info;
    case "default":
    default:
      return CircleDashed;
  }
}

function formatOccurredAt(value: string | null | undefined): string | null {
  if (!value) {
    return null;
  }

  const parsed = new Date(value);

  return Number.isNaN(parsed.valueOf()) ? null : parsed.toLocaleString();
}

export function ActivityLog({
  entries,
  className,
  title = "Activity",
  emptyState = "No notable system activity yet.",
  density = "comfortable",
}: ActivityLogProps) {
  const compact = density === "compact";
  return (
    <section
      aria-label={compact ? title : undefined}
      className={cn(compact ? "" : "rounded-surface-lg border border-border bg-ws-card p-5", className)}
    >
      {compact ? null : (
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-xs uppercase tracking-[0.18em] text-muted-foreground">{title}</p>
            <p className="mt-2 text-sm text-muted-foreground">
              Recent workflow milestones backed by curated audit and worker events.
            </p>
          </div>
        </div>
      )}

      {entries.length === 0 ? (
        <p className={cn("text-muted-foreground", compact ? "font-mono text-[12px]" : "mt-4 text-sm")}>{emptyState}</p>
      ) : (
        <div className={compact ? "divide-y divide-border border-y border-border" : "mt-4 space-y-3"}>
          {entries.map((entry) => {
            const Icon = toneIcon(entry.tone);
            const occurredAtLabel = formatOccurredAt(entry.occurredAt);

            return (
              <Collapsible key={entry.id}>
                <div className={cn(compact ? "py-2" : "rounded-2xl border px-4 py-3", compact ? "text-foreground" : toneClasses(entry.tone))}>
                  <CollapsibleTrigger className={cn("flex w-full items-center justify-between gap-3 text-left", compact && "min-h-9")}>
                    <div className={cn("flex items-center", compact ? "min-w-0 flex-1 gap-2" : "gap-3")}>
                      {compact ? (
                        <Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" strokeWidth={1.5} />
                      ) : (
                        <div className="rounded-full border border-border bg-accent p-2 text-foreground">
                          <Icon className="h-3.5 w-3.5" />
                        </div>
                      )}
                      <div className={compact ? "flex min-w-0 flex-1 items-baseline justify-between gap-3" : undefined}>
                        <p className={cn("font-medium", compact ? "truncate text-[13px]" : "text-sm")}>{entry.label}</p>
                        {occurredAtLabel ? (
                          <p className={cn("text-muted-foreground", compact ? "shrink-0 font-mono text-[11px]" : "mt-1 text-[11px] uppercase tracking-[0.16em]")}>
                            {occurredAtLabel}
                          </p>
                        ) : null}
                      </div>
                    </div>
                    {entry.detail ? <ChevronDown className="h-4 w-4 text-muted-foreground" /> : null}
                  </CollapsibleTrigger>
                  {entry.detail ? (
                    <CollapsibleContent>
                      <p className={cn("text-sm leading-6 text-muted-foreground", compact ? "mt-1 pl-5" : "mt-3 pl-11")}>{entry.detail}</p>
                    </CollapsibleContent>
                  ) : null}
                </div>
              </Collapsible>
            );
          })}
        </div>
      )}
    </section>
  );
}
