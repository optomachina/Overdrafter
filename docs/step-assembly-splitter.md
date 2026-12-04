# STEP assembly splitter (worker side)

`worker/src/cad-import/step-assembly.ts` reads the product structure of a STEP (ISO 10303-21) file and splits it into parts and subassemblies. It is pure text processing: no OpenCascade, no native code, no new dependency, so it runs in the existing worker image.

## API

```ts
const result = analyzeStepAssembly(bytesOrText); // or with { limits: { maxDepth: 32 } }
// { status: "ok", structure } | { status: "unsupported", reason, message }
// reason: empty | not_step | too_large | no_product_structure | unsupported_encoding | assembly_cycle | limits_exceeded | corrupt
//         | resource_limit (sandbox only)

const extractor = createStepExtractor(bytesOrText);   // scans the file once
extractor.partToStep(part);          // one standalone STEP file with every body of the part
extractor.bodyToStep(part, index);   // one standalone STEP file with a single body ("Split into N parts")

// What the worker calls: the same analysis and part extraction in a child process with a heap cap and a timeout.
const split = await splitStepInSandbox(bytes, { extractParts: true }); // or with memoryMb: 1536, timeoutMs: 180_000
// { status: "ok", structure, files: [{ partKey, name, step, bodyCount }] } | { status: "unsupported", reason, message }
```

## Sandbox

