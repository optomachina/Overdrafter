import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useExpiringQuoteResults } from "./use-expiring-quote-results";

const start = Date.parse("2026-12-01T00:00:00Z");
const build = (delays: (number | null)[]) => vi.fn((now: Date) =>
  Object.fromEntries(delays.map((ms, index) => [index, {
    options: [{
      validUntil: ms === null ? null : new Date(start + ms).toISOString(),
      isSelectable: ms === null || start + ms >= now.getTime(),
    }],
  }])),
);
const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(start);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("open comparison validity", () => {
  it("uses one timer for all jobs and respects inclusive and simultaneous deadlines", () => {
    const quotes = build([12, 4, 4, null, -1]);
    const { result } = renderHook(() => useExpiringQuoteResults(quotes));
    const current = () => Object.values(result.current).map(group => group.options[0].isSelectable);
    expect(vi.getTimerCount()).toBe(1);
    advance(4);
    expect(current()).toEqual([true, true, true, true, false]);
    advance(1);
    expect(current()).toEqual([true, false, false, true, false]);
    advance(8);
    expect(current()).toEqual([false, false, false, true, false]);
    expect(vi.getTimerCount()).toBe(0);
    expect(quotes).toHaveBeenCalledTimes(3);
  });

  it.each(["visibilitychange", "pageshow"])("catches up on %s without a timer tick", event => {
    const quotes = build([0, 5]);
    const { result } = renderHook(() => useExpiringQuoteResults(quotes));
    vi.setSystemTime(start + 2000);
    act(() => { (event === "pageshow" ? window : document).dispatchEvent(new Event(event)); });
    expect(result.current[0].options[0].isSelectable).toBe(false);
    expect(result.current[1].options[0].isSelectable).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("replaces the schedule with the new workspace and cleans up on unmount", () => {
    const old = build([5]);
    const next = build([500]);
    const { rerender, unmount } = renderHook(fn => useExpiringQuoteResults(fn), { initialProps: old });
    rerender(next);
    advance(10);
    expect(old).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledTimes(1);
    unmount();
    window.dispatchEvent(new Event("pageshow"));
    expect(vi.getTimerCount()).toBe(0);
  });

  it("schedules a long quote without overflowing or expiring it early", () => {
    const duration = 30 * 86_400_000;
    const quotes = build([duration]);
    const { result } = renderHook(() => useExpiringQuoteResults(quotes));
    advance(duration);
    expect(quotes).toHaveBeenCalledTimes(1);
    advance(1);
    expect(result.current[0].options[0].isSelectable).toBe(false);
  });
});
