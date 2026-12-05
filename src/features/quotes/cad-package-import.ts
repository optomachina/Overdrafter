import { getEmptyQuoteFileMessage } from "@/features/quotes/file-validation";

/** The `source_kind` values `cad_import_request` accepts. */
export type CadPackageKind = "packgo_zip" | "step_assembly";

/** A file that uploads to its own part and is then imported as one package. */
export type CadPackageUpload = Readonly<{ file: File; kind: CadPackageKind }>;

/**
 * The worker's source cap (OVD-1212, `CAD_IMPORT_MAX_SOURCE_BYTES` in
 * worker/src/cad-import/limits.ts), so the browser refuses what the worker would. The web client
 * may not import worker modules and the worker image ships only worker/src, so the value is
 * mirrored here and a test compares it with the worker's source text.
 */
export const CAD_PACKAGE_MAX_BYTES = 250 * 1024 * 1024;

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

const SCAN_CHUNK_BYTES = 1024 * 1024;

/** Scan Part 21 statements without retaining file contents or trusting quoted text. */
export async function isMultiProductStep(file: Blob): Promise<boolean> {
  let state: "normal" | "comment" | "string" | "quote" | "binary" | "resource" = "normal";
  let pending = "";
  let statement = "";
  let inData = false;
  let section: "HEADER" | "ANCHOR" | "REFERENCE" | "SIGNATURE" | "DATA" | null = null;
  const definitions = new Map<string, string | null>();
  const formations = new Map<string, string>();
  let usage = false;
  let statementTypes = new Set<string>();
  let depth = 0;
  let complex = false;
  let tail = "";
  let part = "";
  let parts: string[] = [];
  const append = (char: string) => {
    if (part && part.length < 512) part += char;
    if (char === "(") {
      if (depth === 0 && /^\s*#\d+\s*=\s*$/.test(statement)) complex = true;
      // The worker's readStructure indexes each complex part against its entity ID.
      else if (inData && complex && depth === 1) {
        const type = /(?:^|[\s()])([A-Z][A-Z0-9_]*)\s*$/i.exec(tail)?.[1];
        if (type) {
          statementTypes.add(type.toUpperCase());
          if (/^PRODUCT_DEFINITION(?:_FORMATION)?(?:_WITH_(?:ASSOCIATED_DOCUMENTS|SPECIFIED_SOURCE))?$/i.test(type)) part = `${type}(`;
        }
      }
      depth++;
    } else if (char === ")") {
      depth--;
      if (complex && depth === 1 && part) { if (parts.length < 2) parts.push(part); part = ""; }
    }
    if (complex && depth === 1) tail = (tail + (/\s/.test(char) ? (tail.endsWith(" ") ? "" : " ") : char)).slice(-80);
    else tail = "";
    if (statement.length < 512) statement += char;
  };
  const finish = () => {
    const text = statement.trim();
    statement = "";
    depth = 0;
    complex = false;
    tail = "";
    if (/^ENDSEC$/i.test(text)) { section = null; inData = false; }
    else if (section === null && /^(HEADER|ANCHOR|REFERENCE|SIGNATURE)$/i.test(text)) {
      section = text.toUpperCase() as "HEADER" | "ANCHOR" | "REFERENCE" | "SIGNATURE";
    } else if (section === null && /^DATA\s*(?:\([^;]*\))?$/i.test(text)) {
      section = "DATA";
      inData = true;
    }
    else if (inData) {
      const match = /^#\d+\s*=\s*([A-Z0-9_]+)\s*\(/i.exec(text);
      if (match) statementTypes.add(match[1].toUpperCase());
      const id = /^#(\d+)\s*=/.exec(text)?.[1];
      const thirdRef = (type: string) => new RegExp(`\\b${type}\\s*\\([^,]*,[^,]*,\\s*#(\\d+)`, "i").exec(`${text} ${parts.join(" ")}`)?.[1] ?? null;
      if (id && (statementTypes.has("PRODUCT_DEFINITION") || statementTypes.has("PRODUCT_DEFINITION_WITH_ASSOCIATED_DOCUMENTS"))) {
        definitions.set(id, thirdRef("PRODUCT_DEFINITION(?:_WITH_ASSOCIATED_DOCUMENTS)?"));
      }
      if (id && (statementTypes.has("PRODUCT_DEFINITION_FORMATION") || statementTypes.has("PRODUCT_DEFINITION_FORMATION_WITH_SPECIFIED_SOURCE"))) {
        const product = thirdRef("PRODUCT_DEFINITION_FORMATION(?:_WITH_SPECIFIED_SOURCE)?");
        if (product) formations.set(id, product);
      }
      if (statementTypes.has("NEXT_ASSEMBLY_USAGE_OCCURRENCE")) usage = true;
    }
    statementTypes = new Set();
    part = "";
    parts = [];
  };
  for (let start = 0; start < file.size; start += SCAN_CHUNK_BYTES) {
    if (start > 0) await new Promise<void>((resolve) => setTimeout(resolve, 0));
    const chunk = await file.slice(start, Math.min(file.size, start + SCAN_CHUNK_BYTES)).text();
    if (!chunk) break;
    const text = pending + chunk;
    pending = "";
    for (let i = 0; i < text.length; i++) {
      const char = text[i];
      if ((state === "normal" && char === "/") || (state === "comment" && char === "*")) {
        if (i + 1 === text.length) { pending = char; break; }
        if (state === "normal" && text[i + 1] === "*") { state = "comment"; append(" "); i++; continue; }
        if (state === "comment" && text[i + 1] === "/") { state = "normal"; i++; continue; }
      }
      if (state === "comment") continue;
      // Like the worker lexer, resource identifiers and binary literals are whole
      // tokens: their contents cannot open comments or terminate statements.
      if (state === "resource") { if (char === ">") state = "normal"; continue; }
      if (state === "binary") { if (char === '"') state = "normal"; continue; }
      if (state === "string") { if (char === "'") state = "quote"; continue; }
      if (state === "quote") {
        if (char === "'") { state = "string"; continue; }
        state = "normal";
      }
      if (char === "<") { state = "resource"; append(" "); }
      else if (char === '"') { state = "binary"; append(" "); }
      else if (char === "'") { state = "string"; append(" "); }
      else if (char === ";") { finish(); if (usage) return true; }
      else append(char);
    }
  }
  // Like the worker, parts come from product definitions: a PRODUCT no definition reaches is not a part.
  const distinct = new Set([...definitions].map(([id, formation]) => {
    const product = formation ? formations.get(formation) : undefined;
    return product ? `product:${product}` : `definition:${id}`;
  }));
  return distinct.size >= 2;
}

export type SortedCadPackageFiles = {
  packages: CadPackageUpload[];
  /** Everything else, for the normal part upload and its own validation. */
  others: File[];
  errors: string[];
};

/**
 * Splits a selection into package imports and plain part files. A `.zip` is a Pack and Go; a
 * STEP is a package when its definitions reach two or more products, or it has an assembly usage, so a single-part STEP
 * keeps the normal part upload. Oversized packages, other archive types and a `.zip` that is not
 * a zip are refused here, before any upload.
 */
export async function sortCadPackageFiles(files: readonly File[]): Promise<SortedCadPackageFiles> {
  const sorted: SortedCadPackageFiles = { packages: [], others: [], errors: [] };
  for (const file of files) {
    const extension = extensionOf(file.name);
    if ((extension === "zip" || STEP_EXTENSIONS.has(extension)) && file.size > CAD_PACKAGE_MAX_BYTES) {
      sorted.errors.push(cadPackageTooLargeMessage(file.name));
      continue;
    }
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

/** Classify a raw composer selection before starting any upload. */
export async function classifyComposerFiles(files: File[], enabled = isCadPackageImportEnabled()) {
  if (!enabled) return { files, cadPackages: [] };
  const sorted = await sortCadPackageFiles(files);
  if (sorted.errors.length) throw new Error(sorted.errors.join(" "));
  return { files: sorted.others, cadPackages: sorted.packages };
}

/** Existing jobs and revisions cannot safely turn one attachment into several parts. */
export async function assertNoCadPackages(files: File[], enabled = isCadPackageImportEnabled()): Promise<void> {
  const { cadPackages } = await classifyComposerFiles(files, enabled);
  if (cadPackages.length) {
    throw new Error("Pack and Go packages and assembly STEP files must be imported from the new-part or composer flow.");
  }
}
