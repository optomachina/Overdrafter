/**
 * Server-side reader for native SOLIDWORKS files (.SLDPRT, .SLDASM), no SOLIDWORKS needed.
 *
 * SOLIDWORKS 2015 and later write a container of raw-deflate records. Each record is
 *
 *   marker (14 00 06 00 08 00) | 4 bytes | crc32 (u32) | compressed size (u32) | size (u32)
 *   | name length (u32) | name (each byte's nibbles swapped) | raw-deflate payload
 *
 * Some small records near the start carry a name but no inflatable payload; they are skipped.
 * The format is undocumented and was worked out from SOLIDWORKS 2015-2026 files, so every
 * entry point fails soft: `readSolidWorksFile` never throws and returns `{ status: "unsupported" }`
 * with a reason whenever it cannot trust what it found. Callers then fall back to the Workstation
 * converter (tools/sw-converter).
 *
 * What it reads (all from named streams inside the container):
 * - `swXmlContents/COMPINSTANCETREE`: referenced files, and per configuration every component
 *   instance with suppressed / hidden / exclude-from-BOM / virtual flags, the referenced
 *   configuration, a 4x4 transform and a bounding box;
 * - `docProps/custom.xml` and `docProps/Config-N-Properties.xml`: custom and configuration properties;
 * - `docProps/ISolidWorksInformation.xml`, `core.xml`, `app.xml`: system properties, dates, version;
 * - `PreviewPNG` and `Config-N-PreviewPNG`: the embedded preview images.
 *
 * It reads no geometry. Paths stored in a file are the author's absolute paths: treat them as
 * untrusted labels, never open them and never show them to other users.
 */
import { createHash } from "node:crypto";
import { constants as zlibConstants, inflateRawSync } from "node:zlib";

import { parseXml, walkXml, XmlParseError, type XmlElement } from "./mini-xml.js";

export type SolidWorksUnsupportedReason =
  | "empty"
  | "legacy_ole_format"
  | "unrecognized_container"
  | "too_large"
  | "assembly_tree_unreadable"
  | "limits_exceeded"
  | "corrupt";

export type SolidWorksDocumentType = "part" | "assembly" | "drawing" | "unknown";

export type SolidWorksProperty = {
  name: string;
  /** The evaluated value as text (what SOLIDWORKS shows). */
  value: string;
  /** The equation text when the property is an equation, otherwise null. */
  expression: string | null;
  isEquation: boolean;
};

export type SolidWorksReferencedFile = {
  /** File name with extension, taken from the stored path (path separators of either kind). */
  fileName: string;
  documentType: SolidWorksDocumentType;
  /** The absolute path stored in the file. Untrusted; never open or display it. */
  originalPath: string;
  /** An opaque identity for the file inside this assembly (a hash of its full stored path, or its file id when it has none). */
  fileKey: string;
};

export type SolidWorksComponent = {
  /** The component's name inside the assembly, for example "caster". */
  componentName: string;
  /** The instance number, for example 2 for "caster<2>"; null when absent. */
  instanceNumber: number | null;
  /** File name of the referenced part or assembly, with extension (a display label). */
  fileName: string;
  /** The stored path of the referenced file: its identity inside this assembly. Untrusted; never open or display it. */
  originalPath: string;
  /** An opaque identity for the file inside this assembly (a hash of its full stored path, or its file id when it has none). */
  fileKey: string;
  documentType: SolidWorksDocumentType;
  /** The configuration of the referenced file this instance uses. */
  configurationName: string | null;
  suppressed: boolean;
  hidden: boolean;
  excludedFromBom: boolean;
  /** An in-context component stored inside the assembly itself, with no file of its own. */
  virtual: boolean;
  flexible: boolean;
  /**
   * 16 numbers, row-major, translation in elements 12..14 in meters (row-vector convention,
   * checked against a fixture where a part sits 0.04 m along X). Null when absent.
   */
  transform: number[] | null;
  /** [minX, minY, minZ, maxX, maxY, maxZ] of the referenced model, meters. Null when absent. */
  boundingBoxM: [number, number, number, number, number, number] | null;
  /** The subassembly's own components when this instance is an assembly. */
  children: SolidWorksComponent[];
};

export type SolidWorksBomLine = {
  /** A display label. Two different files can share it; `originalPath` tells them apart. */
  fileName: string;
  originalPath: string;
  /** An opaque identity for the file inside this assembly (a hash of its full stored path, or its file id when it has none). */
  fileKey: string;
  documentType: SolidWorksDocumentType;
  configurationName: string | null;
  /** Total instances in the whole assembly, including inside subassemblies. */
  quantity: number;
};

export type SolidWorksOmittedLine = SolidWorksBomLine & { reason: "suppressed" | "excluded_from_bom" };

