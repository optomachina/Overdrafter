// @vitest-environment node

import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchPartContext, resolveRequirementProcess } from "./partContext";

describe("resolveRequirementProcess", () => {
  it("returns the trimmed process from the approved requirement snapshot", () => {
    expect(resolveRequirementProcess({ process: "  CNC Machining  " })).toBe(
      "CNC Machining",
    );
  });

  it("returns null when the approved requirement snapshot has no usable process", () => {
    expect(resolveRequirementProcess(null)).toBeNull();
    expect(resolveRequirementProcess({ process: "  " })).toBeNull();
    expect(resolveRequirementProcess({ process: 42 })).toBeNull();
  });
});

type Row = Record<string, unknown>;

function fakeSupabase(tables: Record<string, Row[]>) {
  const client = {
    from(table: string) {
      let rows = tables[table] ?? [];
      let single = false;
      const builder: Record<string, unknown> = {
        select: () => builder,
        eq: (column: string, value: unknown) => {
          rows = rows.filter((row) => row[column] === value);
          return builder;
        },
        in: (column: string, values: unknown[]) => {
          rows = rows.filter((row) => values.includes(row[column]));
          return builder;
        },
        not: (column: string, _op: string, value: unknown) => {
          rows = rows.filter((row) => row[column] !== value);
          return builder;
        },
        single: () => {
          single = true;
          return builder;
        },
        maybeSingle: () => {
          single = true;
          return builder;
        },
        then: (resolve: (value: unknown) => unknown) =>
          resolve({ data: single ? (rows[0] ?? null) : rows, error: null }),
      };
      return builder;
    },
  };
  return { client: client as unknown as SupabaseClient };
}

const file = (id: string, name: string, extra: Row = {}): Row => ({
  id,
  job_id: "job-1",
  organization_id: "org-1",
  original_name: name,
  file_kind: "cad",
  ...extra,
});

describe("fetchPartContext quote CAD file", () => {
  const nativeTables = (): Record<string, Row[]> => ({
    parts: [{ id: "part-1", cad_file_id: "native-1", drawing_file_id: null }],
    job_files: [
      file("native-1", "bracket.SLDPRT"),
      file("step-old", "bracket.step", { derived_from_job_file_id: "native-1", created_at: "2026-12-01T00:00:00Z" }),
      file("step-new", "bracket.step", { derived_from_job_file_id: "native-1", created_at: "2026-12-02T00:00:00Z" }),
      file("step-other", "other.step", { derived_from_job_file_id: "native-2", created_at: "2026-12-03T00:00:00Z" }),
    ],
    native_cad_conversions: [
      { source_job_file_id: "native-1", status: "succeeded", output_job_file_id: "step-old" },
      { source_job_file_id: "native-1", status: "succeeded", output_job_file_id: "step-new" },
      { source_job_file_id: "native-1", status: "failed", output_job_file_id: null },
    ],
    approved_part_requirements: [],
  });

  it("quotes a converted native part from its newest derived STEP, never the native file", async () => {
    const { client } = fakeSupabase(nativeTables());
    const quote = await fetchPartContext(client, "part-1", { quoteCad: true });
    expect(quote.cadFile?.id).toBe("step-new");
    const own = await fetchPartContext(client, "part-1");
    expect(own.cadFile?.id).toBe("native-1");
  });

  it("falls back to the native file while no conversion has succeeded", async () => {
    const tables = nativeTables();
    tables.native_cad_conversions = [{ source_job_file_id: "native-1", status: "failed", output_job_file_id: null }];
    const { client } = fakeSupabase(tables);
    const quote = await fetchPartContext(client, "part-1", { quoteCad: true });
    expect(quote.cadFile?.id).toBe("native-1");
  });

  it("ignores a derived file from another job or one that is not a STEP", async () => {
    const tables = nativeTables();
    tables.job_files = [
      file("native-1", "bracket.SLDPRT"),
      file("step-foreign", "bracket.step", { job_id: "job-2", derived_from_job_file_id: "native-1" }),
      file("mesh", "bracket.stl", { derived_from_job_file_id: "native-1" }),
    ];
    tables.native_cad_conversions = [
      { source_job_file_id: "native-1", status: "succeeded", output_job_file_id: "step-foreign" },
      { source_job_file_id: "native-1", status: "succeeded", output_job_file_id: "mesh" },
    ];
    const { client } = fakeSupabase(tables);
    const quote = await fetchPartContext(client, "part-1", { quoteCad: true });
    expect(quote.cadFile?.id).toBe("native-1");
  });

  it("leaves a plain STEP part unchanged and does not look for conversions", async () => {
    const tables = nativeTables();
    tables.parts = [{ id: "part-1", cad_file_id: "plain-1", drawing_file_id: null }];
    tables.job_files = [file("plain-1", "plate.step")];
    tables.native_cad_conversions = [{ source_job_file_id: "plain-1", status: "succeeded", output_job_file_id: "step-new" }];
    const { client } = fakeSupabase(tables);
    const quote = await fetchPartContext(client, "part-1", { quoteCad: true });
    expect(quote.cadFile?.id).toBe("plain-1");
  });
});
