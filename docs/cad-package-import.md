# CAD package import worker (OVD-1205 S4)

The worker task `cad_package_import` turns a SOLIDWORKS Pack and Go zip or an assembly STEP into PDM items, item versions and assembly BOM lines. `cad_import_request` (S3) creates the import and queues the task with `{cad_import_id, attempt}`. The upload path that calls it is S5, so nothing queues this task in production yet.

Code: `worker/src/cad-import/package-import.ts` (planning and the run), `package-zip.ts` (bounded ZIP reader), `supabase-ports.ts` (database, storage and export-control calls), wired in `worker/src/index.ts`.

## Order of work

1. Load the import. A superseded attempt, or an import that is no longer queued or running, ends the task without any write.
2. Export control, before anything is downloaded: `api_check_export_control_extraction` for the job. A denial closes the import as `failed` (`export_control:<reason>`). A failed lookup retries the task on the normal schedule (the import stays queued) and closes the import as failed when retries run out.
3. `cad_import_progress` marks the import running, then the package is downloaded.
4. Markings: an assembly STEP's header is scanned and recorded with `enforceAndRecordStepHeaderScan`; every SOLIDWORKS custom, configuration and summary property in a Pack and Go is checked with the same patterns. Any hit closes the import as failed before any file is uploaded or any item written.
5. Plan (pure reading), then write children before parents: each file is uploaded content-addressed to `<job>/cad-imports/<import>/<sha256>/<name>` and registered with `cad_import_add_member_file` (a job file derived from the package), resolved with `cad_import_resolve_item`, and each assembly's lines are written with `cad_import_write_bom`. Progress is reported after every item.
6. `cad_import_finish` with `succeeded` or `partial` and the report.

Every database call carries the attempt; `cad_import_stale_attempt` or `cad_import_not_open` at any point stops the run at once (task completed, no finish). Any other unexpected error closes the import as `failed` with the error.

## Approved defaults

1. Identity is decided by the database: part number organization-wide, file name in the same project; changed bytes make a new version. Equal geometry (STEP signatures) is only reported: `geometry_suggestions`, within the file and against other items in the organization.
2. Purchased: a component stored under a `SOLIDWORKS Data` or `Toolbox` folder (`toolbox`), a part whose Vendor/Manufacturer/Supplier property names McMaster (`vendor_property`), or a file name that starts with a McMaster catalog number such as `91251A540` (`catalog_part_number`, which also becomes the part number when the file has none). Purchased parts are BOM lines with `is_bought_part`. A referenced file missing from the zip becomes a list-only row (no file); a missing purchased part keeps the import `succeeded`, a missing made part makes it `partial`, and a missing subassembly is reported and left out.
3. The root assembly's last-saved configuration (with a component tree) builds the BOM; subassemblies use the configuration their instance references. Every configuration is stored on the version (`cad_configurations`) for the picker. Suppressed and excluded components are listed in `omitted`.
4. A multi-body STEP part stays one part; `split_suggestions` says "Split into N parts" (not for purchased parts).

## Pack and Go

Members are matched to stored component paths by file name; when two zip entries share a name, the one whose folders match the stored path's tail wins, and a tie is reported as `ambiguous_file`. Assemblies no other assembly references are the top level (several are all imported, with no single root). Parts no assembly uses are imported on their own. Drawings and other files are listed in `ignored_files`. One BOM line is written per component instance (`Name<n>`, with the SOLIDWORKS transform in meters); past 5,000 instances the lines are merged per part.

If an assembly file is unchanged (its version is reused) while one of its parts changed, the assembly's existing lines stay pinned to the part versions it was saved with; the report says so and the changed part gets its new version.

## Assembly STEP

`analyzeStepAssembly` (S2) gives the structure. A single or multi-body part, or a file the reader does not support, is imported as one part pointing at the upload (`step_fallback` says why). Otherwise each part with geometry is extracted to its own STEP file; parts without geometry are list-only rows. Assemblies have no file of their own, so their versions point at the uploaded STEP; the top-level assembly is identified by the upload's file name. Placements are not read, so STEP BOM lines carry quantities without transforms. Several top-level products get a root assembly named after the upload.

## Report

`files` (outcome per item), `missing`, `omitted`, `virtual_components`, `ignored_files`, `split_suggestions`, `geometry_suggestions`, `part_number_elsewhere`, `errors` (per-file database errors such as `pdm_identity_conflict`, `duplicate_identity` when two files of one package claim the same part number, `bom_line_skipped`), `warnings`, `export_control` and `step_fallback`. Lists stop at 500 entries (`truncated` counts the rest).

## Limits

The ZIP reader refuses ZIP64, encrypted and multi-part archives, more than 10,000 entries, an entry over 512 MiB, more than 2 GiB in total and deflate ratios over 200:1 (for entries over 1 MiB), inflates each entry only up to its declared size and checks its CRC. The STEP and SOLIDWORKS readers keep their own limits.
