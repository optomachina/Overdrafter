// Trash reuses the archive model: archived_at on jobs and projects is the trashed-at time.
// Bulk calls go through api_trash_items / api_restore_items (20261201210000); a database the
// migration has not reached falls back to the single-item archive RPCs.
import type { Json } from "@/integrations/supabase/types";
import { archiveJob, deleteArchivedJobs, normalizeArchivedJobDeleteResult, unarchiveJob } from "@/features/quotes/api/archive-api";
import { archiveProject, unarchiveProject } from "@/features/quotes/api/projects-api";
import { callRpc } from "@/features/quotes/api/shared/rpc";
import { isMissingFunctionError } from "@/features/quotes/api/shared/schema-errors";
import { getActiveClientWorkspaceGateway } from "@/features/quotes/client-workspace-fixtures";
import { TRASH_RETENTION_DAYS } from "./trash-constants";

export { TRASH_RETENTION_DAYS };

export type TrashTarget = { jobIds: string[]; projectIds: string[] };
export type TrashFailure = { kind: "job" | "project"; id: string; message: string };
export type TrashResult = TrashTarget & { failures: TrashFailure[] };

const unique = (ids: readonly string[]) => [...new Set(ids.filter((id) => id.trim().length > 0))];

function parseResult(data: Json | null, fn: string): TrashResult {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error(`Expected a result from ${fn}.`);
  }
  const payload = data as Record<string, unknown>;
  const ids = (value: unknown) =>
    Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
  const failures = Array.isArray(payload.failures)
    ? payload.failures.flatMap((value): TrashFailure[] => {
        if (!value || typeof value !== "object" || Array.isArray(value)) return [];
        const record = value as Record<string, unknown>;
        const kind = record.kind === "project" ? "project" : record.kind === "job" ? "job" : null;
        return kind && typeof record.id === "string"
          ? [{ kind, id: record.id, message: typeof record.message === "string" ? record.message : "Failed." }]
          : [];
      })
    : [];
  return { jobIds: ids(payload.jobIds), projectIds: ids(payload.projectIds), failures };
}

async function eachItem(
  target: TrashTarget,
  onProject: (id: string) => Promise<unknown>,
  onJob: (id: string) => Promise<unknown>,
): Promise<TrashResult> {
  const result: TrashResult = { jobIds: [], projectIds: [], failures: [] };
  // Projects first, matching the RPC: a project change also moves the parts only it holds.
  for (const id of target.projectIds) {
    try {
      await onProject(id);
      result.projectIds.push(id);
    } catch (error) {
      result.failures.push({ kind: "project", id, message: error instanceof Error ? error.message : "Failed." });
    }
  }
  for (const id of target.jobIds) {
    try {
      await onJob(id);
      result.jobIds.push(id);
    } catch (error) {
      result.failures.push({ kind: "job", id, message: error instanceof Error ? error.message : "Failed." });
    }
  }
  return result;
}

async function bulk(
  fn: "api_trash_items" | "api_restore_items",
  target: TrashTarget,
  fallback: (target: TrashTarget) => Promise<TrashResult>,
): Promise<TrashResult> {
  const normalized = { jobIds: unique(target.jobIds), projectIds: unique(target.projectIds) };
  if (normalized.jobIds.length === 0 && normalized.projectIds.length === 0) {
    return { ...normalized, failures: [] };
  }
  if (getActiveClientWorkspaceGateway()) {
    return fallback(normalized);
  }
  const { data, error } = await callRpc(fn, { p_job_ids: normalized.jobIds, p_project_ids: normalized.projectIds });
  if (!error) return parseResult(data, fn);
  if (isMissingFunctionError(error, fn)) return fallback(normalized);
  throw error;
}

/** Moves parts, assemblies and projects to Trash. */
export function trashItems(target: TrashTarget): Promise<TrashResult> {
  return bulk("api_trash_items", target, (normalized) => eachItem(normalized, archiveProject, archiveJob));
}

/** Restores items from Trash. Restoring a project restores the parts trashed with it. */
export function restoreItems(target: TrashTarget): Promise<TrashResult> {
  return bulk("api_restore_items", target, (normalized) =>
    eachItem(
      normalized,
      unarchiveProject,
      (id) =>
        unarchiveJob(id).catch((error: unknown) => {
          // A project restore in the same batch may already have restored this part.
          if (error instanceof Error && /is not archived/i.test(error.message)) return id;
          throw error;
        }),
    ),
  );
}

/** Locks the rows before the owner-checked delete so a concurrent restore cannot be deleted. */
async function deleteTrashedJobs(jobIds: string[]) {
  if (getActiveClientWorkspaceGateway()) return deleteArchivedJobs(jobIds);
  const { data, error } = await callRpc("api_delete_trashed_jobs", { p_job_ids: jobIds });
  if (!error) return normalizeArchivedJobDeleteResult(data);
  // Never fall back to the older unlocked delete: it can remove a job restored concurrently.
  if (isMissingFunctionError(error, "api_delete_trashed_jobs")) {
    throw new Error("Permanent delete is unavailable until the database update is applied. Try again later.");
  }
  throw error;
}

/** Deletes trashed items for good through the existing delete paths. */
export async function deleteItemsPermanently(target: TrashTarget): Promise<TrashResult> {
  const result: TrashResult = { jobIds: [], projectIds: [], failures: [] };
  const jobIds = unique(target.jobIds);
  if (jobIds.length > 0) {
    const deleted = await deleteTrashedJobs(jobIds);
    result.jobIds.push(...deleted.deletedJobIds);
    result.failures.push(...deleted.failures.map((failure) => ({ kind: "job" as const, id: failure.jobId, message: failure.message })));
  }
  const projects = await eachItem({ jobIds: [], projectIds: unique(target.projectIds) }, async (id) => {
    const { error } = await callRpc("api_delete_trashed_project", { p_project_id: id });
    if (error) throw error;
  }, async () => undefined);
  result.projectIds.push(...projects.projectIds);
  result.failures.push(...projects.failures);
  return result;
}

/** Whole days left before the purge removes an item trashed at `trashedAt`; null when unknown. */
export function daysLeftInTrash(trashedAt: string | null | undefined, now: Date = new Date()): number | null {
  if (!trashedAt) return null;
  const trashed = Date.parse(trashedAt);
  if (Number.isNaN(trashed)) return null;
  const left = TRASH_RETENTION_DAYS - Math.floor((now.getTime() - trashed) / 86_400_000);
  return Math.max(0, left);
}

/** Do not claim a retention deadline until the server cutover is known. */
export function effectiveTrashedAt(archivedAt: string | null, cutoverAt: string | null): string | null {
  if (!archivedAt || !cutoverAt) return null;
  const archived = Date.parse(archivedAt);
  const cutover = Date.parse(cutoverAt);
  if (!Number.isFinite(archived) || !Number.isFinite(cutover)) return null;
  return new Date(Math.max(archived, cutover)).toISOString();
}
