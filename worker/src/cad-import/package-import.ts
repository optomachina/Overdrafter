/**
 * Worker task `cad_package_import` (OVD-1205 S4): turns a SOLIDWORKS Pack and Go zip or an
 * assembly STEP into PDM items, versions and assembly BOM lines through the S3 worker functions
 * (cad_import_progress / _add_member_file / _resolve_item / _write_bom / _finish).
 *
 * Blaine's approved defaults:
 *   1. Part-number and file-name matches in the job's own project are reused (the database decides);
 *      changed bytes make a new version; equal geometry is only suggested. Duplicates are allowed
 *      (Blaine, Dec 3): a part number held in another project never redirects or refuses a file.
 *      The file is saved here as its own item and the pair is recorded in pdm_item_duplicates for
 *      later reconciliation; the report only counts them (possible_duplicates).
 *   2. Toolbox / McMaster parts are Purchased: counted in the BOM, never quoted. A referenced
 *      Toolbox file missing from the zip becomes a list-only row.
 *   3. The last-saved configuration builds the BOM; the other configurations are kept on the
 *      version for the picker; suppressed and excluded components are listed in the report.
 *   4. A multi-body STEP part stays one part, with a "Split into N parts" suggestion.
 *
 * Fencing: import database calls carry the attempt number. A stale attempt or an import that is
 * no longer open ends the task (CadImportStaleError).
 * Storage is not fenced by the database, so member files go to attempt-scoped paths and are only
 * linked through cad_import_add_member_file, which checks the attempt in the same transaction.
 * Cleanup lists storage instead of remembering uploads (OVD-1209): whenever a run learns its attempt
 * is dead (stale) or closes the import, it deletes every unregistered object of attempts that can no
 * longer register one, and a cleanup that fails makes the task retry. A positive STEP header scan
 * records a job-wide marking block even if superseded; clean scans are not recorded here.
 * The export-control check runs before anything is downloaded or read.
 */
import { createHash } from "node:crypto";

import { detectExportControlMarkings, scanStepHeaderForExportMarkings } from "../exportControl.js";
import { CadImportSourceTooLargeError, DEFAULT_CAD_IMPORT_LIMITS, type CadImportLimits } from "./limits.js";
import { listZipEntries, readZipEntry, ZipFormatError, type ZipEntry } from "./package-zip.js";
import {
  findSolidWorksProperty,
  readSolidWorksFile,
  type SolidWorksComponent,
  type SolidWorksFileInfo,
  type SolidWorksProperty,
} from "./solidworks-reader.js";
import { type StepPartInfo, type StepStructure } from "./step-assembly.js";
import { StepFormatError } from "./step-part21.js";
import { splitStepInSandbox, StepSandboxStartError, type StepSplitResult } from "./step-sandbox.js";

/** Reads and splits an assembly STEP; the default runs in a memory- and time-capped child process. */
export type StepSplitter = (bytes: Uint8Array) => Promise<StepSplitResult>;

/**
 * Extracted part files carry this fixed FILE_NAME time stamp, so their bytes depend only on the
 * uploaded file: importing the same STEP again reuses every part instead of making new versions.
 */
export const EXTRACTED_STEP_TIMESTAMP = "2000-01-01T00:00:00";

const sandboxSplitter: StepSplitter = (bytes) => splitStepInSandbox(bytes, { extractParts: true, timestamp: EXTRACTED_STEP_TIMESTAMP });

// ---------------------------------------------------------------------------------------------
// Ports

export type CadImportRecord = {
  id: string;
  organizationId: string;
  jobId: string;
  projectId: string | null;
  sourceKind: "packgo_zip" | "step_assembly";
  attempt: number;
  status: string;
  source: { id: string; bucket: string; path: string; originalName: string; sizeBytes: number | null };
};

export type ExportControlVerdict = { allowed: true } | { allowed: false; reasonCode: string };

export type ResolvedItem = { item_id: string; item_version_id: string; outcome: string; duplicate_count: number | null };

export type CadImportPorts = {
  loadImport(importId: string): Promise<CadImportRecord | null>;
  /** Throws when the lookup itself fails (the task retries); a denial is a verdict. */
  checkExportControl(jobId: string): Promise<ExportControlVerdict>;
  /** Record positive STEP markings even if the import attempt was superseded. Throws on failure. */
  recordStepMarkings(input: { jobId: string; jobFileId: string; patterns: string[]; contentSha256: string }): Promise<{ resolved: boolean }>;
  /** `sizeHint` is job_files.size_bytes when recorded: the expected length, not a trusted one. */
  download(bucket: string, path: string, sizeHint?: number | null): Promise<Uint8Array>;
  /** Content-addressed: uploading the same bytes to the same path again succeeds. */
  upload(bucket: string, path: string, bytes: Uint8Array): Promise<void>;
  /** Every object under a folder prefix (ending in "/"), at any depth, page by page. Throws when a listing fails. */
  listObjects(bucket: string, prefix: string): Promise<string[]>;
  /**
   * Deletes objects of attempts that can no longer register them. A path some job file references
   * is kept: a run of that attempt registered it while the attempt was current. Throws when the
   * lookup or the delete fails.
   */
  discardUploads(bucket: string, paths: string[]): Promise<{ removed: string[]; kept: string[] }>;
  /** Calls a database function; throws CadImportRpcError on a database error. */
  rpc(fn: string, args: Record<string, unknown>): Promise<unknown>;
  findGeometryMatches(
    organizationId: string,
    signatures: string[],
  ): Promise<Array<{ signature: string; itemId: string; itemVersionId: string }>>;
};

export class CadImportRpcError extends Error {
  constructor(
    message: string,
    readonly code: string | null = null,
  ) {
    super(message);
    this.name = "CadImportRpcError";
  }
}

/** The attempt was superseded or the import was closed elsewhere: final, never retried. */
export class CadImportStaleError extends Error {
  constructor(message = "The import attempt is no longer current.") {
    super(message);
    this.name = "CadImportStaleError";
  }
}

const STALE_CODES = /\b(cad_import_stale_attempt|cad_import_not_open)\b/;

/**
 * Objects of dead attempts could not be listed or deleted. The task retries on the normal schedule
 * (each retry sweeps again); once the retries are spent it fails with this message. Carries the
 * number of objects left, never their URLs.
 */
export class CadImportCleanupError extends Error {
  constructor(
    readonly leftover: number | null,
    _cause: unknown,
  ) {
    super(
      `cad_import_cleanup_failed: ${leftover === null ? "an unknown number of" : `up to ${leftover}`} unregistered upload(s) of dead attempts remain; cleanup could not be verified.`,
    );
    this.name = "CadImportCleanupError";
  }
}

/** The attempt in a member path's file name (`.../<sha>/a<attempt>-<name>`). */
const MEMBER_ATTEMPT = /\/a(\d+)-[^/]+$/;

/** Full listings one sweep may take before it gives up and lets the task retry. */
export const SWEEP_MAX_PASSES = 5;

const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...a].every((path) => b.has(path));

/**
 * Deletes every object under the import's folder whose attempt is at most `upTo` and that no job
 * file references. Call it only with attempts that can no longer register a path: superseded ones,
 * this run's own once the database called it stale, or any once the import is closed. Listing, not
 * memory, finds them, so an upload whose response was lost, or one left by a run that died, is
 * found too.
 *
 * Storage lists by offset, so another worker adding or removing an object under the prefix while a
 * listing runs can shift an entry past a page boundary and hide it. Each pass therefore lists the
 * whole prefix first, then deletes in batches, then lists again. The sweep ends only on a listing
 * that has no deletable object and matches the previous listing less what this sweep deleted: no
 * one else changed the prefix in between, so nothing was hidden. Throws CadImportCleanupError when
 * listing or deleting fails, or when SWEEP_MAX_PASSES listings never reach that state.
 */