export type SolidWorksConfiguration = {
  name: string;
  /** True for the configuration the file was last saved in. */
  isLastSaved: boolean;
  /**
   * False when the file holds no component data for this configuration. Check it before trusting
   * `bom`: an empty list from a configuration without data does not mean an empty assembly.
   */
  treeAvailable: boolean;
  components: SolidWorksComponent[];
  /** Lines that count: not suppressed and not excluded from the BOM, merged by file and configuration. */
  bom: SolidWorksBomLine[];
  /** Suppressed or excluded components, listed so an import report can name them. */
  omitted: SolidWorksOmittedLine[];
};

export type SolidWorksPng = { png: Uint8Array; width: number; height: number };

export type SolidWorksFileInfo = {
  documentType: SolidWorksDocumentType;
  /** SOLIDWORKS release that last saved the file, for example 2022; null when not recorded. */
  solidWorksYear: number | null;
  /** Document title/dates from core.xml. */
  summary: { lastModifiedBy: string | null; created: string | null; modified: string | null };
  /** Names of the configurations the file holds, in file order. */
  configurationNames: string[];
  /** Custom (document-level) properties. */
  properties: SolidWorksProperty[];
  /** Configuration-specific properties, keyed by configuration name. */
  configurationProperties: Array<{ configurationName: string; properties: SolidWorksProperty[] }>;
  /** The "SW-" system properties from ISolidWorksInformation.xml, minus folder paths. */
  systemProperties: SolidWorksProperty[];
  /** Files an assembly references (empty for a part). */
  referencedFiles: SolidWorksReferencedFile[];
  /** One entry per configuration for an assembly (empty for a part). */
  configurations: SolidWorksConfiguration[];
  preview: SolidWorksPng | null;
  configurationPreviews: Array<{ configurationName: string } & SolidWorksPng>;
  /** Non-fatal problems: a stream that could not be read, an unrecognized flag value and so on. */
  warnings: string[];
};

export type SolidWorksReadResult =
  | { status: "ok"; file: SolidWorksFileInfo }
  | { status: "unsupported"; reason: SolidWorksUnsupportedReason; message: string };

export type SolidWorksReadLimits = {
  maxFileBytes: number;
  maxRecords: number;
  maxTreeBytes: number;
  maxPropertyBytes: number;
  maxPreviewBytes: number;
  /** Component instances after expanding subassemblies, across all configurations. */
  maxComponents: number;
  maxDepth: number;
  /** Bytes inflated across the whole read, including attempts that fail. */
  maxTotalInflatedBytes: number;
  /** Records tried per stream name; later ones are ignored. */
  maxRecordsPerName: number;
  maxConfigurations: number;
  /** Preview PNG bytes kept across all configurations; previews past it are skipped with a warning. */
  maxRetainedPreviewBytes: number;
  maxWarnings: number;
};

export const DEFAULT_SOLIDWORKS_READ_LIMITS: SolidWorksReadLimits = {
  maxFileBytes: 1024 * 1024 * 1024,
  maxRecords: 100_000,
  maxTreeBytes: 64 * 1024 * 1024,
  maxPropertyBytes: 8 * 1024 * 1024,
  maxPreviewBytes: 16 * 1024 * 1024,
  maxComponents: 100_000,
  maxDepth: 64,
  maxTotalInflatedBytes: 256 * 1024 * 1024,
  maxRecordsPerName: 16,
  maxConfigurations: 256,
  maxRetainedPreviewBytes: 64 * 1024 * 1024,
  maxWarnings: 50,
};

export type ReadSolidWorksOptions = {
  /** The upload's file name; its extension tells a part from an assembly when the content cannot. */
  fileName?: string;
  limits?: Partial<SolidWorksReadLimits>;
};

const RECORD_MARKER = Buffer.from([0x14, 0x00, 0x06, 0x00, 0x08, 0x00]);
const RECORD_HEADER_BYTES = 26;
const MAX_NAME_BYTES = 512;
const OLE_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const KNOWN_STREAMS = new Set([
  "docProps/core.xml",
  "docProps/app.xml",
  "docProps/custom.xml",
  "docProps/ISolidWorksInformation.xml",
  "swXmlContents/COMPINSTANCETREE",
  "swXmlContents/KeyWords",
  "Header2",
  "PreviewPNG",
  "Contents/Definition",
  "[Content_Types].xml",
]);

