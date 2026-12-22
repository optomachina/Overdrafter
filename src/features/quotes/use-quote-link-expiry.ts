import { useEffect, useReducer } from "react";
import type { PurchasingLinkOption } from "./vendor-purchasing-links";

// Refresh the panel and its link notice together. A quote is valid through
// the exact expiry instant, independently of the chart's date projection.
export function useQuoteLinkExpiry(options: readonly PurchasingLinkOption[]) {
  const [, refresh] = useReducer((version: number) => version + 1, 0);
  const now = Date.now();
  let next = Infinity;
  for (const option of options) {
    if (!option.quoteUrl || !option.validUntil || !option.isSelectable || option.invalidatedAt) continue;
    const expires = Date.parse(option.validUntil);
    if (expires >= now) next = Math.min(next, expires + 1);
  }

  useEffect(() => {
    if (!Number.isFinite(next)) return;
    let timer: number;
    const schedule = () => {
      const remaining = next - Date.now();
      if (remaining <= 0) refresh();
      else timer = window.setTimeout(schedule, Math.min(remaining, 2_147_483_647));
    };
    schedule();
    return () => window.clearTimeout(timer);
  }, [next]);
}