`step-sandbox.ts` runs the reader in a separate Node process (`step-sandbox-child.js`, spawned with `--max-old-space-size`, default 1536 MiB, and a wall-clock timeout, default 180 s). The child gets no environment variables and no IPC channel: the file bytes stream to it over stdin, the read options go on its command line, and it writes one JSON answer to file descriptor 3. The parent reads that answer in chunks and stops at `maxResultBytes` (default 256 MiB), killing the child, so the answer's size is bounded as well as the child's heap. It judges the answer only on `close`, after the child has exited and every pipe has drained, and it validates every field (types, enums, counts, that every key, BOM line and file names a part in the structure, that each BOM line repeats its part's totals, and that the assembly graph has no cycle) before passing it on. Running out of heap, running past the timeout (the child is killed with SIGKILL), an oversized answer, a non-zero exit or crashing returns `{ status: "unsupported", reason: "resource_limit" }`; a malformed or inconsistent answer returns `corrupt`. The caller treats either like any other unsupported file (keep it whole). Only a child that cannot be started at all, or a missing child entry file, throws `StepSandboxStartError`, since that is a deployment fault, not a property of the file. A timeout above Node's timer range (2^31 - 1 ms) is clamped to it, and a non-finite timeout or result cap falls back to the default. Module loader flags the parent runs with (tsx in development) are passed on; nothing else is.

`analyzeStepAssembly` never throws. `createStepExtractor` and its methods throw `StepFormatError` (the file cannot be indexed, a limit is hit, a part has no geometry or its bodies use different contexts), so callers wrap them. A caller treats `unsupported` as "use the whole file as one part", which is what happens today.

## What the structure holds

- `kind`: `assembly`, `single_part`, `multi_body_part` (one product with several solids) or `part_set` (several unrelated products, no assembly).
- `parts`: grouped per part, not per solid. Each has its bodies (name, solid or surface, geometry signature), the part number from the PRODUCT id, `quantity` per copy of the top level, and `splittable` when it holds more than one solid.
- `assemblies`: each with `children` (key, kind, quantity per parent), so the hierarchy is a graph and a shared subassembly is stored once.
- `bom`: the parts with quantities multiplied through the hierarchy.
- `similarGeometry`: parts with the same geometry and different names. These are suggestions only, never merged.
- `warnings` and `stats`.

## Duplicates

Some exporters write one product per instance. Two products merge into one part when their normalized name and their geometry signature are both equal; two subassemblies merge when their name and their children (with quantities) are equal. The same name with different geometry stays two parts, and so does the same geometry with a different name. Names are kept up to 1,024 characters; a product whose name or part number is longer than that never merges, since the cut text cannot show that two products are the same.

Products without geometry merge only when name and part number both match. Two equal top-level products count as quantity 2.

The geometry signature is a SHA-256 over the entities reachable from a body plus its representation context (so the same numbers in different units never match), in a deterministic walk order, with entity numbers renumbered, labels dropped and real numbers rounded to nine significant digits. Values equal to nine significant digits count as the same (1000 and 1000.000004 mm do; 1000 and 1000.00004 mm do not), which is far below any CAD modelling tolerance and absorbs the float noise of re-exporting one part; same-name parts that differ by more keep separate signatures. It is stable for one exporter's output and is not a shape-matching measure: the same part written by two different CAD systems usually differs and is only caught by name.

## How the file is read

`step-part21.ts` is an ISO 10303-21 lexer: comments, strings (with doubled quotes), binary values, instance names and keywords are whole tokens, and every boundary (the HEADER, the DATA section, each entity and its arguments) is found from tokens, never by searching the text. A `DATA;` or `ENDSEC;` written in a comment or a string is therefore never read as a section. The reader takes exactly one DATA section (plain `DATA;` or the edition-3 `DATA(...);`), skips the edition-3 ANCHOR and REFERENCE sections, which must come before DATA, in that order, at most once each (anything else is `corrupt`), and requires `END-ISO-10303-21;`. A user-defined keyword (`!NAME`) is one keyword, so a header record such as `!EXPORTNOTE('...');` is skipped like any other. Resource identifiers (`<uri>`) in ANCHOR and REFERENCE sections are single tokens, so a `/*` or `;` inside one is not read as a comment or terminator. A second DATA section, any other section (SIGNATURE, ...) or a second exchange structure after `END-ISO-10303-21;` returns `unsupported_encoding`; an unclosed comment, string, entity, section or file returns `corrupt`.

## How the structure is read

PRODUCT, PRODUCT_DEFINITION_FORMATION and PRODUCT_DEFINITION give the products; NEXT_ASSEMBLY_USAGE_OCCURRENCE gives the hierarchy (one occurrence is one instance); PRODUCT_DEFINITION_SHAPE, SHAPE_DEFINITION_REPRESENTATION and the representation items give each product's bodies. A representation linked by a plain SHAPE_REPRESENTATION_RELATIONSHIP is followed (some exporters keep geometry in a second representation); relationships used by CONTEXT_DEPENDENT_SHAPE_REPRESENTATION are placements and are not geometry. A product that is both an assembly and has bodies of its own gets a separate "(loose bodies)" part, and a product with no geometry becomes a list-only row with a warning.

## Not covered

- Assembly placements (transforms) are not read or written; extracted files hold each part in its own frame.
- Colors, layers, PMI, names of faces and any other entity not reachable from a body are not copied into extracted files.
- Files that place geometry with MAPPED_ITEM, hold any representation item other than the B-rep solids and shell-based surface models it reads and plain placements (so CSG_SOLID, swept or extruded solids, GEOMETRIC_SET, wireframe, tessellated or other surface models, and geometry written as complex entities are all refused), give explicit quantities with QUANTIFIED_ASSEMBLY_COMPONENT_USAGE, or link assemblies with another usage type (PROMISSORY_USAGE_OCCURRENCE, a bare ASSEMBLY_COMPONENT_USAGE) return `unsupported_encoding` rather than a result that silently leaves parts out. A shape representation or item that is referenced but missing from the file returns `corrupt`. Representations reached through links between representations are read with the same rules as a product's own: a linked representation that is malformed or of a kind the reader does not read returns `unsupported_encoding`. A relationship that carries a transformation without placing a product (`REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION` outside a `CONTEXT_DEPENDENT_SHAPE_REPRESENTATION`) returns `unsupported_encoding`, because the transformation is not applied. A file with a second DATA section returns `unsupported_encoding` instead of reading only the first.
- A body that uses an edition-3 value instance (`@name`, defined in the skipped REFERENCE section) returns `unsupported_encoding`, since an extracted file would carry the reference without its definition.
- A complex shape representation is read only when every part of it is a representation type the reader reads; one with any other part (SHAPE_REPRESENTATION_WITH_PARAMETERS, ...) returns `unsupported_encoding`. Shape links (PRODUCT_DEFINITION_SHAPE, SHAPE_DEFINITION_REPRESENTATION) written as complex entities are read from their inherited PROPERTY_DEFINITION parts, and a shape link from a product to no representation returns `corrupt`.
- Only the NEXT_ASSEMBLY_USAGE_OCCURRENCE form of assembly is read (plain, or as a complex entity with PRODUCT_DEFINITION_RELATIONSHIP).
- A part whose bodies sit in representations with different contexts cannot be extracted as one file.
- Analysis runs the same B-rep check on every body (and records `representationType`), so it only returns `ok` for parts extraction can write: a body that fits no B-rep representation, or a part whose bodies need different ones (solids mixed with surface models), returns `unsupported_encoding` from analysis.
- `FACETED_BREP_SHAPE_REPRESENTATION` faces must lie on a PLANE: a FACE_SURFACE on any other surface, or on none, is refused.
- Sources declaring AP203 (`CONFIG_CONTROL_DESIGN` or the AP203e2 MIM), AP214 (`AUTOMOTIVE_DESIGN`) or AP242 are read; any other schema, a name with anything after it but its object identifier, more than one schema, or none, returns `unsupported_encoding`, and this is checked before the product structure. A part whose bodies sit in different representation contexts (units or tolerance) is `unsupported_encoding` too, since it cannot be written as one file. Extracted files always declare `AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }`, matching the AP214 product structure written around the copied bodies (the copied geometry and topology are ISO 10303-42 resources common to all three).
- An extracted file's shape representation is chosen from its bodies, never copied from the source, and checked against every face, shell and loop reachable from them: `ADVANCED_BREP_SHAPE_REPRESENTATION` needs MANIFOLD_SOLID_BREP/BREP_WITH_VOIDS bodies, closed shells, ADVANCED_FACE faces only (not ORIENTED_FACE) and edge or vertex loops; `FACETED_BREP_SHAPE_REPRESENTATION` needs FACETED_BREP bodies, closed shells, FACE_SURFACE faces and POLY_LOOPs; `MANIFOLD_SURFACE_SHAPE_REPRESENTATION` needs SHELL_BASED_SURFACE_MODEL bodies with open or closed shells, ADVANCED_FACE, FACE_SURFACE or ORIENTED_FACE faces and edge or vertex loops (AP214 allows no POLY_LOOP there). An externally mapped EDGE_LOOP carries a PATH part, which is accepted; PATH on its own is refused. A complex entity counts as its most specific part. Any mismatch (mixed solids and surfaces, a SUBFACE, an open shell under a solid, ...) returns `unsupported_encoding` instead of a file that claims a type its bodies do not meet.

## Safety

- Text size, entity count, products, occurrences, bodies, nesting depth, parsed values (every value, list and complex-entity part counts against one budget), parts per complex entity (64), geometry entities visited, entities one body reaches (`maxClosureEntities`), references followed (`maxReferences`), and entities per extracted file all have limits (`DEFAULT_STEP_READ_LIMITS`; an undefined or invalid override keeps the default).
- Argument parsing is bounded in depth, an unclosed string or comment is `corrupt`, and a duplicate entity number is `corrupt`.
- The nesting limit holds on every path: a subassembly reached again deeper than before is checked with its own depth below it, so the result does not depend on which path is read first. The entities-per-file limit counts the 14 product-structure entities written around the copied bodies.
- Cycles are `assembly_cycle`. Quantities are propagated once per link in topological order (work follows the number of links, not the number of paths through shared subassemblies) and checked for overflow.
- Geometry hashing and extraction also have a budget of characters scanned, so one huge shared entity cannot be rescanned by many bodies. References are streamed from the entity text and charged one by one before anything is queued, and an entity's repeated references are queued once, so an entity repeating one reference millions of times costs budget, not memory. Complex entities are classified by their part names only; their arguments are parsed only for the few that matter.
- Bytes are decoded as latin1. The reader does not support raw UTF-8 names, which Part 21 edition 3 allows: they come out as mojibake (`CafÃ©`). Names that escape non-ASCII with `\X2\` or `\X4\` are decoded. Names from the file are untrusted: callers must sanitize them before using them as file names or storage keys.
- The reader is synchronous; the worker runs it through `splitStepInSandbox` (above), never in its own process.
- No path or file name inside the STEP file is opened.

## Tests

`step-sandbox.test.ts` runs the bundled child (`worker/test-support/stepSandboxEntry.ts`) and checks it matches the in-process result, and that a heap breach, a timeout, a crash, an oversized answer and a malformed or inconsistent answer each fail cleanly, and that a large answer written slowly is read to the end. `step-assembly.test.ts` and `step-part21.test.ts` use two files generated for this repository (`fixtures/frame-assembly.step`: nested wheel assemblies, 13 solids; `fixtures/flat-multibody.step`: one product with 13 solids) and STEP text built in the tests (`worker/test-support/stepBuilder.ts`). Round trips check that every extracted part and body hashes the same as in the source. Extracted files were also loaded with OpenCascade (`occt-import-js` and OCP) during development and gave the expected solid counts and volumes.