type RecordRef = { start: number; compressedSize: number; size: number; crc: number };

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32Of(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) crc = CRC_TABLE[(crc ^ data[i]!) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

class Unsupported extends Error {
  constructor(
    readonly reason: SolidWorksUnsupportedReason,
    message: string,
  ) {
    super(message);
    this.name = "Unsupported";
  }
}

function decodeName(raw: Buffer): string | null {
  let name = "";
  for (const byte of raw) {
    const swapped = ((byte << 4) | (byte >> 4)) & 0xff;
    if (swapped < 0x20 || swapped > 0x7e) {
      return null;
    }
    name += String.fromCharCode(swapped);
  }
  return name;
}

/**
 * A record whose declared payload is followed, within a few bytes, by the next marker (or the end of
 * the file) is part of the container's chain. Scanning resumes after its payload, so bytes inside a
 * payload are never mistaken for a header. A header that fails this test (the decoy records near the
 * start of a file) is skipped one marker at a time.
 */
const MAX_GAP_AFTER_PAYLOAD = 64;

function isRelevantStreamName(name: string): boolean {
  return /^(docProps\/|swXmlContents\/|PreviewPNG$|Config-\d+-PreviewPNG$)/.test(name);
}

function indexContainer(
  bytes: Buffer,
  limits: SolidWorksReadLimits,
): { index: Map<string, RecordRef[]>; ignoredRecords: number } {
  const index = new Map<string, RecordRef[]>();
  const seenPayloads = new Set<number>();
  let records = 0;
  let markersSeen = 0;
  let ignoredRecords = 0;
  let from = 0;
  for (;;) {
    const at = bytes.indexOf(RECORD_MARKER, from);
    if (at < 0) {
      break;
    }
    from = at + RECORD_MARKER.length;
    if (at + RECORD_HEADER_BYTES > bytes.length) {
      continue;
    }
    markersSeen += 1;
    if (markersSeen > limits.maxRecords * 4) {
      throw new Unsupported("limits_exceeded", "The file holds more record markers than the reader allows.");
    }
    const crc = bytes.readUInt32LE(at + 10);
    const compressedSize = bytes.readUInt32LE(at + 14);
    const size = bytes.readUInt32LE(at + 18);
    const nameLength = bytes.readUInt32LE(at + 22);
    if (nameLength < 1 || nameLength > MAX_NAME_BYTES) {
      continue;
    }
    const payloadStart = at + RECORD_HEADER_BYTES + nameLength;
    const payloadEnd = payloadStart + compressedSize;
    if (payloadStart > bytes.length || payloadEnd > bytes.length) {
      continue;
    }
    const name = decodeName(bytes.subarray(at + RECORD_HEADER_BYTES, payloadStart));
    if (name === null) {
      continue;
    }
    records += 1;
    if (records > limits.maxRecords) {
      throw new Unsupported("limits_exceeded", "The file holds more records than the reader allows.");
    }
    if (seenPayloads.has(payloadStart)) {
      ignoredRecords += 1;
      continue;
    }
    seenPayloads.add(payloadStart);
    const list = index.get(name) ?? [];
    if (list.length >= limits.maxRecordsPerName) {
      if (isRelevantStreamName(name)) {
        // Dropping a record the reader depends on would be a silent wrong answer.
        throw new Unsupported("limits_exceeded", `The file holds too many records named ${name}.`);
      }
      ignoredRecords += 1;
    } else {
      list.push({ start: payloadStart, compressedSize, size, crc });
      index.set(name, list);
    }
    // Only a short window after the payload is searched, so a header that points far ahead costs
    // nothing and the whole scan stays linear in the file size.
    const window = bytes.subarray(payloadEnd, Math.min(bytes.length, payloadEnd + MAX_GAP_AFTER_PAYLOAD + RECORD_MARKER.length));
    if (window.length < RECORD_MARKER.length || window.indexOf(RECORD_MARKER) >= 0) {
      from = payloadEnd;
    }
  }
  return { index, ignoredRecords };
}

type StreamReader = (name: string, maxBytes: number) => Buffer | null | "too_large";

function makeStreamReader(bytes: Buffer, index: Map<string, RecordRef[]>, limits: SolidWorksReadLimits): StreamReader {
  let inflated = 0;
  return (name, maxBytes) => {
    const candidates = index.get(name);
    if (!candidates) {
      return null;
    }
    let sawTooLarge = false;
    let found: Buffer | null = null;
    for (const candidate of candidates) {
      if (candidate.size > maxBytes) {
        sawTooLarge = true;
        continue;
      }
      inflated += candidate.size;
      if (inflated > limits.maxTotalInflatedBytes) {
        throw new Unsupported("limits_exceeded", "Reading the file would inflate more data than the reader allows.");
      }
      let out: Buffer | null = null;
      try {
        const result = inflateRawSync(bytes.subarray(candidate.start, candidate.start + candidate.compressedSize), {
          maxOutputLength: Math.max(candidate.size, 1),
          finishFlush: zlibConstants.Z_SYNC_FLUSH, // Tolerate a payload slice that is not byte-exact.
        });
        // The stored checksum catches a changed byte that still inflates to the same length.
        out = result.length === candidate.size && crc32Of(result) === candidate.crc ? result : null;
      } catch {
        // Not an inflatable payload (or a lying size); try the next record with this name.
      }
      if (!out) {
        continue;
      }
      if (found && !found.equals(out)) {
        throw new Unsupported("corrupt", `The file holds two different readable records named ${name}.`);
      }
      found = out;
    }
    return found ?? (sawTooLarge ? "too_large" : null);
  };
}

/** Decodes an XML stream. Some streams (KeyWords) start with one stray byte before "<". */
function text(buffer: Buffer): string {
  const lt = buffer.subarray(0, 8).indexOf(0x3c);
  return new TextDecoder("utf-8").decode(lt > 0 ? buffer.subarray(lt) : buffer);
}

function directText(element: XmlElement | undefined): string {
  return element ? element.text : "";
}

const MAX_NAME_CHARS = 1024;
const MAX_VALUE_CHARS = 8192;
const MAX_PATH_CHARS = 2048;

/** Bounds an untrusted string and removes control characters (newlines and tabs stay only in values). */
function clean(value: string, max: number, keepWhitespace = false): string {
  let out = "";
  // At most 4x the kept length is examined, so a long run of dropped characters costs a bounded scan.
  const examined = Math.min(value.length, max * 4);
  for (let index = 0; index < examined && out.length < max; index += 1) {
    const code = value.charCodeAt(index);
    const isControl = code < 0x20 || code === 0x7f;
    const isKeptWhitespace = keepWhitespace && (code === 0x09 || code === 0x0a || code === 0x0d);
    if (!isControl || isKeptWhitespace) {
      out += value[index];
    }
  }
  return out;
}

class Warnings {
  private readonly seen = new Set<string>();
  readonly list: string[] = [];

  constructor(private readonly max: number) {}

  add(message: string): void {
    const text = clean(message, 300);
    if (this.list.length > this.max || this.seen.has(text)) return;
    this.seen.add(text);
    if (this.list.length < this.max) {
      this.list.push(text);
    } else if (this.list.length === this.max) {
      this.list.push("More warnings were dropped.");
    }
  }
}

/** Every property-style stream is parsed with the same small node cap. */
function parseSmallXml(xml: string): XmlElement {
  return parseXml(xml, { maxNodes: MAX_PROPERTY_XML_NODES });
}

function parseProperties(xml: string): SolidWorksProperty[] {
  const root = parseSmallXml(xml);
  const result: SolidWorksProperty[] = [];
  for (const element of walkXml(root)) {
    if (element.name !== "property") continue;
    const name = clean(element.attributes.name ?? "", MAX_NAME_CHARS);
    if (name === "") continue; // The codepage placeholder property has no name.
    const isEquation = (element.attributes.IsEquation ?? "").toLowerCase() === "true";
    const own = element.children.find((child) => child.name !== "FPVals");
    const evaluatedList = element.children.find((child) => child.name === "FPVals");
    const evaluated = evaluatedList?.children[0];
    const ownText = clean(directText(own), MAX_VALUE_CHARS, true);
    result.push({
      name,
      value: evaluated ? clean(directText(evaluated), MAX_VALUE_CHARS, true) : ownText,
      expression: isEquation ? ownText : null,
      isEquation,
    });
  }
  return result;
}

function childText(root: XmlElement, name: string): string | null {
  const found = root.children.find((child) => child.name === name);
  return found ? found.text.trim() || null : null;
}

type KeywordConfiguration = { id: string; name: string };

function parseKeywordConfigurations(xml: string): KeywordConfiguration[] {
  const root = parseSmallXml(xml);
  const configurations: KeywordConfiguration[] = [];
  for (const element of walkXml(root)) {
    if (element.name === "Configuration" && element.attributes.Name) {
      configurations.push({
        id: element.attributes.Id ?? element.attributes.id ?? "",
        name: clean(element.attributes.Name, MAX_NAME_CHARS),
      });
    }
  }
  return configurations;
}

function baseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return clean(parts[parts.length - 1] ?? path, MAX_NAME_CHARS);
}

