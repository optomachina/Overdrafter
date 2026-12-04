import { describe, expect, it } from "vitest";

import { buildZip } from "../../test-support/zipBuilder.js";
import { crc32, listZipEntries, readZipEntry, ZipFormatError } from "./package-zip.js";

const reason = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    if (error instanceof ZipFormatError) return error.reason;
    throw error;
  }
  return "ok";
};

describe("package zip reader", () => {
  it("lists and reads stored and deflated entries, with folders and backslashes", () => {
    const zip = buildZip(
      [
        { name: "Top/", data: "", deflate: false },
        { name: "Top\\Parts\\Bolt.SLDPRT", data: "bolt bytes ".repeat(100) },
        { name: "Top/Plate.SLDPRT", data: "plate", deflate: false },
      ],
      { comment: "Pack and Go" },
    );
    const entries = listZipEntries(zip);
    expect(entries.map((e) => [e.name, e.baseName, e.isDirectory])).toEqual([
      ["Top/", "Top", true],
      ["Top/Parts/Bolt.SLDPRT", "Bolt.SLDPRT", false],
      ["Top/Plate.SLDPRT", "Plate.SLDPRT", false],
    ]);
    expect(Buffer.from(readZipEntry(zip, entries[1])).toString()).toBe("bolt bytes ".repeat(100));
    expect(Buffer.from(readZipEntry(zip, entries[2])).toString()).toBe("plate");
  });

  it("matches the CRC-32 reference value", () => {
    expect(crc32(Buffer.from("123456789"))).toBe(0xcbf43926);
  });

  it("refuses what it cannot trust", () => {
    expect(reason(() => listZipEntries(Buffer.from("not a zip at all, just text")))).toBe("not_zip");
    expect(reason(() => listZipEntries(buildZip([{ name: "a", data: "x", flags: 1 }])))).toBe("unsupported");
    expect(reason(() => listZipEntries(buildZip([{ name: "a", data: "x", method: 12 }])))).toBe("unsupported");
    expect(reason(() => listZipEntries(buildZip([{ name: "a", data: "x".repeat(10) }]), { maxEntries: 0 }))).toBe("limits_exceeded");
    expect(reason(() => listZipEntries(buildZip([{ name: "a", data: "x".repeat(100) }]), { maxEntryBytes: 50 }))).toBe("limits_exceeded");
    expect(
      reason(() =>
        listZipEntries(
          buildZip([
            { name: "a", data: "x".repeat(60) },
            { name: "b", data: "y".repeat(60) },
          ]),
          { maxTotalBytes: 100 },
        ),
      ),
    ).toBe("limits_exceeded");
    // A 4 MiB run of zeros deflates far below 1/200 of its size.
    expect(reason(() => listZipEntries(buildZip([{ name: "bomb", data: new Uint8Array(4 * 1024 * 1024) }])))).toBe("limits_exceeded");
    expect(reason(() => listZipEntries(buildZip([{ name: "a", data: "x" }]), { maxArchiveBytes: 10 }))).toBe("limits_exceeded");
  });

  it("never inflates past the declared size and checks the CRC", () => {
    const lying = buildZip([{ name: "a", data: "x".repeat(5000), sizeOverride: 10 }]);
    expect(reason(() => readZipEntry(lying, listZipEntries(lying)[0]))).toBe("corrupt");
    const badCrc = buildZip([{ name: "a", data: "hello", crcOverride: 1 }]);
    expect(reason(() => readZipEntry(badCrc, listZipEntries(badCrc)[0]))).toBe("corrupt");
    const truncated = buildZip([{ name: "a", data: "hello world" }]);
    const cut = truncated.slice(0, 20);
    expect(reason(() => readZipEntry(cut, listZipEntries(truncated)[0]))).toBe("corrupt");
  });
});
