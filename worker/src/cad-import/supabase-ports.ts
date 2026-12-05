/** The Supabase side of the cad_package_import task (OVD-1205 S4). */
import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { assertExportControlExtractionAllowed, ExportControlExtractionDeniedError, recordExportControlMarkings } from "../exportControl.js";
import { CAD_IMPORT_MAX_SOURCE_BYTES, CadImportSourceTooLargeError } from "./limits.js";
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

/** How long the download's signed URL lives: long enough to start the transfer, no longer. */
const SIGNED_URL_SECONDS = 60;

/**
 * The first buffer for a body of unknown length when job_files.size_bytes is missing too. It grows
 * by doubling, up to the cap.
 */
const UNKNOWN_LENGTH_FIRST_BYTES = 1024 * 1024;

/**
 * Fetches a signed URL into one buffer, copying each chunk in as it arrives and dropping it.
 *
 * - With a Content-Length (the case for Supabase Storage): a length over the cap is refused before
 *   the body is read; otherwise exactly that many bytes are allocated, and a body longer or shorter
 *   than declared is an error. The download holds the body once plus the chunk in flight.
 * - Without one: the buffer starts at `sizeHint` (job_files.size_bytes) when given, else 1 MiB, and
 *   doubles, never past the cap, when the body outgrows it. A body that matches the hint is held
 *   once; one that outgrows its buffer briefly holds the old and the new buffer while copying, at
 *   most twice the cap plus the chunk in flight.
 *
 * Either way the transfer is aborted as soon as the count passes the cap, and the result is a view
 * of the filled bytes, not a copy. The URL carries a token: it is never put in an error message.
 */
export async function fetchCapped(
  fetchImpl: typeof fetch,
  url: string,
  maxBytes: number,
  sizeHint: number | null = null,
  /** Test seam for observing the download's own buffer allocations. */
  allocate: (size: number) => Uint8Array = (size) => new Uint8Array(size),
): Promise<Uint8Array> {
  let buffer: Uint8Array;
  const received = await streamCapped(fetchImpl, url, maxBytes, (exact) => {
    const hinted = sizeHint !== null && Number.isSafeInteger(sizeHint) && sizeHint > 0 ? Math.min(sizeHint, maxBytes) : null;
    buffer = allocate(exact ?? hinted ?? Math.min(UNKNOWN_LENGTH_FIRST_BYTES, maxBytes));
  }, (chunk, offset) => {
    const total = offset + chunk.byteLength;
    if (total > buffer.byteLength) {
      const grown = allocate(Math.min(maxBytes, Math.max(total, buffer.byteLength * 2)));
      grown.set(buffer.subarray(0, offset));
      buffer = grown;
    }
    buffer.set(chunk, offset);
  });
  return received === buffer!.byteLength ? buffer! : buffer!.subarray(0, received);
}