function documentTypeOf(value: string | undefined): SolidWorksDocumentType {
  switch ((value ?? "").toUpperCase()) {
    case "PART":
      return "part";
    case "ASSEMBLY":
      return "assembly";
    case "DRAWING":
      return "drawing";
    default:
      return "unknown";
  }
}

function documentTypeFromFileName(fileName: string | undefined): SolidWorksDocumentType {
  const lower = (fileName ?? "").toLowerCase();
  if (lower.endsWith(".sldprt")) return "part";
  if (lower.endsWith(".sldasm")) return "assembly";
  if (lower.endsWith(".slddrw")) return "drawing";
  return "unknown";
}

/** "01" and "1" name the same configuration. */
function normalizeId(id: string): string {
  return /^\d{1,9}$/.test(id) ? String(Number(id)) : id;
}

function flag(value: string | undefined, warnings: Warnings, attribute: string): boolean {
  if (value !== undefined && value.length > MAX_FLAG_CHARS) {
    // Never case-convert an oversized attribute; it is not a flag anyone wrote.
    warnings.add(`Unrecognized ${attribute} value; treated as set.`);
    return true;
  }
  const normalized = (value === undefined || value === "" ? "NO" : value).toUpperCase();
  if (normalized === "NO" || normalized === "FALSE" || normalized === "0") return false;
  if (normalized === "YES" || normalized === "TRUE" || normalized === "1") return true;
  warnings.add(`Unrecognized ${attribute} value "${clean(normalized, 24)}"; treated as set.`);
  return true;
}