export async function sweepUnregisteredUploads(
  ports: CadImportPorts,
  record: Pick<CadImportRecord, "jobId" | "id" | "source">,
  upTo: number,
): Promise<string[]> {
  if (upTo < 1) return [];
  const bucket = record.source.bucket;
  const prefix = `${record.jobId}/cad-imports/${record.id}/`;
  const removed: string[] = [];
  const linked = new Set<string>();
  let previous: Set<string> | null = null;
  let deletable: string[] | null = null;
  try {
    for (let pass = 1; ; pass += 1) {
      const listed = new Set(await ports.listObjects(bucket, prefix));
      deletable = [...listed]
        .filter((path) => {
          const match = MEMBER_ATTEMPT.exec(path);
          return match !== null && Number(match[1]) <= upTo && !linked.has(path);
        })
        .sort(byCodeUnit);
      if (deletable.length === 0 && previous !== null && sameSet(listed, previous)) return removed;
      if (pass >= SWEEP_MAX_PASSES) break;
      if (deletable.length > 0) {
        const result = await ports.discardUploads(bucket, deletable);
        removed.push(...result.removed);
        for (const path of result.kept) linked.add(path);
        for (const path of result.removed) listed.delete(path);
      }
      previous = listed;
    }
  } catch (error) {
    throw new CadImportCleanupError(deletable?.length ?? null, error);
  }
  // Out of passes: the prefix kept changing. Report what the last listing still showed, or an
  // unknown count when it showed nothing deletable but could not be confirmed.
  throw new CadImportCleanupError(deletable.length > 0 ? deletable.length : null, new Error("cleanup did not settle"));
}

const isOpen = (record: Pick<CadImportRecord, "status">) => record.status === "queued" || record.status === "running";

/** The newest attempt that can no longer register an upload: every one when the import is closed. */
const deadUpTo = (record: Pick<CadImportRecord, "attempt" | "status">) => (isOpen(record) ? record.attempt - 1 : record.attempt);

/**
 * Sweeps an import after the worker closed it outside the run (failCadImport). A missing import has
 * nothing to sweep.
 */
export async function cleanupCadImportUploads(ports: CadImportPorts, payload: CadImportPayload): Promise<string[]> {
  const record = await ports.loadImport(payload.importId);
  return record ? sweepUnregisteredUploads(ports, record, deadUpTo(record)) : [];
}

/**
 * Errors that say nothing about the file: a lost connection, a timeout, a lock or serialization
 * conflict, an overloaded server. The task fails and retries the whole attempt (every write is
 * idempotent), instead of recording the file as failed.
 */
const TRANSIENT_SQLSTATES = /^(08\d{3}|40001|40P01|53\d{3}|55P03|57014|57P0[1-5])$/;
const TRANSIENT_MESSAGE = /fetch failed|network|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|socket hang up|timed? ?out|\b50[234]\b|too many connections/i;

export function isTransientRpcError(error: unknown): boolean {
  if (!(error instanceof CadImportRpcError)) return false;
  if (error.code && TRANSIENT_SQLSTATES.test(error.code)) return true;
  return !error.code && TRANSIENT_MESSAGE.test(error.message);
}

// ---------------------------------------------------------------------------------------------
// Plan

export type PlanFile =
  | { kind: "source" }
  /** sha256: the content hash, when planning already computed it. */
  | { kind: "bytes"; name: string; read: () => Uint8Array; sha256?: string };

export type PlanNode = {
  key: string;
  kind: "part" | "assembly";
  displayName: string;
  fileName: string;
  partNumber: string | null;
  /** Null: a list-only row (no file). */
  file: PlanFile | null;
  purchased: boolean;
  purchaseSource: "toolbox" | "vendor_property" | "catalog_part_number" | null;
  configurationName: string | null;
  cadConfigurations: unknown[];
  /** 64 hex characters, or null. */
  geometrySignature: string | null;
  lines: PlanLine[];
  /** An assembly whose component tree could not be read: its BOM is never written. */
  bomUnknown?: boolean;
  /** The source file a node comes from, when several nodes (one per configuration) share one. */
  fileKey?: string;
  /**
   * Components of this assembly that could not become BOM lines (an ambiguous or missing file, or
   * an instance count past what one version holds): its BOM is never written, since it would be wrong.
   */
  droppedLines?: number;
};

export type PlanLine = { childKey: string; quantity: number; instancePath: string; transform: unknown | null };

export type ReportEntry = Record<string, unknown>;

export type CadImportReport = {
  source_kind: string;
  configuration: string | null;
  other_configurations: string[];
  files: ReportEntry[];
  missing: ReportEntry[];
  omitted: ReportEntry[];
  virtual_components: ReportEntry[];
  ignored_files: string[];
  split_suggestions: ReportEntry[];
  geometry_suggestions: ReportEntry[];
  /** Parts that look purchased without strong evidence: imported as made parts, offered for review. */
  purchase_suggestions: ReportEntry[];
  /**
   * Items that may be the same part as one elsewhere in the organization (same part number or file
   * name). Each is saved as its own item; the pairs are in pdm_item_duplicates for reconciliation.
   */
  possible_duplicates: ReportEntry[];
  errors: ReportEntry[];
  warnings: string[];
  step_fallback?: ReportEntry;
  export_control?: ReportEntry;
  truncated?: Record<string, number>;
};

export type ImportPlan = {
  nodes: PlanNode[];
  rootKeys: string[];
  configurationName: string | null;
  report: CadImportReport;
  /** Markings found in file properties or headers: the import stops before writing anything. */
  markings: ReportEntry[];
  /** Missing parts that are not purchased: the import is partial. */
  incomplete: boolean;
  /** Pack and Go: the decompressed member bytes the plan holds (each member is read once). */
  memberBytes?: number;
};

const REPORT_LIST_CAP = 500;

export function emptyReport(sourceKind: string): CadImportReport {
  return {
    source_kind: sourceKind,
    configuration: null,
    other_configurations: [],
    files: [],
    missing: [],
    omitted: [],
    virtual_components: [],
    ignored_files: [],
    split_suggestions: [],
    geometry_suggestions: [],
    purchase_suggestions: [],
    possible_duplicates: [],
    errors: [],
    warnings: [],
  };
}

function pushCapped<T>(report: CadImportReport, list: keyof CadImportReport, value: T) {
  const target = report[list] as unknown as T[];
  if (target.length < REPORT_LIST_CAP) {
    target.push(value);
    return;
  }
  report.truncated = report.truncated ?? {};
  report.truncated[list] = (report.truncated[list] ?? 0) + 1;
}

const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");

/** A storage-safe file name: letters, digits, dot, dash and underscore, starting with a letter or digit. */
export function safeStorageName(name: string): string {
  const cleaned = name
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[^A-Za-z0-9]+/, "")
    .slice(0, 180);
  return cleaned.length > 0 ? cleaned : "file";
}

/** A display file name: no path separators or control characters, at most 255 characters. */
export function safeOriginalName(name: string): string {
  const cleaned = name
    .replace(/[\p{Cc}/\\]+/gu, "_")
    .trim()
    .slice(0, 255);
  return cleaned.length > 0 && cleaned !== "." && cleaned !== ".." ? cleaned : "file";
}

const lowerBase = (name: string) => name.split(/[\\/]/).pop()!.toLowerCase();
const extOf = (name: string) => (/\.([^.]+)$/.exec(name)?.[1] ?? "").toLowerCase();

// ---------------------------------------------------------------------------------------------
// Purchased parts and part numbers

/** Something that looks like a McMaster-Carr catalog number (91251A540, 2390T5) at the start of a file name. */
const MCMASTER_NUMBER = /^(\d{1,5}[A-Z]\d{1,5})(?=$|[\s_.-])/i;
/** A real McMaster-Carr catalog number: 4 or 5 digits, one letter, 1 to 4 digits, and nothing else in the name. */
const MCMASTER_NUMBER_STRICT = /^(\d{4,5}[A-Z]\d{1,4})$/i;
const MCMASTER = /mc\s*master/i;
const TOOLBOX_PATH = /(^|[\\/])(solidworks data|toolbox)([\\/]|$)/i;
const PART_NUMBER_PROPERTIES = ["PartNo", "Part No", "Part Number", "PartNumber", "Part_Number", "P/N", "PN", "Number"];
const VENDOR_PROPERTIES = ["Vendor", "Manufacturer", "Supplier", "Source", "Vendor Name"];

/**
 * `purchased` only on strong evidence; weaker hints (a name that merely looks like a catalog number)
 * are a `suggestion` for the user to confirm, and the part stays a made part.
 */
export type PurchaseClass = {
  purchased: boolean;
  source: PlanNode["purchaseSource"];
  catalogNumber: string | null;
  suggestion: "catalog_part_number" | null;
};

