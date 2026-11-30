# OVD-1179 controlled beta vendor set

Owner: Codex, worktree `/workspace/wt-sv-1179`, branch `bwilson/ovd-1179-beta-vendor-set`.
Source baseline: `9f690a95d9ac243f0b1512f5ec813fb42df837f4`, host
`grok-bot-vm-55040405`; local source work only, no hosted access.

The OVD-1163 resolver keeps every existing check and returns `effectiveVendors`.
The set must contain Xometry and contain only Xometry, SendCutSend, OSH Cut and
RMFG. The Xometry lane remains the consent scope and quantity-grant anchor.
A new nine-argument overload of `api_request_xometry_beta_dispatch` accepts the
previewed vendor set; the eight-argument API continues to authorize Xometry only.
The client passes the previewed set explicitly. A set change between preview and
confirmation fails closed. No draft generic fan-out RPC is used for this path.

Generalize `private.xometry_beta_dispatch_permits`: allow these four providers,
make approval-reference uniqueness per provider, record the confirmed set and
link each extra permit to the Xometry permit. For `{xometry, sendcutsend}`, one
transaction takes the shared lifecycle lock and the organization preference
lock before re-resolving enablement, then locks existing scope and admission
rows, filters SendCutSend through org enablement, admission, kill switch and
applicable-vendor rows, then requests the admitted lanes through the existing
scoped implementation. That preserves request guardrails and one free-beta
reservation. Each lane gets one immutable beta permit, the same consent,
quantity and parent scope fingerprint, and its own provider-specific lane hash.
Inapplicable/disabled providers are reported with finite skip reasons; their
absence never denies the valid Xometry lane. Flat-plate and stock checks remain
adapter preflights; SQL introduces no sheet process requirement.

Admission also requires the matching active database envelope review.
The existing one-lane access guard is extended in `record_quote_access_admission`,
`finalize_free_quote_job` and `api_reconcile_terminal_free_quote_tasks` using an
owner-only `beta_dispatch_bundle_valid` helper. One immutable receipt anchors the
root permit. The helper validates every result/lane/task/permit and the common
scope minus provider. Settlement waits for all lanes and consumes once for any
current usable quote, or releases once if all fail; reconciliation can repair
orphaned terminal tasks on child lanes too. Limits, entitlement resolution,
unlimited-user handling and receipt state/audit rules are preserved. No Stripe
objects, customer/subscription mappings or webhook handlers are involved.
The beta worker preflight rechecks task/result/lane bindings, the parent permit,
beta notice/access, quantity grant, the confirmed set, current lane snapshot,
admission and kill switch. It returns a provider-specific beta authorization.
The worker recognizes beta payloads before generic claims, validates the reviewed
envelope list, and routes to the matching adapter with file/quantity-bound
authorization. Unreviewed envelopes terminate before adapter launch. Existing
export control, supplier settings/caps and adapter preflights remain in force.

No admissions, registry `liveAdapter`, reviewed envelopes, worker configuration,
or credentials change. Production remains default-off: all three admissions
are disabled, envelopes are unreviewed, registry and WORKER_LIVE_ADAPTERS still
apply. Later protected enablement requires per-provider permission evidence,
reviewed code and database envelope, audited admission revision, registry change,
approved worker configuration/session provisioning and org vendor enablement.
SendCutSend also retains its existing production-adapter refusal
(`provider_neutral_authorization_unavailable`); this patch does not activate its
evaluation-only implementation. Those steps, vendor qualification, worker deployment, staging/production apply
and any real quotes require their own exact authorization.

Deploy the compatible worker first, then the new migration in an approved
window, then the client. Rollback first stops extra routing by restoring the
old request and preflight bodies and OVD-1163 resolver using reverse md5 guards;
retain append-only evidence and expanded constraints. Drain/cancel active bundles
first; rollback takes the exclusive lifecycle lock in a separate statement
before its quiescence snapshot and refuses active requests/reservations. It
therefore waits for an uncommitted request before checking whether to restore
the older finalizer. The prior preference RPC bodies are restored, while the
backward-compatible preference serialization triggers remain. Deploy the old client
before SQL rollback if it has used the new overload. No resources are deleted.

