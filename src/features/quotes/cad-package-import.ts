import { CAD_IMPORT_MAX_SOURCE_BYTES } from "../../../worker/src/cad-import/limits";
import { getEmptyQuoteFileMessage } from "@/features/quotes/file-validation";

/** The `source_kind` values `cad_import_request` accepts. */
export type CadPackageKind = "packgo_zip" | "step_assembly";

/** A file that uploads to its own part and is then imported as one package. */
export type CadPackageUpload = Readonly<{ file: File; kind: CadPackageKind }>;

/** The worker's source cap (OVD-1212), shared so the browser refuses what the worker would. */
export const CAD_PACKAGE_MAX_BYTES = CAD_IMPORT_MAX_SOURCE_BYTES;

const CAD_PACKAGE_MAX_LABEL = `${CAD_PACKAGE_MAX_BYTES / (1024 * 1024)} MiB`;

export const CAD_PACKAGE_ACCEPT = ".zip";

const OTHER_ARCHIVE_EXTENSIONS = new Set(["rar", "7z", "tar", "gz", "tgz", "bz2", "xz", "zipx"]);
const STEP_EXTENSIONS = new Set(["step", "stp"]);

/**
 * OVD-1205 S5: Pack and Go and assembly-STEP import on the new-part upload.
 * Default off: production may not have the cad_imports migration yet.
 */
export function isCadPackageImportEnabled(
  value: string | undefined = import.meta.env.VITE_ENABLE_CAD_PACKAGE_IMPORT,
): boolean {
  return value === "1";
}

export function cadPackageTooLargeMessage(fileName: string): string {
  return `${fileName} is larger than the ${CAD_PACKAGE_MAX_LABEL} limit for Pack and Go and assembly STEP imports.`;
}

/** Throws before anything is uploaded or queued when a package is over the cap. */
export function assertCadPackagesWithinCap(packages: readonly CadPackageUpload[]): void {
  const oversized = packages.find(({ file }) => file.size > CAD_PACKAGE_MAX_BYTES);
  if (oversized) {
    throw new Error(cadPackageTooLargeMessage(oversized.file.name));
  }
}

function extensionOf(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  return dot < 0 ? "" : fileName.slice(dot + 1).toLowerCase();
}

const ZIP_SIGNATURES = ["PK\u0003\u0004", "PK\u0005\u0006"];

async function hasZipSignature(file: Blob): Promise<boolean> {
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  const text = String.fromCharCode(...head);
  return ZIP_SIGNATURES.includes(text);
}

const SCAN_CHUNK_BYTES = 4 * 1024 * 1024;
const SCAN_OVERLAP_CHARS = 64;
const ASSEMBLY_USAGE = "NEXT_ASSEMBLY_USAGE_OCCURRENCE";
const PRODUCT_INSTANCE = /=\s*PRODUCT\s*\(/g;

/**
 * True when a STEP file holds an assembly (an assembly usage) or more than one product. Reads
 * the file in chunks and stops at the first proof, so a single part is read once, end to end.
 */
export async function isMultiProductStep(file: Blob): Promise<boolean> {
  let carry = "";
  let products = 0;
  for (let start = 0; start < file.size; start += SCAN_CHUNK_BYTES) {
    const end = Math.min(file.size, start + SCAN_CHUNK_BYTES);
    const text = carry + (await file.slice(start, end).text());
    if (text.includes(ASSEMBLY_USAGE)) {
      return true;
    }
    // A match starting in the overlap is counted on the next pass, so none is counted twice.
    const limit = end === file.size ? text.length : Math.max(0, text.length - SCAN_OVERLAP_CHARS);
    for (const match of text.matchAll(PRODUCT_INSTANCE)) {
      if (match.index < limit) {
        products += 1;
      }
    }
    if (products > 1) {
      return true;
    }
    carry = text.slice(limit);
  }
  return false;
}

export type SortedCadPackageFiles = {
  packages: CadPackageUpload[];
  /** Everything else, for the normal part upload and its own validation. */
  others: File[];
  errors: string[];
};

/**
 * Splits a selection into package imports and plain part files. A `.zip` is a Pack and Go; a
 * STEP is a package only when it holds an assembly or several products, so a single-part STEP
 * keeps the normal part upload. Oversized packages, other archive types and a `.zip` that is not
 * a zip are refused here, before any upload.
 */
export async function sortCadPackageFiles(files: readonly File[]): Promise<SortedCadPackageFiles> {
  const sorted: SortedCadPackageFiles = { packages: [], others: [], errors: [] };
  for (const file of files) {
    const extension = extensionOf(file.name);
    if (OTHER_ARCHIVE_EXTENSIONS.has(extension)) {
      sorted.errors.push(`${file.name} is not a .zip. Save the assembly with SOLIDWORKS Pack and Go as a .zip and upload that.`);
      continue;
    }
    let kind: CadPackageKind | null = null;
    if (extension === "zip") {
      if (file.size === 0) {
        sorted.errors.push(getEmptyQuoteFileMessage(file.name));
        continue;
      }
      if (file.size <= CAD_PACKAGE_MAX_BYTES && !(await hasZipSignature(file))) {
        sorted.errors.push(`${file.name} is not a valid .zip file.`);
        continue;
      }
      kind = "packgo_zip";
    } else if (STEP_EXTENSIONS.has(extension) && file.size > 0 && (await isMultiProductStep(file))) {
      kind = "step_assembly";
    }
    if (kind === null) {
      sorted.others.push(file);
    } else if (file.size > CAD_PACKAGE_MAX_BYTES) {
      sorted.errors.push(cadPackageTooLargeMessage(file.name));
    } else {
      sorted.packages.push({ file, kind });
    }
  }
  return sorted;
}