/**
 * Strong evidence: a Toolbox library path; a vendor property naming McMaster-Carr; or a file named
 * exactly like a McMaster-Carr catalog number whose own properties mention McMaster-Carr. Anything
 * else that looks like a catalog number is only suggested.
 */
export function classifyPurchase(input: {
  fileName: string;
  originalPath: string | null;
  properties: readonly SolidWorksProperty[];
}): PurchaseClass {
  if (input.originalPath && TOOLBOX_PATH.test(input.originalPath)) {
    return { purchased: true, source: "toolbox", catalogNumber: null, suggestion: null };
  }
  const stem = input.fileName.replace(/\.[^.]+$/, "").trim();
  const strict = MCMASTER_NUMBER_STRICT.exec(stem);
  const loose = MCMASTER_NUMBER.exec(stem);
  const vendor = findSolidWorksProperty(input.properties, ...VENDOR_PROPERTIES);
  if (vendor && MCMASTER.test(vendor.value)) {
    return { purchased: true, source: "vendor_property", catalogNumber: strict ? strict[1].toUpperCase() : null, suggestion: null };
  }
  const mentioned = input.properties.some((property) => MCMASTER.test(property.value));
  if (strict && mentioned) {
    return { purchased: true, source: "catalog_part_number", catalogNumber: strict[1].toUpperCase(), suggestion: null };
  }
  const hint = strict ?? loose;
  if (hint) return { purchased: false, source: null, catalogNumber: hint[1].toUpperCase(), suggestion: "catalog_part_number" };
  return { purchased: false, source: null, catalogNumber: null, suggestion: null };
}

function suggestPurchase(report: CadImportReport, file: string, purchase: PurchaseClass) {
  if (purchase.purchased || !purchase.suggestion) return;
  pushCapped(report, "purchase_suggestions", {
    file: file.slice(0, 255),
    catalog_number: purchase.catalogNumber,
    reason: purchase.suggestion,
    suggestion: "Mark as purchased?",
  });
}

