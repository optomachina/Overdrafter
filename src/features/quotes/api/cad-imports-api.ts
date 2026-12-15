import type { CadPackageKind } from "@/features/quotes/cad-package-import";
import { callUntypedRpc, untypedSupabase } from "./shared/rpc";
import { supabase } from "@/integrations/supabase/client";
import { getActiveClientWorkspaceGateway } from "@/features/quotes/client-workspace-fixtures";

export type CadImportStatus = "queued" | "running" | "succeeded" | "partial" | "failed";

/** One `cad_imports` row, as much of it as the progress card shows. */
export type CadImport = {
  id: string;
  sourceKind: CadPackageKind;
  status: CadImportStatus;
  partsTotal: number;
  partsDone: number;
  error: string | null;
};

const REQUEST_ERRORS: Record<string, string> = {
  cad_import_write_denied: "You don't have permission to import into this part.",
  cad_import_file_kind: "This file can't be imported as an assembly package.",
  cad_import_source_kind: "This file was already imported as a different kind of package.",
};

const REQUEST_FALLBACK = "The assembly import could not be started. Retry the import from the upload result.";

/**
 * Resolve an uncertain finalize only by the original draft, content and name. `null` means the
 * finalize never stored the file; a failed lookup throws, because it says nothing either way.
 */
export async function findUploadedCadPackage(jobId: string, contentSha256: string, fileName: string): Promise<string | null> {
  const { data, error } = await supabase.from("job_files").select("id")
    .eq("job_id", jobId).eq("content_sha256", contentSha256).eq("original_name", fileName).maybeSingle();
  if (error) throw new Error("The uploaded file could not be confirmed. Please retry.");
  return data?.id ?? null;
}

/** Queues the import of an uploaded job file and returns the import id. */
export async function requestCadPackageImport(jobFileId: string, kind: CadPackageKind): Promise<string> {
  const { data, error } = await callUntypedRpc("cad_import_request", {
    p_job_file_id: jobFileId,
    p_source_kind: kind,
  });
  if (error) {
    const code = String((error as { message?: unknown }).message ?? "");
    throw new Error(REQUEST_ERRORS[code] ?? REQUEST_FALLBACK);
  }
  if (typeof data !== "string" || data.length === 0) {
    throw new Error(REQUEST_FALLBACK);
  }
  return data;
}

const STATUSES = new Set<CadImportStatus>(["queued", "running", "succeeded", "partial", "failed"]);
const KINDS = new Set<CadPackageKind>(["packgo_zip", "step_assembly"]);

function parseCadImport(row: unknown): CadImport | null {
  if (!row || typeof row !== "object") return null;
  const value = row as Record<string, unknown>;
  if (
    typeof value.id !== "string" ||
    !STATUSES.has(value.status as CadImportStatus) ||
    !KINDS.has(value.source_kind as CadPackageKind)
  ) {
    return null;
  }
  return {
    id: value.id,
    sourceKind: value.source_kind as CadPackageKind,
    status: value.status as CadImportStatus,
    partsTotal: typeof value.parts_total === "number" ? value.parts_total : 0,
    partsDone: typeof value.parts_done === "number" ? value.parts_done : 0,
    error: typeof value.error === "string" ? value.error : null,
  };
}

type CadImportsQuery = {
  select: (columns: string) => {
    eq: (column: string, value: string) => {
      order: (column: string, options: { ascending: boolean }) => Promise<{ data: unknown; error: unknown }>;
    };
  };
};

const NATIVE_ASSEMBLY_FILE_NAME_PATTERN = /\.(sldasm|asm|zip)$/i;
const STEP_FILE_NAME_PATTERN = /\.(step|stp)$/i;

type CadImportJobsQuery = {
  select: (columns: string) => {
    in: (column: string, values: string[]) => Promise<{ data: unknown; error: unknown }>;
  };
};

function jobIdsOf(rows: unknown): Set<string> {
  const ids = new Set<string>();
  for (const row of Array.isArray(rows) ? rows : []) {
    const jobId = (row as { job_id?: unknown } | null)?.job_id;
    if (typeof jobId === "string") ids.add(jobId);
  }
  return ids;
}

/**
 * The jobs among `jobIds` that hold an assembly: an uploaded (not derived) native assembly or Pack
 * and Go zip, a package import, or an uploaded STEP with no parts row. The last covers an assembly
 * STEP whose import request failed before its import row existed: a package upload skips
 * reconcile, and reconcile is what creates parts rows. An ordinary STEP whose reconcile failed has
 * none either and reads as an assembly here, so use this only to leave something alone. Throws
 * when a lookup fails, since that answers neither way.
 */
export async function findAssemblyJobIds(jobIds: readonly string[]): Promise<Set<string>> {
  // Fixture jobs carry no stored files, imports or parts.
  if (getActiveClientWorkspaceGateway() || jobIds.length === 0) return new Set();
  const ids = [...new Set(jobIds)];
  const [files, imports, parts] = await Promise.all([
    supabase.from("job_files").select("job_id, original_name").in("job_id", ids).is("derived_from_job_file_id", null),
    (untypedSupabase.from("cad_imports") as CadImportJobsQuery).select("job_id").in("job_id", ids),
    supabase.from("parts").select("job_id").in("job_id", ids),
  ]);
  if (files.error) throw files.error;
  if (imports.error) throw imports.error;
  if (parts.error) throw parts.error;
  const assemblies = jobIdsOf(imports.data);
  const withParts = jobIdsOf(parts.data);
  for (const file of files.data ?? []) {
    const nativeAssembly = NATIVE_ASSEMBLY_FILE_NAME_PATTERN.test(file.original_name);
    const unreconciledStep = STEP_FILE_NAME_PATTERN.test(file.original_name) && !withParts.has(file.job_id);
    if (nativeAssembly || unreconciledStep) assemblies.add(file.job_id);
  }
  return assemblies;
}

/** The job's imports, newest first. RLS returns only imports of jobs the user can access. */
export async function fetchJobCadImports(jobId: string): Promise<CadImport[]> {
  if (import.meta.env.DEV || import.meta.env.MODE === "test") {
    const { getFixtureCadImports } = await import("@/features/quotes/imported-assembly-fixture");
    const fixture = getFixtureCadImports(jobId);
    if (fixture !== undefined) return fixture;
  }
  const { data, error } = await (untypedSupabase.from("cad_imports") as CadImportsQuery)
    .select("id, source_kind, status, parts_total, parts_done, error")
    .eq("job_id", jobId)
    .order("created_at", { ascending: false });
  if (error) {
    throw error;
  }
  return (Array.isArray(data) ? data : []).map(parseCadImport).filter((row): row is CadImport => row !== null);
}
