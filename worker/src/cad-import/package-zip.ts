/**
 * A small, bounded ZIP reader for SOLIDWORKS Pack and Go archives (OVD-1205 S4).
 *
 * It reads the central directory only (so a local header cannot disagree with it), supports
 * stored and deflated entries, and checks every limit before inflating: entry count, each entry's
 * declared size, the total of declared sizes and the compression ratio. Inflation is capped at the
 * declared size and the CRC-32 is checked, so a lying header cannot inflate past its limit. Names
 * are untrusted: nothing is ever written to disk under them. ZIP64, encrypted entries and
 * multi-disk archives are refused.
 */
import { constants as zlibConstants, inflateRawSync } from "node:zlib";

export type ZipLimits = {
  maxArchiveBytes: number;
  maxEntries: number;
  maxEntryBytes: number;
  maxTotalBytes: number;
  /** Uncompressed / compressed, for deflated entries over 1 MiB. */
  maxRatio: number;
};

export const DEFAULT_ZIP_LIMITS: ZipLimits = {
  maxArchiveBytes: 1024 * 1024 * 1024,
  maxEntries: 10_000,
  maxEntryBytes: 512 * 1024 * 1024,
  maxTotalBytes: 2 * 1024 * 1024 * 1024,
  maxRatio: 200,
};

export type ZipEntry = {
  /** The stored name with "\" turned into "/". Untrusted. */
  name: string;
  /** The last path segment. */
  baseName: string;
  isDirectory: boolean;
  method: number;
  compressedSize: number;
  size: number;
  crc32: number;
  localHeaderOffset: number;
};

export class ZipFormatError extends Error {
  constructor(
    readonly reason: "not_zip" | "corrupt" | "unsupported" | "limits_exceeded",
    message: string,
  ) {
    super(message);
    this.name = "ZipFormatError";
  }
}

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function decodeName(raw: Buffer, utf8: boolean): string {
  // Non-UTF-8 names are CP437 in the spec; latin1 keeps ASCII exact, which is what matching needs.
  return raw.toString(utf8 ? "utf8" : "latin1");
}

