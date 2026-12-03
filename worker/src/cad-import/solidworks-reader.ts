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
};

export type SolidWorksComponent = {
  /** The component's name inside the assembly, for example "caster". */
  componentName: string;
  /** The instance number, for example 2 for "caster<2>"; null when absent. */
  instanceNumber: number | null;
  /** File name of the referenced part or assembly, with extension. */
  fileName: string;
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
  fileName: string;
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
  /** False when the file holds no component data for this configuration. */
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
};

export const DEFAULT_SOLIDWORKS_READ_LIMITS: SolidWorksReadLimits = {
  maxFileBytes: 1024 * 1024 * 1024,
  maxRecords: 100_000,
  maxTreeBytes: 64 * 1024 * 1024,
  maxPropertyBytes: 8 * 1024 * 1024,
  maxPreviewBytes: 16 * 1024 * 1024,
  maxComponents: 100_000,
  maxDepth: 64,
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

type RecordRef = { start: number; compressedSize: number; size: number };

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

function indexContainer(bytes: Buffer, maxRecords: number): Map<string, RecordRef[]> {
  const index = new Map<string, RecordRef[]>();
  let records = 0;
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
    const compressedSize = bytes.readUInt32LE(at + 14);
    const size = bytes.readUInt32LE(at + 18);
    const nameLength = bytes.readUInt32LE(at + 22);
    if (nameLength < 1 || nameLength > MAX_NAME_BYTES) {
      continue;
    }
    const payloadStart = at + RECORD_HEADER_BYTES + nameLength;
    if (payloadStart > bytes.length || payloadStart + compressedSize > bytes.length) {
      continue;
    }
    const name = decodeName(bytes.subarray(at + RECORD_HEADER_BYTES, payloadStart));
    if (name === null) {
      continue;
    }
    records += 1;
    if (records > maxRecords) {
      throw new Unsupported("limits_exceeded", "The file holds more records than the reader allows.");
    }
    const list = index.get(name) ?? [];
    list.push({ start: payloadStart, compressedSize, size });
    index.set(name, list);
  }
  return index;
}

/** Returns the stream's bytes, null when absent or unreadable, "too_large" when over the cap. */
function readStream(
  bytes: Buffer,
  index: Map<string, RecordRef[]>,
  name: string,
  maxBytes: number,
): Buffer | null | "too_large" {
  const candidates = index.get(name);
  if (!candidates) {
    return null;
  }
  let sawTooLarge = false;
  for (const candidate of candidates) {
    if (candidate.size > maxBytes) {
      sawTooLarge = true;
      continue;
    }
    try {
      const out = inflateRawSync(bytes.subarray(candidate.start, candidate.start + candidate.compressedSize), {
        maxOutputLength: Math.max(candidate.size, 1),
        finishFlush: zlibConstants.Z_SYNC_FLUSH, // Tolerate a payload slice that is not byte-exact.
      });
      if (out.length === candidate.size) {
        return out;
      }
    } catch {
      // Not an inflatable payload (or a lying size); try the next record with this name.
    }
  }
  return sawTooLarge ? "too_large" : null;
}

/** Decodes an XML stream. Some streams (KeyWords) start with one stray byte before "<". */
function text(buffer: Buffer): string {
  const lt = buffer.subarray(0, 8).indexOf(0x3c);
  return new TextDecoder("utf-8").decode(lt > 0 ? buffer.subarray(lt) : buffer);
}

function directText(element: XmlElement | undefined): string {
  return element ? element.text : "";
}

