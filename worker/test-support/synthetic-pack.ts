import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createClient } from "@supabase/supabase-js";
import type { QueueTaskRecord } from "../src/types.js";
import { setTimeout as delay } from "node:timers/promises";
import { claimNextTask, markTaskCompleted } from "../src/queue.js";
import { autoApproveJobRequirements } from "../src/autoApprove.js";
import { buildZip } from "./zipBuilder.js";
import { parseCadImportPayload, runCadPackageImport } from "../src/cad-import/package-import.js";
import { createSupabaseCadImportPorts } from "../src/cad-import/supabase-ports.js";

const origin = "http://127.0.0.1:54321";
const onlyLocal: typeof fetch = (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.origin !== origin) throw new Error("The CAD fixture only accepts local requests");
  return fetch(input, { ...init, redirect: "error" });
};

// Use only the disposable stack the authenticated CI job started and seeded.
// Never fall back to an ambient service key or print the status command output.
function localStack() {
  if (process.env.GITHUB_ACTIONS !== "true" || process.env.GITHUB_WORKFLOW !== "CI") {
    throw new Error("The package handler test requires the isolated CI stack");
  }
  // The pinned setup-cli action extracts the binary in a fresh tool-cache
  // directory. Never execute a project-local binary or search the inherited PATH.
  const temp = "/home/runner/work/_temp";
  if (process.env.RUNNER_TEMP !== temp) throw new Error("Expected the hosted Linux runner");
  const binaries = readdirSync(temp, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^[a-f0-9-]{36}$/.test(entry.name))
    .map((entry) => temp + "/" + entry.name + "/supabase")
    .filter((path) => lstatSync(path, { throwIfNoEntry: false })?.isFile());
  if (binaries.length !== 1) throw new Error("Expected one CI-installed Supabase CLI");
  const result = spawnSync(binaries[0], ["status", "-o", "json"], {
    encoding: "utf8", timeout: 15_000, env: { ...process.env, PATH: "/usr/bin:/bin" },
  });
  if (result.status !== 0) throw new Error("Local stack is unavailable");
  let config;
  try {
    config = JSON.parse(result.stdout);
  } catch {
    throw new Error("Invalid local stack status");
  }
  if (config?.API_URL !== origin || !config.ANON_KEY || !config.SERVICE_ROLE_KEY) {
    throw new Error("Expected the disposable loopback stack");
  }
  const db = createClient(origin, config.SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: onlyLocal },
  });
  return { db, publishable: String(config.ANON_KEY) };
}

export function syntheticPack() {
  const { db, publishable } = localStack();
  const inputs = ["synthetic-assembly.SLDASM", "parts/baseline-5mm.SLDPRT", "parts/candidate-8mm.SLDPRT"];
  const buffer = Buffer.from(buildZip(inputs.map((name) => ({
    name: "Drive/" + name,
    data: readFileSync(new URL("../../server/engineering/fixtures/candidate/" + name, import.meta.url)),
  }))));
  const file = { name: "drive-" + randomUUID() + ".zip", mimeType: "application/zip", buffer };
  return {
    file,
    serverFlags: {
      VITE_ENABLE_CAD_PACKAGE_IMPORT: "1",
      VITE_ENABLE_FIXTURE_MODE: "0",
      VITE_ENABLE_ENGINEERING_WORKBENCH: "0",
      VITE_SUPABASE_URL: origin,
      VITE_SUPABASE_PUBLISHABLE_KEY: publishable,
    },
    async handle(importId: string, organizationId: string) {
      const ports = createSupabaseCadImportPorts(db, { fetch: onlyLocal });
      const record = await ports.loadImport(importId);
      if (record?.organizationId !== organizationId || record.sourceKind !== "packgo_zip" ||
          record.attempt !== 1 || record.status !== "queued" || record.source.originalName !== file.name ||
          record.source.sizeBytes !== buffer.length) throw new Error("Unexpected package record");

      const task = await db.from("work_queue").select("payload")
        .eq("organization_id", organizationId).eq("job_id", record.jobId)
        .eq("task_type", "cad_package_import").eq("status", "queued")
        .eq("payload->>cad_import_id", importId).single();
      if (task.error) throw new Error("Expected one queued package task");
      const payload = parseCadImportPayload(task.data.payload);
      if (payload.importId !== importId || payload.attempt !== 1) throw new Error("Wrong package task");

      // Keep the real clearance check ahead of storage access. Check the bytes
      // before parsing or writing any member. Do not start a queue consumer.
      const result = await runCadPackageImport({
        ...ports,
        async download(bucket, path, size) {
          if (bucket !== record.source.bucket || path !== record.source.path) throw new Error("Source changed");
          const bytes = await ports.download(bucket, path, size);
          if (!buffer.equals(bytes)) throw new Error("The uploaded ZIP differs from the fixture");
          return bytes;
        },
      }, payload);
      return { result, jobId: record.jobId };
    },
  };
}

