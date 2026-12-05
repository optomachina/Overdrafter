import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { stepFileName, type DroppedReference } from "./contract.js";
import { missingFunction, resolveReferences } from "./resolve.js";

type FileRow = { id: string; original_name: string; storage_bucket: string; storage_path: string; job_id: string };
type Environment = Readonly<Record<string, string | undefined>>;
export type NativeConversionRuntime = ReturnType<typeof createNativeConversionRuntime>;

export function createNativeConversionRuntime(environment: Environment, client?: SupabaseClient, now: () => number = Date.now) {
  const supabaseUrl = environment.SUPABASE_URL || environment.VITE_SUPABASE_URL;
  const configured = Boolean(environment.NATIVE_CONVERTER_TOKEN && supabaseUrl && environment.SUPABASE_SERVICE_ROLE_KEY);
  const getClient = () => client ?? createClient(supabaseUrl!, environment.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
  const unwrap = <T>(result: { data: T | null; error: unknown }): T => { if (result.error || result.data === null) throw new Error("unavailable"); return result.data; };
  async function sourceFile(db: SupabaseClient, id: string): Promise<FileRow> {
    const result = await db.from("job_files").select("id,original_name,storage_bucket,storage_path,job_id").eq("id", id).single();
    return unwrap(result) as FileRow;
  }
  return {
    configured, token: environment.NATIVE_CONVERTER_TOKEN ?? "",
    async claim(worker: string) {
      const db = getClient();
      const rows = unwrap(await db.rpc("native_conversion_claim", { p_worker: worker })) as Array<{ id: string; source_job_file_id: string }>;
      if (!rows.length) return null;
      const conversion = rows[0];
      const source = await sourceFile(db, conversion.source_job_file_id);
      const projects = unwrap(await db.from("project_jobs").select("project_id").eq("job_id", source.job_id)) as Array<{ project_id: string }>;
      let jobIds = [source.job_id];
      if (projects.length) {
        const links = unwrap(await db.from("project_jobs").select("job_id").in("project_id", projects.map(p => p.project_id))) as Array<{ job_id: string }>;
        jobIds = [...new Set([source.job_id, ...links.map(link => link.job_id)])];
      }
      const siblings = unwrap(await db.from("job_files").select("id,original_name,storage_bucket,storage_path,job_id")
        .in("job_id", jobIds).eq("file_kind", "cad").is("derived_from_job_file_id", null)
        .neq("id", source.id).filter("original_name", "imatch", "\\.(sldprt|sldasm)$").limit(500)) as FileRow[];
      const signed = async (file: FileRow) => unwrap(await db.storage.from(file.storage_bucket).createSignedUrl(file.storage_path, 600)).signedUrl;
      const path = `derived/${conversion.id}/${stepFileName(source.original_name, now().toString(36))}`;
      const [sourceUrl, siblingUrls, upload] = await Promise.all([
        signed(source), Promise.all(siblings.map(async file => ({ fileName: file.original_name, url: await signed(file) }))),
        db.storage.from(source.storage_bucket).createSignedUploadUrl(path).then(unwrap),
      ]);
      return { id: conversion.id, sourceFileName: source.original_name, sourceUrl, siblings: siblingUrls, upload: { path, signedUrl: upload.signedUrl, token: upload.token } };
    },
    async complete(body: { id: string; worker: string; stepPath: string; stepSha256: string; stepBytes: number; swVersion: string; missingReferences: string[];
      exportedConfiguration?: string | null; droppedReferences?: DroppedReference[] }) {
      const db = getClient();
      const conversion = unwrap(await db.from("native_cad_conversions").select("source_job_file_id").eq("id", body.id).single()) as { source_job_file_id: string };
      const source = await sourceFile(db, conversion.source_job_file_id);
      const filename = body.stepPath.slice(`derived/${body.id}/`.length);
      const objects = unwrap(await db.storage.from(source.storage_bucket).list(`derived/${body.id}`, { search: filename, limit: 1000 }));
      if (!objects.some(object => object.name === filename)) return null;
      // Older runners send neither field. The report is informational: if recording it fails (for example before the
      // migration is applied), log one line and still complete, since the STEP is already uploaded.
      if (body.exportedConfiguration !== undefined || body.droppedReferences !== undefined) {
        const recorded = await db.rpc("native_conversion_record_export", { p_id: body.id, p_worker: body.worker,
          p_configuration: body.exportedConfiguration ?? null, p_dropped: body.droppedReferences ?? [] });
        if (recorded.error) {
          const code = (recorded.error as { code?: unknown }).code;
          console.warn(typeof code === "string" && missingFunction.has(code)
            ? "native conversion export report skipped: record RPC unavailable"
            : "native conversion export report skipped: record RPC failed");
        }
      }
      return unwrap(await db.rpc("native_conversion_complete", { p_id: body.id, p_worker: body.worker, p_step_path: body.stepPath,
        p_step_sha256: body.stepSha256.toLowerCase(), p_step_bytes: body.stepBytes, p_sw_version: body.swVersion, p_missing: body.missingReferences })) as string;
    },
    /** Server-side reference resolution for a claimed conversion; null when it is not claimed by this worker. */
    async resolve(id: string, worker: string, names: string[], referencedBy?: Record<string, string[]>) {
      return resolveReferences(getClient(), { id, worker, names, referencedBy, now: now() });
    },
    async fail(id: string, worker: string, error: string) {
      return unwrap(await getClient().rpc("native_conversion_fail", { p_id: id, p_worker: worker, p_error: error })) as string;
    },
  };
}
