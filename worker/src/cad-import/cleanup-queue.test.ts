// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { QueueTaskRecord, WorkerConfig } from "../types";
import { createWorkerRuntimeState } from "../httpServer";
import { processClaimedTask } from "../index";
import { ExportControlMarkingRecordError } from "../exportControl";

const scenario = vi.hoisted(() => ({ markingFailure: false }));

vi.mock("./supabase-ports.js", () => ({
  createSupabaseCadImportPorts: () => ({
    loadImport: async () => ({ id: "11111111-1111-4111-8111-111111111111", jobId: "job", attempt: scenario.markingFailure ? 1 : 2,
      status: "running", sourceKind: "step_assembly", source: { id: "file", bucket: "job-files", path: "synthetic.step" } }),
    listObjects: async () => scenario.markingFailure ? [] : ["job/cad-imports/11111111-1111-4111-8111-111111111111/sha/a1-part.step"],
    discardUploads: async () => { throw new Error("private storage error"); },
    checkExportControl: async () => ({ allowed: true }),
    download: async () => new TextEncoder().encode("ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('ITAR'),'2;1');\nENDSEC;"),
    rpc: async () => null,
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

describe("CAD import cleanup queue", () => {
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
});
