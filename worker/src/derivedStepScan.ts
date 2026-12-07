import type { SupabaseClient } from "@supabase/supabase-js";
import {
  ExportControlMarkingBlockedError,
  readStagedStepHeaderPrefix,
  scanPartStepHeaderForExtraction,
  type ExportScanOutcomes,
} from "./exportControl.js";
import { cleanupPaths, createRunDir, stageStorageObject } from "./files.js";
import type { JobFileRecord, StagedFile, WorkerConfig } from "./types.js";

/**
 * The STEP a native conversion produces is the file a converted part quotes
 * through (private.quote_cad_file_id), so it needs the same step_header scan of
 * record an uploaded STEP gets before dispatch (export_scan_missing otherwise).
 * Extraction scans only the part's own CAD file, which stays the native file,
 * and it does not run again after conversion. This sweep closes that gap: it
 * asks the database which derived STEPs have no scan of record, stages each
 * one (which verifies the converter's hash against the downloaded bytes),
 * scans the header and records the result through the existing recorder. It
 * never decides policy: a marking hit opens the usual block, and an incomplete
 * header records nothing clean.
 */

export type PendingDerivedStepScan = { job_file_id: string; job_id: string; part_id: string };

export type DerivedStepScanSummary = {
  listed: number;
  clean: number;
  blocked: number;
  incomplete: number;
  failed: number;
  skipped: number;
};

export type DerivedStepScanDeps = {
  stage?: (supabase: SupabaseClient, file: JobFileRecord | null, targetDir: string) => Promise<StagedFile | null>;
  readPrefix?: (localPath: string) => Promise<Uint8Array>;
  onError?: (error: unknown, context: { jobFileId: string }) => void;
  /** Files whose last scan was final for those bytes (blocked or incomplete header). */
  settled?: Set<string>;
  /** Retry state for files whose last attempt failed without an answer. */
  failures?: Map<string, FailureState>;
  now?: () => number;
  limit?: number;
};

type FailureState = { attempts: number; retryAt: number };

/**
 * Per process memory of final outcomes, so a held file is not downloaded every
 * minute. It is also sent to the listing, which skips those keys so held files
 * cannot fill the window ahead of newer ones. Bounded: past the cap the oldest
 * key is forgotten and that file is scanned once more.
 */
export const MAX_SETTLED_KEYS = 500;
const defaultSettled = new Set<string>();

/**
 * A failure that is not an answer about the file (storage error, record error)
 * backs off per process, 1 minute doubling to 1 hour, so it cannot be
 * retried every sweep. A hash conflict will not change by retrying and is
 * settled like a final outcome. Bounded like the settled set.
 */
export const FAILURE_BACKOFF_BASE_MS = 60_000;
export const FAILURE_BACKOFF_MAX_MS = 3_600_000;
const defaultFailures = new Map<string, FailureState>();
const HASH_CONFLICT = /conflicts with previously verified content/i;

function rememberFailure(failures: Map<string, FailureState>, key: string, now: number): void {
  const attempts = (failures.get(key)?.attempts ?? 0) + 1;
  const delay = Math.min(FAILURE_BACKOFF_BASE_MS * 2 ** (attempts - 1), FAILURE_BACKOFF_MAX_MS);
  failures.delete(key);
  failures.set(key, { attempts, retryAt: now + delay });
  for (const oldest of failures.keys()) {
    if (failures.size <= MAX_SETTLED_KEYS) break;
    failures.delete(oldest);
  }
}

const settledKey = (file: Pick<JobFileRecord, "id" | "content_sha256">) => `${file.id}:${file.content_sha256 ?? ""}`;

function rememberSettled(settled: Set<string>, key: string): void {
  settled.delete(key);
  settled.add(key);
  for (const oldest of settled) {
    if (settled.size <= MAX_SETTLED_KEYS) break;
    settled.delete(oldest);
  }
}

const FILE_FIELDS = "id, job_id, storage_bucket, storage_path, original_name, content_sha256, trusted_content_sha256, mime_type, size_bytes, file_kind";

export async function sweepDerivedStepScans(
  supabase: SupabaseClient,
  config: Pick<WorkerConfig, "workerTempDir">,
  deps: DerivedStepScanDeps = {},
): Promise<DerivedStepScanSummary> {
  const summary: DerivedStepScanSummary = { listed: 0, clean: 0, blocked: 0, incomplete: 0, failed: 0, skipped: 0 };
  const settled = deps.settled ?? defaultSettled;
  const failures = deps.failures ?? defaultFailures;
  const now = (deps.now ?? Date.now)();
  const stage = deps.stage ?? stageStorageObject;

  const { data, error } = await supabase.rpc("native_conversion_pending_step_scans", {
    p_limit: deps.limit ?? 10,
    p_settled: [...settled],
  });
  if (error) throw error;
  const rows = Array.isArray(data) ? (data as PendingDerivedStepScan[]) : [];
  summary.listed = rows.length;

  // One scan per file; the first part that quotes through it carries the scan.
  const byFile = new Map<string, PendingDerivedStepScan>();
  for (const row of rows) {
    if (!byFile.has(row.job_file_id)) byFile.set(row.job_file_id, row);
  }

  for (const row of byFile.values()) {
    let runDir: string | null = null;
    let record: JobFileRecord | null = null;
    try {
      const { data: file, error: fileError } = await supabase
        .from("job_files")
        .select(FILE_FIELDS)
        .eq("id", row.job_file_id)
        .single();
      if (fileError || !file) throw fileError ?? new Error("Derived STEP file not found.");
      record = file as JobFileRecord;
      const key = settledKey(record);
      if (settled.has(key) || (failures.get(key)?.retryAt ?? 0) > now) {
        summary.skipped += 1;
        continue;
      }
      runDir = await createRunDir(config as WorkerConfig, ["derived-step-scan", record.id]);
      const staged = await stage(supabase, record, runDir);
      const outcomes: ExportScanOutcomes = {};
      await scanPartStepHeaderForExtraction(
        supabase,
        {
          jobId: row.job_id,
          partId: row.part_id,
          cadFile: { id: record.id, original_name: record.original_name },
          stagedCad: staged,
          readPrefix: deps.readPrefix ?? readStagedStepHeaderPrefix,
        },
        outcomes,
      );
      failures.delete(key);
      if (outcomes[record.id]?.outcome === "clean") {
        summary.clean += 1;
      } else {
        rememberSettled(settled, key);
        summary.incomplete += 1;
      }
    } catch (scanError) {
      if (scanError instanceof ExportControlMarkingBlockedError) {
        summary.blocked += 1;
        // The block is recorded; scanning the same bytes again changes nothing.
        if (record) rememberSettled(settled, settledKey(record));
      } else {
        // A storage or record error is not an answer about the file: nothing
        // clean is recorded and the file is retried after a backoff. A hash
        // conflict is permanent for these bytes, so it is settled instead.
        summary.failed += 1;
        if (record) {
          const key = settledKey(record);
          if (HASH_CONFLICT.test(scanError instanceof Error ? scanError.message : String((scanError as { message?: unknown })?.message ?? ""))) {
            rememberSettled(settled, key);
          } else {
            rememberFailure(failures, key, now);
          }
        }
        deps.onError?.(scanError, { jobFileId: row.job_file_id });
      }
    } finally {
      await cleanupPaths([runDir]);
    }
  }
  return summary;
}
