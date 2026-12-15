// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createNativeConversionHandler } from "./handler.js";
import { createNativeConversionRuntime } from "./service-auth.js";

const id = "12345678-1234-4234-8234-123456789abc";
const source = { id: "source", original_name: "part.sldprt", storage_bucket: "files", storage_path: "source", job_id: "job" };
const sibling = { ...source, id: "sibling", original_name: "other.sldasm", storage_path: "other" };
const env = { NATIVE_CONVERTER_TOKEN: "synthetic-token", SUPABASE_URL: "https://example.invalid", SUPABASE_SERVICE_ROLE_KEY: "synthetic-key" };
function fixture(options: { empty?: boolean; missing?: boolean; configured?: boolean; exportError?: { code: string } } = {}) {
  const rpc = vi.fn(async (name: string) => name === "native_conversion_record_export"
    ? (options.exportError ? { data: null, error: options.exportError } : { data: 2, error: null })
    : ({ data: name === "native_conversion_claim" ? (options.empty ? [] : [{ id, source_job_file_id: "source" }]) : name === "native_conversion_complete" ? "derived-id" : "queued", error: null }));
  const from = (table: string) => {
    let single = false;
    const query = {
      select: () => query, eq: () => query, in: () => query, is: () => query, neq: () => query, filter: () => query, limit: () => query, order: () => query, range: () => query,
      single: () => { single = true; return query; },
      then: (resolve: (value: unknown) => void) => resolve({ data: table === "native_cad_conversions" ? { source_job_file_id: "source" } : table === "project_jobs" ? [] : single ? source : [sibling], error: null }),
    };
    return query;
  };
  const storage = { from: () => ({ createSignedUrl: async (path: string) => ({ data: { signedUrl: `https://download.invalid/${path}` }, error: null }),
    createSignedUploadUrl: async () => ({ data: { signedUrl: "https://upload.invalid", token: "upload-token" }, error: null }),
    list: async () => ({ data: options.missing ? [] : [{ name: "part.step" }], error: null }) }) };
  const handler = createNativeConversionHandler(createNativeConversionRuntime(options.configured === false ? {} : env, { rpc, from, storage } as unknown as SupabaseClient, () => 46656));
  const request = (action: string, body: unknown, token = "synthetic-token", method = "POST") => handler(new Request(`https://example.invalid/api/native-conversion?action=${action}`, { method, headers: { authorization: `Bearer ${token}` }, ...(method === "POST" ? { body: JSON.stringify(body) } : {}) }));
  return { request, rpc };
}
const complete = { id, worker: "worker-1", stepPath: `derived/${id}/part.step`, stepSha256: "a".repeat(64), stepBytes: 10, swVersion: "2022", missingReferences: [] };
describe("native conversion endpoint", () => {
  it("rejects non POST and unknown actions", async () => {
    const f = fixture(); expect((await f.request("claim", {}, undefined, "GET")).status).toBe(405); expect((await f.request("unknown", {})).status).toBe(400);
  });
  it("requires configuration and authentication", async () => {
    expect((await fixture({ configured: false }).request("claim", {})).status).toBe(503);
    expect((await fixture().request("claim", {}, "wrong")).status).toBe(401);
  });
  it("returns no conversion for an empty claim", async () => {
    expect(await (await fixture({ empty: true }).request("claim", { worker: "worker-1" })).json()).toEqual({ conversion: null });
  });
  it("signs the source, siblings and STEP upload", async () => {
    const f = fixture(); const response = await f.request("claim", { worker: "worker-1" });
    expect(await response.json()).toEqual({ conversion: { id, sourceFileName: "part.sldprt", sourceUrl: "https://download.invalid/source", siblings: [{ fileName: "other.sldasm", url: "https://download.invalid/other" }], upload: { path: `derived/${id}/part-1000.step`, signedUrl: "https://upload.invalid", token: "upload-token" } } });
  });
  it("completes only when the STEP exists", async () => {
    const f = fixture(); expect(await (await f.request("complete", complete)).json()).toEqual({ ok: true, jobFileId: "derived-id" });
    expect(f.rpc).toHaveBeenCalledWith("native_conversion_complete", expect.objectContaining({ p_step_path: complete.stepPath, p_missing: [] }));
    const missing = fixture({ missing: true }); expect((await missing.request("complete", complete)).status).toBe(409); expect(missing.rpc).not.toHaveBeenCalled();
  });
  it("validates bodies before making calls", async () => {
    const f = fixture();
    for (const body of [{ ...complete, stepPath: `derived/${id}/../bad.step` }, { ...complete, stepBytes: 0 }, { ...complete, stepSha256: "bad" }, { ...complete, missingReferences: [3] }]) expect((await f.request("complete", body)).status).toBe(400);
    expect((await f.request("claim", { worker: "bad worker" })).status).toBe(400); expect(f.rpc).not.toHaveBeenCalled();
  });
  it("validates the optional export report", async () => {
    const f = fixture();
    const good = { ...complete, exportedConfiguration: "SheetMetal-Rivet", droppedReferences: [{ name: "Dolly Deck HDPE.SLDPRT", reason: "suppressed", instances: 1 }] };
    expect((await f.request("complete", good)).status).toBe(200);
    expect((await f.request("complete", { ...complete, exportedConfiguration: null, droppedReferences: [] })).status).toBe(200);
    const tooMany = Array.from({ length: 501 }, (_, i) => ({ name: `part${i}.sldprt`, reason: "suppressed", instances: 1 }));
    f.rpc.mockClear();
    for (const body of [
      { ...good, droppedReferences: [{ name: "Dolly Deck HDPE.SLDPRT", reason: "hidden", instances: 1 }] },
      { ...good, droppedReferences: [{ name: "C:\\CAD\\Dolly Deck HDPE.SLDPRT", reason: "suppressed", instances: 1 }] },
      { ...good, droppedReferences: [{ name: "../Dolly Deck HDPE.SLDPRT", reason: "suppressed", instances: 1 }] },
      { ...good, droppedReferences: [{ name: "Dolly Deck HDPE.step", reason: "suppressed", instances: 1 }] },
      { ...good, droppedReferences: [{ name: "Dolly Deck HDPE.SLDPRT", reason: "suppressed", instances: 0 }] },
      { ...good, droppedReferences: [{ name: "Dolly Deck HDPE.SLDPRT", reason: "suppressed", instances: 1.5 }] },
      { ...good, droppedReferences: tooMany },
      { ...good, droppedReferences: { name: "Dolly Deck HDPE.SLDPRT" } },
      { ...good, exportedConfiguration: "" },
      { ...good, exportedConfiguration: "x".repeat(256) },
      { ...good, exportedConfiguration: "Sheet\nMetal" },
      { ...good, exportedConfiguration: 3 },
    ]) expect((await f.request("complete", body)).status).toBe(400);
    expect(f.rpc).not.toHaveBeenCalled();
  });
  it("completes an older runner's payload without recording an export", async () => {
    const f = fixture(); expect(await (await f.request("complete", complete)).json()).toEqual({ ok: true, jobFileId: "derived-id" });
    expect(f.rpc.mock.calls.map(call => call[0])).toEqual(["native_conversion_complete"]);
  });
  it("records the export report before completing", async () => {
    const f = fixture();
    const dropped = [{ name: "Dolly Deck HDPE.SLDPRT", reason: "suppressed", instances: 1 }, { name: "Dolly Frame Weldment TS1.5.SLDPRT", reason: "suppressed", instances: 1 }];
    expect(await (await f.request("complete", { ...complete, exportedConfiguration: "SheetMetal-Rivet", droppedReferences: dropped })).json()).toEqual({ ok: true, jobFileId: "derived-id" });
    expect(f.rpc.mock.calls.map(call => call[0])).toEqual(["native_conversion_record_export", "native_conversion_complete"]);
    expect(f.rpc).toHaveBeenCalledWith("native_conversion_record_export", { p_id: id, p_worker: "worker-1", p_configuration: "SheetMetal-Rivet", p_dropped: dropped });
    const configOnly = fixture(); await configOnly.request("complete", { ...complete, exportedConfiguration: "8020" });
    expect(configOnly.rpc).toHaveBeenCalledWith("native_conversion_record_export", { p_id: id, p_worker: "worker-1", p_configuration: "8020", p_dropped: [] });
  });
  it("still completes when the record RPC is not deployed", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const code of ["PGRST202", "42883"]) {
      const f = fixture({ exportError: { code } });
      expect(await (await f.request("complete", { ...complete, exportedConfiguration: "SheetMetal-Rivet", droppedReferences: [] })).json()).toEqual({ ok: true, jobFileId: "derived-id" });
      expect(f.rpc).toHaveBeenCalledWith("native_conversion_complete", expect.anything());
    }
    expect(warn).toHaveBeenCalledWith("native conversion export report skipped: record RPC unavailable");
    warn.mockRestore();
  });
  it("still completes when recording the export fails otherwise", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const f = fixture({ exportError: { code: "P0001" } });
    expect(await (await f.request("complete", { ...complete, exportedConfiguration: "SheetMetal-Rivet" })).json()).toEqual({ ok: true, jobFileId: "derived-id" });
    expect(f.rpc.mock.calls.filter(call => call[0] === "native_conversion_complete")).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith("native conversion export report skipped: record RPC failed");
    warn.mockRestore();
  });
  it("reports failures", async () => {
    const f = fixture(); expect(await (await f.request("fail", { id, worker: "worker-1", error: "failed" })).json()).toEqual({ ok: true, status: "queued" });
    expect(f.rpc).toHaveBeenCalledWith("native_conversion_fail", { p_id: id, p_worker: "worker-1", p_error: "failed" });
  });
});
