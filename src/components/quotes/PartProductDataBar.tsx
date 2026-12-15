import { cn } from "@/lib/utils";
import { formatTolerance, formatTextValue } from "@/features/quotes/format-part-fields";
import { requestedServicesSupportQuoteFields } from "@/features/quotes/service-intent";
import type { ClientPartRequestUpdateInput, DrawingExtractionData, JobPartSummary, PartAggregate } from "@/features/quotes/types";

type PartProductDataBarProps = {
  readonly part: PartAggregate | null | undefined;
  readonly summary: JobPartSummary | null | undefined;
  readonly extraction: DrawingExtractionData | null | undefined;
  readonly draft: ClientPartRequestUpdateInput | null;
  /** `strip` (OVD-1227): one line of mono key/values under the viewer. */
  readonly variant?: "stacked" | "strip";
  readonly className?: string;
};

type DataField = {
  label: string;
  value: string;
};

function resolveQuantityValue(input: PartProductDataBarProps): string {
  const { part, summary, draft } = input;
  const showQuoteFields = requestedServicesSupportQuoteFields(
    draft?.requestedServiceKinds ?? summary?.requestedServiceKinds,
  );

  if (showQuoteFields && draft?.requestedQuoteQuantities.length) {
    return draft.requestedQuoteQuantities.join(" / ");
  }

  if (draft?.quantity) {
    return String(draft.quantity);
  }

  if (summary?.quantity) {
    return String(summary.quantity);
  }

  if (part?.quantity) {
    return String(part.quantity);
  }

  return "—";
}

function buildDataFields(input: PartProductDataBarProps): DataField[] {
  const { part, extraction, draft } = input;
  const threadValue =
    formatTextValue(draft?.threads) ||
    formatTextValue(extraction?.threads?.join(", "));

  const fields = [
    {
      label: "Material",
      value:
        draft?.material?.trim() ||
        part?.clientRequirement?.material ||
        part?.approvedRequirement?.material ||
        extraction?.material.normalized ||
        extraction?.material.raw ||
        "—",
    },
    {
      label: "Finish",
      value:
        draft?.finish?.trim() ||
        part?.clientRequirement?.finish ||
        part?.approvedRequirement?.finish ||
        extraction?.quoteFinish ||
        extraction?.finish.normalized ||
        extraction?.finish.raw ||
        "—",
    },
    {
      label: "Tolerance",
      value: formatTolerance(
        draft?.tightestToleranceInch ??
          part?.clientRequirement?.tightestToleranceInch ??
          part?.approvedRequirement?.tightest_tolerance_inch ??
          extraction?.tightestTolerance.valueInch ??
          null,
      ),
    },
    {
      label: "Quantity",
      value: resolveQuantityValue(input),
    },
  ];

  if (threadValue) {
    fields.push({ label: "Thread", value: threadValue });
  }

  return fields;
}

export function PartProductDataBar({ part, summary, extraction, draft, variant = "stacked", className }: PartProductDataBarProps) {
  const fields = buildDataFields({ part, summary, extraction, draft });

  if (variant === "strip") {
    return (
      <dl className={cn("flex min-w-0 flex-wrap items-baseline gap-x-5 gap-y-0.5 font-mono lg:flex-nowrap lg:overflow-hidden lg:whitespace-nowrap", className)}>
        {fields.map((field) => (
          <div key={field.label} className="flex items-baseline gap-1.5">
            <dt className="text-[10px] font-medium uppercase tracking-[0.1em] text-muted-foreground">{field.label}</dt>
            <dd className="text-[12px] text-foreground">{field.value}</dd>
          </div>
        ))}
      </dl>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      {fields.map((field) => (
        <div key={field.label} className="flex items-baseline gap-1.5">
          <span className="text-[11px] text-muted-foreground">{field.label}</span>
          <span className="text-[12px] font-medium text-foreground">{field.value}</span>
        </div>
      ))}
    </div>
  );
}
