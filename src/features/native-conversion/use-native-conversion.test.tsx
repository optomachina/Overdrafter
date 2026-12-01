import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CASTER, PAD, dollyConversion } from "./dolly-assembly.fixture";

const supabaseMock = vi.hoisted(() => {
  const rows: Record<string, unknown> = {};
  /** Columns PostgREST rejects, as it does before the reference-resolution migration is applied. */
  const unknownColumns = new Set<string>();
  const missingCode = { value: "42703" };
  const select = vi.fn();
  const from = vi.fn((table: string) => ({
    select: (columns: string) => {
      select(table, columns);
      const unknown = columns.split(",").map((column) => column.trim()).find((column) => unknownColumns.has(column));
      const response = unknown
        ? { data: null, error: { code: missingCode.value, message: `column native_cad_conversions.${unknown} does not exist` } }
        : { data: rows[table] ?? null, error: null };
      return { eq: () => ({ maybeSingle: () => Promise.resolve(response) }) };
    },
  }));
  return { rows, unknownColumns, missingCode, select, from };
});
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: supabaseMock.from } }));

import {
  LEGACY_NATIVE_CONVERSION_COLUMNS,
  NATIVE_CONVERSION_COLUMNS,
  parseNativeConversion,
  useNativeConversion,
} from "./use-native-conversion";

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>
);

describe("useNativeConversion", () => {
  beforeEach(() => {
    supabaseMock.select.mockClear();
    supabaseMock.unknownColumns.clear();
    supabaseMock.missingCode.value = "42703";
  });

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

  it.each(["42703", "PGRST204"])("retries once without reference_resolutions on %s", async (code) => {
    supabaseMock.missingCode.value = code;
    supabaseMock.unknownColumns.add("reference_resolutions");
    const { reference_resolutions: _unused, ...legacyRow } = dollyConversion("succeeded");
    supabaseMock.rows.native_cad_conversions = legacyRow;
    supabaseMock.rows.job_files = { id: "file-dolly-step", original_name: "Dolly Configs r3.step" };
    const { result } = renderHook(() => useNativeConversion("file-dolly", true), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(supabaseMock.select.mock.calls.filter(([table]) => table === "native_cad_conversions").map(([, columns]) => columns))
      .toEqual([NATIVE_CONVERSION_COLUMNS, LEGACY_NATIVE_CONVERSION_COLUMNS]);
    expect(result.current.data?.conversion).toMatchObject({ status: "succeeded", missing_references: legacyRow.missing_references, reference_resolutions: [] });
    expect(result.current.data?.derivedFile?.id).toBe("file-dolly-step");
  });

  it("retries only once, then surfaces the error", async () => {
    supabaseMock.unknownColumns.add("status");
    const { result } = renderHook(() => useNativeConversion("file-dolly", true), { wrapper });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(supabaseMock.select.mock.calls.filter(([table]) => table === "native_cad_conversions")).toHaveLength(2);
  });

  it("drops rows and fields with an unexpected shape", () => {
    expect(parseNativeConversion(null)).toBeNull();
    expect(parseNativeConversion({ status: "exploded" })).toBeNull();
    expect(parseNativeConversion({ status: "failed", error: 3, missing_references: "x", reference_resolutions: {} })).toEqual({
      status: "failed", output_job_file_id: null, error: null, missing_references: [], reference_resolutions: [],
    });
  });
});