Verification: mocked worker/client tests, worker typecheck, changed-file eslint,
migration static gates and synthetic pgTAP including set rejection, per-provider
admission/kill-switch isolation, replay, task binding and grant revocation.
Full preflight is reserved for the controller outside this sandbox per task
instructions. Local database execution depends on Docker availability. Independent
security/provider review remains required before integration. No review agents
or external review services are launched by this implementation session.

Verification checkpoint 2026-11-30T07:25:43+00:00: source and tests implemented, uncommitted.
Changed source/test/rollback artifact SHA-256: `e0bb9fb3ee66200844e0e1d960e94cc07c86a1b900d071bd0bc9270c5b6f9539`
(26 files; names and bytes in sorted order, NUL separators; excludes this plan and PR body).
Root targeted Vitest 248/248; worker targeted Vitest 92/92; policy staging
41/41; root/worker typechecks, changed-file ESLint, migration immutability,
function collisions and SECURITY DEFINER lint passed. No unresolved failures in
executed checks. Database pgTAP/concurrency/rollback execution, controller preflight
and independent review remain required. Local fixture blocker: Docker and server
binaries unavailable; no database fixture was launched. No external/protected
actions performed. No live processes or cleanup resources remain.


Review-fix checkpoint (2026-11-30): all four reported findings are addressed in
source. Both extension checks use the callable comma-separated
`pg_catalog.substring(f.original_name, '\.([^.]+)$')` form; forward/reverse
body guards and the byte-identical rollback fixture track the corrected bodies.

The beta dialog derives recipients and plural consent from
`activeScope.effectiveVendors`, including the frozen scope during an uncertain
request. Generic fan-out previews cannot add or hide beta recipients. Component
tests compare every disclosed provider with the exact submitted set, both with
no generic plan and with a conflicting generic plan, and revoke consent when
the beta set changes while the generic plan stays unchanged.

Confirmation acquires `quote-vendor-preferences:<organization UUID>` before
re-resolving its effective set or minting any permit. Both project/job preference
RPCs take that same transaction lock before reading org enablement, including
clears of absent rows. INSERT/UPDATE/DELETE triggers on org configurations and
both preference tables cover direct writes as well, including first-row inserts;
privileged cross-organization moves lock the two orgs in UUID order. Existing
API permissions, RLS, and admission gates remain intact. The guarded migration
now defines 13 functions, including eight replacements; rollback restores both
preference RPCs byte for byte without removing permit evidence.

Every request also takes the shared transaction lock on
`beta-vendor-dispatch-lifecycle` before capacity or scope locks. Rollback takes
its exclusive counterpart before the separate quiescence statement, so its
READ COMMITTED snapshot includes any request that committed while it waited.
No in-flight bundle can slip between that check and body restoration.

`supabase/tests/ovd1179_beta_vendor_set_concurrency.sql` uses committed synthetic
setup and real dblink sessions. Writer-first cases cover org disablement and
first project/job preference inserts: confirmation blocks, then rejects the
stale set after commit with no permits. Absent-row clears also block. A
confirmation-first case observes the preference RPC waiting on the primary
backend. An uncommitted two-lane reservation blocks the exclusive rollback
lock, and the actual rollback include is exercised under a concurrent shared
holder. Request changes are rolled back; exclusively owned setup and the exact
rollout snapshot are cleaned/restored. CI selects this new suite automatically.
Database and browser execution remain unverified locally under the requested
sandbox limits; these source/component checks do not replace that evidence.

Final local review-fix verification: 2026-11-30T07:59:32+00:00; uncommitted source
artifact SHA-256 `9752e32d2613f2c71836adf9dba0f205dcf9c3dc6fac7a08118d64a7628921a7` (27 files, same sorted
name/NUL/bytes/NUL method as above; excludes this plan and PR body).
Root targeted Vitest **253/253**, worker targeted Vitest **92/92**, policy-staging
Node assertions **41/41**, root/worker typechecks, changed-file ESLint,
SECURITY DEFINER lint (**13 functions; zero failures**), function-collision check,
migration-immutability evaluation against origin/main plus untracked migration,
PR-body validation and whitespace checks pass. The immutability evaluator reads
shell-captured git inventories because Node subprocess spawning is restricted.
No test/check logic was bypassed. The rollback no-deletion assertion still
checks the complete rollback except for the two independently byte-verified
historical preference setter definitions, whose normal behavior clears rows.
Database pgTAP/concurrency/rollback, browser evidence, full controller preflight
and independent review remain pending. No hosted access, environment-variable
output, Git commit/push or GitHub command occurred. No live processes or local
database resources were created by this review-fix session.