export function listZipEntries(archive: Uint8Array, overrides: Partial<ZipLimits> = {}): ZipEntry[] {
  const limits = { ...DEFAULT_ZIP_LIMITS, ...overrides };
  const buf = Buffer.from(archive.buffer, archive.byteOffset, archive.byteLength);
  if (buf.length > limits.maxArchiveBytes) throw new ZipFormatError("limits_exceeded", "The archive is larger than allowed.");
  if (buf.length < 22) throw new ZipFormatError("not_zip", "The file is not a ZIP archive.");
  // The end of central directory record sits in the last 65,557 bytes (22 plus a comment of up to 65,535).
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i -= 1) {
    if (buf.readUInt32LE(i) === EOCD_SIGNATURE && i + 22 + buf.readUInt16LE(i + 20) === buf.length) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ZipFormatError("not_zip", "The file is not a ZIP archive (no end of central directory).");
  const disk = buf.readUInt16LE(eocd + 4);
  const cdDisk = buf.readUInt16LE(eocd + 6);
  const countOnDisk = buf.readUInt16LE(eocd + 8);
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new ZipFormatError("unsupported", "ZIP64 archives are not supported.");
  }
  if (disk !== 0 || cdDisk !== 0 || countOnDisk !== count) {
    throw new ZipFormatError("unsupported", "Multi-part ZIP archives are not supported.");
  }
  if (count > limits.maxEntries) throw new ZipFormatError("limits_exceeded", `The archive holds more than ${limits.maxEntries} entries.`);
  if (cdOffset + cdSize > eocd) throw new ZipFormatError("corrupt", "The central directory lies outside the archive.");

  const entries: ZipEntry[] = [];
  let total = 0;
  let at = cdOffset;
  for (let n = 0; n < count; n += 1) {
    if (at + 46 > cdOffset + cdSize || buf.readUInt32LE(at) !== CENTRAL_SIGNATURE) {
      throw new ZipFormatError("corrupt", "A central directory record is damaged.");
    }
    const flags = buf.readUInt16LE(at + 8);
    const method = buf.readUInt16LE(at + 10);
    const crc = buf.readUInt32LE(at + 16);
    const compressedSize = buf.readUInt32LE(at + 20);
    const size = buf.readUInt32LE(at + 24);
    const nameLength = buf.readUInt16LE(at + 28);
    const extraLength = buf.readUInt16LE(at + 30);
    const commentLength = buf.readUInt16LE(at + 32);
    const entryDisk = buf.readUInt16LE(at + 34);
    const localHeaderOffset = buf.readUInt32LE(at + 42);
    const end = at + 46 + nameLength + extraLength + commentLength;
    if (end > cdOffset + cdSize) throw new ZipFormatError("corrupt", "A central directory record is damaged.");
    if (compressedSize === 0xffffffff || size === 0xffffffff || localHeaderOffset === 0xffffffff) {
      throw new ZipFormatError("unsupported", "ZIP64 entries are not supported.");
    }
    if (entryDisk !== 0) throw new ZipFormatError("unsupported", "Multi-part ZIP archives are not supported.");
    const name = decodeName(buf.subarray(at + 46, at + 46 + nameLength), (flags & 0x800) !== 0).replace(/\\/g, "/");
    const isDirectory = name.endsWith("/");
    if (!isDirectory) {
      if (flags & 0x1) throw new ZipFormatError("unsupported", "Encrypted ZIP entries are not supported.");
      if (method !== 0 && method !== 8) throw new ZipFormatError("unsupported", `ZIP compression method ${method} is not supported.`);
      if (size > limits.maxEntryBytes) throw new ZipFormatError("limits_exceeded", "An entry is larger than allowed.");
      if (method === 0 && compressedSize !== size) throw new ZipFormatError("corrupt", "A stored entry's sizes disagree.");
      if (method === 8 && size > 1024 * 1024 && size > compressedSize * limits.maxRatio) {
        throw new ZipFormatError("limits_exceeded", "An entry compresses more than allowed.");
      }
      total += size;
      if (total > limits.maxTotalBytes) throw new ZipFormatError("limits_exceeded", "The archive expands past the allowed total.");
    }
    const segments = name.split("/").filter((segment) => segment.length > 0);
    entries.push({
      name,
      baseName: segments[segments.length - 1] ?? "",
      isDirectory,
      method,
      compressedSize,
      size,
      crc32: crc,
      localHeaderOffset,
    });
    at = end;
  }
  return entries;
}

/** Inflates one entry, capped at its declared size, and checks its CRC-32. */
export function readZipEntry(archive: Uint8Array, entry: ZipEntry): Uint8Array {
  const buf = Buffer.from(archive.buffer, archive.byteOffset, archive.byteLength);
  const at = entry.localHeaderOffset;
  if (at + 30 > buf.length || buf.readUInt32LE(at) !== LOCAL_SIGNATURE) {
    throw new ZipFormatError("corrupt", `The local header of ${entry.baseName} is damaged.`);
  }
  const dataStart = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > buf.length) throw new ZipFormatError("corrupt", `${entry.baseName} runs past the end of the archive.`);
  const compressed = buf.subarray(dataStart, dataEnd);
  let data: Buffer;
  if (entry.method === 0) {
    data = Buffer.from(compressed);
  } else {
    try {
      data = inflateRawSync(compressed, { maxOutputLength: Math.max(1, entry.size), finishFlush: zlibConstants.Z_SYNC_FLUSH });
    } catch {
      throw new ZipFormatError("corrupt", `${entry.baseName} does not inflate to its declared size.`);
    }
  }
  if (data.length !== entry.size) throw new ZipFormatError("corrupt", `${entry.baseName} does not inflate to its declared size.`);
  if (crc32(data) !== entry.crc32) throw new ZipFormatError("corrupt", `${entry.baseName} fails its CRC check.`);
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}
