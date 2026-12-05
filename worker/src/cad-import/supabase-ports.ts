/** The Supabase side of the cad_package_import task (OVD-1205 S4). */
import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { assertExportControlExtractionAllowed, ExportControlExtractionDeniedError, recordExportControlMarkings } from "../exportControl.js";
import { CadImportRpcError, type CadImportPorts, type CadImportRecord } from "./package-import.js";

type ImportRow = {
  id: string;
  organization_id: string;
  job_id: string;
  project_id: string | null;
  source_kind: "packgo_zip" | "step_assembly";
  attempt: number;
  status: string;
  source_job_file_id: string;
};

const GEOMETRY_BATCH = 100;
/** Storage paths are about 160 characters; 25 keep a job_files lookup's URL near 4 KB. */
const DISCARD_BATCH = 25;
/** Storage list page size, and how deep the sweep walks (`<sha>/<file>` is two levels). */
const LIST_PAGE = 100;
const LIST_DEPTH = 3;

type FileRow = { id: string; storage_bucket: string; storage_path: string; original_name: string; size_bytes: number | null };

export function createSupabaseCadImportPorts(supabase: SupabaseClient, options: { maxSourceBytes?: number } = {}): CadImportPorts {
  const maxSourceBytes = options.maxSourceBytes ?? 1024 * 1024 * 1024;
  return {
    async loadImport(importId): Promise<CadImportRecord | null> {
      const { data, error } = await supabase
        .from("cad_imports")
        .select("id, organization_id, job_id, project_id, source_kind, attempt, status, source_job_file_id")
        .eq("id", importId)
        .maybeSingle();
      if (error) throw new CadImportRpcError(error.message, error.code ?? null);
      if (!data) return null;
      const row = data as ImportRow;
      const { data: file, error: fileError } = await supabase
        .from("job_files")
        .select("id, storage_bucket, storage_path, original_name, size_bytes")
        .eq("id", row.source_job_file_id)
        .maybeSingle();
      if (fileError) throw new CadImportRpcError(fileError.message, fileError.code ?? null);
      if (!file) return null;
      const source = file as FileRow;
      return {
        id: row.id,
        organizationId: row.organization_id,
        jobId: row.job_id,
        projectId: row.project_id,
        sourceKind: row.source_kind,
        attempt: row.attempt,
        status: row.status,
        source: {
          id: source.id,
          bucket: source.storage_bucket,
          path: source.storage_path,
          originalName: source.original_name,
          sizeBytes: source.size_bytes,
        },
      };
    },

    async checkExportControl(jobId) {
      try {
        await assertExportControlExtractionAllowed(supabase, { jobId });
        return { allowed: true };
      } catch (error) {
        // A failed lookup (ExportControlLookupError) propagates: the task retries.
        if (error instanceof ExportControlExtractionDeniedError) return { allowed: false, reasonCode: error.reasonCode };
        throw error;
      }
    },

    async recordStepMarkings({ jobId, jobFileId, patterns, contentSha256 }) {
      return recordExportControlMarkings(supabase, {
        jobId, partId: null, jobFileId, scan: { source: "step_header", patterns }, contentSha256,
      });
    },

    async download(bucket, path) {
      const { data, error } = await supabase.storage.from(bucket).download(path);
      if (error || !data) throw error ?? new Error("The package could not be downloaded.");
      if (data.size > maxSourceBytes) throw new Error("The package is larger than the import allows.");
      return new Uint8Array(await data.arrayBuffer());
    },

    async upload(bucket, path, bytes) {
      const { error } = await supabase.storage.from(bucket).upload(path, bytes, {
        contentType: "application/octet-stream",
        upsert: false,
      });
      if (!error) return;
      // The path is content addressed, so an existing object should already hold these bytes. Check
      // it does before trusting it: a different object at the path is never linked to a version.
      const status = String((error as { statusCode?: string | number }).statusCode ?? "");
      if (status !== "409" && !/already exists|duplicate/i.test(error.message)) throw error;
      const { data: existing, error: readError } = await supabase.storage.from(bucket).download(path);
      if (readError || !existing) throw readError ?? new Error("The existing upload could not be read back.");
      const want = createHash("sha256").update(bytes).digest("hex");
      const have = createHash("sha256").update(new Uint8Array(await existing.arrayBuffer())).digest("hex");
      if (have !== want) throw new Error(`A different file already exists at ${path}.`);
    },

    async listObjects(bucket, prefix) {
      // Storage lists one folder level per call; a folder entry has no id. Walk the folders, a page
      // at a time, so every sha folder under the import is seen. Offset paging under concurrent
      // writes can repeat an entry (deduplicated here) or skip one; the sweep re-lists until stable.
      const found = new Set<string>();
      const walk = async (folder: string, depth: number): Promise<void> => {
        for (let offset = 0; ; offset += LIST_PAGE) {
          const { data, error } = await supabase.storage
            .from(bucket)
            .list(folder.replace(/\/$/, ""), { limit: LIST_PAGE, offset, sortBy: { column: "name", order: "asc" } });
          if (error) throw error;
          const page = data ?? [];
          for (const entry of page) {
            const path = `${folder}${entry.name}`;
            if (entry.id) found.add(path);
            else if (depth < LIST_DEPTH) await walk(`${path}/`, depth + 1);
          }
          if (page.length < LIST_PAGE) return;
        }
      };
      await walk(prefix.endsWith("/") ? prefix : `${prefix}/`, 1);
      return [...found];
    },

    async discardUploads(bucket, paths) {
      // Called only for attempts that can no longer register a path (superseded, called stale, or
      // the import closed): a path with no job file now never gets one, so deleting it cannot race
      // a registration.
      const removed: string[] = [];
      const kept: string[] = [];
      for (let at = 0; at < paths.length; at += DISCARD_BATCH) {
        const batch = paths.slice(at, at + DISCARD_BATCH);
        const { data, error } = await supabase
          .from("job_files")
          .select("storage_path")
          .eq("storage_bucket", bucket)
          .in("storage_path", batch);
        if (error) throw new CadImportRpcError(error.message, error.code ?? null);
        const linked = new Set(((data ?? []) as Array<{ storage_path: string }>).map((row) => row.storage_path));
        const doomed = batch.filter((path) => !linked.has(path));
        kept.push(...batch.filter((path) => linked.has(path)));
        if (doomed.length === 0) continue;
        // Removing a path that does not exist (the upload never landed) is not an error.
        const { error: removeError } = await supabase.storage.from(bucket).remove(doomed);
        if (removeError) throw removeError;
        removed.push(...doomed);
      }
      return { removed, kept };
    },

    async rpc(fn, args) {
      const { data, error } = await supabase.rpc(fn, args);
      if (error) throw new CadImportRpcError(error.message, error.code ?? null);
      return data;
    },

    async findGeometryMatches(organizationId, signatures) {
      // The signatures go in the query string, 64 characters each: ask in batches so the URL stays
      // well under proxy limits (100 signatures is about 7 KB).
      const out: Array<{ signature: string; itemId: string; itemVersionId: string }> = [];
      for (let at = 0; at < signatures.length && out.length < 2000; at += GEOMETRY_BATCH) {
        const { data, error } = await supabase
          .from("item_versions")
          .select("id, item_id, geometry_signature")
          .eq("organization_id", organizationId)
          .in("geometry_signature", signatures.slice(at, at + GEOMETRY_BATCH))
          .limit(2000 - out.length);
        if (error) throw new CadImportRpcError(error.message, error.code ?? null);
        for (const row of (data ?? []) as Array<{ id: string; item_id: string; geometry_signature: string }>) {
          out.push({ signature: row.geometry_signature, itemId: row.item_id, itemVersionId: row.id });
        }
      }
      return out;
    },
  };
}
