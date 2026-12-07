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

const NATIVE_CAD_NAME = /\.(sldprt|sldasm)$/i;
const STEP_NAME = /\.(step|stp)$/i;

type DerivedStepCandidate = JobFileRecord & {
  organization_id?: string;
  derived_from_job_file_id?: string | null;
  created_at?: string | null;
};

/**
 * The file a quote is made from, mirroring private.quote_cad_file_id: for a
 * native SolidWorks part with a succeeded conversion it is the newest derived
 * STEP of that native file (same job and organization); otherwise it is the
 * part's own CAD file. Lane registration compares the scope snapshot against
 * the database's answer, so the worker must stage and hash this exact file.
 */
async function resolveQuoteCadFile(
  supabase: SupabaseClient,
  cadFile: JobFileRecord | null,
): Promise<JobFileRecord | null> {
  if (!cadFile || !NATIVE_CAD_NAME.test(cadFile.original_name)) return cadFile;

  const { data: conversions, error: conversionError } = await supabase
    .from("native_cad_conversions")
    .select("output_job_file_id")
    .eq("source_job_file_id", cadFile.id)
    .eq("status", "succeeded")
    .not("output_job_file_id", "is", null);
  if (conversionError) throw conversionError;
  const outputIds = ((conversions ?? []) as Array<{ output_job_file_id: string | null }>)
    .map((row) => row.output_job_file_id)
    .filter((id): id is string => Boolean(id));
  if (outputIds.length === 0) return cadFile;

  const { data: derived, error: derivedError } = await supabase
    .from("job_files")
    .select("*")
    .in("id", outputIds)
    .eq("derived_from_job_file_id", cadFile.id)
    .eq("file_kind", "cad")
    .eq("job_id", cadFile.job_id);
  if (derivedError) throw derivedError;

  const native = cadFile as DerivedStepCandidate;
  const newest = ((derived ?? []) as DerivedStepCandidate[])
    .filter(
      (file) =>
        STEP_NAME.test(file.original_name) &&
        (!native.organization_id || file.organization_id === native.organization_id),
    )
    .sort(
      (a, b) =>
        (b.created_at ?? "").localeCompare(a.created_at ?? "") || b.id.localeCompare(a.id),
    )[0];
  return newest ?? cadFile;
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
  const cadFile = options.quoteCad ? await resolveQuoteCadFile(supabase, partCadFile) : partCadFile;
  const drawingFile =
    (files as JobFileRecord[]).find((file) => file.id === part.drawing_file_id) ?? null;

  return {
    part: part as PartRecord,
    cadFile,
    drawingFile,
    requirement: (requirement as ApprovedRequirementRecord | null) ?? null,
  };
}
