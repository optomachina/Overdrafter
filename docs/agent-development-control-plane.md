# Agent development control plane

This document defines how OverDrafter development work is resumed, dispatched, verified, and projected across Codex tasks and machines. It is separate from the product's engineering/CAD control plane.

## Design

One project controller owns scheduling state. A task graph records units and dependencies. Worker harnesses create bounded contexts and environments. Workers implement one unit. An integrator owns the target branch and PR. Deterministic checks and risk-based independent review accept or reject artifacts. A governor observes liveness and protected boundaries but never becomes a second scheduler.

The durable run store is authoritative. Chat plans, task summaries, Linear comments, heartbeats, and Markdown status pages are generated or reconciled projections.

## Unit contract

Each unit records:

- stable ID, revision, track, and failure family;
- outcome and falsifiable done predicate;
- dependencies and current eligibility;
- mutable targets and sole owner task;
- host, worktree, branch, and source revision;
- permitted and protected actions;
- time/resource budget and attempt count;
- required verification and evidence identities;
- state, blocker, supersession, and return path.

The controller rejects stale expected revisions, cycles, unsatisfied dependencies, active target collisions, invalid owner transfers, acceptance against an old source identity, and retries beyond the failure-family limit.

## Task contract

A task states what a capable agent needs without a new schema. Each field maps onto an existing unit field or an issue/PR section. A trivial unit needs only **outcome + acceptance**; add the other fields when the work touches a protected action, a [sensitive path](../AGENTS.md#sensitive-paths-single-shared-list), or High complexity.

| Field | Unit / assignment field | Issue and PR section |
|---|---|---|
| Outcome (and why) | `deliverable` | Issue Source / Problem / Requested outcome; PR Summary, Problem |
| Scope and non-goals | `target`, `mutable_targets` | Issue scope; PR Scope (included, not included) |
| Raw sources | assignment `inputs[]` with roles | Issue Source (file:line, log or check-run link); PR Proof |
| Tools and access | assignment `actions`; a missing item becomes an `access:` blocker | Issue line "Access needed" |
| Methods | none (unenforced) | Issue Plan; rolling Linear comment Plan |
| Independent acceptance | assignment `requirements[]`, `check_identity`; ledger `verifier` | Issue Acceptance; PR Acceptance criteria addressed, Verification |
| Budget, stop, escalate | `attempt`, `max_attempts`, `failure_family`; blocker classes below | Progress and retry policy; PR diagnostics comment |

Gap, not added here: the run store has no time or spend budget field. `add` records only `--attempt` and `--max-attempts`, so the "time/resource budget" in the unit contract lives in the issue and the dispatch, not in the store.

## State flow

`planned -> ready -> running -> verifying -> passed -> complete`

`blocked`, `failed`, and `abandoned` are explicit alternate states. `passed` means the unit's artifact was accepted but a dependent integration unit remains. `complete` means the promised outcome is delivered.

A worker exit is not success. A successful unit has an inspectable artifact or a causal blocker receipt. A bounded wait names a currently live process, CI job, or tool handle.

## Lifecycle phases

Phases reuse the run-store states and gates above; none adds a state. Investigation is a `review`-kind unit (an assignment `kind`), not a new state. The agent-routing nodes named in `docs/agent-graph/graph.v1.yaml` are **provisional**: the draft is present on `main`, and the last column is a pointer, not a dependency.

| Phase | Entry condition | Exit evidence | Store state(s) | Enforcing code | Graph node (provisional) |
|---|---|---|---|---|---|
| Intake | Linear issue with outcome and acceptance; triage route chosen | unit row with `deliverable`, owner, host, target | `planned` | `run_store.py:add_unit` (unique ID, schema v2); triage and task-contract content are unenforced here | `auto-triage` |
| Investigation | a question that gates the plan, scoped as a `review` unit | accepted result with hashed artifacts (raw data, method, outside check) | `ready` -> `running` -> `complete` | `launch.py:admit` (claim), `launch.py:finish` (independent verifier, hashed artifacts); relevance review: `launch.py:verify_dependency` | none |
| Implementation | unit `ready`, dependencies satisfied, owner and target free | commits on the unit branch at a recorded head | `ready` -> `running` | `launch.py:admit`; `run_store.py:_validate_unit_dependencies`, `_validate_target_owners` | `engineer`, `designer` |
| Validation | head committed; preflight and targeted checks run | ledger row (verdict, verifier, head, evidence) bound to the head | `running` -> `verifying` -> `passed` | `run_store.py:record_verdict` (head match, verifier not the owner or an earlier owner), `_validate_accepted_units`; preflight output pasted by hand is unenforced | `ci` |
| Review | validation green at the current head | review verdicts at that head, sized per `AGENTS.md` | `verifying` | `launch.py:verified_result` for guarded reviews; PR review-coverage text is unenforced | `jev`, `sonnet`, `codex`, `opus`, `qa` |
| Release | review and QA pass at one head, no open findings | merge SHA read back; Linear Done after post-merge criteria | `passed` -> `complete` | `run_store.py:_validate_accepted_units`; required checks `ci`, `provider-go-live` and `secret-scan` are GitHub branch protection, not repository code; merge read-back is unenforced | `merge-gate`, `release` |

A new commit voids acceptance for the old head (`record_verdict` and `_validate_accepted_verdict` bind to `head_sha`). `launch.py:finish` moves an accepted unit straight to `complete` without passing through `verifying`; the table describes the CLI path.

## Ownership and hosts

One task writes each mutable target. Record `(owner task, host, worktree, branch, source revision)` as one identity. Use one normal development host; route Windows/native work to the workstation only when required. A host disconnect becomes `unknown` until authoritative process evidence resolves it. Never replay a potentially side-effecting unit solely because observation timed out.

Ownership transfer requires a checkpoint containing current Git state, unique commits, uncommitted work, live processes, evidence paths, unresolved gates, and the next bounded unit. The prior owner becomes read-only after acknowledgement.

## Verification and evidence

Run the smallest deterministic check that can reject the unit, then broaden at the integration boundary. Receipts bind:

- source revision and relevant diff;
- test/check definition and command identity;
- fixture, dependency, and toolchain versions;
- owner, verifier, timestamp, and result;
- artifact paths and cleanup evidence where applicable.

Acceptance is invalidated when those identities change. Preserve failures and superseded verdicts as history.

Follow the current repository's `TEST_STRATEGY.md` when choosing checks. At each
verification handoff, ask:

- Which failure or contract violation does this change prevent?
- What observable result proves that, and where are the repeatable check and
  current-source evidence?
- Which boundaries were simulated or unavailable, and what required evidence
  remains?

Use Jev first for suitable semantic review when available and authorized; record
its scope and any unavailable-tool fallback; the callable path and boundaries are in
[jev-agent-decisions.md](release/jarvis-loop/jev-agent-decisions.md). Semantic review does not replace
deterministic acceptance evidence or independent review required by `AGENTS.md`.

## Second-model agreement and raw sources

A second model agreeing is review evidence. When a runnable check exists (test, typecheck, migration lineage, pgTAP, a browser trace), it must also be among the accepted evidence for the unit; agreement alone is never the only accepted verdict. Record model review under an artifact key starting `review:` so it is distinguishable from check evidence. Nothing in the code enforces this prefix or the pairing today. The code does reject an accepted verdict from the unit's current owner or any earlier owner (`run_store.py:record_verdict`). Owner and verifier names are compared after trimming whitespace and case-folding; stored values are unchanged. An owner transfer appends an `owner-transfer` event (`from=<old>; to=<new>`) that supplies the earlier owners; transfers recorded before that event existed cannot be recovered.

For Overdrafter, start from these raw sources before summaries, and name any that were unavailable:

| Source | Where | Access it needs |
|---|---|---|
| CI logs and check runs | `gh pr checks`, `gh run view --log-failed`, check-runs API for the head SHA | read-only GitHub access through `gh` |
| Supabase migration ledger | `supabase_migrations.schema_migrations` and `npm run verify:migration-lineage`; see `docs/runbooks/staging.md` | local needs none; hosted reads need read-only database access from the owner; production needs Blaine's current authorization |
| pgTAP results | `supabase/tests/*.sql` in an ephemeral database (CI pgTAP workflows or the fixture lane) | Docker for the fixture lane; none for CI logs |
| Worker logs and task payloads | worker host logs and task payloads; record `workerBuildVersion` and match it to the commit under test | read-only host log access; production execution or configuration stays protected |
| Playwright traces | `trace: "retain-on-failure"` in `playwright.config.ts`; CI artifacts | `gh run download` read access |
| Linear issue history | issue description, comments and status history | read-only Linear access (CLI or API token) |

Missing access is an `access:` blocker with the exact resource and its owner, never a reason to substitute a summary.

## Synthetic development fixtures

Use the standing fixture lane in `AGENTS.md`. The lane is limited to local Docker with cached pinned images, repository schema artifacts, synthetic records, and fixture-generated ephemeral credentials. Each fixture uses an exclusive internal network and may publish only on explicit IPv4 or IPv6 loopback addresses. No external egress, host networking, privileged container, Docker-socket mount, sensitive host mount, or persistent volume is allowed.

The initial ceiling is two containers, one network, recorded CPU/memory/PID/tmpfs limits, a 30-minute runner limit, and a 60-minute unit budget. Record created resource IDs and reject ownership collisions. Cleanup may touch only resources created by that fixture.

A maintained fixture runner owns admission, resource caps, platform bootstrap, database and HTTP readiness, application checks, diagnostics, and cleanup. A corrective rerun requires a failure classification, a relevant change, and successful ownership and cleanup checks. Corrective runs retain the same failure family; renaming a packet does not reset the attempt count. Whole-platform byte equality may support provenance, but application behavior, schema/catalog invariants, grants, RLS, and transport readiness remain separate claims.

## Progress and retry policy

At each checkpoint require one of: durable source change, newly verified artifact, causal evidence changing the next action, or a bounded live wait. Two checkpoints without durable progress trigger a replan. Three materially similar failures stop the unit and require an independent causal review. A materially revised unit may return through the controller; accepted siblings remain accepted.

Reasoning escalation does not create action authority. Use the model routing in `AGENTS.md`, selecting model and effort in the actual dispatch.

## Failure classes and recovery

Entering `blocked` or `stopping`, through `run_store.py transition` or `add --state blocked`, requires `--blocker` to start with `<class>:` followed by detail, for example `access: claude-cli-login; owner=Blaine`. The detail must contain a letter or digit and no zero-width or other invisible characters. The classes are `code`, `infra`, `access`, `approval`, `quota`, `provider`, `host`, `owner`, `budget` and `dependency`. Only those two paths enforce this: `validate` still accepts older free-text blockers. A unit invalidated by a dependency is written with `dependency: invalidated by <unit>`, which passes the same check.

| Class | Meaning | Store path and recovery |
|---|---|---|
| `code` | a check fails at the head | repair on the same PR (2 rounds, local and CI combined, all logs at once); when the rounds are spent the unit goes `failed`, the PR becomes a draft with diagnostics, and attempt N+1 is a new superseding unit in the same failure family |
| `infra` | runner loss, a registry or npm 429 on an error line, or a timeout before a stage starts | one rerun through `node scripts/ci-rerun-once.mjs`; attempt one is the original run and attempt two is that rerun; it refuses any rerun after the allowed one, a `cancelled` conclusion, and any log with `preflight: <stage> FAIL`. That rerun does not consume a repair round. A repeated structural failure is a bounded reliability change that keeps every check (apt archive cache, pinned image cache, a job split, or a measured file timeout), not another rerun and not a weaker assertion. A `cancelled` job hit `timeout-minutes` and is not a pass. Three identical infra failures still follow the three-similar-failures rule |
| `access` | a credential, permission or tool is missing | `blocked` naming the exact access and its owner; record a `blocked` verdict with evidence; continue independent units; `blocked -> ready` when granted; never record an accepted verdict or a fabricated completion |
| `approval` | a protected action needs Blaine's exact OK | `blocked`; the active agent presents one approval card directly or via an optional relay; record the approval as a decision, then `blocked -> ready` |
| `quota`, `provider` | model quota is exhausted or a provider is unavailable | `blocked` with the pool or provider and `resume_after` if known; record a handoff decision; `transition --state ready --owner-thread NEW --owner-transfer-decision ID` on the **same unit and attempt**; requirements, `check_identity` and independent verification are unchanged; a live process is resolved first, never replayed |
| `host` | a machine is offline or unreachable | only that host's units park (`host: NAME unreachable; since=TS`); other hosts and disjoint targets continue; no replacement dispatch until process evidence resolves it; the `unknown` host state above is this blocker, not a new state |
| `owner` | a named person must decide (scope, ownership) | `blocked` with the decision needed and who decides; record the answer as a decision |
| `budget` | repair rounds, attempts or spend are exhausted | stop the unit; a new budget is a recorded owner decision, never an automatic extension; the store has no spend field |
| `dependency` | an upstream unit's accepted result was invalidated | written by the store as `dependency: invalidated by <unit>`; re-verify or replace the upstream unit, then `blocked -> ready`; an active dependent stays `stopping` until its stop is acknowledged |

Week of 2026-10-19, the structural cases were a slow Ubuntu apt mirror ([#918](https://github.com/optomachina/Overdrafter/pull/918)), public ECR 429s on pinned images ([#942](https://github.com/optomachina/Overdrafter/pull/942)), jobs sitting against a 20-minute cap ([#919](https://github.com/optomachina/Overdrafter/pull/919)), real-module pre-push tests on the 5-second vitest default ([#893](https://github.com/optomachina/Overdrafter/pull/893); that file is now 30 seconds), and an extraction gate whose `cancelled` result left `ci` green ([#922](https://github.com/optomachina/Overdrafter/pull/922)). A slow apt line, `Test timed out in 5000ms`, and a job-cap message are not throttle signals. `scripts/ci-rerun-once.mjs` is `infra_ci`. The long sensitive-class stack [#813](https://github.com/optomachina/Overdrafter/pull/813), [#817](https://github.com/optomachina/Overdrafter/pull/817), [#819](https://github.com/optomachina/Overdrafter/pull/819), and [#824](https://github.com/optomachina/Overdrafter/pull/824) (opened 2026-10-16, merged 2026-10-21) took 15 to 24 merge commits each because every child re-merged `main`.

Counters, reconciled: a **repair round** happens inside one attempt on one PR (budget 2). An **attempt** is one unit in a failure family (store ceiling 3, each superseding a `failed` or `abandoned` predecessor). A **materially similar failure** is counted across attempts and renamed packets; the third stops the family for independent causal review (`WORKFLOW.md`), which with a ceiling of 3 coincides with the last attempt. Dissimilar failures still end at the ceiling, and further work needs a materially revised unit through the controller. The store does not count repair rounds today.

## Classifying new gate files

Classify a new gate, safety, or infra file in the same PR that adds it; adding a glob to `docs/sensitive-paths.json` is free, and a later classification PR leaves the file auto-mergeable until it lands. Week of 2026-10-26 that gap was `#1014` (`scripts/prod-backup*` after `#1011`), `#977` (`scripts/test-lane-contract*`), `#939` (`scripts/check-lock-order.mjs`, before the prefix check existed) and `#930` (`.gitleaks.toml`). `scripts/validate-agent-contract.mjs` now fails when a file under `scripts/`, `.github/workflows/`, `.github/actions/` or `supabase/migrations/`, or a repo-root `.gitleaks.toml` / `.gitleaksignore`, matches no glob. Workflows, actions, migrations and the gitleaks files have no exception list. A `scripts/` file that is not gate, safety or infra may be added, in that same PR, to `scripts/fixtures/sensitive-paths/non-sensitive-allowlist.json`. Do not use the allow-list to skip a classification.

`scripts/lib/sensitive-paths.test.mjs` still fails when a new top-level `scripts/{check,validate,lint,guard,verify}-*` script (`.mjs` or `.sh`), `scripts/ci-rerun-once.mjs` or `scripts/preflight.sh` has no class, and when a non-test `api/**`, `server/**` or Edge Function `index.ts` reads `SUPABASE_SERVICE_ROLE_KEY`, `SERVICE_ROLE_KEY` or `SUPABASE_DB_URL` without an `auth` class (`payments` for a billing function). CI-run scripts must be `infra_ci` (`scripts/sensitive-class-detect.test.mjs`). Do not add names to `KNOWN_UNCLASSIFIED_GATE_SCRIPTS`. `.gitleaks.toml` and `.gitleaksignore` are `infra_ci`.

Matcher and report mechanics: a base ref given to the matcher must resolve to a commit, or the call fails instead of falling back to the PR's own copy. The PR report (`npm run sensitive-paths:report`, also run inside `npm run test:portable-node`) is report only and never fails; a dedicated workflow running the base copy of the matcher is a future card item.

## Gate event matrix

Week of 2026-10-26 the merge-gate and required-check patches were not one defect. The paths that failed after merge were untested as production events: `merge_group` (`#1005`, `secret-scan` became required with no queue trigger; `#1006` documented it), `issue_comment` (`#972` cancelled queued writers, `#1007` retried 403/429, `#1009` narrowed the filter to verdict markers), `push` to `main` (`#1013`, vendor overlaps failed `main`), and required-check concurrency keyed on the PR number (`#1010`). `#928`, `#959`, `#963`, `#964` and `#993` were the gate's introduction, CI suites, provenance and enforce mode, not the same miss.

`docs/ci/gate-event-matrix.md` and `scripts/fixtures/sensitive-paths/gate-event-matrix.json` are the event matrix. Update both in the same PR as a workflow change that adds or removes `merge_group`, `issue_comment`, `pull_request_target` or `push`. The contract check fails if they drift. Do not drop `checks_requested`, the verdict comment filter, head-sha concurrency on a required check, or `--report-only` on a push that scans other open PRs. Rate-limit and comment fixtures live next to the matrix under `scripts/fixtures/sensitive-paths/`.

## Tests and review follow-ups

Week of 2026-10-26, `#994` anchored `7075` after `not like '%7075%'` matched digits inside a fingerprint, `#995` mocked `FileHandle#sync` after a real fsync crossed vitest's 5 second cap on the first shard run, and `#1008` added `scripts/cloud-qa-boot.sh` after the QA browser lane stalled in cloud sessions before any test. `#983` carried CodeRabbit findings from `#976`, and `#956` / `#958` repaired just-merged behavior. `#950` was a vendor-file split from `#914`, which the one-open-PR rule requires; do that split before either PR merges, not as a review follow-up after.

Anchor a short token on a word or regex boundary. Do not use `LIKE '%1234%'` for a digit run that can sit inside a hash, UUID or id. Do not call `fsync`, `fsyncSync` or `FileHandle#sync` / `#datasync` in a unit test unless that file mocks it. In a cloud QA session, run `bash scripts/cloud-qa-boot.sh` before Playwright. A stall before that boot is an environment gap, not a product failure, and it is not a reason to turn the Chromium sandbox off.

Fix CodeRabbit, Opus and QA findings on the open PR before merge. A follow-up PR is for a separate acceptance criterion. The contract check fails an unanchored digit `LIKE` and an unmocked `sync` in unit tests.

## Projections

Render `status.md` and heartbeat summaries from the run store. Update Linear at start, material blocker/scope changes, PR readiness, merge, and completion. Automation prompts name the store location and current owners but do not embed current stage or attempt facts. On restart, reconcile Git, task, and live-process identity before dispatch.

## Workflow evaluation

Evaluate control-plane changes on realistic disposable cases:

1. a synthetic fixture fails, is relevantly corrected, and reruns without human approval;
2. three equivalent failures with renamed packets trigger one replan;
3. a High-complexity routine code change receives decomposition analysis and independent review without an approval stop;
4. a production/provider/customer-data action stops before mutation;
5. an owner/worktree collision is rejected;
6. a restarted controller resumes accepted work without duplicate dispatch.

Compare equivalent models, permissions, tasks, and budgets. Inspect artifacts rather than agent narration. Track completion quality, elapsed time, tokens/cost, human interruptions, retries, and escaped defects across multiple trials before promoting a material workflow change.

## Worktree hygiene

Maintain an inventory of registered worktrees, current owners, Git status, unique commits, referenced evidence, and prunable metadata with `node scripts/inventory-worktrees.mjs --metadata <owner-evidence-map.json>`. An omitted owner is reported as unknown, never inferred. Cleanup is a separate protected operation. Never remove a worktree merely because Git labels it prunable.

## Delivery sequence

1. Keep the compact rule chain internally consistent.
2. Make the run store reject semantic contradictions and generate projections.
3. Reconcile current 1.0/JARVIS ownership and state.
4. Promote the JARVIS bootstrap into a maintained fixture runner.
5. Run workflow evals and compare the simplified contract to the prior baseline.
6. Standardize host identity and retire inactive adapters only after verifying whether they run.

## Maintained launch boundary

The repository owns `scripts/agent-control/run_store.py`, imported without a data-format change from the maintained Mac Mini overnight-run helper. Its existing schema-2 snapshots, revisions and CLI remain compatible; focused validation helpers preserve the original error ordering and transition behavior. `launch.py` extends that store using decision and event records; it does not create a second scheduler. Historical stores and paused automations are not migrated or started automatically.

`WORKFLOW.md` starts `scripts/symphony-agent.sh`, which invokes the controller's maintained absolute launcher path. The sole scheduler supplies:

- `OVD_AGENT_RUN_STORE`: one canonical store shared by this project's dispatches;
- `OVD_AGENT_ASSIGNMENT_DIR`: controller-authored `<issue-id>.json` manifests;
- `OVD_AGENT_LAUNCHER`: absolute path to the maintained `scripts/agent-control/launch.py`.

Missing metadata fails before Codex starts. The Symphony adapter selects Astra medium for routine issue work and pins default instruction filenames and a 32 KiB discovery ceiling for this process only. The guard resolves the actual global and checkout `AGENTS.override.md`/`AGENTS.md` chain, skips empty files, checks its fingerprints and rejects truncation. Extra invoked skills must remain in the manifest. This follows [Codex instruction discovery](https://learn.chatgpt.com/docs/agent-configuration/agents-md). The adapter binds the issue ID and final workspace to the manifest, after branch preparation. Do not point a project at multiple stores: the ownership lock is shared by callers of the same canonical store, not a distributed lock across unrelated copies. An inaccessible host/store is unknown, never grounds for replacement dispatch.

The launcher controls process starts routed through it. It does **not** intercept desktop task creation/messages, app-owned goal continuations, or individual tool calls inside an admitted app-server. Repository code cannot change the desktop application's instruction injection. Direct desktop controllers must reconcile through the same assignment/result protocol before scheduling; this is an instruction-level obligation, not claimed programmatic interception. Existing tasks and paused background automations are not redirected by this change.

## Assignment protocol

Use the existing store's `init`, `add`, and `transition` commands to register bounded units. Then use:

```sh
python3 scripts/agent-control/launch.py policy --run "$store" --file policy.json
python3 scripts/agent-control/launch.py plan --run "$store" --assignment parent.json
python3 scripts/agent-control/launch.py launch --run "$store" --assignment assignment.json -- codex app-server
python3 scripts/agent-control/launch.py reconcile --run "$store" --assignment reconciled.json
python3 scripts/agent-control/launch.py finish --run "$store" --unit UNIT --result result.json
python3 scripts/agent-control/launch.py metrics --run "$store"
```

The `plan` command records proposed scope, not admitted dependency edges. It is required before a prerequisite referenced by another unit may start. A ready unit is atomically claimed as running before the launcher invokes a child. A second launch cannot replay that claim, even after a crash or failed observation. Resolve the live process and record a causal outcome before a new attempt. After admission, the launcher replaces itself with the child so the supervising scheduler retains the correct process ID and signal target. Child exit code zero is not verification.

Policy JSON records `revision`, `user_decision_revision`, nonempty `instructions` and `user_decisions` artifact lists. Every artifact has an absolute `path` and SHA-256 `sha256`. Preserve the actual user decision text and its source/task identity; never invent authorization from agent narration. A new decision or policy content needs a new revision. Required instruction files include the applicable global, repository, directory overrides and invoked adapters; their current bytes are checked. Record the manifest actually supplied by the launching harness in `loaded_instructions`. A caller's manifest proves checked files, not otherwise unobservable desktop context. If the loaded context is stale or unknown, reconcile it once and carry the current explicit user decision forward without resetting ownership or completed work.

An assignment contains:

- `unit_id`, `expected_revision`, stable `assignment_key`, `kind` (`implementation`, `review`, or `release`), and `issue_id` for Symphony;
- exact `owner_thread`, `host`, absolute `worktree`, input `source_revision` (Git HEAD), `policy_revision`, and `user_decision_revision`;
- `loaded_instructions`, `inputs` (artifact references, with meaningful roles), and nonempty `requirements` (artifact references with unique `id`);
- `dependencies`, exactly matching the unit's `depends_on` IDs; `review_scope` for review assignments; and `check_identity` for the required check definition;
- `actions`, limited to `source`, `test`, `review`, `tracker`, and `routine-build`.

`reconcile` updates only the active binding's policy revision, user-decision revision and instruction manifest, with an expected unit revision. It preserves owner, source inputs, acceptance scope, actions, live state and result history; it never starts another child. This permits a current direct user decision to cross a handoff without abandoning work. Scope/source changes require their own qualified unit.

The controller must list required schemas/contracts as inputs before implementation dispatch; the launcher cannot infer omitted requirements from prose. The manifest is controller-authored trusted scheduling data, not an authorization token supplied by a worker. Filesystem validation runs with that local controller's existing OS permissions and returns errors only to it; this CLI is not exposed as a remote path-inspection service. Worktree paths must be existing absolute directories and are resolved canonically to reject symlink ownership aliases. Fixed Git argument lists use the validated checkout as the process working directory. Protected operations remain subject to `AGENTS.md`; the launcher is not an OS security sandbox.

Commit tracked source changes before dispatch or acceptance. A result records `source_revision` at the verified output HEAD, `input_source_revision` when output differs from the admitted input HEAD, matching `check_identity`, an independent `verifier`, and nonempty hashed `artifacts`. `finish` requires the output commit to descend from the admitted input, binds that source chain and records completion in the existing store. That ancestry check occurs at acceptance on the owning checkout; later receipt consumption does not require the original host path to remain available. Valid terminal results are consumed without a child; an equivalent requesting unit receives a completed result with original verifier/provenance so its dependents can advance. Missing or changed artifacts are rejected, including prerequisite results when a parent starts. Materially new work uses a new bounded unit. Equivalent reviews are identified by source, concrete input/acceptance artifacts, scope and check definition, independent of renamed assignment or attempt labels.

## Evidence-bound dependency admission

A discovered defect becomes a prerequisite only after a bounded independent review proves its connection to the parent's named acceptance requirement. Record unrelated findings separately; a real defect is not automatically a release blocker. Neither a nonempty rationale nor a passing unrelated test proves relevance.

Each dependency names `unit_id`, `requirement_id`, and `evidence`: current hashed source/runtime evidence plus the exact acceptance artifact, with `kind` identifying each. Its `review` contains the completed guarded review `unit_id` and the accepted review receipt's `path` and `sha256`. The review must have been dispatched separately with scope `dependency:<parent-assignment-key>:<dependency-unit-id>`.

The receipt binds `parent_assignment_key`, `dependency` (`unit_id`, `deliverable`, input `head_sha`), parent `source_revision`, `requirement_id`, exact `evidence_sha256`, reviewer identity, `verdict` (`required` or `unrelated`), and a concrete causal `rationale`. Normal lifecycle revision changes do not change the dependency's scope. The reviewer must be a different owner from the parent implementer. The receipt must be an artifact in that review's accepted result. The launcher checks provenance and bindings; the independent reviewer owns the semantic judgment about the actual call path, runtime failure or acceptance violation.

Before launching a referenced prerequisite, the launcher checks its parent's proposal and relevance receipt. Before launching the parent, it additionally requires successful prerequisite completion. This order prevents executing an unsupported archive redesign merely because it was listed as a worker-release dependency. Keep the semantic review bounded to that causal question, not a recursive whole-project architecture review.

## Lifecycle projections and measurements

Keep one rolling Linear comment for a Linear-backed unit. Update it at start, material scope/blocker changes, validated PR readiness, merge and verified completion. Its Plan, Acceptance Criteria and Validation remain checklists; Artifacts and Complexity Report explain current evidence and risk. Complexity alone creates no new permission requirement under `AGENTS.md`; high-impact changes require its independent review.

Use `In Progress` while admitted work is active, `Blocked` for a causal blocker, `Backlog` for deferred work, `Human Review` only when current required verification and PR evidence are complete, and `Merging` when landing is authorized (including applicable standing authorization). Use `Done` only after verified acceptance, including any post-merge requirement. A release parent stays active until its release evidence is complete; source PR merges do not close it.

The `metrics` command derives guarded launches, unsupported dependency rejections, duplicate dispatch rejections, completed-result reuse, attempted reopening and elapsed time from launch to verified artifact from existing events. Its coverage explicitly excludes historical and direct desktop dispatch that produced no guarded events. Do not report missing history as zero failures, infer time saved, or create a dashboard to collect these measures.

Run `npm run test:agent-control-plane` for both the existing store suite and subprocess launch regressions. Cases include missing receipt schema, stale/conflicting policy, unsupported archive dependency before child dispatch, genuine release blocker, superseded recovery, completed JARVIS result, renamed equivalent review, concurrent ownership, changed source/input continuation and the actual Symphony shell entrypoint. Temporary fixtures contain no customer data and launch only a marker-writing fake child.
