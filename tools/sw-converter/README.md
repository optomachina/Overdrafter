# SOLIDWORKS converter: Workstation runner

The runner is installed by the bot through machine access after Blaine approves. Nobody runs these steps by hand.

## Install (one script, idempotent)

1. The bot copies this folder to the Workstation (for example `C:\Users\blain\overdrafter-swconvert-src\`) and writes the converter token to a temporary file there. The token is the same value as the Vercel `NATIVE_CONVERTER_TOKEN` env var.
2. The bot runs:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1 -TokenFile <token file> -RemoveTokenFile
```

The token goes through a file rather than the command line, so it never appears in process lists or transcripts. `-Token <value>` also works. If you omit both, the script keeps the token already stored in the user environment.

What `install.ps1` does:

- Checks that SOLIDWORKS 2022, its interop DLLs and the .NET Framework `csc.exe` exist, and fails with a clear message if one is missing.
- Copies the sources and interop DLLs to `%USERPROFILE%\overdrafter-swconvert` (override with `-InstallDir`).
- Builds `OverdrafterSwConvert.exe` with `build.cmd`.
- Writes `config.json` with `apiBase`, `pollSeconds`, `swExe`, `tempRoot`, `workerId` and the optional `startupTimeoutSeconds`, `jobTimeoutSeconds` and `recycleAfterJobs`. The token is never written there.
- Stores the token in the user environment variable `OVERDRAFTER_CONVERTER_TOKEN`.
- Registers or replaces the scheduled task `OverdrafterSwConvert`. It runs at Blaine's logon, in his interactive session (SOLIDWORKS requires one); the runner starts its own hidden SOLIDWORKS process there and never attaches to his, at Limited run level, restarts every minute on failure and has no time limit. The task runs `run.cmd` (the same pattern as Jarvis `run.cmd`).
- Starts the task unless you pass `-NoStart`.
- Prints the task state, the exe path and whether the token is set (yes/no).

## Reference resolution

Before opening a job, the runner asks the server (`action=resolve`) for every referenced .sldprt/.sldasm missing from the job folder. The server searches the source's projects first, then the owner's other jobs in the same organization. It returns ambiguous names (same name, different bytes) without a URL, so they stay missing. The runner downloads the resolved files and repeats for their references, up to 8 rounds and 500 files per job. Details are in [docs/native-cad-converter.md](../../docs/native-cad-converter.md#reference-resolution). After a deploy that changes the runner, reinstall it with `install.ps1`; apply the database migration before the server deploy. Claim siblings go through the same resolution and ambiguity check. Requests use batches of 50, with up to 4 concurrent downloads; URLs failing with HTTP 400, 401 or 403 are resolved again and retried once; a name the second resolve reports missing or ambiguous is dropped and logged by file name. If the server cannot resolve (503 `resolution_unavailable`, or an older server), the runner uses the claim's same-project siblings directly; differing same-name siblings and names previously reported ambiguous or missing by the server (in any batch, refresh or round) stay missing. The scope of the second tier (the uploader's created jobs and owned projects, as implemented, versus every project in the organization) is pending Blaine's answer and is unchanged here.

## Dropped references

After opening an assembly, the runner reports the configuration SOLIDWORKS exported (the one last saved) as `exportedConfiguration`. It also reports, as `droppedReferences`, every referenced file in the job folder that contributes no geometry to the STEP: all of its instances are suppressed, envelopes, or failed to load. A file with at least one exported instance is not reported, and a file that is not in the folder stays in `missingReferences`. Names are bare file names, never paths, with at most 500 entries. The grouping and reason rules are in `ReferencePlan.DroppedReferences` (tests in `tests/ReferencePlanTests.cs`). Details are in [docs/native-cad-converter.md](../../docs/native-cad-converter.md#dropped-references-and-the-exported-configuration). Apply migration `20261201174500_native_conversion_dropped_references.sql` before the server deploy; the server completes without it. Then reinstall the runner with `install.ps1`.

## Verify

- `Get-ScheduledTask OverdrafterSwConvert` should show the task as Running.
- `logs\runner.log` has one line per job (time, conversion id, file, ms, result). `logs\runner.err` has runner errors. Neither file contains tokens or URLs.
- End to end: upload a `.sldprt` to a test job. Its `native_cad_conversions` row should move from queued to succeeded, and the part's CAD panel should show "Converted by SOLIDWORKS".

## Own SOLIDWORKS process

The runner owns a separate, hidden SOLIDWORKS instance (started with `SLDWORKS.exe /r`, found by process id, never `GetActiveObject`), empties it after every job, restarts it if it crashes, hangs (`jobTimeoutSeconds`) or after `recycleAfterJobs` jobs, and quits it on shutdown. `owned-sw.pid` lets the next start clean up an instance left by a hard stop. `OverdrafterSwConvert.exe --session-check` starts it, prints its process id and document count, and quits it. Design and limits: [docs/native-cad-converter.md](../../docs/native-cad-converter.md#own-solidworks-process).

## One-off check

`OverdrafterSwConvert.exe --once` claims and converts at most one queued job, then exits. Exit code 0 means success or an empty queue. Use it to verify an install before starting the task. `logs\runner.err` lines include the error type and an HTTP status or COM HRESULT, never URLs or paths.

## BOM export (local, read-only)

`OverdrafterSwConvert.exe --bom "C:\path\assembly.sldasm" "C:\path\bom.json"` reads an assembly where it is on the Workstation, using the user's running SOLIDWORKS session (never the converter's own hidden instance) and its normal reference resolution for Blaine. It exports component and BOM information for each configuration. It never saves the document or uploads anything, and the JSON contains file names only, not full paths.

## Stop

`install.ps1 -Uninstall` unregisters the task. It leaves the installed files and the user token in place.
