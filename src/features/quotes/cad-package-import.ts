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
  const text = String.fromCodePoint(...head);
  return ZIP_SIGNATURES.includes(text);
}

// Read only a bounded central directory; unsupported or malformed archives stay with the worker.
async function zipHasSolidWorksFiles(file: Blob): Promise<boolean | null> {
  try {
    const tailStart = Math.max(0, file.size - 65557);
    const tail = new DataView(await file.slice(tailStart).arrayBuffer());
    for (let i = tail.byteLength - 22; i >= 0; i--) {
      if (tail.getUint32(i, true) !== 0x06054b50 || i + 22 + tail.getUint16(i + 20, true) !== tail.byteLength) continue;
      const count = tail.getUint16(i + 10, true), size = tail.getUint32(i + 12, true), offset = tail.getUint32(i + 16, true);
      if (tail.getUint16(i + 4, true) || tail.getUint16(i + 6, true) || count === 0xffff || size > 4 * 1024 * 1024 || offset + size > tailStart + i) return null;
      const data = new DataView(await file.slice(offset, offset + size).arrayBuffer());
      let pos = 0, found = false;
      for (let n = 0; n < count; n++) {
        if (pos + 46 > data.byteLength || data.getUint32(pos, true) !== 0x02014b50) return null;
        const len = data.getUint16(pos + 28, true), extra = data.getUint16(pos + 30, true), comment = data.getUint16(pos + 32, true);
        if (pos + 46 + len + extra + comment > data.byteLength) return null;
        const name = new TextDecoder().decode(new Uint8Array(data.buffer, data.byteOffset + pos + 46, len));
        const segments = name.split(/[\\/]/);
        if (!segments.some((part) => part.toLowerCase() === "__macosx") && !segments.at(-1)?.startsWith("._") && /\.sld(?:prt|asm)$/i.test(name)) found = true;
        pos += 46 + len + extra + comment;
      }
      return pos === size ? found : null;
    }
  } catch { /* The worker validates archives we cannot inspect. */ }
  return null;
}

const SCAN_CHUNK_BYTES = 1024 * 1024;

/** Longer than any entity type this scan cares about; longer words cannot be one of them. */
const MAX_WORD_CHARS = 64;
const DEFINITION_TYPE = /^PRODUCT_DEFINITION(?:_WITH_ASSOCIATED_DOCUMENTS)?$/;
const FORMATION_TYPE = /^PRODUCT_DEFINITION_FORMATION(?:_WITH_SPECIFIED_SOURCE)?$/;
const SECTION_KEYWORDS = new Set(["HEADER", "ANCHOR", "REFERENCE", "SIGNATURE"]);

type StepToken =
  | { kind: "ref" | "keyword"; value: string }
  | { kind: "other" | "literal" | "(" | ")" | "," | "=" };

/**
 * Reads Part 21 statements token by token and keeps only what classification needs: the
 * statement's entity id, which product-structure types it has, and the reference in the third
 * argument of a definition or formation. No statement text is retained, so an argument of any
 * length before that reference cannot hide it.
 */
