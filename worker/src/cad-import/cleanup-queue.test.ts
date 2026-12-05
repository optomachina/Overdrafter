// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { QueueTaskRecord, WorkerConfig } from "../types";
import { createWorkerRuntimeState } from "../httpServer";
import { processClaimedTask } from "../index";
import { ExportControlMarkingRecordError } from "../exportControl";
import { CadImportRpcError } from "./package-import";

const scenario = vi.hoisted(() => ({
  markingFailure: false,
  finishError: null as string | null,
  rpcCalls: [] as { fn: string; args: Record<string, unknown> }[],
}));

vi.mock("./supabase-ports.js", () => ({
  createSupabaseCadImportPorts: () => ({
    loadImport: async () => ({ id: "11111111-1111-4111-8111-111111111111", jobId: "job", attempt: scenario.markingFailure ? 1 : 2,
      status: "running", sourceKind: "step_assembly", source: { id: "file", bucket: "job-files", path: "synthetic.step" } }),
    listObjects: async () => scenario.markingFailure ? [] : ["job/cad-imports/11111111-1111-4111-8111-111111111111/sha/a1-part.step"],
    discardUploads: async () => { throw new Error("private storage error"); },
    checkExportControl: async () => ({ allowed: true }),
    download: async () => new TextEncoder().encode("ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('ITAR'),'2;1');\nENDSEC;"),
    rpc: async (fn: string, args: Record<string, unknown>) => {
      scenario.rpcCalls.push({ fn, args });
      if (fn === "cad_import_finish" && scenario.finishError) throw new CadImportRpcError(scenario.finishError);
      return null;
    },
    recordStepMarkings: async () => { throw new ExportControlMarkingRecordError(); },
  }),
}));

const config = { workerMode: "simulate", workerName: "worker", workerLiveAdapters: [], xometryUserDataDir: null,
  xometryProfileSnapshotBucket: null, workerTempDir: "/tmp/owned-fake-stage" } as unknown as WorkerConfig;

function fixture(attempts: number) {
  const updates: Record<string, unknown>[] = [];
  const chain: Record<string, unknown> = {};
  for (const name of ["select", "eq", "neq", "in", "is", "order", "limit"]) chain[name] = () => chain;
  chain.update = (values: Record<string, unknown>) => { updates.push(values); return chain; };
  chain.then = (resolve: (value: unknown) => unknown) => resolve({ data: [{ id: "task" }], error: null });
  const client = { from: () => chain, rpc: async () => ({ data: null, error: null }) } as unknown as SupabaseClient;
  const task = { id: "task", organization_id: "org", quote_run_id: null, part_id: null, job_id: "job",
    task_type: "cad_package_import", attempts, locked_at: "2026-10-12T00:00:00Z",
    payload: { cad_import_id: "11111111-1111-4111-8111-111111111111", attempt: 1 } } as unknown as QueueTaskRecord;
  return { client, task, updates };
}

const finishCalls = () => scenario.rpcCalls.filter((call) => call.fn === "cad_import_finish");

describe("CAD import cleanup queue", () => {
  beforeEach(() => {
    scenario.markingFailure = false;
    scenario.finishError = null;
    scenario.rpcCalls = [];
  });

  it.each([[1, "queued"], [4, "failed"]])("settles attempt %i as %s when cleanup fails", async (attempts, status) => {
    const { client, task, updates } = fixture(attempts);
    const state = createWorkerRuntimeState();
    await processClaimedTask(client, task, config, state);
    expect(updates.at(-1)).toMatchObject({ status });
    if (status === "queued") expect(updates.at(-1)).toHaveProperty("available_at");
    expect(JSON.stringify(updates)).toContain("up to 1 unregistered");
    expect(JSON.stringify(updates)).not.toContain("private storage error");
    expect(state.lastError).toContain("up to 1 unregistered");
  });
  it.each([[1, "queued"], [4, "failed"]])("settles attempt %i as %s when the marking record fails", async (attempts, status) => {
    scenario.markingFailure = true;
    try {
      const { client, task, updates } = fixture(attempts);
      await processClaimedTask(client, task, config, createWorkerRuntimeState());
      expect(updates.at(-1)).toMatchObject({ status });
      if (status === "queued") expect(updates.at(-1)).toHaveProperty("available_at");
      expect(JSON.stringify(updates)).toContain("marking block could not be recorded");
    } finally {
      scenario.markingFailure = false;
    }
  });

  describe.each([
    ["cleanup", false, "cleanup_failed", "up to 1 unregistered"],
    ["marking record", true, "marking_record_failed", "marking block could not be recorded"],
  ])("when %s retries are spent", (_name, markingFailure, code, originalError) => {
    beforeEach(() => { scenario.markingFailure = markingFailure; });

    it("closes the import as failed once, fenced to the attempt, with a sanitized code", async () => {
      const { client, task, updates } = fixture(4);
      await processClaimedTask(client, task, config, createWorkerRuntimeState());
      expect(finishCalls()).toEqual([{ fn: "cad_import_finish", args: expect.objectContaining({
        p_import_id: "11111111-1111-4111-8111-111111111111", p_attempt: 1, p_status: "failed", p_error: `${code}: retries exhausted`,
      }) }]);
      expect(JSON.stringify(finishCalls()[0]!.args.p_report)).toContain(`"code":"${code}"`);
      expect(JSON.stringify(finishCalls())).not.toMatch(/private storage error|cad-imports|https?:/);
      expect(updates.at(-1)).toMatchObject({ status: "failed" });
      expect(JSON.stringify(updates)).toContain(originalError);
    });

    it("does not close the import on a retry that is not the last", async () => {
      const { client, task, updates } = fixture(1);
      await processClaimedTask(client, task, config, createWorkerRuntimeState());
      expect(finishCalls()).toEqual([]);
      expect(updates.at(-1)).toMatchObject({ status: "queued" });
    });

    it.each([["cad_import_stale_attempt", "fenced"], ["cad_import_not_open", "fenced"], ["connection reset", "error"]])(
      "logs a rejected close (%s) and keeps the original error",
      async (finishError, closeResult) => {
        scenario.finishError = finishError;
        const { client, task, updates } = fixture(4);
        const state = createWorkerRuntimeState();
        await processClaimedTask(client, task, config, state);
        expect(finishCalls()).toHaveLength(1);
        const logged = state.recentEvents.find((event) => event.source === "worker.cad_import.exhausted_close");
        expect(logged).toMatchObject({ level: "warn", context: { code, closeResult, attempt: 1 } });
        expect(updates.at(-1)).toMatchObject({ status: "failed" });
        expect(JSON.stringify(updates)).toContain(originalError);
        expect(state.lastError).toContain(originalError);
      },
    );
  });
});
