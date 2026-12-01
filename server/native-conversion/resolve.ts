import type { SupabaseClient } from "@supabase/supabase-js";
import { referenceKey } from "./contract.js";

export type ResolutionTier = "project" | "owner";
/** Owner-tier candidates carry no ids: the row is readable by the source job's collaborators, who may not see the uploader's other jobs. */
export type ResolutionCandidate = { jobFileId?: string; jobId?: string; projectIds?: string[]; fileName: string; createdAt: string };
export type ResolveResult = {
  resolved: Array<{ name: string; fileName: string; url: string; jobFileId: string; jobId: string; tier: ResolutionTier }>;
  missing: string[];
  ambiguous: Array<{ name: string; tier: ResolutionTier; candidates: ResolutionCandidate[] }>;
};
export type ReferenceResolution = {
  name: string; status: "resolved" | "missing" | "ambiguous"; tier: ResolutionTier | null; jobFileId: string | null; jobId: string | null;
  candidates?: ResolutionCandidate[]; referencedBy?: string[];
};
/** The record RPC is not deployed yet (migration not applied): the runner falls back to siblings only. */
export class ResolutionUnavailableError extends Error {}

type Conversion = { id: string; organization_id: string; status: string; claimed_by: string | null; lease_expires_at: string | null; source_job_file_id: string };
type Source = { id: string; job_id: string; organization_id: string; uploaded_by: string };
type CadFile = { id: string; original_name: string; storage_bucket: string; storage_path: string; job_id: string; organization_id: string; content_sha256: string | null; created_at: string };
type Result = { data: unknown; error: unknown };
type Page = (from: number, to: number) => PromiseLike<Result>;

const PAGE = 1000;
const CHUNK = 100;
const MAX_ROWS = 20_000;
const MAX_CANDIDATES = 50;
const MAX_REFERENCED_BY = 20;
const FILE_COLUMNS = "id,original_name,storage_bucket,storage_path,job_id,organization_id,content_sha256,created_at";
/** PostgREST and Postgres codes for a function that does not exist yet (migration not applied). */
export const missingFunction = new Set(["PGRST202", "42883"]);

function rows<T>(result: Result): T[] {
  if (result.error || !Array.isArray(result.data)) throw new Error("unavailable");
  return result.data as T[];
}
async function paged<T>(page: Page): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const batch = rows<T>(await page(from, from + PAGE - 1));
    out.push(...batch);
    if (batch.length < PAGE) return out;
    if (out.length >= MAX_ROWS) throw new Error("unavailable");
  }
}
async function chunked<T>(ids: string[], load: (chunk: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += CHUNK) out.push(...await load(ids.slice(i, i + CHUNK)));
  return out;
}
const unique = (values: string[]) => [...new Set(values)];
const newestFirst = (a: CadFile, b: CadFile) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id);

/**
 * Resolves reference file names for a claimed conversion. Every query filters on the source file's organization
 * explicitly (service role bypasses RLS). Returns null when the conversion is not claimed by this worker with an
 * unexpired lease.
 */