function createStepStatementReader() {
  let section: "HEADER" | "ANCHOR" | "REFERENCE" | "SIGNATURE" | "DATA" | null = null;
  const definitions = new Map<string, string | null>();
  const formations = new Map<string, string>();

  let count = 0;
  let first: StepToken | null = null;
  let second: StepToken | null = null;
  let previous: StepToken | null = null;
  let id: string | null = null;
  let shape: "simple" | "complex" | null = null;
  let depth = 0;
  let isDefinition = false;
  let isFormation = false;
  let isUsage = false;
  let definitionRef: string | null = null;
  let formationRef: string | null = null;
  // The simple entity, or the complex part, whose arguments are being read.
  let entity: { type: string; argDepth: number; arg: number; argStart: boolean } | null = null;

  const open = (type: string, argDepth: number) => {
    entity = { type, argDepth, arg: 0, argStart: true };
    if (DEFINITION_TYPE.test(type)) isDefinition = true;
    if (FORMATION_TYPE.test(type)) isFormation = true;
    if (type === "NEXT_ASSEMBLY_USAGE_OCCURRENCE") isUsage = true;
  };

  const token = (next: StepToken) => {
    count++;
    if (count === 1) first = next;
    else if (count === 2) second = next;
    else if (count === 3 && section === "DATA" && first?.kind === "ref" && second?.kind === "=") {
      if (next.kind === "(") shape = "complex";
      else if (next.kind === "keyword") shape = "simple";
      if (shape) id = first.value;
    }

    if (next.kind === "(") {
      // The worker indexes a simple entity by its type and each complex part at depth 1.
      if (previous?.kind === "keyword") {
        if (shape === "simple" && depth === 0 && count === 4) open(previous.value, 1);
        else if (shape === "complex" && depth === 1) open(previous.value, 2);
      }
      depth++;
    } else if (next.kind === ")") {
      depth--;
      if (entity && depth < entity.argDepth) entity = null;
    } else if (entity && depth === entity.argDepth) {
      if (next.kind === ",") {
        entity.arg++;
        entity.argStart = true;
      } else {
        if (entity.arg === 2 && entity.argStart && next.kind === "ref") {
          if (DEFINITION_TYPE.test(entity.type)) definitionRef ??= next.value;
          else if (FORMATION_TYPE.test(entity.type)) formationRef ??= next.value;
        }
        entity.argStart = false;
      }
    }
    previous = next;
  };

  /** Returns true when the finished statement is an assembly usage. */
  const finish = (): boolean => {
    const keyword = first?.kind === "keyword" ? first.value : null;
    let usage = false;
    if (count === 1 && keyword === "ENDSEC") section = null;
    else if (section === null && count === 1 && keyword && SECTION_KEYWORDS.has(keyword)) {
      section = keyword as "HEADER" | "ANCHOR" | "REFERENCE" | "SIGNATURE";
    } else if (section === null && keyword === "DATA" && (count === 1 || second?.kind === "(")) {
      section = "DATA";
    } else if (section === "DATA" && id !== null) {
      if (isDefinition) definitions.set(id, definitionRef);
      if (isFormation && formationRef !== null) formations.set(id, formationRef);
      usage = isUsage;
    }
    count = 0;
    first = second = previous = null;
    id = shape = entity = null;
    depth = 0;
    isDefinition = isFormation = isUsage = false;
    definitionRef = formationRef = null;
    return usage;
  };

  // Like the worker, parts come from product definitions: a PRODUCT no definition reaches is not a part.
  const distinctParts = () =>
    new Set([...definitions].map(([definition, formation]) => {
      const product = formation ? formations.get(formation) : undefined;
      return product ? `product:${product}` : `definition:${definition}`;
    })).size;

  return { token, finish, distinctParts };
}

/** Scan Part 21 statements without retaining file contents or trusting quoted text. */
export async function isMultiProductStep(file: Blob): Promise<boolean> {
  const reader = createStepStatementReader();
  let state: "normal" | "comment" | "string" | "quote" | "binary" | "resource" = "normal";
  let pending = "";
  let word = "";
  let wordOverflow = false;

  const flushWord = () => {
    if (!word) return;
    if (!wordOverflow && /^#\d+$/.test(word)) reader.token({ kind: "ref", value: word.slice(1) });
    else if (!wordOverflow && /^[A-Z][A-Z0-9_]*$/i.test(word)) reader.token({ kind: "keyword", value: word.toUpperCase() });
    else reader.token({ kind: "other" });
    word = "";
    wordOverflow = false;
  };
  const literal = () => { flushWord(); reader.token({ kind: "literal" }); };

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
        if (state === "normal" && text[i + 1] === "*") { state = "comment"; flushWord(); i++; continue; }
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
      if (char === "<") { state = "resource"; literal(); }
      else if (char === '"') { state = "binary"; literal(); }
      else if (char === "'") { state = "string"; literal(); }
      else if (char === ";") { flushWord(); if (reader.finish()) return true; }
      else if (char === "(" || char === ")" || char === "," || char === "=") {
        flushWord();
        reader.token({ kind: char });
      } else if (/\s/.test(char)) flushWord();
      else if (word.length < MAX_WORD_CHARS) word += char;
      else wordOverflow = true;
    }
  }
  return reader.distinctParts() >= 2;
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
      if (await zipHasSolidWorksFiles(file) === false) {
        sorted.errors.push(`${file.name} has no SOLIDWORKS parts or assemblies (.SLDPRT/.SLDASM), so it can't be imported.`);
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
