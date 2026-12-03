/** The Supabase side of the cad_package_import task (OVD-1205 S4). */
import type { SupabaseClient } from "@supabase/supabase-js";

import {
  assertExportControlExtractionAllowed,
  enforceAndRecordStepHeaderScan,
  ExportControlExtractionDeniedError,
  ExportControlMarkingBlockedError,
  STEP_HEADER_SCAN_BYTES,
} from "../exportControl.js";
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

    async scanStepHeader({ jobId, jobFileId, bytes, contentSha256 }) {
      try {
        await enforceAndRecordStepHeaderScan(supabase, {
          jobId,
          partId: null,
          jobFileId,
          localPath: "(in memory)",
          contentSha256,
          readPrefix: async () => bytes.subarray(0, STEP_HEADER_SCAN_BYTES),
        });
        return [];
      } catch (error) {
        if (error instanceof ExportControlMarkingBlockedError) return [...error.patterns];
        throw error;
      }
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
      // The path is content addressed, so an existing object already holds these bytes.
      const status = String((error as { statusCode?: string | number }).statusCode ?? "");
      if (status === "409" || /already exists|duplicate/i.test(error.message)) return;
      throw error;
    },

    async rpc(fn, args) {
      const { data, error } = await supabase.rpc(fn, args);
      if (error) throw new CadImportRpcError(error.message, error.code ?? null);
      return data;
    },

    async findGeometryMatches(organizationId, signatures) {
      const { data, error } = await supabase
        .from("item_versions")
        .select("id, item_id, geometry_signature")
        .eq("organization_id", organizationId)
        .in("geometry_signature", signatures)
        .limit(2000);
      if (error) throw new CadImportRpcError(error.message, error.code ?? null);
      return ((data ?? []) as Array<{ id: string; item_id: string; geometry_signature: string }>).map((row) => ({
        signature: row.geometry_signature,
        itemId: row.item_id,
        itemVersionId: row.id,
      }));
    },
  };
}