const MAX_NUMBER_LIST_CHARS = 1024;
const MAX_FLAG_CHARS = 16;
const MAX_PROPERTY_XML_NODES = 200_000;

function parseNumbers(value: string | undefined, count: number): number[] | null {
  if (!value || value.length > MAX_NUMBER_LIST_CHARS) return null;
  const parts = value.trim().split(/\s+/).map(Number);
  return parts.length === count && parts.every(Number.isFinite) ? parts : null;
}

type TreeFile = { fileName: string; documentType: SolidWorksDocumentType; originalPath: string; identity: string };

type TreeContext = {
  files: Map<string, TreeFile>;
  models: Map<string, XmlElement>;
  /** Each model's bounding box, parsed once. */
  boundingBoxes: Map<string, SolidWorksComponent["boundingBoxM"]>;
  /** Each model's swReference children, collected once so expansion cost follows the references expanded. */
  referencesByModel: Map<string, XmlElement[]>;
  limits: SolidWorksReadLimits;
  warnings: Warnings;
  expanded: { count: number };
};

function unreadableTree(message: string): Unsupported {
  return new Unsupported("assembly_tree_unreadable", `The assembly's component tree is not trustworthy: ${message}.`);
}

function buildComponents(modelElement: XmlElement, ctx: TreeContext, ancestry: string[]): SolidWorksComponent[] {
  const components: SolidWorksComponent[] = [];
  for (const reference of ctx.referencesByModel.get(modelElement.attributes.id ?? "") ?? []) {
    ctx.expanded.count += 1;
    if (ctx.expanded.count > ctx.limits.maxComponents) {
      throw new Unsupported("limits_exceeded", "The assembly expands to more components than the reader allows.");
    }
    const model = ctx.models.get(reference.attributes.swModelRef ?? "");
    if (!model) {
      throw unreadableTree("a component points at a model that is not in the file");
    }
    const file = ctx.files.get(model.attributes.swFileRef ?? "");
    if (!file) {
      throw unreadableTree("a component points at a file that is not listed in the file");
    }
    const modelId = model.attributes.id ?? "";
    let children: SolidWorksComponent[] = [];
    if ((ctx.referencesByModel.get(modelId)?.length ?? 0) > 0) {
      if (ancestry.includes(modelId)) {
        throw unreadableTree("an assembly contains itself");
      }
      if (ancestry.length >= ctx.limits.maxDepth) {
        throw new Unsupported("limits_exceeded", "The assembly is nested deeper than the reader allows.");
      }
      children = buildComponents(model, ctx, [...ancestry, modelId]);
    }
    const instanceNumber = Number.parseInt(reference.attributes.swReferenceNumber ?? "", 10);
    components.push({
      componentName: clean(
        reference.attributes.swComponentName || reference.attributes.swName || model.attributes.swName || "",
        MAX_NAME_CHARS,
      ),
      instanceNumber: Number.isFinite(instanceNumber) ? instanceNumber : null,
      fileName: file.fileName,
      originalPath: file.originalPath,
      fileKey: file.identity,
      documentType: file.documentType,
      configurationName: clean(reference.attributes.swConfigurationName ?? "", MAX_NAME_CHARS) || null,
      suppressed: flag(reference.attributes.swSuppressed, ctx.warnings, "swSuppressed"),
      hidden: flag(reference.attributes.swHidden, ctx.warnings, "swHidden"),
      excludedFromBom: flag(reference.attributes.swExcludeFromBOM, ctx.warnings, "swExcludeFromBOM"),
      virtual: flag(reference.attributes.swIsVirtualComponent, ctx.warnings, "swIsVirtualComponent"),
      flexible: flag(reference.attributes.swFlexible, ctx.warnings, "swFlexible"),
      transform: parseNumbers(reference.attributes.swTransform, 16),
      boundingBoxM: ctx.boundingBoxes.get(modelId) ?? null,
      children,
    });
  }
  return components;
}

