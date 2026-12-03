/**
 * Builds minimal SOLIDWORKS 2015+ style containers for tests, so reader behavior can be checked
 * without any customer or vendor file. The layout mirrors what `solidworks-reader.ts` documents.
 */
import { crc32, deflateRawSync } from "node:zlib";

const MARKER = Buffer.from([0x14, 0x00, 0x06, 0x00, 0x08, 0x00]);

function swapNibbles(text: string): Buffer {
  return Buffer.from([...Buffer.from(text, "latin1")].map((byte) => ((byte << 4) | (byte >> 4)) & 0xff));
}

export type ContainerStream = {
  name: string;
  data: string | Uint8Array;
  sizeOverride?: number;
  /** zlib level; 0 stores the bytes verbatim so they stay visible inside the file. */
  level?: number;
  /** Written instead of the real checksum. */
  crcOverride?: number;
};

export function buildSwRecord(stream: ContainerStream): Buffer {
  const raw = typeof stream.data === "string" ? Buffer.from(stream.data, "utf8") : Buffer.from(stream.data);
  const payload = deflateRawSync(raw, { level: stream.level ?? 6 });
  const name = swapNibbles(stream.name);
  const header = Buffer.alloc(20);
  header.writeUInt32LE(0xaeb5bcd0, 0);
  header.writeUInt32LE((stream.crcOverride ?? crc32(raw)) >>> 0, 4);
  header.writeUInt32LE(payload.length, 8);
  header.writeUInt32LE(stream.sizeOverride ?? raw.length, 12);
  header.writeUInt32LE(name.length, 16);
  return Buffer.concat([MARKER, header, name, payload]);
}

/** A bogus record with a valid-looking name but a payload that does not inflate. */
export function buildDecoyRecord(name: string): Buffer {
  const nameBytes = swapNibbles(name);
  const header = Buffer.alloc(20);
  header.writeUInt32LE(1392, 4);
  header.writeUInt32LE(8, 8);
  header.writeUInt32LE(696, 12);
  header.writeUInt32LE(nameBytes.length, 16);
  return Buffer.concat([MARKER, header, nameBytes, Buffer.from("notdeflate")]);
}

export function buildSwContainer(streams: ContainerStream[], options: { decoys?: string[] } = {}): Uint8Array {
  const parts: Buffer[] = [Buffer.from([0xf7, 0xe8, 0xe5, 0xb2, 0, 0, 0, 4, 0x10, 0xad, 0x1b, 0x73, 0x38, 0x6e, 0x69, 0x10])];
  for (const decoy of options.decoys ?? []) parts.push(buildDecoyRecord(decoy));
  for (const stream of streams) parts.push(buildSwRecord(stream));
  parts.push(Buffer.from([0, 0, 0, 0]));
  return new Uint8Array(Buffer.concat(parts));
}

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

export function appXml(appVersion = "30.0000"): string {
  return `${XML}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>SOLIDWORKS</Application><AppVersion>${appVersion}</AppVersion></Properties>`;
}

export function coreXml(): string {
  return `${XML}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/"><dc:lastModifiedBy>tester</dc:lastModifiedBy><dcterms:created>2026-01-02T03:04:05Z</dcterms:created><dcterms:modified>2026-02-03T04:05:06Z</dcterms:modified></cp:coreProperties>`;
}

export function propertiesXml(
  properties: Array<{ name: string; value: string; expression?: string }>,
  root = "Properties",
): string {
  const body = properties
    .map((property, index) =>
      property.expression === undefined
        ? `<property name="${property.name}" pid="${index + 3}" IsEquation="False"><vt:lpstr>${property.value}</vt:lpstr><FPVals><vt:lpstr>${property.value}</vt:lpstr></FPVals></property>`
        : `<property name="${property.name}" pid="${index + 3}" IsEquation="True"><vt:lpstr>${property.expression}</vt:lpstr><FPVals><vt:lpstr>${property.value}</vt:lpstr></FPVals></property>`,
    )
    .join("");
  return `${XML}<${root} xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><propertySection xmlns="" name="UserDefinedProperties"><property name="" pid="1"><vt:i2>65001</vt:i2></property>${body}</propertySection></${root}>`;
}

export function keywordsXml(configurations: Array<{ id: number; name: string }>): string {
  return `\ufeff${XML}<Keywords id="1" Name="doc">${configurations
    .map((c) => `<Configuration id="${c.id}" Name="${c.name}" Type="ConfigurationManager"/>`)
    .join("")}</Keywords>`;
}

export type TreeReference = {
  id: number;
  modelRef: number;
  name: string;
  number?: number;
  configuration?: string;
  suppressed?: boolean;
  excludeFromBom?: boolean;
  hidden?: boolean;
  virtual?: boolean;
  suppressedRaw?: string;
  transform?: string;
};

export type TreeModel = {
  id: number;
  name: string;
  fileRef: number;
  configuration?: string;
  references?: TreeReference[];
  boundingBox?: string;
};

export function componentTreeXml(input: {
  files: Array<{ id: number; type: "ASSEMBLY" | "PART"; path: string }>;
  models: TreeModel[];
  configurations: Array<{ id: number; name: string; modelRef: number; mostRecent?: boolean }>;
}): string {
  const yn = (value: boolean | undefined) => (value ? "YES" : "NO");
  const files = input.files
    .map((f) => `<swFile id="${f.id}" swDocType="${f.type}" swCreationTime="1" swPath="${f.path}"/>`)
    .join("");
  const models = input.models
    .map((m) => {
      const refs = (m.references ?? [])
        .map(
          (r) =>
            `<swReference id="${r.id}" swName="${r.name}" swReferenceNumber="${r.number ?? 1}" swComponentReference="" swComponentName="${r.name}" swID="${r.id}" swIsVirtualComponent="${yn(r.virtual)}" swConfigurationId="0" swConfigurationName="${r.configuration ?? "Default"}" swSuppressed="${r.suppressedRaw ?? yn(r.suppressed)}" swHidden="${yn(r.hidden)}" swFlexible="NO" swExcludeFromBOM="${yn(r.excludeFromBom)}" swModelRef="${r.modelRef}" swTransform="${r.transform ?? "1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1"}"/>`,
        )
        .join("");
      return `<swModel id="${m.id}" swName="${m.name}" swConfigurationName="${m.configuration ?? "Default"}" swFileRef="${m.fileRef}" swBoundingBox="${m.boundingBox ?? "-0.01 -0.01 0 0.01 0.01 0.008"}">${refs}</swModel>`;
    })
    .join("");
  const configurations = input.configurations
    .map(
      (c) =>
        `<swConfiguration id="${100 + c.id}" swName="${c.name}" swID="${c.id}" swMostRecentConfiguration="${yn(c.mostRecent)}" swModelRef="${c.modelRef}"/>`,
    )
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?><swSolidWorks xmlns="http://www.solidworks.com/sw2003/schema" swVersion="15000"><swHeader>${files}</swHeader><swModelList>${models}</swModelList><swConfigurationList>${configurations}</swConfigurationList></swSolidWorks>`;
}

/** A small RGBA PNG; `padding` extra bytes in the IDAT chunk make it as large as a test needs. */
export function tinyPng(width = 2, height = 2, padding = 0): Uint8Array {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([length, body, crc]);
  };
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk("IHDR", ihdr),
      chunk("IDAT", Buffer.concat([Buffer.from([0x78, 0x9c, 0x63, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01]), Buffer.alloc(padding)])),
      chunk("IEND", Buffer.alloc(0)),
    ]),
  );
}