function parseProperties(xml: string): SolidWorksProperty[] {
  const root = parseXml(xml);
  const result: SolidWorksProperty[] = [];
  for (const element of walkXml(root)) {
    if (element.name !== "property") continue;
    const name = element.attributes.name ?? "";
    if (name === "") continue; // The codepage placeholder property has no name.
    const isEquation = (element.attributes.IsEquation ?? "").toLowerCase() === "true";
    const own = element.children.find((child) => child.name !== "FPVals");
    const evaluatedList = element.children.find((child) => child.name === "FPVals");
    const evaluated = evaluatedList?.children[0];
    const ownText = directText(own);
    result.push({
      name,
      value: evaluated ? directText(evaluated) : ownText,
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
  const root = parseXml(xml);
  const configurations: KeywordConfiguration[] = [];
  for (const element of walkXml(root)) {
    if (element.name === "Configuration" && element.attributes.Name) {
      configurations.push({ id: element.attributes.Id ?? element.attributes.id ?? "", name: element.attributes.Name });
    }
  }
  return configurations;
}

function baseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] ?? path;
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

function flag(value: string | undefined, warnings: string[], attribute: string): boolean {
  const normalized = (value ?? "NO").toUpperCase();
  if (normalized === "NO" || normalized === "FALSE" || normalized === "0") return false;
  if (normalized === "YES" || normalized === "TRUE" || normalized === "1") return true;
  const note = `Unrecognized ${attribute} value "${normalized.slice(0, 24)}"; treated as set.`;
  if (!warnings.includes(note)) warnings.push(note);
  return true;
}

function parseNumbers(value: string | undefined, count: number): number[] | null {
  if (!value) return null;
  const parts = value.trim().split(/\s+/).map(Number);
  return parts.length === count && parts.every(Number.isFinite) ? parts : null;
}

type TreeContext = {
  files: Map<string, { fileName: string; documentType: SolidWorksDocumentType; originalPath: string }>;
  models: Map<string, XmlElement>;
  limits: SolidWorksReadLimits;
  warnings: string[];
  expanded: { count: number };
};

function buildComponents(parent: XmlElement, ctx: TreeContext, ancestry: string[]): SolidWorksComponent[] {
  const components: SolidWorksComponent[] = [];
  for (const reference of parent.children) {
    if (reference.name !== "swReference") continue;
    ctx.expanded.count += 1;
    if (ctx.expanded.count > ctx.limits.maxComponents) {
      throw new Unsupported("limits_exceeded", "The assembly expands to more components than the reader allows.");
    }
    const model = ctx.models.get(reference.attributes.swModelRef ?? "");
    const file = ctx.files.get(model?.attributes.swFileRef ?? "");
    const modelName = model?.attributes.swName ?? reference.attributes.swName ?? "";
    const documentType = file?.documentType ?? "unknown";
    const modelId = model?.attributes.id ?? "";
    let children: SolidWorksComponent[] = [];
    if (model && model.children.some((child) => child.name === "swReference")) {
      if (ancestry.includes(modelId) || ancestry.length >= ctx.limits.maxDepth) {
        ctx.warnings.push(`Stopped expanding "${modelName}": circular or too deeply nested reference.`);
      } else {
        children = buildComponents(model, ctx, [...ancestry, modelId]);
      }
    }
    const instanceNumber = Number.parseInt(reference.attributes.swReferenceNumber ?? "", 10);
    components.push({
      componentName: reference.attributes.swComponentName || reference.attributes.swName || modelName,
      instanceNumber: Number.isFinite(instanceNumber) ? instanceNumber : null,
      fileName: file?.fileName ?? modelName,
      documentType,
      configurationName: reference.attributes.swConfigurationName || null,
      suppressed: flag(reference.attributes.swSuppressed, ctx.warnings, "swSuppressed"),
      hidden: flag(reference.attributes.swHidden, ctx.warnings, "swHidden"),
      excludedFromBom: flag(reference.attributes.swExcludeFromBOM, ctx.warnings, "swExcludeFromBOM"),
      virtual: flag(reference.attributes.swIsVirtualComponent, ctx.warnings, "swIsVirtualComponent"),
      flexible: flag(reference.attributes.swFlexible, ctx.warnings, "swFlexible"),
      transform: parseNumbers(reference.attributes.swTransform, 16),
      boundingBoxM: parseNumbers(model?.attributes.swBoundingBox, 6) as SolidWorksComponent["boundingBoxM"],
      children,
    });
  }
  return components;
}

function summarizeBom(components: SolidWorksComponent[]): { bom: SolidWorksBomLine[]; omitted: SolidWorksOmittedLine[] } {
  const bom = new Map<string, SolidWorksBomLine>();
  const omitted = new Map<string, SolidWorksOmittedLine>();
  const keyOf = (component: SolidWorksComponent) =>
    JSON.stringify([component.fileName.toLowerCase(), component.configurationName]);
  const visit = (list: SolidWorksComponent[]) => {
    for (const component of list) {
      const reason = component.suppressed ? "suppressed" : component.excludedFromBom ? "excluded_from_bom" : null;
      if (reason) {
        const key = `${reason}:${keyOf(component)}`;
        const existing = omitted.get(key);
        if (existing) {
          existing.quantity += 1;
        } else {
          omitted.set(key, {
            fileName: component.fileName,
            documentType: component.documentType,
            configurationName: component.configurationName,
            quantity: 1,
            reason,
          });
        }
        continue;
      }
      const key = keyOf(component);
      const existing = bom.get(key);
      if (existing) {
        existing.quantity += 1;
      } else {
        bom.set(key, {
          fileName: component.fileName,
          documentType: component.documentType,
          configurationName: component.configurationName,
          quantity: 1,
        });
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

function parseComponentTree(xml: string, limits: SolidWorksReadLimits, warnings: string[]): ParsedTree {
  const root = parseXml(xml);
  if (root.name !== "swSolidWorks") {
    throw new XmlParseError("Unexpected root element in the component tree");
  }
  const files = new Map<string, { fileName: string; documentType: SolidWorksDocumentType; originalPath: string }>();
  const models = new Map<string, XmlElement>();
  const configurationElements: XmlElement[] = [];
  for (const element of walkXml(root)) {
    if (element.name === "swFile" && element.attributes.id) {
      const originalPath = element.attributes.swPath ?? "";
      files.set(element.attributes.id, {
        fileName: baseName(originalPath),
        documentType: documentTypeOf(element.attributes.swDocType),
        originalPath,
      });
    } else if (element.name === "swModel" && element.attributes.id) {
      models.set(element.attributes.id, element);
    } else if (element.name === "swConfiguration") {
      configurationElements.push(element);
    }
  }
  const ctx: TreeContext = { files, models, limits, warnings, expanded: { count: 0 } };
  const idToName = new Map<string, string>();
  const configurations: SolidWorksConfiguration[] = [];
  for (const element of configurationElements) {
    const name = element.attributes.swName ?? "";
    if (name === "") continue;
    if (element.attributes.swID !== undefined) idToName.set(element.attributes.swID, name);
    const model = models.get(element.attributes.swModelRef ?? "");
    const components = model ? buildComponents(model, ctx, [model.attributes.id ?? ""]) : [];
    const { bom, omitted } = summarizeBom(components);
    configurations.push({
      name,
      isLastSaved: (element.attributes.swMostRecentConfiguration ?? "").toUpperCase() === "YES",
      treeAvailable: Boolean(model),
      components,
      bom,
      omitted,
    });
  }
  const referencedFileIds = new Set<string>();
  for (const element of walkXml(root)) {
    if (element.name === "swReference") {
      const fileRef = models.get(element.attributes.swModelRef ?? "")?.attributes.swFileRef;
      if (fileRef) referencedFileIds.add(fileRef);
    }
  }
  return {
    referencedFiles: [...referencedFileIds].flatMap((id) => {
      const file = files.get(id);
      return file && file.originalPath !== "" ? [file] : [];
    }),
    configurations,
    idToName,
  };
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
  return { png: new Uint8Array(buffer), width, height };
}

function readSolidWorksFileUnsafe(input: Uint8Array, options: ReadSolidWorksOptions): SolidWorksFileInfo {
  const limits = { ...DEFAULT_SOLIDWORKS_READ_LIMITS, ...options.limits };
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

  const index = indexContainer(bytes, limits.maxRecords);
  const knownPresent = [...index.keys()].filter((name) => KNOWN_STREAMS.has(name)).length;
  if (knownPresent < 3) {
    throw new Unsupported("unrecognized_container", "The file is not a SOLIDWORKS 2015+ container this reader knows.");
  }

  const warnings: string[] = [];
  const get = (name: string, maxBytes: number): Buffer | null => {
    const stream = readStream(bytes, index, name, maxBytes);
    if (stream === "too_large") {
      warnings.push(`Skipped ${name}: larger than the reader allows.`);
      return null;
    }
    return stream;
  };
  const parseOptional = <T>(name: string, maxBytes: number, parse: (xml: string) => T): T | null => {
    const stream = get(name, maxBytes);
    if (!stream) return null;
    try {
      return parse(text(stream));
    } catch (error) {
      warnings.push(`Could not read ${name}: ${error instanceof XmlParseError ? error.message : "unreadable"}.`);
      return null;
    }
  };

  // The container is only trusted once one known stream really inflates.
  const app = parseOptional("docProps/app.xml", limits.maxPropertyBytes, parseXml);
  const core = parseOptional("docProps/core.xml", limits.maxPropertyBytes, parseXml);
  if (!app && !core && !index.has("swXmlContents/COMPINSTANCETREE") && !index.has("PreviewPNG")) {
    throw new Unsupported("unrecognized_container", "No readable SOLIDWORKS stream was found in the file.");
  }

  const appVersion = app ? Number.parseFloat(childText(app, "AppVersion") ?? "") : Number.NaN;
  const solidWorksYear =
    Number.isFinite(appVersion) && appVersion >= 23 && appVersion < 80 ? Math.floor(appVersion) + 1992 : null;

  const keywordConfigurations =
    parseOptional("swXmlContents/KeyWords", limits.maxPropertyBytes, parseKeywordConfigurations) ?? [];

  let tree: ParsedTree | null = null;
  const treeStream = get("swXmlContents/COMPINSTANCETREE", limits.maxTreeBytes);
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
  const documentType: SolidWorksDocumentType = tree ? "assembly" : fromName === "assembly" ? "assembly" : fromName;
  if (documentType === "assembly" && !tree) {
    throw new Unsupported("assembly_tree_unreadable", "The assembly's component tree is missing from the file.");
  }

  const idToName = new Map<string, string>();
  keywordConfigurations.forEach((configuration) => idToName.set(configuration.id, configuration.name));
  tree?.idToName.forEach((name, id) => {
    if (!idToName.has(id)) idToName.set(id, name);
  });

  const configurationNames = [
    ...new Set([...keywordConfigurations.map((c) => c.name), ...(tree?.configurations.map((c) => c.name) ?? [])]),
  ];

  const properties =
    parseOptional("docProps/custom.xml", limits.maxPropertyBytes, parseProperties) ?? [];
  const systemProperties = (
    parseOptional("docProps/ISolidWorksInformation.xml", limits.maxPropertyBytes, parseProperties) ?? []
  ).filter((property) => !/folder/i.test(property.name));

  const configurationProperties: SolidWorksFileInfo["configurationProperties"] = [];
  const configurationPreviews: SolidWorksFileInfo["configurationPreviews"] = [];
  const configurationIds = new Set<string>();
  for (const name of index.keys()) {
    const match = /^docProps\/Config-(\d+)-Properties\.xml$/.exec(name) ?? /^Config-(\d+)-PreviewPNG$/.exec(name);
    if (match) configurationIds.add(match[1]!);
  }
  for (const id of [...configurationIds].sort((a, b) => Number(a) - Number(b))) {
    const configurationName = idToName.get(id) ?? `Config-${id}`;
    const configProps = parseOptional(`docProps/Config-${id}-Properties.xml`, limits.maxPropertyBytes, parseProperties);
    if (configProps && configProps.length > 0) {
      configurationProperties.push({ configurationName, properties: configProps });
    }
    const previewStream = get(`Config-${id}-PreviewPNG`, limits.maxPreviewBytes);
    const png = previewStream ? readPng(previewStream) : null;
    if (png) configurationPreviews.push({ configurationName, ...png });
  }

  const previewStream = get("PreviewPNG", limits.maxPreviewBytes);
  const preview = previewStream ? readPng(previewStream) : null;

  return {
    documentType,
    solidWorksYear,
    summary: {
      lastModifiedBy: core ? childText(core, "lastModifiedBy") : null,
      created: core ? childText(core, "created") : null,
      modified: core ? childText(core, "modified") : null,
    },
    configurationNames,
    properties,
    configurationProperties,
    systemProperties,
    referencedFiles: tree?.referencedFiles ?? [],
    configurations: tree?.configurations ?? [],
    preview,
    configurationPreviews,
    warnings,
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
