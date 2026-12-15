// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createNativeConversionHandler } from "./handler.js";
import { createNativeConversionRuntime } from "./service-auth.js";
import { paged } from "./resolve.js";

type Row = Record<string, unknown>;
const id = "12345678-1234-4234-8234-123456789abc";
const env = { NATIVE_CONVERTER_TOKEN: "synthetic-token", SUPABASE_URL: "https://example.invalid", SUPABASE_SERVICE_ROLE_KEY: "synthetic-key" };
const ORG = "org-a", OTHER_ORG = "org-b", OWNER = "user-1";
const FRAME = "Dolly Frame Weldment TS1.5.SLDPRT", HANGER = "Pad Hanger Rod 1-4-20 Nylon.SLDPRT";

const file = (fileId: string, job: string, name: string, extra: Row = {}): Row => ({ id: fileId, job_id: job, organization_id: ORG, original_name: name,
  storage_bucket: "job-files", storage_path: `${job}/${fileId}`, file_kind: "cad", derived_from_job_file_id: null, uploaded_by: OWNER,
  content_sha256: `sha-${fileId}`, created_at: "2026-11-01T00:00:00Z", ...extra });
function tables(): Record<string, Row[]> {
  return {
    native_cad_conversions: [{ id, organization_id: ORG, status: "claimed", claimed_by: "worker-1", lease_expires_at: "2026-12-01T00:00:00Z", source_job_file_id: "source" }],
    jobs: [
      { id: "job-dolly", organization_id: ORG, created_by: OWNER, archived_at: null },
      { id: "job-dolly-2", organization_id: ORG, created_by: "user-2", archived_at: null },
      { id: "job-hanger", organization_id: ORG, created_by: OWNER, archived_at: null },
      { id: "job-shared", organization_id: ORG, created_by: "user-3", archived_at: null },
      { id: "job-archived", organization_id: ORG, created_by: OWNER, archived_at: "2026-11-02T00:00:00Z" },
      { id: "job-stranger", organization_id: ORG, created_by: "user-3", archived_at: null },
      { id: "job-other-org", organization_id: OTHER_ORG, created_by: OWNER, archived_at: null },
    ],
    projects: [
      { id: "project-dolly", organization_id: ORG, owner_user_id: OWNER, archived_at: null },
      { id: "project-hanger", organization_id: ORG, owner_user_id: OWNER, archived_at: null },
      { id: "project-other-org", organization_id: OTHER_ORG, owner_user_id: OWNER, archived_at: null },
    ],
    project_jobs: [
      { project_id: "project-dolly", job_id: "job-dolly" }, { project_id: "project-dolly", job_id: "job-dolly-2" },
      { project_id: "project-hanger", job_id: "job-hanger" }, { project_id: "project-hanger", job_id: "job-shared" },
      { project_id: "project-other-org", job_id: "job-other-org" },
    ],
    job_files: [
      file("source", "job-dolly", "Dolly Configs r3.SLDASM"),
      file("frame-project", "job-dolly-2", FRAME),
      file("frame-owner", "job-hanger", FRAME),
      file("hanger", "job-hanger", HANGER),
      file("caster-other-org", "job-other-org", "Caster Plate.SLDPRT", { organization_id: OTHER_ORG }),
      file("axle-archived", "job-archived", "Axle.SLDPRT"),
      file("handle-stranger", "job-stranger", "Handle.SLDPRT"),
      file("wheel-1", "job-hanger", "Wheel Bracket.SLDPRT", { created_at: "2026-11-03T00:00:00Z" }),
      file("wheel-2", "job-shared", "Wheel Bracket.SLDPRT", { created_at: "2026-11-04T00:00:00Z" }),
      file("bolt-old", "job-hanger", "Bolt.SLDPRT", { content_sha256: "same", created_at: "2026-11-03T00:00:00Z" }),
      file("bolt-new", "job-shared", "Bolt.SLDPRT", { content_sha256: "same", created_at: "2026-11-05T00:00:00Z" }),
      file("frame-step", "job-dolly-2", "Dolly Frame Weldment TS1.5.step", { derived_from_job_file_id: "frame-project" }),
    ],
  };
}

