# SOLIDWORKS file reader (server side)

`worker/src/cad-import/solidworks-reader.ts` reads native `.SLDPRT` and `.SLDASM` files without SOLIDWORKS. It is the first piece of the Pack and Go import (reference tree, properties and previews come from the files themselves, so the Workstation converter is only needed for geometry and as a fallback).

```ts
const result = readSolidWorksFile(bytes, { fileName: "Frame.SLDASM" });
if (result.status === "unsupported") {
  // result.reason: empty | legacy_ole_format | unrecognized_container | too_large
  //                | assembly_tree_unreadable | limits_exceeded | corrupt
  // Fall back to the Workstation converter (tools/sw-converter).
}
```

It never throws. Anything it cannot trust is an `unsupported` result with a reason; a stream that cannot be read but is not essential becomes an entry in `file.warnings`.

## What it returns

- `documentType`, `solidWorksYear` (from `AppVersion`: 23 is 2015, 30 is 2022), `summary` (last modified by, created, modified).
- `configurationNames` and, per configuration for an assembly, `components` (the nested tree), `bom` and `omitted`:
  - A component has its name, instance number, referenced file name and configuration, `suppressed`, `hidden`, `excludedFromBom`, `virtual`, `flexible`, a 4x4 `transform` (row-major, translation in elements 12 to 14, meters) and a `boundingBoxM`.
  - `bom` merges components that count (not suppressed, not excluded from the BOM) by file and configuration, with quantities multiplied through subassemblies.
  - `omitted` lists suppressed and excluded components with a reason, for import reports. A suppressed subassembly is listed once, not its children.
  - `isLastSaved` marks the configuration the file was last saved in.
- `properties` (custom), `configurationProperties` (per configuration, by name), `systemProperties` (the `SW-` ones, minus folder paths). Equations keep their expression and the evaluated value.
- `referencedFiles`: file name, type and the stored original path. The path is the author's absolute path: an untrusted label, never opened and never shown to other users.
- `preview` and `configurationPreviews`: the embedded PNGs.

It reads no geometry, no features and no drawings.

## The container

SOLIDWORKS 2015 and later files are a sequence of records found by scanning for the marker `14 00 06 00 08 00`:

| Field | Size |
|---|---|
| marker | 6 |
| version-like constant | 4 |
| crc32 | 4 |
| compressed size | 4 |
| size | 4 |
| name length | 4 |
| name, each byte's nibbles swapped | name length |
| raw-deflate payload | compressed size |

Some small records near the start carry a name but no inflatable payload; the reader tries every record with a name until one inflates to exactly `size` bytes. Files from SOLIDWORKS 2014 and older are OLE compound documents and are reported as `legacy_ole_format`.

The format is undocumented. It was worked out from SOLIDWORKS 2015 to 2026 files (repository fixtures plus local checks that are not committed), so the reader treats any surprise as unsupported rather than guessing. The component tree for nested subassemblies assumes a subassembly's own model lists its components; the repository fixtures only contain a flat assembly, so the nested case is covered by byte-built tests and still needs a check against a real nested file.

## Safety

- Every inflate has an output cap, and a record whose size field understates its payload is rejected, not trusted.
- Limits (overridable in tests): file 1 GiB, 100,000 records, component tree 64 MiB, properties 8 MiB per stream, previews 16 MiB, 100,000 expanded components, nesting depth 64.
- XML is read by `mini-xml.ts`, which rejects DOCTYPE and ENTITY declarations and decodes only the predefined entities.
- Circular references stop expanding with a warning.

## Tests

`solidworks-reader.test.ts` uses only the repository's samples in `server/engineering/fixtures/candidate/` plus containers built in the test (`worker/test-support/swContainer.ts`). No customer or vendor file is committed.
