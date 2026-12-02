# Bulk select + delete with Trash — progress (worktree /workspace/wt-bulk-trash, branch bwilson/bulk-delete-trash)
Base: origin/main 90c76c5b (#1094). Build logs/prompts: /workspace/bulk-trash-build/
## Authorization note
Only owner message on record is pt835u (a design question asking for opinions). Not treated as approval to push, open PR,
apply prod migration, admin-merge, or file Linear tickets. Local build + local QA only; stop before those and report.
## Steps
- [x] worktree created from origin/main
- [~] Claude build hit session limit (resets 3:30 AM AZ) uncommitted; npm ci done; Codex gpt-6.1-terra continuing -> codex-build.log
- [x] lint+typecheck green; full vitest: only failures are pre-existing on main (worker deps, scripts/ovd417 etc.; verified on main-base worktree). CreateActions test fixed.
- [x] Codex round 2 done; checkpoint commit 4a7d7eee (local)
- [x] Codex round 3 stopped: valid restore-vs-storage race in two-phase design; no changes
- [x] Codex round 4: atomic delete+durable storage_cleanup_queue design + single-delete parity (owner commits after)
- [x] rebased onto main with #1095 and #1096; wired deleted parts into assembly detail
- [ ] local QA (codex read-only + sonnet) on local diff
- [ ] STOP: push / PR / hosted review / backup+prod migration / merge / Linear need explicit owner OK

## Build log (Claude, 2026-12-01)
- [x] Migration `supabase/migrations/20261201210000_workspace_trash_bulk_and_purge.sql`
      (api_trash_items, api_restore_items, private.trash_hard_delete_jobs, public.purge_expired_trash, archived_at partial indexes).
      `node scripts/lint-security-definer.mjs <file> --enforce` PASS; `check-migration-function-collisions` PASS.
- [x] SQL tests: `supabase/tests/workspace_trash_privileges.sql` (15 pgTAP), allowlist rows in `api_role_privilege_inventory.sql`. NOT RUN (no Docker/DB).
- [x] `src/integrations/supabase/types.ts` hand-patched (api_trash_items, api_restore_items, purge_expired_trash).
- [x] `src/features/trash/trash-api.ts` (trashItems/restoreItems/deleteItemsPermanently/daysLeftInTrash).
- [x] `src/hooks/use-list-selection.ts` + test.
- [x] `src/features/trash/{part-usage,use-part-usage,use-trash-actions,use-part-collection-bulk,trash-items}.ts`
- [x] `src/components/bulk/{BulkSelectList,UnusedFilter}.tsx`; wired into ClientParts (Parts+Assemblies) and ClientProjects; tests harness wrapped in QueryClientProvider.
- [x] `src/pages/ClientTrash.tsx` + `/trash` route (+ App.test row).
- [x] ClientSearch Trash link, primary client menu copy, deleted-part row helper, and docs.
- [ ] Remaining behavioral tests, integration, and verification listed below.
- Prior node_modules blocker resolved; see continuation below.

## Continuation (Codex, 2026-12-01)
- Fixed the Radix menu test with keyboard activation and updated the part menu test to Delete. Search test now accepts the live result appearing in multiple workspace regions.
- ClientSearch Trash link, bulk delete Undo toast, Unused filter/badge, and deleted BOM helpers were already present; added single-item Undo toast and guarded usage lookup failures.
- Added a locked, owner-checked permanent-delete RPC for trashed projects; purge candidates are locked and the internal job helper independently enforces 30 days. Security-definer lint and migration collision checks pass. Migration was not applied; SQL tests were not run.
- Related client suite: 31 files, 626 tests passed. Lint and typecheck were run; see final session results. Full Vitest run encountered unrelated sandbox spawnSync git EPERM and other failures; see /tmp/bulk-trash-full.log.
- Deferred: scheduled purge caller and Storage API cleanup must be implemented and authorized before automatic retention is operational. DeletedPartRow / markDeletedBomParts / sumLiveBomPrices need integration into #1095 assembly detail, including restore and exclusion from totals. Coordinate the small ClientParts wiring and Unused filter with slice 3. Trash view, undo, and warning flows still need full end-to-end/browser and database access/concurrency/rollback verification; no migration was applied. Single-item delete paths still need shared-use warning parity; remaining archive wording in error messages and quote-request restrictions needs conversion to Trash terminology.


## Continuation (Codex, 2026-12-01, round 2)
- [x] Converted known Trash deletion errors, unavailable messages, and quote-request restriction copy; updated matching assertions. Internal identifiers remain unchanged.
- [x] Reviewed existing Vercel cron and purge RPC. No scheduler was enabled: the RPC commits deletions before returning storage paths, so a Storage failure or interrupted caller would permanently lose retry information. A durable cleanup queue and its access, concurrency, retry, and rollback tests are needed before wiring the caller.

## Deferred
- Manual permanent deletion / Empty Trash still uses the existing client-side Storage cleanup rather than the durable queue; conversion is deferred.
- Automatic retention requires authorized deployment and migration application; neither was performed.
- Audit remaining client-facing archive wording and finish conversion where appropriate.
- Browser end-to-end and database access, concurrency, rollback, and migration verification remain outstanding; migration was not applied. Independent local QA remains outstanding.

## Verification checkpoint (round 2)
- `npm run lint` and `npm run typecheck`: passed after the final test mock fix.
- `npx vitest run src/hooks src/components src/features/trash src/pages api`: 148 files, 1,701 tests passed.
- Additional quote and diagnostics copy tests: 4 files, 140 tests passed.
- `git diff --check` and `scripts/symphony-preflight.sh`: passed. No migration or remote operation was performed.

## Continuation (Codex, 2026-12-01, purge safety investigation)
- The proposed read-only candidates -> Storage deletion -> locked row deletion sequence has a restore race: an item can be restored after candidate selection and before Storage deletion, leaving a restored item with missing files. Shared object references can also change in that interval. The phase-two age/trashed check cannot undo a Storage deletion.
- No purge caller or migration change was retained. A safe design needs an explicit durable claim/fence enforced by restore and by paths that create shared references, or a different atomic ownership protocol, plus concurrency and recovery verification. Single-item confirmation parity remains unfinished.
- No migration, database, network, commit, or requested test suite was run in this continuation.


## Continuation (Codex, 2026-12-02, round 4)
- [x] A: Edited the unapplied Trash migration to atomically queue purge storage candidates; added service-role claim/reference recheck and completion RPCs, RLS and restricted grants. Added authenticated daily Vercel caller with retries, tests, types and runbook. The accepted claim-to-delete deduplication race is documented. Manual permanent delete remains on its existing cleanup path.
- [x] B: Extracted the bulk confirmation for reuse by single part, assembly and project actions; part confirmations load assembly usage and show its names, and existing archive actions retain Undo. Added used/unused part confirmation tests and updated the part-page action test.
- SQL access, concurrency and rollback tests, browser evidence and independent QA remain outstanding; no migration was applied. Rebase and DeletedPartRow integration with #1095 and coordination with slice 3 remain outstanding. No commit, push, network, Supabase or production action was performed.
- Final local verification: `npm run lint` and `npm run typecheck` passed; `npx vitest run src/hooks src/components src/features src/pages api` passed (294 files, 3,787 tests). Security-definer lint passed (7 functions), migration collision check and `git diff --check` passed. The 22-assertion SQL privilege file was updated but not run.

## Resume log (Grok Bot executor, 2026-12-02 ~00:40 AZ)
- [x] Codex round 4 committed; squashed to one commit; tag bulk-trash-pre-rebase = pre-rebase squash 9926b39a
- [x] Rebased onto origin/main 83ccc01c (#1093/#1095/#1096). Conflicts in ClientParts.tsx (quote filter + bulk/unused combined) and ClientAssemblies.test.tsx resolved. HEAD 143b93bc. lint/typecheck green; related vitest 298 files / 3846 tests pass.
- [x] DeletedPartRow integrated into the BOM and nested parts; Restore refreshes workspace queries. The current BOM has no prices or total; sumLiveBomPrices remains covered by its existing test for future pricing.
- [ ] local QA trio (codex terra RO + sonnet; hosted needs PR) -> qa-local.sh
- [ ] STOP before push/PR/prod backup+migration/merge/Linear unless explicit owner OK (only pt835u on record: a design question)

## Continuation (Codex, 2026-12-02, assembly integration)
- Reused the part page’s archived-jobs query to mark deleted references in the BOM and nested tree. Restore uses the Trash action and invalidates workspace queries; deleted rows show no price. The current assembly detail has no price or total, so no pricing was added; the existing sumLiveBomPrices test verifies exclusion for future totals.
- Targeted tests cover the deleted label, both views, Restore and archived-jobs invalidation. Browser evidence remains outstanding. No commit, network, Supabase, or production operation was performed.
- Final checks: `npm run lint`, `npm run typecheck`, and `npx vitest run src/features src/components src/pages` passed (287 files, 3,679 tests); `git diff --check` passed.