export async function resolveReferences(db: SupabaseClient, input: { id: string; worker: string; names: string[]; referencedBy?: Record<string, string[]>; now: number }): Promise<ResolveResult | null> {
  const conversionResult = await db.from("native_cad_conversions")
    .select("id,organization_id,status,claimed_by,lease_expires_at,source_job_file_id").eq("id", input.id).maybeSingle();
  if (conversionResult.error) throw new Error("unavailable");
  const conversion = conversionResult.data as Conversion | null;
  if (!conversion || conversion.status !== "claimed" || conversion.claimed_by !== input.worker || !conversion.lease_expires_at
    || !(Date.parse(conversion.lease_expires_at) > input.now)) return null;
  const sourceResult = await db.from("job_files").select("id,job_id,organization_id,uploaded_by")
    .eq("id", conversion.source_job_file_id).eq("organization_id", conversion.organization_id).maybeSingle();
  if (sourceResult.error || !sourceResult.data) throw new Error("unavailable");
  const source = sourceResult.data as Source;
  const org = source.organization_id;

  const liveJobs = (ids: string[]) => chunked(unique(ids), async chunk => rows<{ id: string }>(await db.from("jobs").select("id")
    .in("id", chunk).eq("organization_id", org).is("archived_at", null)).map(job => job.id));
  // Callers pass only project ids already verified to belong to the organization.
  const linksOfProjects = (projectIds: string[]) => chunked(unique(projectIds), async chunk => rows<{ job_id: string; project_id: string }>(
    await db.from("project_jobs").select("job_id,project_id").in("project_id", chunk)));
  const jobsOfProjects = async (projectIds: string[]) => (await linksOfProjects(projectIds)).map(link => link.job_id);

  // Tier "project": the source job and every job in a same-organization project the source job belongs to.
  let projectLinks: Array<{ job_id: string; project_id: string }> = [];
  async function projectTierJobs() {
    const linked = rows<{ project_id: string }>(await db.from("project_jobs").select("project_id").eq("job_id", source.job_id));
    const projects = await chunked(unique(linked.map(link => link.project_id)), async chunk => rows<{ id: string }>(
      await db.from("projects").select("id").in("id", chunk).eq("organization_id", org)).map(project => project.id));
    projectLinks = await linksOfProjects(projects);
    return liveJobs([source.job_id, ...projectLinks.map(link => link.job_id)]);
  }
  // Tier "owner": jobs the source's uploader created, and jobs in unarchived projects the uploader owns; same organization.
  async function ownerTierJobs(exclude: Set<string>) {
    const created = await paged<{ id: string }>((from, to) => db.from("jobs").select("id").eq("organization_id", org)
      .eq("created_by", source.uploaded_by).is("archived_at", null).order("id").range(from, to));
    const owned = await paged<{ id: string }>((from, to) => db.from("projects").select("id").eq("organization_id", org)
      .eq("owner_user_id", source.uploaded_by).is("archived_at", null).order("id").range(from, to));
    const linked = await liveJobs(await jobsOfProjects(owned.map(project => project.id)));
    return unique([...created.map(job => job.id), ...linked]).filter(job => !exclude.has(job));
  }
  const nativeFiles = (jobIds: string[]) => chunked(jobIds, chunk => paged<CadFile>((from, to) => db.from("job_files").select(FILE_COLUMNS)
    .in("job_id", chunk).eq("organization_id", org).eq("file_kind", "cad").is("derived_from_job_file_id", null).neq("id", source.id)
    .filter("original_name", "imatch", "\\.(sldprt|sldasm)$").order("id").range(from, to)));

  const pending = new Map<string, string>();
  for (const name of input.names) if (!pending.has(referenceKey(name))) pending.set(referenceKey(name), name);
  const requested = [...pending.values()];
  // Referencing file names per resolution key (case variants of a name merge), recorded but never returned.
  const referencers = new Map<string, string[]>();
  for (const [name, files] of Object.entries(input.referencedBy ?? {}))
    referencers.set(referenceKey(name), unique([...referencers.get(referenceKey(name)) ?? [], ...files]).slice(0, MAX_REFERENCED_BY));
  const outcome = new Map<string, { tier: ResolutionTier; files: CadFile[] }>();
  let projectJobs: string[] = [];
  for (const tier of ["project", "owner"] as const) {
    if (!pending.size) break;
    const jobIds = tier === "project" ? (projectJobs = await projectTierJobs()) : await ownerTierJobs(new Set(projectJobs));
    const byName = new Map<string, CadFile[]>();
    for (const file of await nativeFiles(jobIds)) {
      const key = referenceKey(file.original_name);
      if (file.organization_id !== org || !pending.has(key)) continue;
      byName.set(key, [...byName.get(key) ?? [], file]);
    }
    for (const [key, files] of byName) { outcome.set(key, { tier, files: files.sort(newestFirst) }); pending.delete(key); }
  }

  // Only project-tier candidates carry ids; their project ids come from the source's own (same-organization) projects.
  const projectIds = (jobId: string) => unique(projectLinks.filter(link => link.job_id === jobId).map(link => link.project_id)).sort((a, b) => a.localeCompare(b));
  const candidate = (file: CadFile, tier: ResolutionTier): ResolutionCandidate => tier === "project"
    ? { jobFileId: file.id, jobId: file.job_id, projectIds: projectIds(file.job_id), fileName: file.original_name, createdAt: file.created_at }
    : { fileName: file.original_name, createdAt: file.created_at };

  const resolutions: ReferenceResolution[] = [];
  const withReferencers = (resolution: ReferenceResolution): ReferenceResolution => {
    const files = referencers.get(referenceKey(resolution.name));
    return files ? { ...resolution, referencedBy: files } : resolution;
  };
  const result: ResolveResult = { resolved: [], missing: [], ambiguous: [] };
  const chosen: Array<{ name: string; file: CadFile; tier: ResolutionTier }> = [];
  for (const name of requested) {
    const entry = outcome.get(referenceKey(name));
    if (!entry) {
      result.missing.push(name);
      resolutions.push({ name, status: "missing", tier: null, jobFileId: null, jobId: null });
    } else if (identical(entry.files)) {
      chosen.push({ name, file: entry.files[0], tier: entry.tier });
      const ids = entry.tier === "project" ? { jobFileId: entry.files[0].id, jobId: entry.files[0].job_id } : { jobFileId: null, jobId: null };
      resolutions.push({ name, status: "resolved", tier: entry.tier, ...ids });
    } else {
      const candidates = entry.files.slice(0, MAX_CANDIDATES).map(file => candidate(file, entry.tier));
      result.ambiguous.push({ name, tier: entry.tier, candidates });
      resolutions.push({ name, status: "ambiguous", tier: entry.tier, jobFileId: null, jobId: null, candidates });
    }
  }

  const recorded = await db.rpc("native_conversion_record_resolutions", { p_id: input.id, p_worker: input.worker, p_resolutions: resolutions.map(withReferencers) });
  if (recorded.error) {
    const code = (recorded.error as { code?: unknown }).code;
    if (typeof code === "string" && missingFunction.has(code)) throw new ResolutionUnavailableError("resolution_unavailable");
    if (code === "P0001") return null;
    throw new Error("unavailable");
  }
  result.resolved = await Promise.all(chosen.map(async ({ name, file, tier }) => {
    const signed = await db.storage.from(file.storage_bucket).createSignedUrl(file.storage_path, 600);
    if (signed.error || !signed.data) throw new Error("unavailable");
    return { name, fileName: file.original_name, url: signed.data.signedUrl, jobFileId: file.id, jobId: file.job_id, tier };
  }));
  return result;
}

/** One candidate, or several that provably hold the same bytes (all share one non-null content_sha256). */
function identical(files: CadFile[]): boolean {
  if (files.length === 1) return true;
  const sha = files[0].content_sha256;
  return sha !== null && files.every(file => file.content_sha256 === sha);
}