function summarizeBom(components: SolidWorksComponent[]): { bom: SolidWorksBomLine[]; omitted: SolidWorksOmittedLine[] } {
  const bom = new Map<string, SolidWorksBomLine>();
  const omitted = new Map<string, SolidWorksOmittedLine>();
  // A file's identity is its stored path; the base name alone would merge two different files.
  const keyOf = (component: SolidWorksComponent) =>
    JSON.stringify([component.fileKey, component.configurationName]);
  const lineOf = (component: SolidWorksComponent): SolidWorksBomLine => ({
    fileName: component.fileName,
    originalPath: component.originalPath,
    fileKey: component.fileKey,
    documentType: component.documentType,
    configurationName: component.configurationName,
    quantity: 1,
  });
  const visit = (list: SolidWorksComponent[]) => {
    for (const component of list) {
      const reason = component.suppressed ? "suppressed" : component.excludedFromBom ? "excluded_from_bom" : null;
      if (reason) {
        const key = `${reason}:${keyOf(component)}`;
        const existing = omitted.get(key);
        if (existing) {
          existing.quantity += 1;
        } else {
          omitted.set(key, { ...lineOf(component), reason });
        }
        continue;
      }
      const key = keyOf(component);
      const existing = bom.get(key);
      if (existing) {
        existing.quantity += 1;
      } else {
        bom.set(key, lineOf(component));
      }
      visit(component.children);
    }
  };
  visit(components);
  return { bom: [...bom.values()], omitted: [...omitted.values()] };
}

type ParsedTree = {
  referencedFiles: SolidWorksReferencedFile[];
  configurations: SolidWorksConfiguration[];
  idToName: Map<string, string>;
};

function parseComponentTree(xml: string, limits: SolidWorksReadLimits, warnings: Warnings): ParsedTree {
  const root = parseXml(xml, { maxNodes: Math.max(10_000, limits.maxComponents * 4) });
  if (root.name !== "swSolidWorks") {
    throw new XmlParseError("Unexpected root element in the component tree");
  }
  const files = new Map<string, TreeFile>();
  const models = new Map<string, XmlElement>();
  const boundingBoxes = new Map<string, SolidWorksComponent["boundingBoxM"]>();
  const referencesByModel = new Map<string, XmlElement[]>();
  const configurationElements: XmlElement[] = [];
  for (const element of walkXml(root)) {
    if (element.name === "swFile" && element.attributes.id) {
      const originalPath = clean(element.attributes.swPath ?? "", MAX_PATH_CHARS);
      files.set(element.attributes.id, {
        fileName: clean(baseName(element.attributes.swPath ?? ""), MAX_NAME_CHARS),
        documentType: documentTypeOf(element.attributes.swDocType),
        originalPath,
        // The full stored path (not the display copy, which is shortened), or the file id when there is none.
        identity:
          (element.attributes.swPath ?? "") !== ""
            ? `path:${createHash("sha1").update(element.attributes.swPath!.toLowerCase()).digest("hex")}`
            : `id:${clean(element.attributes.id, 32)}`,
      });
    } else if (element.name === "swModel" && element.attributes.id) {
      models.set(element.attributes.id, element);
      boundingBoxes.set(element.attributes.id, parseNumbers(element.attributes.swBoundingBox, 6) as SolidWorksComponent["boundingBoxM"]);
      referencesByModel.set(
        element.attributes.id,
        element.children.filter((child) => child.name === "swReference"),
      );
    } else if (element.name === "swConfiguration") {
      configurationElements.push(element);
    }
  }
  const ctx: TreeContext = { files, models, boundingBoxes, referencesByModel, limits, warnings, expanded: { count: 0 } };
  const idToName = new Map<string, string>();
  const configurations: SolidWorksConfiguration[] = [];
  for (const element of configurationElements) {
    const name = clean(element.attributes.swName ?? "", MAX_NAME_CHARS) || `Configuration ${element.attributes.swID ?? configurations.length + 1}`;
    if (configurations.length >= limits.maxConfigurations) {
      throw new Unsupported("limits_exceeded", "The file holds more configurations than the reader allows.");
    }
    if (element.attributes.swID !== undefined) idToName.set(normalizeId(element.attributes.swID), name);
    const isLastSaved = (element.attributes.swMostRecentConfiguration ?? "").toUpperCase() === "YES";
    const model = models.get(element.attributes.swModelRef ?? "");
    if (!model) {
      if (isLastSaved) {
        throw unreadableTree(`the last-saved configuration "${name}" has no component data`);
      }
      warnings.add(`Configuration "${name}" has no component data in the file; its bill of materials is not available.`);
    }
    const components = model ? buildComponents(model, ctx, [model.attributes.id ?? ""]) : [];
    const { bom, omitted } = summarizeBom(components);
    configurations.push({ name, isLastSaved, treeAvailable: Boolean(model), components, bom, omitted });
  }
  if (configurations.length === 0) {
    throw unreadableTree("it lists no configurations");
  }
  const referencedFileKeys = new Map<string, SolidWorksReferencedFile>();
  for (const references of referencesByModel.values()) {
    for (const reference of references) {
      const fileId = models.get(reference.attributes.swModelRef ?? "")?.attributes.swFileRef;
      const file = fileId ? files.get(fileId) : undefined;
      if (file && !file.identity.startsWith("id:")) {
        referencedFileKeys.set(file.identity, {
          fileName: file.fileName,
          documentType: file.documentType,
          originalPath: file.originalPath,
          fileKey: file.identity,
        });
      }
    }
  }
  return { referencedFiles: [...referencedFileKeys.values()], configurations, idToName };
}