/** Consume each capped chunk before requesting the next; never retain a complete response body. */
async function streamCapped(
  fetchImpl: typeof fetch,
  url: string,
  maxBytes: number,
  onStart: (exact: number | null) => void,
  onChunk: (chunk: Uint8Array, offset: number) => void,
): Promise<number> {
  const controller = new AbortController();
  let response: Response;
  try {
    // identity: a compressed transfer's Content-Length would not be the length of the body read.
    response = await fetchImpl(url, { signal: controller.signal, headers: { "accept-encoding": "identity" } });
  } catch (error) {
    throw new Error(`The package could not be downloaded (${(error as Error)?.name ?? "error"}).`);
  }
  if (!response.ok || !response.body) {
    controller.abort();
    throw new Error(`The package could not be downloaded (HTTP ${response.status}).`);
  }
  const lengthHeader = response.headers.get("content-length");
  const encoding = response.headers.get("content-encoding");
  const declared = lengthHeader !== null && /^\d+$/.test(lengthHeader.trim()) ? Number(lengthHeader) : null;
  if (declared !== null && declared > maxBytes) {
    controller.abort();
    throw new CadImportSourceTooLargeError(declared, maxBytes);
  }
  const exact = declared !== null && (encoding === null || encoding.trim().toLowerCase() === "identity") ? declared : null;
  onStart(exact);
  const reader = response.body.getReader();
  const stop = async () => {
    controller.abort();
    await reader.cancel().catch(() => undefined);
  };
  let received = 0;
  for (;;) {
    let next: ReadableStreamReadResult<Uint8Array>;
    try {
      next = await reader.read();
    } catch (error) {
      throw new Error(`The package download was interrupted (${(error as Error)?.name ?? "error"}).`);
    }
    if (next.done) break;
    const chunk = next.value;
    const total = received + chunk.byteLength;
    if (total > maxBytes) {
      await stop();
      throw new CadImportSourceTooLargeError(total, maxBytes);
    }
    if (exact !== null && total > exact) {
      await stop();
      throw new Error(`The package download was longer than its declared ${exact} bytes.`);
    }
    onChunk(chunk, received);
    received = total;
  }
  if (exact !== null && received !== exact) {
    throw new Error(`The package download ended after ${received} of its declared ${exact} bytes.`);
  }
  return received;
}

export function createSupabaseCadImportPorts(
  supabase: SupabaseClient,
  options: { maxSourceBytes?: number; fetch?: typeof fetch; allocateDownloadBuffer?: (size: number) => Uint8Array } = {},
): CadImportPorts {
  const maxSourceBytes = options.maxSourceBytes ?? CAD_IMPORT_MAX_SOURCE_BYTES;
  const fetchImpl = options.fetch ?? fetch;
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

    async download(bucket, path, sizeHint) {
      // Not storage.download(): the SDK buffers the whole object into a Blob before returning, so
      // an object larger than job_files.size_bytes claims would be held in full before any check.
      const { data, error } = await supabase.storage.from(bucket).createSignedUrl(path, SIGNED_URL_SECONDS);
      if (error || !data?.signedUrl) throw error ?? new Error("The package could not be downloaded.");
      return await fetchCapped(fetchImpl, data.signedUrl, maxSourceBytes, sizeHint ?? null, options.allocateDownloadBuffer);
    },

    async upload(bucket, path, bytes) {
      const { error } = await supabase.storage.from(bucket).upload(path, bytes, {
        contentType: "application/octet-stream",
        upsert: false,
      });
      if (!error) return;
      // The path is content addressed and attempt scoped, so an existing object is this attempt's
      // own earlier upload (a retry after a lost response) and should already hold these bytes.
      // Check it does before trusting it: a different object at the path is never linked to a version.
      const status = String((error as { statusCode?: string | number }).statusCode ?? "");
      if (status !== "409" && !/already exists|duplicate/i.test(error.message)) throw error;
      const { data, error: readError } = await supabase.storage.from(bucket).createSignedUrl(path, SIGNED_URL_SECONDS);
      if (readError || !data?.signedUrl) throw readError ?? new Error("The existing upload could not be read back.");
      const want = createHash("sha256").update(bytes).digest("hex");
      const hash = createHash("sha256");
      try {
        await streamCapped(fetchImpl, data.signedUrl, bytes.byteLength, () => undefined, (chunk) => { hash.update(chunk); });
      } catch (error) {
        if (error instanceof CadImportSourceTooLargeError) {
          // Sizes only: say why the object differs without putting the signed URL in the log.
          // existingBytesAtLeast is the Content-Length when sent, else the bytes read before stopping.
          console.warn(JSON.stringify({
            service: "overdrafter-cad-worker",
            source: "cad_import.upload_existing_size_differs",
            existingBytesAtLeast: error.sizeBytes,
            newBytes: bytes.byteLength,
          }));
          throw new Error(`A different file already exists at ${path}.`);
        }
        throw error;
      }
      if (hash.digest("hex") !== want) throw new Error(`A different file already exists at ${path}.`);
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
