/**
 * Size caps for CAD package imports (OVD-1212), shared by the worker and, later, the upload screen.
 *
 * The web client may not import worker modules, so src/features/quotes/cad-package-import.ts
 * mirrors CAD_IMPORT_MAX_SOURCE_BYTES to refuse an oversized upload before a task is queued (S5);
 * a unit test there compares the two values, so change both together.
 *
 * The caps come from the worker's memory budget. The Cloud Run worker has 2 GiB
 * (worker/scripts/deploy-cloud-run.sh) and the STEP sandbox child alone may take 1.5 GiB of heap
 * (docs/step-assembly-splitter.md).
 *
 * What the caps bound, and what they do not:
 * - The source: the download is counted as it arrives and aborted past CAD_IMPORT_MAX_SOURCE_BYTES.
 *   Each chunk is copied into one buffer and dropped. With a Content-Length (Supabase Storage sends
 *   one), or a correct job_files.size_bytes, that buffer is allocated once at the body's size, so
 *   the download holds the body plus the chunk in flight. Without either, the buffer doubles as the
 *   body grows, and the copy into a larger buffer briefly holds both: at most twice the cap plus
 *   the chunk in flight. These are reachable buffer bounds; garbage collection and stream internals
 *   can retain additional allocations temporarily.
 * - Kept member bytes: a Pack and Go's SOLIDWORKS members are inflated once and kept until upload.
 *   Their declared sizes must total at most CAD_IMPORT_MAX_MEMBER_BYTES, checked before any is read,
 *   and each read is checked against its declared size.
 * - Not bounded by a total: decompression and the SOLIDWORKS and STEP parsers' working memory. It is limited per
 *   member by the member's size and the readers' own limits, but no test measures it, so
 *   CAD_IMPORT_MEMORY_BUDGET_BYTES is the sum of the two caps above, not a measured peak.
 */

/** The largest Pack and Go zip or assembly STEP the worker downloads: 250 MiB. */
export const CAD_IMPORT_MAX_SOURCE_BYTES = 250 * 1024 * 1024;

/**
 * The most decompressed SOLIDWORKS member bytes one Pack and Go import holds (250 MiB). Each
 * member is read once and kept for hashing and upload, so a zip whose .SLDPRT and .SLDASM
 * entries declare more than this in total is refused before any entry is read.
 */
export const CAD_IMPORT_MAX_MEMBER_BYTES = 250 * 1024 * 1024;

/** The source cap plus the kept-member cap: the import's own buffers, not parser working memory. */
export const CAD_IMPORT_MEMORY_BUDGET_BYTES = CAD_IMPORT_MAX_SOURCE_BYTES + CAD_IMPORT_MAX_MEMBER_BYTES;

export type CadImportLimits = { maxSourceBytes: number; maxMemberBytes: number };

export const DEFAULT_CAD_IMPORT_LIMITS: CadImportLimits = {
  maxSourceBytes: CAD_IMPORT_MAX_SOURCE_BYTES,
  maxMemberBytes: CAD_IMPORT_MAX_MEMBER_BYTES,
};

/** The source is over the cap: the import closes as failed (`source_too_large`), never retried. */
export class CadImportSourceTooLargeError extends Error {
  constructor(
    readonly sizeBytes: number,
    readonly maxBytes: number,
  ) {
    super(`The package is ${sizeBytes} bytes; imports allow at most ${maxBytes} bytes.`);
    this.name = "CadImportSourceTooLargeError";
  }
}