function fixture(options: { rpcError?: { code: string }; data?: Record<string, Row[]> } = {}) {
  const data = options.data ?? tables();
  const queries: Array<{ table: string; filters: Array<[string, string, unknown]> }> = [];
  const from = (table: string) => {
    const filters: Array<[string, string, unknown]> = [];
    let window: [number, number] | null = null, single = false;
    queries.push({ table, filters });
    const matches = (row: Row) => filters.every(([op, column, value]) => op === "eq" ? row[column] === value : op === "neq" ? row[column] !== value
      : op === "in" ? (value as unknown[]).includes(row[column]) : op === "is" ? row[column] === value
        : op === "imatch" ? new RegExp(value as string, "i").test(String(row[column])) : false);
    const query = {
      select: () => query, order: () => query, limit: () => query,
      eq: (column: string, value: unknown) => { filters.push(["eq", column, value]); return query; },
      neq: (column: string, value: unknown) => { filters.push(["neq", column, value]); return query; },
      in: (column: string, value: unknown[]) => { filters.push(["in", column, value]); return query; },
      is: (column: string, value: unknown) => { filters.push(["is", column, value]); return query; },
      filter: (column: string, op: string, value: unknown) => { filters.push([op, column, value]); return query; },
      range: (start: number, end: number) => { window = [start, end]; return query; },
      maybeSingle: () => { single = true; return query; },
      then: (resolve: (value: unknown) => void) => {
        let result = (data[table] ?? []).filter(matches).sort((a, b) => String(a.id).localeCompare(String(b.id)));
        if (window) result = result.slice(window[0], window[1] + 1);
        resolve({ data: single ? result[0] ?? null : result, error: null });
      },
    };
    return query;
  };
  const rpc = vi.fn(async () => options.rpcError ? { data: null, error: options.rpcError } : { data: 1, error: null });
  const storage = { from: (bucket: string) => ({ createSignedUrl: vi.fn(async (path: string, seconds: number) => ({ data: { signedUrl: `https://download.invalid/${bucket}/${path}?ttl=${seconds}` }, error: null })) }) };
  const handler = createNativeConversionHandler(createNativeConversionRuntime(env, { rpc, from, storage } as unknown as SupabaseClient, () => Date.parse("2026-11-30T22:00:00Z")));
  const resolve = (body: unknown) => handler(new Request("https://example.invalid/api/native-conversion?action=resolve", { method: "POST", headers: { authorization: "Bearer synthetic-token" }, body: JSON.stringify(body) }));
  return { resolve, rpc, queries };
}
const resolveBody = (names: string[]) => ({ id, worker: "worker-1", names });

