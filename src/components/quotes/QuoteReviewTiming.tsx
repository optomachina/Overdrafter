import { useMemo } from "react";
import { buildDeliveredComparisonModel, formatCivilDate } from "@/features/quotes/delivered-comparison";
import type { ClientQuoteSelectionOption } from "@/features/quotes/selection";
import { formatLeadTime } from "@/features/quotes/utils";

type Props = Readonly<{
  option: ClientQuoteSelectionOption;
  projection: { now: Date; timeZone: string };
}>;

export function QuoteReviewTiming({ option, projection }: Props) {
  const arrival = useMemo(
    () => buildDeliveredComparisonModel([option], projection).rows[0].arrival,
    [option, projection],
  );
  const lead = option.leadTimeBusinessDays;
  let date = "Arrival unknown";
  if (arrival.kind === "arrival") {
    const label = arrival.provenance === "confirmed" ? "Quoted delivery" : "Est. delivery";
    date = `${label} ${formatCivilDate(arrival.date)}`;
  } else if (arrival.kind === "ships_by") {
    date = `Est. ship date ${formatCivilDate(arrival.shipDate)}`;
  }

  return (
    <div className="mt-2 space-y-1 text-sm text-muted-foreground">
      <p>{date}</p>
      {lead !== null && (
        <p>Lead time {formatLeadTime(lead)}{arrival.kind === "ships_by" ? " · Transit not quoted" : ""}</p>
      )}
    </div>
  );
}