## PR #1075 CI repair checkpoint — 2026-11-30T08:18:23Z

Owner: Codex in the managed sandbox, worktree `/workspace/wt-sv-1179`, branch
`bwilson/ovd-1179-beta-vendor-set`, base HEAD `718f14fe7`; changes uncommitted.
One bounded source-repair pass; hosted checks were not rerun. Source diff SHA-256
`067f5d75848f97ed5bd759174054cf71265b87e63a6d0463d837673c0174fd66`
uses `git diff -- . ':!docs/plans/ovd-1179-beta-vendor-set.md'` at this checkpoint.

The free-quote profile now pins the exact OVD-1179 migration path, issue and
SHA-256 because it restates admission, finalization and reconciliation.
`node scripts/generate-free-quote-fixtures.mjs --write-source` regenerated the
closed source manifest (183 migrations); `--check` confirms the expanded SQL
fixtures already match their canonical sources. No SQL or migration was changed.
The quantity-copy assertion now pins the latest parent-permit grant binding.
The beta dispatcher is classified as a pass-through receiving dispatchRouting's
settings-guarded adapter. Both privilege inventories classify the nine-argument
API like the eight-argument API, with OVD-1179 attribution; grants are unchanged.
The beta paths share RPC transport/shape checks, reducing duplicated TypeScript;
four added malformed-response cases assert zero adapter launches. Sonar settings,
SQL restatements and all gate requirements remain unchanged.

Executed checks (logs under `/tmp`; SHA-256 binds each captured output):

| Command | Exit / result | Log SHA-256 |
| --- | --- | --- |
| `vitest run` for special-requirements-denial-copy-sql, xometry-beta-vendor-set-migration, providerSettings, betaVendorDispatch, dispatchRouting and xometryDispatchPreflight | 0; 159 assertions | `a7f751a2eff0f57aee70eb7d717eacba5396c721e168cc3ad92bd3ee320f0662` |
| `node --test --test-isolation=none scripts/free-quote-ci-profile.node-test.mjs scripts/free-quote-platform-sources.node-test.mjs scripts/free-quote-ci-provisioner.node-test.mjs` | 0; 82 assertions | `a6580bc52c2a95481ffbd4cecf43a32f34e578aac54c77ec6402ffb140b52a4a` |
| Same Node command plus free-quote-psql-races and generate-free-quote-fixtures suites | 1; 115 passed, 2 failed; infra blocker below | `341058671fbed8ebf7077648b54b4f57974d9c33cfb421b367060f3849885ea8` |
| `npm run typecheck` | 0 | `52560bf2fafd3a32cef7165a67bd44db401a34b1c6c3f87463b8864ab5229859` |
| `npm run typecheck:worker` | 0 | `f2c807b8fe035a2bba64732396494356e312cbb52890b22c845c8d065e024a71` |
| ESLint on all six changed JS/TS sources/tests | 0 | `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855` |

`git diff --check` and the direct fixture generator `--check` pass.
BLOCKED (`infra: child-process execution`): Node's default test-process isolation
and two child-process-dependent assertions fail here. A standalone spawnSync
probe returns `error.code = EPERM`, empty stdout/stderr and status 0. Running the
same suites without process isolation exposes the actual assertion results;
no assertions were skipped or changed to accommodate the sandbox.
BLOCKED (`infra: Docker unavailable`): database pgTAP, independent-session races
and rollback execution. SonarCloud's exact findings/current-head verdict are
unavailable in the supplied logs; duplication reduction is not a quality-gate pass.

Other failures present in the supplied database log remain for investigation:
`job_service_detail_privileges.sql` assertion 18 (direct parent-call shape),
`ovd722_provider_kill_switch.sql` assertion 14 (old expand-only source shape),
`pdm_versions_revisions.sql` assertion 44 (backfill count 8 vs 7), and
`provider_dispatch_permits.sql` assertion 33 (commercial entitlement refusal vs
free-policy-unavailable). The OVD-736 assertion 104 also needs a database rerun
after its allowlist update. These checks were not relaxed. No hosted Supabase,
environment-variable output, commit, push or GitHub command occurred.