// Probe the actual RPC and embedded read while the newly queued extraction is pending.
// Only the two stored drawing states are staged. No queue consumer or supplier runs.
async function queuedDrawing(jobId: string, partId: string, org: string, fileName: string) {
  const { db } = localStack();
  const scope = { job_id: jobId, organization_id: org };
  const file = await db.from("job_files").select("id").match({ ...scope, original_name: fileName }).single();
  if (file.error || !file.data?.id) throw new Error("Expected this test's drawing upload");
  const part = await db.from("parts").select("id")
    .match({ ...scope, id: partId, drawing_file_id: file.data.id }).single();
  if (part.error || !part.data) throw new Error("Unexpected drawing owner");
  const task = await db.from("work_queue").select("id")
    .match({ ...scope, part_id: partId, status: "queued", task_type: "extract_part" }).single();
  if (task.error || !task.data) throw new Error("Expected a pending extraction");

  return { db, taskId: task.data.id as string };
}

export async function savedDrawingProbe(jobId: string, partId: string, org: string, fileName: string) {
  const { db } = await queuedDrawing(jobId, partId, org, fileName);
  const target = { id: randomUUID(), organization_id: org, part_id: partId };
  return {
    read: () => autoApproveJobRequirements(db, jobId, partId, org),
    async hold() {
      const { error } = await db.from("drawing_extractions").insert({
        ...target, status: "needs_review", extractor_version: "synthetic-review",
        extraction: { material: { normalized: "AL 6061-T6", reviewNeeded: true } },
      });
      if (error) throw new Error("Failed to stage held drawing: " + error.code);
    },
    async markApproved() {
      const { error } = await db.from("drawing_extractions")
        .update({ status: "approved", extraction: { material: { normalized: "AL 7075-T6" } } })
        .match({ ...target, status: "needs_review" }).select("id").single();
      if (error) throw new Error("Failed to stage approved drawing: " + error.code);
    },
  };
}

