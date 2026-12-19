import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { setCustomOrCots } from "@/features/quotes/api/part-sourcing-api";
import { invalidateClientWorkspaceQueries } from "@/features/quotes/use-client-workspace-data";
import { applyJobPartTypeToCachedReads, applyPartTypeToCachedReads } from "@/features/quotes/part-sourcing-cache";
import type { CustomOrCots } from "@/features/quotes/part-sourcing";
import { cn } from "@/lib/utils";

type PartSourcingTarget = { itemId: string } | { jobId: string };

type PartSourcingControlProps = {
  target: PartSourcingTarget;
  value: CustomOrCots;
  disabled?: boolean;
  title?: string;
  className?: string;
  onSuccess?: () => void;
};

const OPTIONS: { value: CustomOrCots; label: string }[] = [
  { value: "custom", label: "Custom" },
  { value: "cots", label: "COTS" },
  { value: "reference", label: "Reference" },
];

export function PartSourcingControl({ target, value, disabled = false, title, className, onSuccess }: PartSourcingControlProps) {
  const queryClient = useQueryClient();
  const [saving, setSaving] = useState<CustomOrCots | null>(null);
  const mutation = useMutation({
    mutationFn: async (selection: CustomOrCots) => {
      setSaving(selection);
      try {
        return await setCustomOrCots({
          selection,
          itemId: "itemId" in target ? target.itemId : null,
          jobId: "jobId" in target ? target.jobId : null,
        });
      } finally {
        // Once saved, the page shows the stored value; the slow refetch after it must not pin an older choice.
        setSaving(null);
      }
    },
    onError: () => {
      toast.error("We couldn't confirm the part type change. Refresh to check it, then try again.");
    },
    onSuccess: async (result, selection) => {
      const savedItemId = "itemId" in target ? target.itemId : result?.itemId;
      if (savedItemId) await applyPartTypeToCachedReads(queryClient, [savedItemId], selection, result?.sequence);
      else if ("jobId" in target) await applyJobPartTypeToCachedReads(queryClient, target.jobId, selection);
      onSuccess?.();
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["job-imported-assembly"] }),
        queryClient.invalidateQueries({ queryKey: ["imported-part-focus"] }),
        queryClient.invalidateQueries({ queryKey: ["imported-part-collection"] }),
        queryClient.invalidateQueries({ queryKey: ["part-detail"] }),
        invalidateClientWorkspaceQueries(queryClient),
      ]);
    },
  });
  const pending = mutation.isPending;
  const active = saving ?? value;

  return (
    <div
      role="group"
      aria-label="Part type"
      title={title}
      className={cn("inline-flex rounded-[2px] border border-border text-[11px] leading-none", className)}
    >
      {OPTIONS.map((option) => {
        const pressed = active === option.value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={pressed}
            disabled={disabled || pending}
            onClick={() => {
              if (option.value !== value) mutation.mutate(option.value);
            }}
            className={cn(
              "min-h-7 px-2 py-1 text-muted-foreground",
              pressed && "bg-foreground text-background",
              !pressed && "hover:text-foreground",
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
