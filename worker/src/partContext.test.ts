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

function fakeSupabase(
  tables: Record<string, Row[]>,
  rpcResult: { data: unknown; error: unknown } = { data: null, error: null },
) {
  const rpcCalls: Array<{ fn: string; args: unknown }> = [];
  const client = {
    rpc(fn: string, args: unknown) {
      rpcCalls.push({ fn, args });
      return Promise.resolve(rpcResult);
    },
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
  return { client: client as unknown as SupabaseClient, rpcCalls };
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
  const tables = (): Record<string, Row[]> => ({
    parts: [
      { id: "part-1", job_id: "job-1", organization_id: "org-1", cad_file_id: "native-1", drawing_file_id: null },
    ],
    job_files: [
      file("native-1", "bracket.SLDPRT"),
      file("step-new", "bracket.step", { derived_from_job_file_id: "native-1" }),
      file("step-foreign-job", "bracket.step", { job_id: "job-2" }),
      file("step-foreign-org", "bracket.step", { organization_id: "org-2" }),
    ],
    approved_part_requirements: [],
  });

  it("quotes from the file the database chooses, never recomputing it", async () => {
    const { client, rpcCalls } = fakeSupabase(tables(), { data: "step-new", error: null });
    const quote = await fetchPartContext(client, "part-1", { quoteCad: true });
    expect(quote.cadFile?.id).toBe("step-new");
    expect(rpcCalls).toEqual([{ fn: "api_worker_quote_cad_file_id", args: { p_part_id: "part-1" } }]);
  });

  it("keeps the part's own CAD file when the database chooses it", async () => {
    const { client } = fakeSupabase(tables(), { data: "native-1", error: null });
    const quote = await fetchPartContext(client, "part-1", { quoteCad: true });
    expect(quote.cadFile?.id).toBe("native-1");
  });

  it("falls back to the part's own CAD file when the database names none", async () => {
    const { client } = fakeSupabase(tables(), { data: null, error: null });
    const quote = await fetchPartContext(client, "part-1", { quoteCad: true });
    expect(quote.cadFile?.id).toBe("native-1");
  });

  it("does not ask the database unless the quote path opts in", async () => {
    const { client, rpcCalls } = fakeSupabase(tables(), { data: "step-new", error: null });
    const own = await fetchPartContext(client, "part-1");
    expect(own.cadFile?.id).toBe("native-1");
    expect(rpcCalls).toEqual([]);
  });

  it("refuses a chosen file from another job or organization or one that does not exist", async () => {
    for (const id of ["step-foreign-job", "step-foreign-org", "missing"]) {
      const { client } = fakeSupabase(tables(), { data: id, error: null });
      await expect(fetchPartContext(client, "part-1", { quoteCad: true })).rejects.toThrow(/outside its job/);
    }
  });

  it("surfaces an RPC failure instead of quoting the native file", async () => {
    const failure = new Error("rpc failed");
    const { client } = fakeSupabase(tables(), { data: null, error: failure });
    await expect(fetchPartContext(client, "part-1", { quoteCad: true })).rejects.toBe(failure);
  });
});