function usableValue(property: SolidWorksProperty | undefined): string | null {
  if (!property) return null;
  const value = property.value.trim();
  if (value.length === 0 || value.length > 200 || /\$PRP|^"|^\$/.test(value)) return null;
  return value;
}

export function partNumberFrom(info: SolidWorksFileInfo | null, configurationName: string | null): string | null {
  if (!info) return null;
  const configured = info.configurationProperties.find((entry) => entry.configurationName === configurationName);
  return (
    usableValue(configured && findSolidWorksProperty(configured.properties, ...PART_NUMBER_PROPERTIES)) ??
    usableValue(findSolidWorksProperty(info.properties, ...PART_NUMBER_PROPERTIES))
  );
}

function allProperties(info: SolidWorksFileInfo | null, configurationName: string | null): SolidWorksProperty[] {
  if (!info) return [];
  const configured = info.configurationProperties.find((entry) => entry.configurationName === configurationName);
  return [...(configured?.properties ?? []), ...info.properties];
}

function markingsIn(info: SolidWorksFileInfo, fileName: string): ReportEntry[] {
  const hits: ReportEntry[] = [];
  const scan = (scope: string, properties: readonly SolidWorksProperty[]) => {
    for (const property of properties) {
      const patterns = detectExportControlMarkings(`${property.name}: ${property.value} ${property.expression ?? ""}`);
      if (patterns.length > 0) hits.push({ file: fileName, scope, property: property.name.slice(0, 100), patterns });
    }
  };
  scan("custom", info.properties);
  for (const entry of info.configurationProperties) scan(`configuration:${entry.configurationName.slice(0, 100)}`, entry.properties);
  scan("summary", info.systemProperties);
  return hits;
}

function configurationsOf(info: SolidWorksFileInfo | null): unknown[] {
  if (!info) return [];
  if (info.configurations.length > 0) {
    return info.configurations.map((configuration) => ({
      name: configuration.name,
      is_last_saved: configuration.isLastSaved,
      tree_available: configuration.treeAvailable,
      bom_lines: configuration.bom.length,
      omitted: configuration.omitted.length,
    }));
  }
  return info.configurationNames.map((name) => ({ name }));
}

function transformOf(component: SolidWorksComponent): unknown | null {
  if (!component.transform || component.transform.length !== 16 || !component.transform.every(Number.isFinite)) return null;
  return { matrix: component.transform, units: "m", layout: "row_major_row_vector" };
}

function uniquePath(used: Set<string>, wanted: string): string {
  const base = wanted.slice(0, 1000) || "component";
  let candidate = base;
  for (let n = 2; used.has(candidate); n += 1) candidate = `${base}#${n}`;
  used.add(candidate);
  return candidate;
}

const MAX_LINES_PER_ASSEMBLY = 5000;

/**
 * More instances than one version can hold: the lines are kept as one line per child with the
 * summed quantity, but the BOM is not written (it would lose every instance's placement) and the
 * import is partial.
 */
function capLines(
  lines: PlanLine[],
  displayOf: (key: string) => string,
  report: CadImportReport,
  assembly: PlanNode,
  assemblyName: string,
): PlanLine[] {
  if (lines.length <= MAX_LINES_PER_ASSEMBLY) return lines;
  const byChild = new Map<string, number>();
  for (const line of lines) byChild.set(line.childKey, (byChild.get(line.childKey) ?? 0) + line.quantity);
  const used = new Set<string>();
  assembly.droppedLines = (assembly.droppedLines ?? 0) + lines.length;
  pushCapped(report, "errors", {
    file: assemblyName.slice(0, 255),
    code: "bom_too_many_instances",
    instances: lines.length,
    limit: MAX_LINES_PER_ASSEMBLY,
  });
  return [...byChild].map(([childKey, quantity]) => ({
    childKey,
    quantity,
    instancePath: uniquePath(used, displayOf(childKey)),
    transform: null,
  }));
}

// ---------------------------------------------------------------------------------------------
// Pack and Go

/** A SOLIDWORKS member, read once: its bytes are parsed, hashed and later uploaded from this buffer. */
type ZipCadFile = { entry: ZipEntry; bytes: Uint8Array; sha256: string; info: SolidWorksFileInfo | null; unreadable: string | null };

export type PackAndGoOptions = {
  readFile?: typeof readSolidWorksFile;
  /** Test seam: counts how often members are inflated. */
  readEntry?: typeof readZipEntry;
  limits?: Partial<CadImportLimits>;
};

export function planPackAndGo(zip: Uint8Array, options: PackAndGoOptions = {}): ImportPlan {
  const read = options.readFile ?? readSolidWorksFile;
  const readEntry = options.readEntry ?? readZipEntry;
  const limits = { ...DEFAULT_CAD_IMPORT_LIMITS, ...options.limits };
  const report = emptyReport("packgo_zip");
  const markings: ReportEntry[] = [];
  const entries = listZipEntries(zip, { maxArchiveBytes: limits.maxSourceBytes });
  const files = entries.filter(
    (entry) =>
      !entry.isDirectory && !entry.name.split(/[\\/]/).some((segment) => segment.toLowerCase() === "__macosx") && !entry.baseName.startsWith("._") && entry.baseName !== ".DS_Store",
  );
  const isCad = (entry: ZipEntry) => ["sldprt", "sldasm"].includes(extOf(entry.baseName));
  // Every member read is kept until it is uploaded, so their declared sizes are checked before any is read.
  const memberBytes = files.filter(isCad).reduce((total, entry) => total + entry.size, 0);
  if (memberBytes > limits.maxMemberBytes) {
    throw new ZipFormatError("limits_exceeded", `The SOLIDWORKS files in the archive expand past ${limits.maxMemberBytes} bytes.`);
  }
  const byBase = new Map<string, ZipCadFile[]>();
  for (const entry of files) {
    if (!isCad(entry)) {
      pushCapped(report, "ignored_files", entry.name.slice(0, 300));
      continue;
    }
    const bytes = readEntry(zip, entry);
    const result = read(bytes, { fileName: entry.baseName });
    const held = { entry, bytes, sha256: sha256(bytes) };
    const cad: ZipCadFile =
      result.status === "ok"
        ? { ...held, info: { ...result.file, preview: null, configurationPreviews: [] }, unreadable: null }
        : { ...held, info: null, unreadable: `${result.reason}: ${result.message}`.slice(0, 300) };
    if (cad.info) markings.push(...markingsIn(cad.info, entry.baseName));
    if (cad.unreadable) pushCapped(report, "warnings", `${entry.name.slice(0, 200)} could not be read (${cad.unreadable}).`);
    const key = entry.baseName.toLowerCase();
    byBase.set(key, [...(byBase.get(key) ?? []), cad]);
  }

  const allCad = [...byBase.values()].flat();
  const assemblies = allCad.filter((cad) => extOf(cad.entry.baseName) === "sldasm");
  const referenced = new Set<string>();
  for (const cad of assemblies) for (const ref of cad.info?.referencedFiles ?? []) referenced.add(lowerBase(ref.fileName));

  /** The zip entry a stored path points at: same file name, preferring the longest matching folder tail. */
  const match = (originalPath: string, fileName: string): ZipCadFile | null | "ambiguous" => {
    const candidates = byBase.get(lowerBase(fileName)) ?? [];
    if (candidates.length <= 1) return candidates[0] ?? null;
    const stored = originalPath.replace(/\\/g, "/").toLowerCase().split("/").filter(Boolean);
    const score = (cad: ZipCadFile) => {
      const parts = cad.entry.name.toLowerCase().split("/").filter(Boolean);
      let n = 0;
      while (n < parts.length && n < stored.length && parts[parts.length - 1 - n] === stored[stored.length - 1 - n]) n += 1;
      return n;
    };
    const scored = candidates.map((cad) => ({ cad, score: score(cad) })).sort((a, b) => b.score - a.score);
    return scored[0].score > scored[1].score ? scored[0].cad : "ambiguous";
  };

  const nodes = new Map<string, PlanNode>();
  const order: PlanNode[] = [];
  let incomplete = false;

  const lastSavedOf = (cad: ZipCadFile) => cad.info?.configurations.find((c) => c.isLastSaved)?.name ?? null;
  /**
   * One node per file and configuration, for parts and assemblies alike: each configuration can
   * carry its own part number (so its own item), and each assembly configuration has its own
   * component tree, so its own version and BOM. Configurations with the same identity become
   * versions of one item; the same bytes are reused, so they share one version.
   */
  const keyFor = (cad: ZipCadFile, configurationName: string | null) => {
    const configuration = configurationName ?? lastSavedOf(cad);
    return configuration === null ? `zip:${cad.entry.name}` : `zip:${cad.entry.name}|${configuration}`;
  };
  const usedFiles = new Set<string>();
  const nodeForFile = (cad: ZipCadFile, configurationName: string | null, purchase: PurchaseClass, kind: "part" | "assembly"): PlanNode => {
    const key = keyFor(cad, configurationName);
    usedFiles.add(`zip:${cad.entry.name}`);
    const existing = nodes.get(key);
    if (existing) return existing;
    const configuration = configurationName ?? lastSavedOf(cad);
    const partNumber = partNumberFrom(cad.info, configuration) ?? (purchase.purchased ? purchase.catalogNumber : null);
    suggestPurchase(report, cad.entry.baseName, purchase);
    const node: PlanNode = {
      key,
      fileKey: `zip:${cad.entry.name}`,
      kind,
      displayName: cad.entry.baseName.replace(/\.[^.]+$/, ""),
      fileName: cad.entry.baseName,
      partNumber,
      file: { kind: "bytes", name: cad.entry.baseName, read: () => cad.bytes, sha256: cad.sha256 },
      purchased: purchase.purchased,
      purchaseSource: purchase.source,
      configurationName: configuration,
      cadConfigurations: configurationsOf(cad.info),
      geometrySignature: null,
      lines: [],
    };
    nodes.set(key, node);
    return node;
  };

  const walk = (assembly: PlanNode, assemblyName: string, components: SolidWorksComponent[], depth: number) => {
    const used = new Set<string>();
    const lines: PlanLine[] = [];
    for (const component of components) {
      const label = `${component.componentName}<${component.instanceNumber ?? 1}>`;
      if (component.suppressed || component.excludedFromBom) {
        pushCapped(report, "omitted", {
          assembly: assemblyName,
          component: label.slice(0, 300),
          file: component.fileName.slice(0, 255),
          reason: component.suppressed ? "suppressed" : "excluded_from_bom",
        });
        continue;
      }
      let child: PlanNode | null = null;
      if (component.virtual) {
        const key = `virtual:${assembly.key}/${component.componentName}`;
        child = nodes.get(key) ?? null;
        if (!child) {
          child = {
            key,
            kind: "part",
            displayName: component.componentName.slice(0, 300) || "virtual part",
            fileName: `${component.componentName}.SLDPRT`.slice(0, 255),
            partNumber: null,
            file: null,
            purchased: false,
            purchaseSource: null,
            configurationName: component.configurationName,
            cadConfigurations: [],
            geometrySignature: null,
            lines: [],
          };
          nodes.set(key, child);
          order.push(child);
          pushCapped(report, "virtual_components", { assembly: assemblyName, component: label.slice(0, 300) });
        }
      } else {
        const found = match(component.originalPath, component.fileName);
        const kind = component.documentType === "assembly" || extOf(component.fileName) === "sldasm" ? "assembly" : "part";
        if (found === "ambiguous") {
          // The parent's BOM would be missing this line: it is not written, and the import is partial.
          incomplete = true;
          assembly.droppedLines = (assembly.droppedLines ?? 0) + 1;
          pushCapped(report, "errors", { file: component.fileName.slice(0, 255), code: "ambiguous_file", assembly: assemblyName });
          continue;
        }
        const purchase = classifyPurchase({
          fileName: component.fileName,
          originalPath: component.originalPath,
          properties: allProperties(found?.info ?? null, component.configurationName),
        });
        if (!found) {
          if (kind === "assembly") {
            // A missing subassembly cannot be a list-only row (its contents are unknown): the
            // parent's BOM is not written, and the import is partial.
            incomplete = true;
            assembly.droppedLines = (assembly.droppedLines ?? 0) + 1;
            pushCapped(report, "missing", { file: component.fileName.slice(0, 255), kind, assembly: assemblyName, list_only: false });
            continue;
          }
          const key = `missing:${lowerBase(component.fileName)}`;
          child = nodes.get(key) ?? null;
          if (!child) {
            child = {
              key,
              kind: "part",
              displayName: component.fileName.replace(/\.[^.]+$/, "").slice(0, 300),
              fileName: component.fileName.slice(0, 255),
              partNumber: purchase.purchased ? purchase.catalogNumber : null,
              file: null,
              purchased: purchase.purchased,
              purchaseSource: purchase.source,
              configurationName: component.configurationName,
              cadConfigurations: [],
              geometrySignature: null,
              lines: [],
            };
            nodes.set(key, child);
            order.push(child);
            if (!purchase.purchased) incomplete = true;
            suggestPurchase(report, component.fileName, purchase);
            pushCapped(report, "missing", {
              file: component.fileName.slice(0, 255),
              kind,
              assembly: assemblyName,
              purchased: purchase.purchased,
              purchase_source: purchase.source,
              list_only: true,
            });
          }
        } else {
          const seen = nodes.has(keyFor(found, component.configurationName));
          child = nodeForFile(found, component.configurationName, purchase, kind);
          if (!seen) {
            if (kind === "assembly") {
              if (depth >= 64) throw new ZipFormatError("limits_exceeded", "Assemblies are nested deeper than 64 levels.");
              if (component.children.length === 0 && (found.info?.referencedFiles.length ?? 0) > 0) {
                // No tree for a subassembly that has components: its BOM is unknown, never written empty.
                incomplete = true;
                child.bomUnknown = true;
                pushCapped(report, "errors", {
                  file: component.fileName.slice(0, 255),
                  code: "assembly_tree_unreadable",
                  configuration: child.configurationName,
                  assembly: assemblyName,
                  detail: "the parent assembly holds no component tree for it",
                });
              } else {
                walk(child, child.fileName, component.children, depth + 1);
              }
            }
            order.push(child);
          }
        }
      }
      lines.push({ childKey: child.key, quantity: 1, instancePath: uniquePath(used, label), transform: transformOf(component) });
    }
    assembly.lines = capLines(lines, (key) => nodes.get(key)?.displayName ?? key, report, assembly, assemblyName);
    if (assembly.droppedLines) incomplete = true;
  };

  const roots = assemblies.filter((cad) => !referenced.has(cad.entry.baseName.toLowerCase()));
  const rootKeys: string[] = [];
  let configurationName: string | null = null;
  if (assemblies.length > 0 && roots.length === 0) {
    report.warnings.push("Every assembly in the zip is referenced by another one (a cycle); nothing was imported as the top level.");
    incomplete = true;
  }
  for (const cad of roots) {
    // The last-saved configuration builds the BOM (approved default 3); a file with one
    // configuration and no last-saved mark uses that one. No other configuration stands in.
    const configurations = cad.info?.configurations ?? [];
    const chosen = configurations.find((c) => c.isLastSaved) ?? (configurations.length === 1 ? configurations[0] : null);
    const configuration = chosen?.treeAvailable ? chosen : null;
    const root = nodeForFile(cad, chosen?.name ?? null, { purchased: false, source: null, catalogNumber: null, suggestion: null }, "assembly");
    root.purchased = false;
    root.purchaseSource = null;
    if (!configuration) {
      incomplete = true;
      root.bomUnknown = true;
      pushCapped(report, "errors", {
        file: cad.entry.baseName.slice(0, 255),
        code: chosen ? "last_saved_configuration_unreadable" : "assembly_tree_unreadable",
        configuration: chosen?.name.slice(0, 200) ?? null,
        detail:
          cad.unreadable ??
          (chosen
            ? `the component tree of configuration ${chosen.name.slice(0, 200)} could not be read`
            : "no last-saved configuration with a component tree"),
      });
    } else {
      walk(root, cad.entry.baseName, configuration.components, 0);
      if (configurationName === null) {
        configurationName = configuration.name;
        report.configuration = configuration.name;
        report.other_configurations = (cad.info?.configurations ?? [])
          .filter((c) => c.name !== configuration.name)
          .map((c) => c.name.slice(0, 200));
      }
    }
    order.push(root);
    rootKeys.push(root.key);
  }
  if (roots.length > 1) report.warnings.push(`The zip holds ${roots.length} top-level assemblies; each was imported.`);

  // Parts no assembly uses (or a zip with no assembly): imported on their own.
  for (const cad of allCad) {
    const kind = extOf(cad.entry.baseName) === "sldasm" ? "assembly" : "part";
    if (kind === "assembly") continue; // only reachable in a cycle, reported above
    if (usedFiles.has(`zip:${cad.entry.name}`)) continue;
    const node = nodeForFile(
      cad,
      null,
      classifyPurchase({ fileName: cad.entry.baseName, originalPath: null, properties: allProperties(cad.info, null) }),
      kind,
    );
    order.push(node);
    if (assemblies.length === 0) rootKeys.push(node.key);
    else pushCapped(report, "warnings", `${cad.entry.name.slice(0, 200)} is not used by any assembly; it was imported on its own.`);
  }

  return { nodes: order, rootKeys, configurationName, report, markings, incomplete, memberBytes };
}

// ---------------------------------------------------------------------------------------------
// Assembly STEP

/** The STEP reader's 32-hex signature, widened to the 64-hex column format (equal stays equal). */
export const stepGeometrySignature = (signature: string | null) => (signature ? sha256(`step-geometry-v1:${signature}`) : null);

export async function planStepAssembly(
  bytes: Uint8Array,
  sourceName: string,
  options: { split?: StepSplitter } = {},
): Promise<ImportPlan> {
  const report = emptyReport("step_assembly");
  const base = sourceName.replace(/\.[^.]+$/, "") || "assembly";
  const wholeFile = (structure: StepStructure | null): ImportPlan => {
    const part = structure?.parts[0];
    const node: PlanNode = {
      key: "source",
      kind: "part",
      displayName: (part?.name || base).slice(0, 300),
      fileName: sourceName,
      partNumber: part?.partNumber?.slice(0, 200) || null,
      file: { kind: "source" },
      purchased: false,
      purchaseSource: null,
      configurationName: null,
      cadConfigurations: [],
      geometrySignature: stepGeometrySignature(part?.geometrySignature ?? null),
      lines: [],
    };
    if (part?.splittable) {
      report.split_suggestions.push({
        part: node.displayName,
        bodies: part.bodies.length,
        suggestion: `Split into ${part.bodies.length} parts`,
      });
    }
    return { nodes: [node], rootKeys: [node.key], configurationName: null, report, markings: [], incomplete: false };
  };

  // The reader runs in the sandbox: a file that exhausts its memory or time becomes an unsupported
  // result (resource_limit), one the reader fails on becomes corrupt, and the upload is kept as one
  // part. A sandbox that cannot start at all is a deployment fault: it is logged, recorded as
  // reader_unavailable, and the upload is kept as one part too.
  let analysis: StepSplitResult;
  try {
    analysis = await (options.split ?? sandboxSplitter)(bytes);
  } catch (error) {
    if (!(error instanceof StepSandboxStartError)) throw error;
    // Loud on purpose: while this repeats, no STEP assembly is split. It is a deployment fault to fix.
    console.error(
      JSON.stringify({
        level: "error",
        service: "overdrafter-cad-worker",
        source: "cad_import.step_sandbox_start",
        fallback: "reader_unavailable",
        impact: "STEP assemblies are kept whole and not split until the STEP reader can start.",
        message: error.message.slice(0, 500),
      }),
    );
    report.step_fallback = { reason: "reader_unavailable", message: "The STEP reader could not be started; the file was kept whole." };
    return wholeFile(null);
  }
  if (analysis.status !== "ok") {
    report.step_fallback = { reason: analysis.reason, message: analysis.message.slice(0, 500) };
    return wholeFile(null);
  }
  const structure = analysis.structure;
  const extracted = new Map(analysis.files.map((file) => [file.partKey, file]));
  report.warnings.push(...structure.warnings.slice(0, 50).map((warning) => warning.slice(0, 300)));
  for (const group of structure.similarGeometry.slice(0, REPORT_LIST_CAP)) {
    report.geometry_suggestions.push({
      within_file: true,
      parts: group.partKeys.map((key) => structure.parts.find((part) => part.key === key)?.name ?? key).slice(0, 50),
    });
  }
  if (structure.kind === "single_part" || structure.kind === "multi_body_part") return wholeFile(structure);

  const nodes: PlanNode[] = [];
  const byKey = new Map<string, PlanNode>();
  const partNode = (part: StepPartInfo): PlanNode => {
    // A STEP file carries no vendor metadata, so a catalog-looking name is only ever a suggestion.
    const purchase = classifyPurchase({ fileName: part.name || part.partNumber || "", originalPath: null, properties: [] });
    suggestPurchase(report, part.name || part.partNumber || "part", purchase);
    const partNumber = part.partNumber?.trim().slice(0, 200) || null;
    const file = extracted.get(part.key);
    return {
      key: `part:${part.key}`,
      kind: "part",
      displayName: (part.name || part.partNumber || "part").slice(0, 300),
      fileName: `${safeOriginalName(part.name || part.partNumber || "part").slice(0, 240)}.step`,
      partNumber,
      file: !file
        ? null
        : {
            kind: "bytes",
            name: `${safeOriginalName(part.name || "part").slice(0, 240)}.step`,
            read: () => Buffer.from(file.step, "latin1"),
          },
      purchased: purchase.purchased,
      purchaseSource: purchase.source,
      configurationName: null,
      cadConfigurations: [],
      geometrySignature: stepGeometrySignature(part.geometrySignature),
      lines: [],
    };
  };
  for (const part of structure.parts) {
    const node = partNode(part);
    byKey.set(part.key, node);
    if (part.bodies.length === 0) {
      pushCapped(report, "missing", { file: node.displayName, kind: "part", list_only: true, reason: "no_geometry" });
    } else if (!node.file) {
      pushCapped(report, "errors", { file: node.displayName, code: "extract_failed", detail: "the reader wrote no file for this part" });
    }
    if (part.splittable && !node.purchased) {
      pushCapped(report, "split_suggestions", {
        part: node.displayName,
        bodies: part.bodies.length,
        suggestion: `Split into ${part.bodies.length} parts`,
      });
    }
  }
  const assemblies = new Map(structure.assemblies.map((assembly) => [assembly.key, assembly]));
  const emitted = new Set<string>();
  const visit = (key: string, depth: number) => {
    if (emitted.has(key)) return;
    if (depth > 64) throw new Error("STEP assemblies are nested deeper than 64 levels.");
    const assembly = assemblies.get(key);
    if (!assembly) {
      const node = byKey.get(key);
      if (node) {
        emitted.add(key);
        nodes.push(node);
      }
      return;
    }
    for (const child of assembly.children) visit(child.key, depth + 1);
    const used = new Set<string>();
    const node: PlanNode = {
      key: `assembly:${assembly.key}`,
      kind: "assembly",
      displayName: (assembly.name || assembly.partNumber || "assembly").slice(0, 300),
      fileName: `${safeOriginalName(assembly.name || assembly.partNumber || "assembly").slice(0, 240)}.step`,
      partNumber: assembly.partNumber?.trim().slice(0, 200) || null,
      // An assembly has no file of its own: its version points at the uploaded STEP.
      file: { kind: "source" },
      purchased: false,
      purchaseSource: null,
      configurationName: null,
      cadConfigurations: [],
      geometrySignature: null,
      lines: [],
    };
    const childNode = (link: { key: string; kind: string }) => (link.kind === "assembly" ? `assembly:${link.key}` : `part:${link.key}`);
    node.lines = assembly.children.map((link) => {
      const target = link.kind === "assembly" ? assemblies.get(link.key)?.name : byKey.get(link.key)?.displayName;
      return { childKey: childNode(link), quantity: link.quantity, instancePath: uniquePath(used, target || link.key), transform: null };
    });
    byKey.set(key, node);
    emitted.add(key);
    nodes.push(node);
  };
  for (const key of structure.rootKeys) visit(key, 0);

  let rootKeys = structure.rootKeys.map((key) => byKey.get(key)!.key);
  if (rootKeys.length !== 1 || structure.kind === "part_set") {
    // Several top-level products: the uploaded file becomes the assembly that holds them.
    const used = new Set<string>();
    const root: PlanNode = {
      key: "source",
      kind: "assembly",
      displayName: base.slice(0, 300),
      fileName: sourceName,
      partNumber: null,
      file: { kind: "source" },
      purchased: false,
      purchaseSource: null,
      configurationName: null,
      cadConfigurations: [],
      geometrySignature: null,
      lines: structure.rootKeys.map((key) => {
        const node = byKey.get(key)!;
        const quantity = assemblies.get(key)?.quantity ?? structure.parts.find((part) => part.key === key)?.quantity ?? 1;
        return { childKey: node.key, quantity: Math.max(1, quantity), instancePath: uniquePath(used, node.displayName), transform: null };
      }),
    };
    nodes.push(root);
    rootKeys = [root.key];
  } else {
    // The top-level assembly is the uploaded file itself: its identity is the upload's name.
    const root = nodes.find((node) => node.key === rootKeys[0])!;
    root.fileName = sourceName;
  }
  report.warnings.push("Assembly versions from a STEP file point at the uploaded STEP; their placements are not read.");
  const incomplete = structure.parts.some((part) => part.bodies.length === 0 || !extracted.has(part.key));
  return { nodes, rootKeys, configurationName: null, report, markings: [], incomplete };
}

// ---------------------------------------------------------------------------------------------
// Runner

export type CadImportOutcome =
  | {
      status: "succeeded" | "partial" | "failed";
      importId: string;
      attempt: number;
      error: string | null;
      counts: Record<string, number>;
      discarded?: string[];
    }
  | {
      status: "stale";
      importId: string;
      attempt: number;
      reason: string;
      /** Unregistered uploads of dead attempts that the sweep deleted. */
      discarded?: string[];
    }
  | { status: "missing"; importId: string; attempt: number };

export type CadImportPayload = { importId: string; attempt: number };

export function parseCadImportPayload(payload: Record<string, unknown>): CadImportPayload {
  const importId = payload.cad_import_id;
  const attempt = payload.attempt;
  if (
    typeof importId !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(importId) ||
    typeof attempt !== "number" ||
    !Number.isInteger(attempt) ||
    attempt < 1
  ) {
    throw new Error("cad_package_import task payload must hold cad_import_id and a positive integer attempt.");
  }
  return { importId, attempt };
}

export async function runCadPackageImport(
  ports: CadImportPorts,
  payload: CadImportPayload,
  options: {
    progressEvery?: number;
    split?: StepSplitter;
    /** The STEP header scan; tests stand in a slow one. It must write nothing. */
    scanHeader?: (bytes: Uint8Array) => Promise<{ patterns: string[] } | null> | { patterns: string[] } | null;
  } & PackAndGoOptions = {},
): Promise<CadImportOutcome> {
  const limits = { ...DEFAULT_CAD_IMPORT_LIMITS, ...options.limits };
  const { importId, attempt } = payload;
  const record = await ports.loadImport(importId);
  if (!record) return { status: "missing", importId, attempt };
  const sweep = async (upTo: number) => {
    const discarded = await sweepUnregisteredUploads(ports, record, upTo);
    return discarded.length > 0 ? { discarded } : {};
  };
  if (record.attempt !== attempt || !isOpen(record)) {
    // A retry (or a late delivery) of a dead attempt: sweep what dead attempts left, whether this
    // run's earlier try lost an upload response, failed to register, or died. Never the current
    // attempt's objects while the import is open.
    const reason = record.attempt !== attempt ? `attempt ${record.attempt} is current` : `import is ${record.status}`;
    return { status: "stale", importId, attempt, reason, ...(await sweep(deadUpTo(record))) };
  }
  // A retry of the current attempt also recovers objects left by older dead attempts.
  await sweep(deadUpTo(record));
  /** The run closed the import through cad_import_finish: no attempt up to this one can register anything now. */
  const closed = async <T extends CadImportOutcome>(outcome: T): Promise<T> => ({ ...outcome, ...(await sweep(attempt)) });

  const call = async (fn: string, args: Record<string, unknown>) => {
    try {
      return await ports.rpc(fn, { p_import_id: importId, p_attempt: attempt, ...args });
    } catch (error) {
      if (error instanceof CadImportRpcError && STALE_CODES.test(error.message)) throw new CadImportStaleError(error.message);
      throw error;
    }
  };
  const finish = (
    status: "succeeded" | "partial" | "failed",
    root: string | null,
    configuration: string | null,
    report: CadImportReport,
    error: string | null,
  ) =>
    call("cad_import_finish", {
      p_status: status,
      p_root_item_version_id: root,
      p_configuration_name: configuration,
      p_report: report,
      p_error: error,
    });

  try {
    // 1. Export control first: nothing is downloaded or read for a job that is not cleared.
    const verdict = await ports.checkExportControl(record.jobId);
    if (!verdict.allowed) {
      const report = emptyReport(record.sourceKind);
      report.export_control = { reason_code: verdict.reasonCode };
      await finish("failed", null, null, report, `export_control:${verdict.reasonCode}`);
      return closed({ status: "failed", importId, attempt, error: `export_control:${verdict.reasonCode}`, counts: {} });
    }

    // An oversized source is refused before it is downloaded when its size is known, and after
    // the download otherwise: a clean failure, never a retry.
    // maxBytes is the limit that rejected the source: the runner's own, or the download port's.
    const refuseTooLarge = async (sizeBytes: number, maxBytes = limits.maxSourceBytes) => {
      const report = emptyReport(record.sourceKind);
      report.errors.push({ code: "source_too_large", size_bytes: sizeBytes, max_bytes: maxBytes });
      await finish("failed", null, null, report, `source_too_large: ${sizeBytes} bytes, at most ${maxBytes} allowed`);
      return closed({ status: "failed" as const, importId, attempt, error: "source_too_large", counts: {} });
    };
    if (record.source.sizeBytes !== null && record.source.sizeBytes > limits.maxSourceBytes) {
      return await refuseTooLarge(record.source.sizeBytes);
    }
    await call("cad_import_progress", { p_parts_total: 0, p_parts_done: 0 });
    let sourceBytes: Uint8Array | null;
    try {
      sourceBytes = await ports.download(record.source.bucket, record.source.path, record.source.sizeBytes);
    } catch (error) {
      if (error instanceof CadImportSourceTooLargeError) return await refuseTooLarge(error.sizeBytes, error.maxBytes);
      throw error;
    }
    if (sourceBytes.byteLength > limits.maxSourceBytes) return await refuseTooLarge(sourceBytes.byteLength);
    const sourceSha = sha256(sourceBytes);

    // 2. Plan (pure reading; no writes).
    let plan: ImportPlan;
    try {
      if (record.sourceKind === "step_assembly") {
        // Positive evidence must block the whole job even if this attempt was superseded during the scan.
        const markings = (await (options.scanHeader ?? scanStepHeaderForExportMarkings)(sourceBytes))?.patterns ?? [];
        if (markings.length > 0) {
          const { resolved } = await ports.recordStepMarkings({ jobId: record.jobId, jobFileId: record.source.id, patterns: markings, contentSha256: sourceSha });
          if (!resolved) {
            const report = emptyReport(record.sourceKind);
            report.export_control = {
              reason_code: "export_marking",
              markings: [{ file: record.source.originalName.slice(0, 255), scope: "step_header", patterns: markings }],
            };
            await finish("failed", null, null, report, "export_control:export_marking");
            return closed({ status: "failed", importId, attempt, error: "export_control:export_marking", counts: {} });
          }
        }
        plan = await planStepAssembly(sourceBytes, record.source.originalName, { split: options.split });
      } else {
        // The plan keeps each member it read; nothing reads the archive again after this.
        plan = planPackAndGo(sourceBytes, { readFile: options.readFile, readEntry: options.readEntry, limits });
      }
    } catch (error) {
      if (error instanceof ZipFormatError) {
        const report = emptyReport(record.sourceKind);
        report.errors.push({ code: `zip_${error.reason}`, detail: error.message.slice(0, 500) });
        await finish("failed", null, null, report, `zip_${error.reason}: ${error.message}`.slice(0, 2000));
        return closed({ status: "failed", importId, attempt, error: `zip_${error.reason}`, counts: {} });
      }
      throw error;
    }
    // Uploads use the plan's own buffers (a STEP's source node is the stored upload): let the
    // archive go before the write phase.
    sourceBytes = null;
    const report = plan.report;
    if (plan.nodes.length === 0) {
      report.errors.push({ code: "no_solidworks_files", detail: "No SOLIDWORKS parts or assemblies found." });
      await finish("failed", null, null, report, "no_solidworks_files");
      return closed({ status: "failed", importId, attempt, error: "no_solidworks_files", counts: {} });
    }
    if (plan.markings.length > 0) {
      report.export_control = { reason_code: "export_marking", markings: plan.markings.slice(0, 100) };
      await finish("failed", null, null, report, "export_control:export_marking");
      return closed({ status: "failed", importId, attempt, error: "export_control:export_marking", counts: {} });
    }

    // 3. Write: children before parents, progress after every item.
    const total = plan.nodes.length;
    await call("cad_import_progress", { p_parts_total: total, p_parts_done: 0 });
    const uploadedPaths = new Set<string>();
    const resolved = new Map<string, ResolvedItem>();
    const failed = new Set<string>();
    /** Assemblies whose BOM was not written: a parent that holds one is not written either. */
    const bomNotWritten = new Set<string>();
    const nodeByKey = new Map(plan.nodes.map((node) => [node.key, node]));
    const duplicates = duplicateIdentities(plan);
    const counts: Record<string, number> = { created: 0, new_version: 0, reused: 0, failed: 0, bom_lines: 0 };
    let done = 0;
    let bomFailures = 0;
    const every = Math.max(1, options.progressEvery ?? 1);

    for (const node of plan.nodes) {
      if (duplicates.has(node.key)) {
        failed.add(node.key);
        counts.failed += 1;
        pushCapped(report, "errors", { file: node.fileName.slice(0, 255), code: "duplicate_identity", part_number: node.partNumber });
        done += 1;
        continue;
      }
      try {
        let jobFileId: string | null = null;
        let contentSha: string | null = null;
        if (node.file?.kind === "source") {
          jobFileId = record.source.id;
          contentSha = sourceSha;
        } else if (node.file?.kind === "bytes") {
          const bytes = node.file.read();
          contentSha = node.file.sha256 ?? sha256(bytes);
          const storagePath = memberStoragePath(record, attempt, contentSha, node.file.name);
          // Dedupe by the attempt-scoped path: within one run the attempt is fixed, so the path is
          // still unique per content and name, and a repeat skips both the fence call and the upload
          // (the first upload of this path already passed the fence in this run). Every new path is
          // fenced before its upload, so a known-superseded attempt does not upload at all. The check
          // is not a lock; the registration below checks the attempt in the same transaction as the
          // write. An object left unregistered (stale, lost response, failed registration) is found
          // by listing storage once this attempt is dead, never from memory; a registered one is
          // referenced by job_files and the sweep keeps it.
          if (!uploadedPaths.has(storagePath)) {
            await call("cad_import_progress", { p_parts_total: total, p_parts_done: done });
            await ports.upload(record.source.bucket, storagePath, bytes);
            uploadedPaths.add(storagePath);
          }
          jobFileId = (await call("cad_import_add_member_file", {
            p_storage_path: storagePath,
            p_original_name: safeOriginalName(node.file.name),
            p_content_sha256: contentSha,
            p_size_bytes: bytes.byteLength,
          })) as string;
        }
        const missingChildren = node.lines.filter((line) => failed.has(line.childKey) || !resolved.has(line.childKey));
        const staleChildren = node.lines.filter((line) => resolved.has(line.childKey) && bomNotWritten.has(line.childKey));
        const rows = (await call("cad_import_resolve_item", {
          p_kind: node.kind,
          p_part_number: node.partNumber,
          p_filename: node.fileName,
          p_display_name: node.displayName,
          p_job_file_id: jobFileId,
          p_content_sha256: contentSha,
          p_is_purchased: node.purchased,
          p_purchase_source: node.purchased ? node.purchaseSource : null,
          p_configuration_name: node.configurationName ? node.configurationName.slice(0, 200) : null,
          p_cad_configurations: node.cadConfigurations,
          p_geometry_signature: node.geometrySignature,
        })) as ResolvedItem[] | ResolvedItem;
        const row = Array.isArray(rows) ? rows[0] : rows;
        if (!row?.item_version_id) throw new CadImportRpcError("cad_import_resolve_item returned no row");
        resolved.set(node.key, row);
        counts[row.outcome] = (counts[row.outcome] ?? 0) + 1;
        const fileEntry: ReportEntry = {
          name: node.fileName.slice(0, 255),
          kind: node.kind,
          outcome: row.outcome,
          item_id: row.item_id,
          item_version_id: row.item_version_id,
          part_number: node.partNumber,
          purchased: node.purchased,
          purchase_source: node.purchased ? node.purchaseSource : null,
          list_only: node.file === null,
        };
        pushCapped(report, "files", fileEntry);
        if (row.duplicate_count && row.duplicate_count > 0) {
          pushCapped(report, "possible_duplicates", {
            name: node.fileName.slice(0, 255),
            part_number: node.partNumber,
            item_id: row.item_id,
            count: row.duplicate_count,
          });
        }

        const dropped = node.droppedLines ?? 0;
        if (node.kind === "assembly" && (node.bomUnknown || dropped > 0 || missingChildren.length > 0 || staleChildren.length > 0)) {
          // A BOM is written whole or not at all: an assembly with a child that failed or is missing,
          // a component that could not become a line, a child assembly whose own BOM was not written,
          // or a tree that is unknown keeps the BOM it had, and the import is partial.
          for (const line of missingChildren) {
            pushCapped(report, "errors", { file: node.fileName.slice(0, 255), code: "bom_line_skipped", instance: line.instancePath });
          }
          for (const line of staleChildren) {
            pushCapped(report, "errors", {
              file: node.fileName.slice(0, 255),
              code: "bom_line_skipped",
              instance: line.instancePath,
              reason: "child_bom_incomplete",
            });
          }
          pushCapped(report, "errors", {
            file: node.fileName.slice(0, 255),
            code: "bom_incomplete",
            configuration: node.configurationName,
            missing_lines: missingChildren.length + dropped,
            child_boms_incomplete: staleChildren.length,
            tree_unknown: node.bomUnknown === true,
          });
          bomNotWritten.add(node.key);
          bomFailures += 1;
        } else if (node.kind === "assembly") {
          // An assembly whose components are all suppressed or excluded gets an empty BOM, so lines
          // from an earlier version are not carried over.
          const lines = node.lines.map((line) => {
            const child = nodeByKey.get(line.childKey);
            return {
              child_item_version_id: resolved.get(line.childKey)!.item_version_id,
              quantity: line.quantity,
              instance_path: line.instancePath,
              transform: line.transform,
              is_bought_part: child?.purchased ?? false,
            };
          });
          try {
            const result = (await call("cad_import_write_bom", {
              p_assembly_item_version_id: row.item_version_id,
              p_lines: lines,
            })) as Array<{ item_version_id: string; outcome: string }> | { item_version_id: string; outcome: string } | null;
            const bom = Array.isArray(result) ? result[0] : result;
            if (!bom?.item_version_id) throw new CadImportRpcError("cad_import_write_bom returned no row");
            if (bom.outcome !== "unchanged") counts.bom_lines += lines.length;
            if (bom.item_version_id !== row.item_version_id) {
              // The assembly file is unchanged but its BOM is not. The database either made a new
              // version for it (new_version) or found a sibling version of the same bytes that already
              // holds this BOM (unchanged): parents and the import's root point at that one.
              resolved.set(node.key, {
                ...row,
                item_version_id: bom.item_version_id,
                outcome: bom.outcome === "new_version" ? "new_version" : row.outcome,
              });
              if (bom.outcome === "new_version") counts.bom_new_version = (counts.bom_new_version ?? 0) + 1;
              fileEntry.item_version_id = bom.item_version_id;
              fileEntry.bom_outcome = bom.outcome;
            }
          } catch (error) {
            if (error instanceof CadImportStaleError || !(error instanceof CadImportRpcError) || isTransientRpcError(error)) throw error;
            pushCapped(report, "errors", { file: node.fileName.slice(0, 255), code: rpcCode(error), stage: "bom" });
            bomNotWritten.add(node.key);
            bomFailures += 1;
          }
        }
      } catch (error) {
        if (error instanceof CadImportStaleError || isTransientRpcError(error)) throw error;
        if (!(error instanceof CadImportRpcError) && !isPerFileError(error)) throw error;
        failed.add(node.key);
        counts.failed += 1;
        pushCapped(report, "errors", {
          file: node.fileName.slice(0, 255),
          code: error instanceof CadImportRpcError ? rpcCode(error) : "extract_failed",
          detail: String((error as Error).message).slice(0, 300),
        });
      }
      done += 1;
      if (done % every === 0 || done === total) await call("cad_import_progress", { p_parts_total: total, p_parts_done: done });
    }

    // 4. Geometry matches elsewhere in the organization: suggestions only.
    const signatures = [...new Set(plan.nodes.map((node) => node.geometrySignature).filter((s): s is string => Boolean(s)))];
    if (signatures.length > 0) {
      await call("cad_import_progress", { p_parts_total: total, p_parts_done: done });
      const ownItems = new Set([...resolved.values()].map((row) => row.item_id));
      // Matches among this package's own parts are already in the report (within_file). The lookup
      // only adds suggestions: when it fails, the import is still complete and says so.
      let matches: Array<{ signature: string; itemId: string; itemVersionId: string }> = [];
      try {
        matches = (await ports.findGeometryMatches(record.organizationId, signatures.slice(0, 1000))).filter(
          (m) => !ownItems.has(m.itemId),
        );
      } catch (error) {
        if (error instanceof CadImportStaleError) throw error;
        report.warnings.push(`Same-geometry suggestions are missing: the lookup failed (${String((error as Error).message).slice(0, 200)}).`);
      }
      for (const node of plan.nodes) {
        const own = resolved.get(node.key);
        if (!node.geometrySignature || !own) continue;
        const others = matches.filter((m) => m.signature === node.geometrySignature && m.itemId !== own.item_id);
        if (others.length > 0) {
          pushCapped(report, "geometry_suggestions", {
            part: node.displayName,
            item_id: own.item_id,
            same_geometry_item_ids: [...new Set(others.map((m) => m.itemId))].slice(0, 20),
          });
        }
      }
    }

    const roots = plan.rootKeys.map((key) => resolved.get(key)?.item_version_id).filter((id): id is string => Boolean(id));
    const status = failed.size > 0 || bomFailures > 0 || plan.incomplete || roots.length !== plan.rootKeys.length ? "partial" : "succeeded";
    await finish(status, roots.length === 1 ? roots[0] : null, plan.configurationName, report, null);
    return closed({ status, importId, attempt, error: null, counts });
  } catch (error) {
    if (error instanceof CadImportStaleError) {
      // The database called this attempt dead, so none of its paths can be registered any more.
      return { status: "stale", importId, attempt, reason: error.message, ...(await sweep(attempt)) };
    }
    throw error;
  }
}

/**
 * Where a member file goes: `<job>/cad-imports/<import>/<sha256>/a<attempt>-<name>`. The attempt
 * keeps each attempt's objects apart, so a superseded attempt can delete its own uploads without
 * touching an object the current attempt uploaded or linked. A retry of the same attempt gets the
 * same path, so its upload is idempotent.
 */
export function memberStoragePath(record: Pick<CadImportRecord, "jobId" | "id">, attempt: number, contentSha256: string, name: string): string {
  return `${record.jobId}/cad-imports/${record.id}/${contentSha256}/a${attempt}-${safeStorageName(name)}`;
}

function rpcCode(error: CadImportRpcError): string {
  return /\b([a-z]+(?:_[a-z0-9]+)+)\b/.exec(error.message)?.[1] ?? "database_error";
}

function isPerFileError(error: unknown): boolean {
  return error instanceof StepFormatError;
}

/** The database's file-name identity (public.normalize_file_basename). */
export function normalizeFileBasename(name: string): string {
  return name
    .replace(/\.[^.]+$/, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** The identity the database resolves a node by: its part number, else its file name. */
export function identityOf(node: Pick<PlanNode, "partNumber" | "fileName">): string {
  const part = node.partNumber?.trim().toLowerCase();
  return part ? `pn:${part}` : `file:${normalizeFileBasename(node.fileName)}`;
}

/**
 * Two different nodes of one package with the same identity would become versions of one item.
 * The first keeps it; the others are reported and skipped (their BOM lines too), so the import is
 * partial instead of silently merging different files.
 */
export function duplicateIdentities(plan: ImportPlan): Set<string> {
  const first = new Map<string, string>();
  const duplicates = new Set<string>();
  for (const node of plan.nodes) {
    const identity = identityOf(node);
    const source = node.fileKey ?? node.key;
    const holder = first.get(identity);
    // Configurations of one assembly file are versions of one item, not a clash.
    if (holder === undefined) first.set(identity, source);
    else if (holder !== source) duplicates.add(node.key);
  }
  return duplicates;
}

/** The import could not be closed as failed: the task retries so the import does not stay open. */
export class CadImportSettleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CadImportSettleError";
  }
}

/**
 * How closing an import as failed went: closed by this attempt, rejected by the attempt fence
 * (`cad_import_finish` says the attempt is stale or the import is already closed, so a newer attempt
 * or an earlier close owns the row), or not settled at all (any other error).
 */
export type CadImportCloseResult = "closed" | "fenced" | "error";

/**
 * Closes the import as failed through the attempt-fenced `cad_import_finish`. `code` goes into the
 * report and `message` into the row's error; both must be sanitized (no URLs, paths or secrets).
 */
export async function closeCadImportAsFailed(
  ports: CadImportPorts,
  payload: CadImportPayload,
  code: string,
  message: string,
): Promise<CadImportCloseResult> {
  try {
    await ports.rpc("cad_import_finish", {
      p_import_id: payload.importId,
      p_attempt: payload.attempt,
      p_status: "failed",
      p_root_item_version_id: null,
      p_configuration_name: null,
      p_report: { ...emptyReport("unknown"), errors: [{ code, detail: message.slice(0, 500) }] },
      p_error: message.slice(0, 2000),
    });
    return "closed";
  } catch (error) {
    return error instanceof CadImportRpcError && STALE_CODES.test(error.message) ? "fenced" : "error";
  }
}

/**
 * Closes the import as failed after an unexpected error; true when it was closed, or when it is
 * already closed or superseded (nothing is left to settle).
 */
export async function failCadImport(ports: CadImportPorts, payload: CadImportPayload, message: string): Promise<boolean> {
  return (await closeCadImportAsFailed(ports, payload, "worker_error", message)) !== "error";
}
