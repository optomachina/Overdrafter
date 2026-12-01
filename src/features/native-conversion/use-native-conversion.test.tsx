import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { CASTER, PAD, dollyConversion } from "./dolly-assembly.fixture";

const supabaseMock = vi.hoisted(() => {
  const rows: Record<string, unknown> = {};
  const select = vi.fn();
  const from = vi.fn((table: string) => ({
    select: (columns: string) => {
      select(table, columns);
      return { eq: () => ({ maybeSingle: () => Promise.resolve({ data: rows[table] ?? null, error: null }) }) };
    },
  }));
  return { rows, select, from };
});
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: supabaseMock.from } }));

import { NATIVE_CONVERSION_COLUMNS, parseNativeConversion, useNativeConversion } from "./use-native-conversion";

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>
);

describe("useNativeConversion", () => {
  it("selects the reference columns, parses them and keeps the last output while a reconversion is queued", async () => {
    supabaseMock.rows.native_cad_conversions = dollyConversion("queued", { output_job_file_id: "file-dolly-step" });
    supabaseMock.rows.job_files = { id: "file-dolly-step", original_name: "Dolly Configs r3.step" };
    const { result } = renderHook(() => useNativeConversion("file-dolly", true), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(supabaseMock.select).toHaveBeenCalledWith("native_cad_conversions", NATIVE_CONVERSION_COLUMNS);
    expect(NATIVE_CONVERSION_COLUMNS).toContain("missing_references");
    expect(NATIVE_CONVERSION_COLUMNS).toContain("reference_resolutions");
    const conversion = result.current.data?.conversion;
    expect(conversion?.status).toBe("queued");
    expect(conversion?.missing_references).toContain(CASTER);
    expect(conversion?.reference_resolutions.find((entry) => entry.name === PAD)?.candidates).toHaveLength(2);
    expect(result.current.data?.derivedFile?.id).toBe("file-dolly-step");
  });

  it("drops rows and fields with an unexpected shape", () => {
    expect(parseNativeConversion(null)).toBeNull();
    expect(parseNativeConversion({ status: "exploded" })).toBeNull();
    expect(parseNativeConversion({ status: "failed", error: 3, missing_references: "x", reference_resolutions: {} })).toEqual({
      status: "failed", output_job_file_id: null, error: null, missing_references: [], reference_resolutions: [],
    });
  });
});
