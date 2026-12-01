# SolidWorks native → STEP converter (plan PR 11, Workstation edition)

Blaine (Nov 29, 1:05/1:06 PM): use his licensed SOLIDWORKS on the Windows Workstation via the SolidWorks API, and reuse the Jarvis runner pattern (a folder under C:\Users\blain with run.cmd, started by a Windows scheduled task in his interactive session). Users never change formats: uploading .sldprt/.sldasm automatically produces a STEP the viewer uses (the browser viewer already parses STEP).

## Facts on the Workstation (read-only check, Nov 29)
- SOLIDWORKS 2022 installed at C:\Program Files\SOLIDWORKS 2022\SOLIDWORKS\SLDWORKS.exe (the 2025 folder has no SLDWORKS.exe). Interop DLLs: ...\SOLIDWORKS 2022\SOLIDWORKS\api\redist\SolidWorks.Interop.sldworks.dll and swconst.dll. COM ProgID SldWorks.Application.30.
- .NET Framework csc at C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe (C# 5: no `out var`, no string interpolation).
- Jarvis pattern: C:\Users\blain\jarvis-overnight\run.cmd (cd, title, run, log to files). SolidWorks automation must run in the interactive user session; launch SW with `SLDWORKS.exe /r` and attach via Marshal.GetActiveObject. SaveAs with swSaveAsOptions_Silent|Copy to .step (AP214 via swStepAP=214).

## Flow
1. Upload: a job_files row with original_name ending .sldprt/.sldasm (file_kind 'cad') is inserted → AFTER INSERT trigger inserts a `native_cad_conversions` row (status 'queued', one per source file, idempotent on source_job_file_id).
2. Workstation runner (OverdrafterSwConvert.exe, long-running poll loop every 20 s, started by run.cmd from a scheduled task "OverdrafterSwConvert" at logon, interactive only):
   - POST /api/native-conversion?action=claim with `Authorization: Bearer <NATIVE_CONVERTER_TOKEN>` → server (service role) atomically claims the oldest queued row (lease 10 min) via RPC `native_conversion_claim(p_worker text)` and returns: conversion id, source file name, a signed download URL for the source, and signed download URLs for sibling native files in the same project (and same job if no project) so an assembly's referenced parts resolve from the same folder; plus a signed upload URL (Supabase storage createSignedUploadUrl) for the STEP output at bucket job-files path `derived/<conversion id>/<stem>-<claim tag>.step` (unique per claim, so a retry never collides with an earlier upload).
   - Reference resolution (two phases, runner-driven): after downloading the source and siblings, the runner reads the reference file names of every .sldprt/.sldasm in the job folder (`GetDocumentDependencies2`, file name only) and POSTs action=resolve {id, worker, names[]} for the names the folder lacks. It downloads every resolved file and repeats for the references of the newly downloaded files until no new names remain (at most 8 rounds and 500 files per job; exceeding either fails the job with that message). See "Reference resolution" below.
   - Runner downloads into a fresh temp folder, OpenDoc6 (silent, read-only; assemblies resolve refs from the same folder), SaveAs STEP AP214, closes the doc, uploads it, then POST action=complete {id, worker, stepPath, stepSha256, stepBytes, swVersion, missingReferences[]} or action=fail {id, error}.
   - Server complete: verifies the STEP object exists, inserts a job_files row for the STEP (file_kind 'cad', original_name '<stem>.step', derived_from_job_file_id = source) and records the output path on the conversion row, status 'succeeded'. fail: attempts+1, back to queued until 3 attempts, then 'failed'.
   - Expired leases are re-claimable.
3. Preview: the client CAD preview panel, when the part's CAD file is native, looks up the conversion for that file (readable via RLS to users who can access the job) and previews/opens its latest derived STEP (kept while a reconversion runs) in the viewer, labeled "Converted by SOLIDWORKS". While queued/claimed: "Converting to 3D… (usually under a minute when the converter is online)". Failed: "Couldn't convert this file. Upload a STEP export to see it in 3D."
4. Vendors: derived STEP rows are excluded from job_part_file_set (they never become the part's CAD file), so vendor dispatch is unchanged in this PR. Whether to send SOLIDWORKS-exported STEP to STEP-only vendors is a later decision for Blaine.

## Reference resolution
`action=resolve` (same bearer token) accepts 1–500 bare file names ending .sldprt/.sldasm (no path separators, no "..", at most 255 characters; anything else is 400). The conversion must be claimed by the calling worker with an unexpired lease, otherwise 409. The server (service role) filters every query on the source file's `organization_id` explicitly and never crosses organizations. It considers only native CAD rows (`file_kind` 'cad', `derived_from_job_file_id` null) in jobs with `archived_at` null. Names match on the full file name, case-insensitively (`.SLDPRT` equals `.sldprt`). Tiers are searched in order, and the first tier with a match wins for that name:
- **project**: the source job and every job in a project the source job belongs to (`project_jobs`).
- **owner**: the other jobs in the same organization that belong to the source file's uploader (`job_files.uploaded_by`): jobs with `jobs.created_by` = uploader, plus jobs linked through `project_jobs` to unarchived projects with `projects.owner_user_id` = uploader.

If a tier has several candidates for a name, they resolve only if they all share one `content_sha256` (identical bytes, so the newest is used). Otherwise the name is **ambiguous**: the response lists the candidates (`jobFileId`, `jobId`, `projectIds`, `fileName`, `createdAt`) with no URL. The runner does not download it, and it ends up in `missing_references`.

The response is `{ resolved: [{name, fileName, url, jobFileId, jobId, tier}], missing: [name], ambiguous: [{name, tier, candidates}] }`. URLs are signed for 600 s and scoped to one object. Before answering, the server records its own result in `native_cad_conversions.reference_resolutions` through `native_conversion_record_resolutions` (service role only; it re-checks the claim and lease, and merges by name, so a later call wins). Each entry is `{name, status: resolved|missing|ambiguous, tier, jobFileId, jobId, candidates?, referencedBy?}`. The runner may send an optional `referencedBy: {"<name>": ["<file name>", ...]}`: for names in the request, 1–20 bare names (same rule as `names`) of the job-folder files that reference it, never the stored paths (those are the uploader's disk paths); anything else is 400. The server records it on the entry as `referencedBy` (case variants of a name merge, at most 20) so the UI can show which file references a missing or ambiguous name; it is not echoed in the response. `native_conversion_claim` resets the list to `[]`, so a retry starts clean. `complete` is unchanged: `missing_references` is still what SOLIDWORKS actually failed to load.

Deploy order: apply migration `20261201050329_native_conversion_reference_resolutions.sql` before the server deploy, then reinstall the Workstation runner with `install.ps1`. If the record RPC is missing, resolve fails closed with 503 `resolution_unavailable`. The runner then (and on a server without the action, 400 `invalid_action`) keeps the claim's same-project siblings only and converts as before. `claim` still returns those siblings, so the previously installed runner keeps working until it is reinstalled.

## Reference check on the part page
For a `.sldasm` part, the CAD preview panel (and the 3D viewer's sidebar, from the same data) shows `AssemblyReferencesPanel`, built by `buildAssemblyReferenceReport` in `src/features/native-conversion/reference-report.ts` from `reference_resolutions` and `missing_references` (both read with the conversion, parsed defensively; malformed entries are dropped):
- `reference_resolutions` is the primary source: resolved → found (tier "this project" / "your other project", linked to `/parts/<jobId>`), missing → missing (with "referenced by"), ambiguous → "not sure", listing every candidate with a link. Names match case-insensitively.
- When it is empty (conversions finished before reference resolution, such as "Dolly Configs r3"), `missing_references` is listed as missing, with no "referenced by".
- A resolved name that `missing_references` also lists stays missing, noted "Found in …, but SOLIDWORKS couldn't load it". While a run is claimed, or after it failed, `missing_references` belongs to an earlier run, so it is only used as that fallback.
- Names the claim's same-project siblings already supplied are never sent to `action=resolve`, so they are not counted unless SOLIDWORKS failed to load them.
- While the conversion is queued or claimed with nothing recorded yet, the panel says "Checking references…". It never renders an alert role.

A user who can edit the part (the job's creator, or an owner/editor of a project it is in, matching `user_can_edit_job`) gets "Upload missing files": the standard file picker (auth, founding-beta and export-control checks) restricted to .sldprt/.sldasm, uploading through `createJobsFromUploadFiles({ files, projectId })` into the part's project, so each file becomes a part in the "project" tier. Names not in the missing or ambiguous list get a note but are uploaded anyway. Without a project the button is disabled with a tooltip. After an upload: queued → the runner resolves at claim time and finds the new files; claimed → reconvert once this run finishes; succeeded/failed → "Reconvert assembly".

Reconvert calls `public.native_conversion_requeue(p_source_job_file_id uuid) returns text` (migration `20261201051433_native_conversion_requeue.sql`; security definer, `require_verified_auth()` then `user_can_edit_job` on the conversion's job, else 42501; execute for authenticated and service_role only). It requeues only a 'succeeded' or 'failed' conversion (status 'queued', attempts 0, error, claim and lease cleared) and returns any other status unchanged. It keeps `output_job_file_id` and `missing_references`, so the page keeps showing the last result until the new run completes. `native_conversion_complete` is safe to run again for the same conversion: each claim uploads to its own path, `job_files` has no unique index on the storage path, and the new derived row replaces `output_job_file_id` (the earlier derived row stays, excluded from `job_part_file_set`). If the RPC is not deployed (PGRST202), the panel says "Reconvert isn't available yet". Deploy order: apply the migration, then deploy the client.

## Reference isolation
The runner loads assembly references only from the job's own download folder, never from Blaine's disk:
- Before opening, every stored reference in the downloaded files (temp copies only) is rewritten with `ReplaceReferencedDocument`. It points to the job-folder copy, or to `<job>\_missing\<name>` when the job has no such file. Missing files are reported in `missing_references`.
- Folder search rules (`swUseFolderSearchRules`) are off while a job runs and restored afterwards.
- The job fails if a same-named document is already open in the SOLIDWORKS session, because SOLIDWORKS resolves open documents by name first.
- As a safety net, the job fails if any loaded component's file is outside the job folder.

## Security
- The Workstation never holds the Supabase service-role key. It holds only NATIVE_CONVERTER_TOKEN (random 32+ bytes); Vercel compares a SHA-256 of it in constant time. Signed URLs are short-lived (10 min) and scoped to one object.
- Runner runs as Blaine in his interactive session (SOLIDWORKS requirement); it only opens files it downloaded into its temp folder, opens read-only, deletes the temp folder after each job, and never executes macros from inputs.
- Licensing caveat: SOLIDWORKS EULAs generally restrict use as a service for third parties. Blaine should confirm his license allows converting customer files.

## Prereqs
- The /api ESM import fix (#1062) is live in prod.
- Vercel needs `SUPABASE_SERVICE_ROLE_KEY` and `NATIVE_CONVERTER_TOKEN` (production). `SUPABASE_URL` falls back to `VITE_SUPABASE_URL`.

## Decision (Nov 29): STEP only in v1
v1 exports STEP only; completion requires the STEP output.

## Workstation setup

Prerequisites are the production migration and Vercel `NATIVE_CONVERTER_TOKEN`. After Blaine approves the workstation operation, the bot copies `tools/sw-converter/` to the Workstation and runs `install.ps1 -TokenFile <file> -RemoveTokenFile` through machine access. The installer builds and starts the interactive scheduled task; see [the runner README](../tools/sw-converter/README.md) for verification and removal.