async function runOwnedExtraction(
  db: ReturnType<typeof localStack>["db"], task: QueueTaskRecord, taskId: string,
  partId: string, org: string, attempt: string,
) {
  // The global poller could claim a different test's upload. Run only our
  // exact, already claimed extraction through the normal task processor.
  const { processClaimedTask } = await import("../src/index.js");
  const { createWorkerRuntimeState } = await import("../src/httpServer.js");
  const { loadConfig } = await import("../src/config.js");
  const root = mkdtempSync(join(tmpdir(), "qa-drawing-"));
  try {
    // The loopback client is injected. A future second client must fail closed.
    const config = loadConfig({
      SUPABASE_URL: origin, SUPABASE_SERVICE_ROLE_KEY: "unused-local-client-injected",
      WORKER_TEMP_DIR: root, WORKER_BUILD_VERSION: "qa-" + attempt,
      WORKER_LIVE_ADAPTERS: "", DRAWING_EXTRACTION_ENABLE_MODEL_FALLBACK: "false",
      DRAWING_EXTRACTION_TITLE_BLOCK_APPROVAL: "1",
    });
    if (config.workerLiveAdapters.length || config.drawingExtractionEnableModelFallback ||
        task.task_type !== "extract_part" || task.id !== taskId) {
      throw new Error("Expected a local extraction attempt only");
    }
    await processClaimedTask(db, task, config, createWorkerRuntimeState());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  const completed = await db.from("work_queue").select("payload")
    .match({ id: taskId, status: "completed", attempt_id: attempt }).single();
  const payload = completed.data?.payload;
  if (completed.error || payload?.reviewRequired !== true || payload.modelFallbackUsed !== false ||
      payload.autoApprovedPartCount !== 0 || !Number.isInteger(payload.previewAssetCount) ||
      payload.previewAssetCount <= 0) {
    throw new Error("Expected a completed parser-only attempt with a preview and review hold");
  }
  const row = await db.from("drawing_extractions").select("extraction")
    .match({ part_id: partId, organization_id: org, source_attempt_id: attempt }).single();
  const parsed = row.data?.extraction;
  if (row.error || parsed?.workerBuildVersion !== "qa-" + attempt || parsed.pageCount !== 1 ||
      parsed.material?.raw !== "AL 6061-T6" || parsed.extractedPartNumberRaw?.value !== "ABC-1001" ||
      parsed.extractedFinishRaw?.reviewNeeded !== true) {
    throw new Error("Stored title block does not match the generated drawing");
  }
}

export async function stageStaffReview(
  jobId: string, partId: string, org: string, fileName: string, mode: "staged" | "worker",
) {
  if (!/^staff-[a-f0-9-]{36}\.pdf$/.test(fileName)) throw new Error("Expected a unique synthetic drawing");
  const { db, taskId } = await queuedDrawing(jobId, partId, org, fileName);
  const attempt = randomUUID();
  const running = await db.from("work_queue").update({
    status: "running", attempt_id: attempt, attempts: 1, locked_at: new Date().toISOString(), locked_by: "qa-" + attempt,
  }).match({
    id: taskId, organization_id: org, job_id: jobId, part_id: partId, task_type: "extract_part", status: "queued",
  }).select("*").single();
  if (running.error || running.data.attempt_id !== attempt) throw new Error("Cannot stage the owned attempt");

  if (mode === "worker") {
    await runOwnedExtraction(db, running.data, taskId, partId, org, attempt);
  } else {
    const saved = await db.rpc("api_save_drawing_extraction_for_attempt", {
      p_task_id: taskId, p_attempt_id: attempt,
      p_extraction: {
        status: "needs_review", extractor_version: "worker-pdf-v3", confidence: 0.72, warnings: [], evidence: [],
        extraction: {
          extractedDescriptionRaw: { value: "Uncertain plate", reviewNeeded: true },
          material: { normalized: "AL 6061-T6", reviewNeeded: true },
          tolerances: { valueInch: 0.005, unit: "in", reviewNeeded: true },
          reviewFields: ["description", "material", "tightestToleranceInch"],
        },
      },
    });
    if (saved.error || saved.data !== true) throw new Error("Attempt-bound drawing save failed");
    const approval = await autoApproveJobRequirements(db, jobId, partId, org);
    if (!approval.reviewHold || approval.approvedCount !== 0) throw new Error("Unresolved description was approved");
    await markTaskCompleted(db, running.data, { reviewRequired: approval.reviewHold });
    const finished = await db.from("work_queue").select("payload")
      .match({ id: taskId, status: "completed", attempt_id: attempt }).single();
    if (finished.error || finished.data.payload.reviewRequired !== true) throw new Error("Missing review outcome");
    const refreshed = await db.rpc("api_refresh_job_extraction_status", { p_job_id: jobId });
    if (refreshed.error || refreshed.data !== "needs_spec_review") throw new Error("Job did not enter review");
  }

  return reviewState(db, jobId, partId, org);
}

type LocalDb = ReturnType<typeof localStack>["db"];
type Uploaded = { jobId: string; partId: string };

async function activeTask(db: LocalDb) {
  const { data, error } = await db.from("work_queue").select("id,organization_id,job_id,part_id,task_type,status")
    .in("status", ["queued", "running"]).limit(2);
  if (error || data.length > 1) throw new Error("Cannot prove an exclusive queue");
  return data[0];
}

async function processOnlyClaim(db: LocalDb, taskId: string, jobId: string, partId: string, org: string) {
  const worker = "pickup-" + randomUUID();
  const task = await claimNextTask(db, worker);
  if (!task || task.id !== taskId || task.organization_id !== org || task.job_id !== jobId ||
      task.part_id !== partId || task.status !== "running" || task.locked_by !== worker ||
      task.attempts !== 1 || !task.attempt_id) throw new Error("Unexpected database claim");
  await runOwnedExtraction(db, task, taskId, partId, org, task.attempt_id);
  return { jobId, partId };
}

async function claimDrawing(db: LocalDb, org: string, fileName: string, signal: AbortSignal) {
  const deadline = Date.now() + 75_000;
  while (!signal.aborted && Date.now() < deadline) {
    const target = await activeTask(db);
    if (!target) {
      await delay(250, undefined, { signal });
      continue;
    }
    if (target.task_type !== "extract_part" || target.status !== "queued" || target.organization_id !== org ||
        !target.job_id || !target.part_id) throw new Error("Unexpected work before drawing claim");
    const { taskId } = await queuedDrawing(target.job_id, target.part_id, org, fileName);
    if (taskId !== target.id || (await activeTask(db))?.id !== taskId) throw new Error("Drawing queue changed");
    signal.throwIfAborted();
    return processOnlyClaim(db, taskId, target.job_id, target.part_id, org);
  }
  throw new Error("No drawing appeared within the pickup window");
}

// Only the first, single-test invocation on the fresh CI stack can use the global
// claim RPC. The normal browser suite shares a queue and must never poll it.
export async function automaticReview(org: string, fileName: string, upload: () => Promise<Uploaded>) {
  if (process.env.OVD_ISOLATED_PICKUP !== "1" || !/^staff-[a-f0-9-]{36}\.pdf$/.test(fileName)) {
    throw new Error("Expected the isolated drawing test");
  }
  const { db } = localStack();
  if (await activeTask(db)) throw new Error("Pickup requires an empty queue before upload");
  const stop = new AbortController();
  const pickup = claimDrawing(db, org, fileName, stop.signal);
  const intake = upload();
  try {
    const [claimed, uploaded] = await Promise.all([pickup, intake]);
    if (claimed.jobId !== uploaded.jobId || claimed.partId !== uploaded.partId) {
      throw new Error("The worker result does not belong to the buyer upload");
    }
    return { ...uploaded, state: reviewState(db, uploaded.jobId, uploaded.partId, org) };
  } finally {
    stop.abort();
    await Promise.allSettled([pickup, intake]);
  }
}

function reviewState(db: LocalDb, jobId: string, partId: string, org: string) {
  return async () => {
    const job = await db.from("jobs").select("status").match({ id: jobId, organization_id: org }).single();
    const requirements = await db.from("approved_part_requirements").select("part_id")
      .match({ part_id: partId, organization_id: org });
    if (job.error || requirements.error) throw new Error("Could not verify approval");
    return { status: job.data.status, requirements: requirements.data.length };
  };
}

// The account belongs exclusively to the disposable CI database. Never accept an
// address, redirect, key or service endpoint supplied by a caller.
export async function createInboxBuyer() {
  const { db, publishable } = localStack();
  const email = "reset-" + randomUUID() + "@overdrafter.local";
  const password = "Fixture9!" + randomUUID();
  const created = await db.auth.admin.createUser({ email, password, email_confirm: true });
  if (created.error || created.data.user?.email !== email) throw new Error("Cannot create disposable inbox buyer");
  return { email, password, publishable };
}