describe("native conversion reference resolution", () => {
  it("prefers the source's project over another project of the same owner", async () => {
    const f = fixture();
    const body = await (await f.resolve(resolveBody([FRAME]))).json();
    expect(body).toEqual({ resolved: [{ name: FRAME, fileName: FRAME, url: "https://download.invalid/job-files/job-dolly-2/frame-project?ttl=600", jobFileId: "frame-project", jobId: "job-dolly-2", tier: "project" }], missing: [], ambiguous: [] });
  });

  it("resolves a native file taken out of a package and still ignores a derived STEP", async () => {
    const data = tables();
    data.job_files.push(
      file("deck-member", "job-dolly", "DECK, UPPER, HDPE.SLDPRT", { derived_from_job_file_id: "source" }),
    );
    const f = fixture({ data });
    const body = await (await f.resolve(resolveBody(["DECK, UPPER, HDPE.SLDPRT", FRAME]))).json();
    expect(body.resolved).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "DECK, UPPER, HDPE.SLDPRT", jobFileId: "deck-member", jobId: "job-dolly", tier: "project" }),
      expect.objectContaining({ name: FRAME, jobFileId: "frame-project" }),
    ]));
    expect(JSON.stringify(body)).not.toContain("frame-step");
  });

  it("falls back to the owner's other projects in the same organization, case-insensitively", async () => {
    const f = fixture();
    const name = "pad hanger rod 1-4-20 nylon.sldprt";
    const body = await (await f.resolve(resolveBody([name]))).json();
    expect(body.resolved).toEqual([{ name, fileName: HANGER, url: "https://download.invalid/job-files/job-hanger/hanger?ttl=600", jobFileId: "hanger", jobId: "job-hanger", tier: "owner" }]);
  });

  it("never crosses organizations, archived jobs or other users' unrelated jobs", async () => {
    const f = fixture();
    const body = await (await f.resolve(resolveBody(["Caster Plate.SLDPRT", "Axle.SLDPRT", "Handle.SLDPRT", "Never Uploaded.SLDPRT"]))).json();
    expect(body).toEqual({ resolved: [], missing: ["Caster Plate.SLDPRT", "Axle.SLDPRT", "Handle.SLDPRT", "Never Uploaded.SLDPRT"], ambiguous: [] });
    for (const query of f.queries.filter(q => ["jobs", "projects", "job_files"].includes(q.table)))
      expect(query.filters).toContainEqual(["eq", "organization_id", ORG]);
  });

  it("returns differing candidates as ambiguous without a URL and resolves identical bytes to the newest", async () => {
    const f = fixture();
    const body = await (await f.resolve(resolveBody(["Wheel Bracket.SLDPRT", "Bolt.SLDPRT"]))).json();
    // Owner-tier candidates carry no ids of the uploader's other jobs or projects.
    expect(body.ambiguous).toEqual([{ name: "Wheel Bracket.SLDPRT", tier: "owner", candidates: [
      { fileName: "Wheel Bracket.SLDPRT", createdAt: "2026-11-04T00:00:00Z" },
      { fileName: "Wheel Bracket.SLDPRT", createdAt: "2026-11-03T00:00:00Z" },
    ] }]);
    expect(JSON.stringify(body.ambiguous)).not.toContain("download.invalid");
    expect(body.resolved).toEqual([expect.objectContaining({ name: "Bolt.SLDPRT", jobFileId: "bolt-new", tier: "owner" })]);
  });

  it("records the server's own resolution through the RPC", async () => {
    const f = fixture();
    await f.resolve(resolveBody([FRAME, HANGER, "Wheel Bracket.SLDPRT", "Caster Plate.SLDPRT", FRAME.toLowerCase()]));
    expect(f.rpc).toHaveBeenCalledTimes(1);
    expect(f.rpc).toHaveBeenCalledWith("native_conversion_record_resolutions", { p_id: id, p_worker: "worker-1", p_resolutions: [
      { name: FRAME, status: "resolved", tier: "project", jobFileId: "frame-project", jobId: "job-dolly-2" },
      { name: HANGER, status: "resolved", tier: "owner", jobFileId: null, jobId: null },
      { name: "Wheel Bracket.SLDPRT", status: "ambiguous", tier: "owner", jobFileId: null, jobId: null, candidates: [
        { fileName: "Wheel Bracket.SLDPRT", createdAt: "2026-11-04T00:00:00Z" },
        { fileName: "Wheel Bracket.SLDPRT", createdAt: "2026-11-03T00:00:00Z" },
      ] },
      { name: "Caster Plate.SLDPRT", status: "missing", tier: null, jobFileId: null, jobId: null },
    ] });
    expect(JSON.stringify(f.rpc.mock.calls)).not.toMatch(/job-hanger|job-shared|project-hanger|"hanger"|wheel-/);
  });

  it("keeps ids on project-tier candidates, limited to the source's same-organization projects", async () => {
    const data = tables();
    data.job_files.push(file("spacer-1", "job-dolly", "Spacer.SLDPRT", { created_at: "2026-11-03T00:00:00Z" }),
      file("spacer-2", "job-dolly-2", "Spacer.SLDPRT", { created_at: "2026-11-04T00:00:00Z" }));
    data.project_jobs.push({ project_id: "project-other-org", job_id: "job-dolly" }, { project_id: "project-other-org", job_id: "job-dolly-2" },
      { project_id: "project-hanger", job_id: "job-dolly-2" });
    const f = fixture({ data });
    const body = await (await f.resolve(resolveBody(["Spacer.SLDPRT"]))).json();
    const candidates = [
      { jobFileId: "spacer-2", jobId: "job-dolly-2", projectIds: ["project-dolly"], fileName: "Spacer.SLDPRT", createdAt: "2026-11-04T00:00:00Z" },
      { jobFileId: "spacer-1", jobId: "job-dolly", projectIds: ["project-dolly"], fileName: "Spacer.SLDPRT", createdAt: "2026-11-03T00:00:00Z" },
    ];
    expect(body).toEqual({ resolved: [], missing: [], ambiguous: [{ name: "Spacer.SLDPRT", tier: "project", candidates }] });
    expect(f.rpc).toHaveBeenCalledWith("native_conversion_record_resolutions", { p_id: id, p_worker: "worker-1", p_resolutions: [
      { name: "Spacer.SLDPRT", status: "ambiguous", tier: "project", jobFileId: null, jobId: null, candidates },
    ] });
    // Project ids are verified against the organization before their jobs are read.
    expect(f.queries.find(q => q.table === "projects" && q.filters.some(([op, column]) => op === "in" && column === "id"))?.filters)
      .toContainEqual(["eq", "organization_id", ORG]);
    for (const query of f.queries.filter(q => q.table === "project_jobs" && q.filters.some(([, column]) => column === "project_id")))
      expect(query.filters.find(([, column]) => column === "project_id")?.[2]).not.toContain("project-other-org");
  });

  it("records which files reference each name, merging case variants, without returning it", async () => {
    const f = fixture();
    const response = await f.resolve({ ...resolveBody([FRAME, "Caster Plate.SLDPRT", FRAME.toLowerCase()]), referencedBy: {
      [FRAME]: ["Dolly Configs r3.SLDASM"], [FRAME.toLowerCase()]: ["Dolly Configs r3.SLDASM", "Dolly Sub.sldasm"] } });
    expect(JSON.stringify(await response.json())).not.toContain("referencedBy");
    expect(f.rpc).toHaveBeenCalledWith("native_conversion_record_resolutions", { p_id: id, p_worker: "worker-1", p_resolutions: [
      { name: FRAME, status: "resolved", tier: "project", jobFileId: "frame-project", jobId: "job-dolly-2", referencedBy: ["Dolly Configs r3.SLDASM", "Dolly Sub.sldasm"] },
      { name: "Caster Plate.SLDPRT", status: "missing", tier: null, jobFileId: null, jobId: null },
    ] });
  });

  it("rejects an invalid referencedBy before any database call", async () => {
    const f = fixture();
    const bad: unknown[] = [null, [], "Dolly Configs r3.SLDASM", { [HANGER]: ["Dolly Configs r3.SLDASM"] }, { [FRAME]: [] }, { [FRAME]: "Dolly Configs r3.SLDASM" },
      { [FRAME]: ["C:\\Users\\blaine\\Dolly Configs r3.SLDASM"] }, { [FRAME]: ["Dolly Configs r3.step"] }, { [FRAME]: [3] },
      { [FRAME]: Array.from({ length: 21 }, (_, i) => `Sub ${i}.sldasm`) }];
    for (const referencedBy of bad) expect((await f.resolve({ ...resolveBody([FRAME]), referencedBy })).status).toBe(400);
    expect(f.queries).toEqual([]); expect(f.rpc).not.toHaveBeenCalled();
    expect((await f.resolve({ ...resolveBody([FRAME]), referencedBy: { [FRAME]: Array.from({ length: 20 }, (_, i) => `Sub ${i}.SLDPRT`) } })).status).toBe(200);
  });

  it("validates names before any database call", async () => {
    const f = fixture();
    const bad = [[], ["../Pad.SLDPRT"], ["dir/Pad.SLDPRT"], ["dir\\Pad.SLDPRT"], ["Pad.step"], ["Pad.SLDDRW"], [`${"a".repeat(250)}.sldprt`], ["Pad\u0001.sldprt"], [3],
      Array.from({ length: 501 }, (_, i) => `Part ${i}.sldprt`)];
    for (const names of bad) expect((await f.resolve(resolveBody(names as string[]))).status).toBe(400);
    expect((await f.resolve({ worker: "worker-1", names: [FRAME] })).status).toBe(400);
    expect(f.queries).toEqual([]); expect(f.rpc).not.toHaveBeenCalled();
    expect((await f.resolve(resolveBody(Array.from({ length: 500 }, (_, i) => `Part ${i}.SLDASM`)))).status).toBe(200);
  });

  it("rejects a conversion not claimed by this worker with a live lease", async () => {
    for (const change of [{ claimed_by: "worker-2" }, { status: "queued" }, { lease_expires_at: "2026-11-30T21:59:59Z" }, { id: "other" }]) {
      const data = tables(); Object.assign(data.native_cad_conversions[0], change);
      const f = fixture({ data });
      expect((await f.resolve(resolveBody([FRAME]))).status).toBe(409);
      expect(f.rpc).not.toHaveBeenCalled();
    }
    expect((await fixture({ rpcError: { code: "P0001" } }).resolve(resolveBody([FRAME]))).status).toBe(409);
  });

  it("fails closed with resolution_unavailable when the record RPC is not deployed", async () => {
    for (const code of ["PGRST202", "42883"]) {
      const response = await fixture({ rpcError: { code } }).resolve(resolveBody([FRAME]));
      expect(response.status).toBe(503); expect(await response.json()).toEqual({ error: "resolution_unavailable" });
    }
    const other = await fixture({ rpcError: { code: "XX000" } }).resolve(resolveBody([FRAME]));
    expect(other.status).toBe(503); expect(await other.json()).toEqual({ error: "conversion_unavailable" });
  });
});

describe("paged PostgREST lists", () => {
  it("loads every row past the 1000-row cap and stops on a short page", async () => {
    const rows = Array.from({ length: 1001 }, (_, index) => ({ id: `row-${index}` }));
    const ranges: Array<[number, number]> = [];
    const loaded = await paged<{ id: string }>(async (from, to) => {
      ranges.push([from, to]);
      return { data: rows.slice(from, to + 1), error: null };
    });
    expect(loaded).toHaveLength(1001);
    expect(loaded[0]?.id).toBe("row-0");
    expect(loaded[1000]?.id).toBe("row-1000");
    expect(ranges).toEqual([[0, 999], [1000, 1999]]);
  });

  it("throws unavailable when a page errors or the list exceeds the safety cap", async () => {
    await expect(paged(async () => ({ data: null, error: { message: "denied" } }))).rejects.toThrow("unavailable");
    await expect(paged(async (from) => ({ data: Array.from({ length: 1000 }, (_, i) => from + i), error: null }))).rejects.toThrow("unavailable");
  });
});
