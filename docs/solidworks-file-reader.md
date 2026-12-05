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

Known limitation: a subassembly's children come from that subassembly's own model entry, whichever configuration the instance uses. The Dolly fixture (four configurations) matches SOLIDWORKS, but a subassembly used in two configurations with different suppression states has not been checked against a real file.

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

The uploader controls every byte of the file, so the aim is to stay inside a budget and never return a plausible but wrong answer, not to authenticate the file.

- Every inflate has an output cap, a record whose size field understates its payload is rejected, and all inflates together share a budget (256 MiB).
- A record whose declared payload is followed within 64 bytes by another marker (or the end of the file) is treated as part of the container chain and scanning resumes after its payload, so a marker that happens to sit inside compressed data is not read as a record. Only that 64-byte window is searched, so the scan is linear in the file size. This is a heuristic worked out from real files, not a guarantee: a file built to mislead it can show the reader a different tree than SOLIDWORKS would, which only affects the uploader's own import. The same payload is never indexed twice, at most 16 records per name are kept, and a name the reader depends on going past that is `limits_exceeded` instead of a silent drop.
- Each record is checked against its stored CRC32 after inflating; a record that fails is treated as damaged (a warning, or `assembly_tree_unreadable` for the component tree). Dense marker runs are capped by a scan budget (4 x `maxRecords` markers).
- Two different readable records with the same name make the file `corrupt` rather than picking one by position.
- An assembly whose component tree cannot be trusted is `unsupported`, not `ok` with a partial tree: a cycle or a depth overflow, a reference to a model or file that is not in the file, or a last-saved configuration with no component data. A non-last-saved configuration without data is kept with `treeAvailable: false` and a warning.
- The BOM is keyed by `fileKey`: a hash of the full stored path, or the file id when a component has no path, so two different files with the same base name (or two pathless virtual components) stay apart.
- Limits (override with `resolveSolidWorksReadLimits`; an undefined or invalid override keeps the default): file 1 GiB, 100,000 records, 16 per name, component tree 64 MiB, properties 8 MiB per stream, previews 16 MiB each and 64 MiB kept in total, 256 configurations, 100,000 expanded components, nesting depth 64, 50 warnings.
- Strings from the file lose control characters and are length-bounded. Embedded previews are only checked for the PNG signature and a closing IEND chunk: treat them as untrusted images and do not decode them in the worker process without limits.
- XML is read by `mini-xml.ts`, which rejects DOCTYPE and ENTITY declarations and decodes only the predefined entities. It strips namespace prefixes, so two elements that differ only by prefix are read as the same name.
- `fileName` is only used to name the document type when the file has no component-tree record; a part uploaded under an assembly name (or the reverse) is read by content when the tree is present.
- The reader is synchronous. Run it in a worker process with a heap cap and a timeout, and do not run it on the request thread.

## Tests

`solidworks-reader.test.ts` uses only the repository's samples in `server/engineering/fixtures/candidate/` plus containers built in the test (`worker/test-support/swContainer.ts`). No customer or vendor file is committed.
