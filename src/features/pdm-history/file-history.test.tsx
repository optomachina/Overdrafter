import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { useItemHistory } from "./use-item-history";
import { fetchItemHistoryByJobFile } from "./api";

const from = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from } }));

// Two different items use one CAD file. Only the second has an attached drawing.
const versions = [
  { item_id: "right", id: "r9", version_number: 9, job_file_id: "shared", drawing_file_id: null },
  { item_id: "left", id: "l2", version_number: 2, job_file_id: "shared", drawing_file_id: "drawing" },
];
const tables: Record<string, Record<string, unknown>[]> = {
  item_versions: versions,
  items: [{ id: "right" }, { id: "left" }],
  item_revisions: [{ item_id: "left", item_version_id: "l2", scheme: "alpha", label: "B" }],
  job_files: [{ id: "drawing", original_name: "Left.PDF" }],
};

beforeEach(() => {
  from.mockImplementation((table: string) => {
    let rows = tables[table];
    return {
      select() { return this; },
      eq(key: string, value: string) {
        rows = rows.filter((row) => row[key] === value);
        return this;
      },
      in(key: string, ids: unknown[]) {
        rows = rows.filter((row) => ids.includes(row[key]));
        return this;
      },
      order() { return this; },
      limit(count: number) { rows = rows.slice(0, count); return this; },
      maybeSingle() { return { data: rows[0] ?? null }; },
      single() { return { data: rows[0] }; },
      get data() { return rows; },
    };
  });
});

describe("history for shared CAD files", () => {
  it("matches the imported item before limiting to one file association", async () => {
    const result = await fetchItemHistoryByJobFile("shared", "left");
    expect(result?.item.id).toBe("left");
    expect(result?.versions).toMatchObject([{ id: "l2", drawingName: "Left.PDF", revision: { label: "B" } }]);
  });

  it("keeps both configurations distinct while the file history is still cached", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    const view = renderHook((itemId: string) => useItemHistory("shared", itemId), {
      initialProps: "left",
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    try {
      await waitFor(() => expect(view.result.current.data?.item.id).toBe("left"));
      view.rerender("right");
      await waitFor(() => expect(view.result.current.data?.item.id).toBe("right"));
      view.rerender("left");
      expect(view.result.current.data?.versions[0].drawingName).toBe("Left.PDF");
    } finally {
      view.unmount();
      client.clear();
    }
  });

  it("does not substitute a sibling when the requested item has no file association", async () => {
    expect(await fetchItemHistoryByJobFile("shared", "absent")).toBeNull();
    expect(await fetchItemHistoryByJobFile("drawing", "right")).toBeNull();
  });

  it("retains drawing-only lookup and single-file callers", async () => {
    expect((await fetchItemHistoryByJobFile("drawing", "left"))?.item.id).toBe("left");
    expect((await fetchItemHistoryByJobFile("drawing"))?.item.id).toBe("left");
  });
});
