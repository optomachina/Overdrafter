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

const ASSEMBLY_FILE_NAME_PATTERN = /\.(sldasm|asm|zip)$/i;

type CadImportJobsQuery = {
  select: (columns: string) => {
    in: (column: string, values: string[]) => {
      limit: (count: number) => Promise<{ data: unknown; error: unknown }>;
    };
  };
};

/**
 * Whether any of the jobs holds an assembly: an uploaded (not derived) native assembly or Pack and
 * Go zip, or a package import. An assembly STEP is only known as an assembly through its import
 * row. Throws when a lookup fails, since that answers neither way.
 */
export async function jobsHaveAssembly(jobIds: readonly string[]): Promise<boolean> {
  // Fixture jobs carry no stored files or imports.
  if (getActiveClientWorkspaceGateway() || jobIds.length === 0) return false;
  const ids = [...jobIds];
  const [files, imports] = await Promise.all([
    supabase.from("job_files").select("original_name").in("job_id", ids).is("derived_from_job_file_id", null),
    (untypedSupabase.from("cad_imports") as CadImportJobsQuery).select("id").in("job_id", ids).limit(1),
  ]);
  if (files.error) throw files.error;
  if (imports.error) throw imports.error;
  if (Array.isArray(imports.data) && imports.data.length > 0) return true;
  return (files.data ?? []).some((file) => ASSEMBLY_FILE_NAME_PATTERN.test(file.original_name));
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
