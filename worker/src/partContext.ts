import type { PostgrestResponse, SupabaseClient } from "@supabase/supabase-js";
import type { ApprovedRequirementRecord, JobFileRecord, PartRecord } from "./types.js";

function emptyResponse<T>(): Promise<PostgrestResponse<T>> {
  return Promise.resolve({
    data: [],
    error: null,
    count: null,
    status: 200,
    statusText: "OK",
  });
}

/**
 * Reads the client-approved manufacturing process used to create vendor offers.
 */
export function resolveRequirementProcess(specSnapshot: unknown): string | null {
  if (!specSnapshot || typeof specSnapshot !== "object" || Array.isArray(specSnapshot)) {
    return null;
  }

  const process = (specSnapshot as Record<string, unknown>).process;
  if (typeof process !== "string") {
    return null;
  }

  const normalizedProcess = process.trim();
  return normalizedProcess || null;
}

/**
 * The file a quote is made from, as the database chooses it: the worker asks
 * public.api_worker_quote_cad_file_id (a wrapper over private.quote_cad_file_id,
 * service role only) instead of recomputing the choice, then reads that file.
 * Lane registration compares the scope snapshot against the same answer, so the
 * worker must stage and hash exactly this file. The file must belong to the
 * part's own job and organization.
 */
async function resolveQuoteCadFile(
  supabase: SupabaseClient,
  part: PartRecord,
  partCadFile: JobFileRecord | null,
): Promise<JobFileRecord | null> {
  const { data: fileId, error: rpcError } = await supabase.rpc("api_worker_quote_cad_file_id", {
    p_part_id: part.id,
  });
  if (rpcError) throw rpcError;
  if (typeof fileId !== "string" || !fileId || fileId === part.cad_file_id) return partCadFile;

  const { data: file, error: fileError } = await supabase
    .from("job_files")
    .select("*")
    .eq("id", fileId)
    .maybeSingle();
  if (fileError) throw fileError;
  const quoteFile = file as (JobFileRecord & { organization_id?: string }) | null;
  if (
    !quoteFile ||
    quoteFile.id !== fileId ||
    quoteFile.job_id !== part.job_id ||
    quoteFile.organization_id !== part.organization_id
  ) {
    throw new Error(`Quote CAD file ${fileId} for part ${part.id} is missing or outside its job.`);
  }
  return quoteFile;
}

export async function fetchPartContext(
  supabase: SupabaseClient,
  partId: string,
  options: { quoteCad?: boolean } = {},
) {
  const { data: part, error: partError } = await supabase
    .from("parts")
    .select("*")
    .eq("id", partId)
    .single();

  if (partError || !part) {
    throw partError ?? new Error(`Part ${partId} not found.`);
  }

  const fileIds = [part.cad_file_id, part.drawing_file_id].filter(Boolean) as string[];
  const [{ data: files, error: fileError }, { data: requirement, error: requirementError }] =
    await Promise.all([
      fileIds.length
        ? supabase.from("job_files").select("*").in("id", fileIds)
        : emptyResponse<JobFileRecord>(),
      supabase.from("approved_part_requirements").select("*").eq("part_id", partId).maybeSingle(),
    ]);

  if (fileError) {
    throw fileError;
  }

  if (requirementError && requirementError.code !== "PGRST116") {
    throw requirementError;
  }

  const partCadFile =
    (files as JobFileRecord[]).find((file) => file.id === part.cad_file_id) ?? null;
  // Extraction, identity and previews read the part's own CAD file. Only the
  // quote path opts in to the derived STEP.
  const cadFile = options.quoteCad
    ? await resolveQuoteCadFile(supabase, part as PartRecord, partCadFile)
    : partCadFile;
  const drawingFile =
    (files as JobFileRecord[]).find((file) => file.id === part.drawing_file_id) ?? null;

  return {
    part: part as PartRecord,
    cadFile,
    drawingFile,
    requirement: (requirement as ApprovedRequirementRecord | null) ?? null,
  };
}
