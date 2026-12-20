import { useEffect, useMemo, useState } from "react";

type QuoteGroup = { options: readonly { isSelectable: boolean; validUntil?: string | null }[] };

// Re-run the existing selection rules at the first instant *after* a validity
// boundary. A project needs one timer across all its parts, including unfocused ones.
export function useExpiringQuoteResults<T extends Record<string, QuoteGroup>>(build: (now: Date) => T): T {
  const [expiredThrough, setExpiredThrough] = useState(0);
  const results = useMemo(
    () => build(new Date(Math.max(Date.now(), expiredThrough))),
    [build, expiredThrough],
  );

  useEffect(() => {
    let next = Infinity;
    for (const group of Object.values(results)) {
      for (const option of group.options) {
        if (!option.isSelectable || !option.validUntil) continue;
        const deadline = Date.parse(option.validUntil);
        if (Number.isFinite(deadline)) next = Math.min(next, deadline + 1);
      }
    }
    if (!Number.isFinite(next)) return;

    let timer: number;
    const check = () => {
      window.clearTimeout(timer);
      const now = Date.now();
      if (now >= next) {
        setExpiredThrough(now);
      } else {
        // A quote can outlast the maximum delay supported by browser timers.
        timer = window.setTimeout(check, Math.min(next - now, 2_147_483_647));
      }
    };
    check();
    document.addEventListener("visibilitychange", check);
    window.addEventListener("pageshow", check);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("pageshow", check);
    };
  }, [results]);

  return results;
}