function readPng(buffer: Buffer): SolidWorksPng | null {
  if (buffer.length < 24 || !buffer.subarray(0, 8).equals(PNG_MAGIC) || buffer.toString("latin1", 12, 16) !== "IHDR") {
    return null;
  }
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (width < 1 || height < 1 || width > 16384 || height > 16384) {
    return null;
  }
  // A complete PNG ends with an empty IEND chunk.
  if (!buffer.subarray(buffer.length - 8, buffer.length - 4).equals(Buffer.from("IEND", "latin1"))) {
    return null;
  }
  return { png: new Uint8Array(buffer), width, height };
}

/** Applies overrides on the defaults; an undefined or non-numeric value never switches a limit off. */
export function resolveSolidWorksReadLimits(overrides: Partial<SolidWorksReadLimits> | undefined): SolidWorksReadLimits {
  const limits: SolidWorksReadLimits = { ...DEFAULT_SOLIDWORKS_READ_LIMITS };
  for (const key of Object.keys(DEFAULT_SOLIDWORKS_READ_LIMITS) as Array<keyof SolidWorksReadLimits>) {
    const value = overrides?.[key];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
      limits[key] = value;
    }
  }
  return limits;
}

function readSolidWorksFileUnsafe(input: Uint8Array, options: ReadSolidWorksOptions): SolidWorksFileInfo {
  const limits = resolveSolidWorksReadLimits(options.limits);
  if (input.byteLength === 0) {
    throw new Unsupported("empty", "The file is empty.");
  }
  if (input.byteLength > limits.maxFileBytes) {
    throw new Unsupported("too_large", "The file is larger than the reader allows.");
  }
  const bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (bytes.subarray(0, OLE_MAGIC.length).equals(OLE_MAGIC)) {
    throw new Unsupported(
      "legacy_ole_format",
      "This is a SOLIDWORKS 2014 or older file (OLE compound document); only 2015 and later files are read.",
    );
  }

  const { index, ignoredRecords } = indexContainer(bytes, limits);
  const knownPresent = [...index.keys()].filter((name) => KNOWN_STREAMS.has(name)).length;
  if (knownPresent < 3) {
    throw new Unsupported("unrecognized_container", "The file is not a SOLIDWORKS 2015+ container this reader knows.");
  }

  const warnings = new Warnings(limits.maxWarnings);
  if (ignoredRecords > 0) {
    warnings.add(`Ignored ${ignoredRecords} duplicate or surplus records.`);
  }
  const readRecord = makeStreamReader(bytes, index, limits);
  const get = (name: string, maxBytes: number): Buffer | null => {
    const stream = readRecord(name, maxBytes);
    if (stream === "too_large") {
      warnings.add(`Skipped ${name}: larger than the reader allows.`);
      return null;
    }
    if (stream === null && index.has(name)) {
      warnings.add(`Could not read ${name}: the record is damaged.`);
    }
    return stream;
  };
  const parseOptional = <T>(name: string, maxBytes: number, parse: (xml: string) => T): T | null => {
    const stream = get(name, maxBytes);
    if (!stream) return null;
    try {
      return parse(text(stream));
    } catch (error) {
      warnings.add(`Could not read ${name}: ${error instanceof XmlParseError ? error.message : "unreadable"}.`);
      return null;
    }
  };

  // The container is only trusted once one known stream really inflates.
  const app = parseOptional("docProps/app.xml", limits.maxPropertyBytes, parseSmallXml);
  const core = parseOptional("docProps/core.xml", limits.maxPropertyBytes, parseSmallXml);
  if (!app && !core && !index.has("swXmlContents/COMPINSTANCETREE")) {
    throw new Unsupported("unrecognized_container", "No readable SOLIDWORKS stream was found in the file.");
  }

  const appVersion = app ? Number.parseFloat(childText(app, "AppVersion") ?? "") : Number.NaN;
  const solidWorksYear =
    Number.isFinite(appVersion) && appVersion >= 23 && appVersion < 80 ? Math.floor(appVersion) + 1992 : null;

  const keywordConfigurations =
    parseOptional("swXmlContents/KeyWords", limits.maxPropertyBytes, parseKeywordConfigurations) ?? [];
  if (keywordConfigurations.length > limits.maxConfigurations) {
    throw new Unsupported("limits_exceeded", "The file holds more configurations than the reader allows.");
  }

  let tree: ParsedTree | null = null;
  const treeStream = get("swXmlContents/COMPINSTANCETREE", limits.maxTreeBytes);
  if (!treeStream && index.has("swXmlContents/COMPINSTANCETREE")) {
    // The stream is there but unreadable or too large: the file is an assembly we cannot trust, whatever its name says.
    throw new Unsupported("assembly_tree_unreadable", "The assembly's component tree is present but could not be read.");
  }
  if (treeStream) {
    try {
      tree = parseComponentTree(text(treeStream), limits, warnings);
    } catch (error) {
      if (error instanceof Unsupported) throw error;
      throw new Unsupported(
        "assembly_tree_unreadable",
        `The assembly's component tree could not be read: ${error instanceof XmlParseError ? error.message : "unreadable"}.`,
      );
    }
  }

  const fromName = documentTypeFromFileName(options.fileName);
  const documentType: SolidWorksDocumentType = tree ? "assembly" : fromName;
  if (documentType === "assembly" && !tree) {
    throw new Unsupported("assembly_tree_unreadable", "The assembly's component tree is missing from the file.");
  }

  const idToName = new Map<string, string>();
  keywordConfigurations.forEach((configuration) => idToName.set(normalizeId(configuration.id), configuration.name));
  tree?.idToName.forEach((name, id) => {
    if (!idToName.has(id)) idToName.set(id, name);
  });

  const configurationNames = [
    ...new Set([...keywordConfigurations.map((c) => c.name), ...(tree?.configurations.map((c) => c.name) ?? [])]),
  ];

  const properties = parseOptional("docProps/custom.xml", limits.maxPropertyBytes, parseProperties) ?? [];
  const systemProperties = (
    parseOptional("docProps/ISolidWorksInformation.xml", limits.maxPropertyBytes, parseProperties) ?? []
  ).filter((property) => !/folder/i.test(property.name));

  const configurationProperties: SolidWorksFileInfo["configurationProperties"] = [];
  const configurationPreviews: SolidWorksFileInfo["configurationPreviews"] = [];
  const configurationIds = new Set<string>();
  for (const name of index.keys()) {
    const match = /^docProps\/Config-(\d{1,9})-Properties\.xml$/.exec(name) ?? /^Config-(\d{1,9})-PreviewPNG$/.exec(name);
    if (match) configurationIds.add(match[1]!);
  }
  if (configurationIds.size > limits.maxConfigurations) {
    throw new Unsupported("limits_exceeded", "The file holds more configurations than the reader allows.");
  }
  let retainedPreviewBytes = 0;
  const keepPreview = (png: SolidWorksPng | null, label: string): SolidWorksPng | null => {
    if (!png) return null;
    if (retainedPreviewBytes + png.png.byteLength > limits.maxRetainedPreviewBytes) {
      warnings.add(`Skipped the ${label} preview: too many preview bytes.`);
      return null;
    }
    retainedPreviewBytes += png.png.byteLength;
    return png;
  };
  for (const id of [...configurationIds].sort((a, b) => Number(a) - Number(b))) {
    const configurationName = idToName.get(normalizeId(id)) ?? `Config-${id}`;
    const configProps = parseOptional(`docProps/Config-${id}-Properties.xml`, limits.maxPropertyBytes, parseProperties);
    if (configProps && configProps.length > 0) {
      configurationProperties.push({ configurationName, properties: configProps });
    }
    const previewStream = get(`Config-${id}-PreviewPNG`, limits.maxPreviewBytes);
    const png = keepPreview(previewStream ? readPng(previewStream) : null, configurationName);
    if (png) configurationPreviews.push({ configurationName, ...png });
  }

  const previewStream = get("PreviewPNG", limits.maxPreviewBytes);
  const preview = keepPreview(previewStream ? readPng(previewStream) : null, "document");

  return {
    documentType,
    solidWorksYear,
    summary: {
      lastModifiedBy: core ? clean(childText(core, "lastModifiedBy") ?? "", MAX_NAME_CHARS) || null : null,
      created: core ? clean(childText(core, "created") ?? "", 64) || null : null,
      modified: core ? clean(childText(core, "modified") ?? "", 64) || null : null,
    },
    configurationNames,
    properties,
    configurationProperties,
    systemProperties,
    referencedFiles: tree?.referencedFiles ?? [],
    configurations: tree?.configurations ?? [],
    preview,
    configurationPreviews,
    warnings: warnings.list,
  };
}

/**
 * Reads a native SOLIDWORKS file. Never throws: anything the reader cannot trust comes back as
 * `{ status: "unsupported", reason }`, which callers treat as "use the Workstation converter".
 */
export function readSolidWorksFile(bytes: Uint8Array, options: ReadSolidWorksOptions = {}): SolidWorksReadResult {
  try {
    return { status: "ok", file: readSolidWorksFileUnsafe(bytes, options) };
  } catch (error) {
    if (error instanceof Unsupported) {
      return { status: "unsupported", reason: error.reason, message: error.message };
    }
    return {
      status: "unsupported",
      reason: "corrupt",
      message: "The file could not be read as a SOLIDWORKS container.",
    };
  }
}

/** Case-insensitive property lookup, first match. */
export function findSolidWorksProperty(
  properties: readonly SolidWorksProperty[],
  ...names: string[]
): SolidWorksProperty | undefined {
  const wanted = names.map((name) => name.toLowerCase());
  return properties.find((property) => wanted.includes(property.name.toLowerCase()));
}
