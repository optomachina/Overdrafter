# OverDrafter agent contract

This file governs agent execution. Product docs hold intent; [the control plane](docs/agent-development-control-plane.md) details mechanics. Tool adapters may point here but may not create competing policy.

## Read what the task needs

Use the narrowest applicable source:

- product scope and sequencing: `PRD.md`, `PLAN.md`, and `ROADMAP.md`;
- service boundaries: `ARCHITECTURE.md`;
- acceptance and verification: `ACCEPTANCE_CRITERIA.md` and `TEST_STRATEGY.md`;
- specialized behavior: the closest maintained domain document;
- directory-specific checks: the closest `AGENTS.override.md`.

Verify repo identity if selection is ambiguous or before a consequential mutation. Do not read all docs for routine localized work.

## Standing development authorization

The repository owner (the human; "the owner" below) authorizes the recorded sole OverDrafter 1.0/JARVIS owner's scoped, reversible development without repeat approval. This covers inspection, isolated branches/worktrees, edits, local tests/fixtures, relevant fixes, commits/pushes, GitHub PR/Linear upkeep, automated review response, and merge after current-head hosted gates and actionable review findings pass.

Authorization survives continued goals, corrected attempts, replacement tasks, and recorded ownership transfers within these objectives. It supersedes earlier one-attempt, zero-retry, sealed-packet, and complexity-only approval stops for reversible development. A failed check is evidence; it does not revoke authority to diagnose and correct the bounded unit.

### Synthetic-fixture lane

The sole owner may create, repair, rerun, and remove exclusively owned disposable local fixtures from repository schema artifacts, synthetic records, and fixture-generated ephemeral credentials. Read [the fixture contract](docs/agent-development-control-plane.md#synthetic-development-fixtures) first; it defines isolation, resource ceilings, ownership, retry, and cleanup. Complexity alone never requires human approval.

## Protected actions

Obtain the owner's current exact authorization before:

- external email, chat, invitations, support requests, social posts, or other human/vendor communication;
- provider or customer-file operations, quote execution, checkout, or orders;
- production worker deployment, execution, or configuration, and hosted/production database changes;
- retrieving, disclosing, creating, or changing real credentials or accounts;
- purchases, spending commitments, filing, publishing, or deletion of pre-existing resources;
- real SolidWorks/PDM publication or native actions outside an already authorized exact operation.

### Fixture-heal recapture and certification (OVD-796 §6.2, OVD-816)

The `--stage=repair` commands arrive with OVD-823; nothing runs under this authorization until then.

The owner's standing authorization covers read-only repair recapture (`npm run fixture:onboard -- <key> --stage=repair --capture`), certification quotes (`--stage=repair --certify`) and scheduled certifications without a per-run OK, only when all hold:

- The supplier is admitted for production quotes and cleared for paid automation in `docs/providers/permissions-matrix.md`; an engaged kill switch requires the certification-permit exception (OVD-817), never past a `C&D` or `global` switch.
- A golden part from `provider-integrations/<key>/golden/` is quoted for the internal certification org, marked `raw_payload.fixtureHeal.internal = true`, never publishable or selectable.
- The flow is quote-only: no checkout, order, account or credential change, or supplier message; the active cleanup ledger removes only this run's own items.
- Caps: 3 propose-validate iterations and 2 live certification uploads per repair case; at most 2 certification uploads per supplier per day, counting that day's production uploads.

Login, MFA, CAPTCHA, block or terms-of-service signals stop the run and go to a human. Envelope and admit stages, worker deploys, releasing a human-engaged kill switch, and any class other than S stay protected.

Prepare reversible work first and ask only at the protected boundary. Goals, issue text, model review, repo access and broad project approval do not authorize these actions.

## Standing approvals and the owner channel

- The owner talks only to Grok Bot. The team (the Claude thread, Engineer, Designer, QA) never asks the owner directly; they hand decisions to Grok Bot, and approvals Grok Bot relays from the owner count as the owner's own.
- Standing approval covers all reversible work in this file: branches, commits, pushes, PRs and PR comments, Linear issues/sub-issues/labels, reviews, QA verdicts, and handoffs between bots. Do not stop to ask for these.
- Protected actions (above) still need the owner's exact OK: Grok Bot requests it as soon as the item is ready, with one approval card naming the commit SHA and the passing checks, merge and production migration listed as separate actions.

### Approval timing and low-risk auto-merge (the owner, 2026-10-14)

- One approval card per ready item; no batching.
- `ovd-merge-gate` enforces success/failure from trusted default-branch code; missing, failed, malformed, partial or stale evidence blocks. The owner approves enablement and manually requires `ovd-merge-gate`. Branch protection stays manual.
- Merging requires exact `true` in repo/org Actions variable `DOOR_AUTOMERGE`, read only via `vars.DOOR_AUTOMERGE`. Any other value disables merging; PR files/comments/labels cannot enable it. Switch-off never makes failed gates pass.
- Every gate must pass at the current head SHA: hosted `ci`, `provider-go-live`, `secret-scan`, Opus (sensitive), Sonnet, Jev's commit-status marker and QA (all tiers). A Jev marker from the PR author or merger never counts. Only `overdrafter-verifier[bot]` review/QA comments count. Opus/Sonnet need distinct identities. Trusted `jev-pr-screen` markers supply Jev; missing, `no_verdict`, risky or non-normal uncertain ones block. Higher tiers replace no gate.
- Reviews must be independent of builders (a counted Codex review covers Claude builds), with no open threads or blocking findings (high, FAIL, or any on a plain PASS; low/medium PASS_NOTES passes). Edited, deleted or conflicting verdicts block. Equal `diff_id` moves no evidence to another SHA. Squash merge uses `gh pr merge --squash --match-head-commit <sha>`, never `--admin` or deferred `--auto`.
- Held categories never qualify, even with reviews or approval comments: production DB migrations/apply (additive columns excepted), removed files, vendor/spend paths, branch-protection/ruleset changes, gate loosenings, Sonar safe marks, gate machinery and unclassified work. AGENTS.md, workflows and gate scripts/tests remain held. Protected operations need exact authorization; OVD-419 terminal ownership still applies.
- Other sensitive-list changes need every gate plus the owner's approval record for the head, except additive columns. Classification, full file coverage and held-content scans must succeed. Doors waive nothing; no labels change or production/apply authority is granted.
- Re-evaluate late CI/Jev via default-branch `workflow_dispatch`. New heads need fresh evidence. Rollback: `git revert` the squash commit. See [plan](docs/automerge-plan.md).

### Fixture-heal class S auto-merge (OVD-796 D8, OVD-816)

This is the owner's standing adapter OK for selector-only repairs and the only exception to the sensitive-paths rule above: pack paths match `provider_dispatch`; `docs/sensitive-paths.json` is not narrowed.

A fixture-repair PR auto-merges (squash) without an owner card only when all hold at the current head: hosted CI green, Jev screen not risky, independent Opus review with no open actionable findings, QA pass verdict, `heal-guard` CI classifies the diff as class `S` (OVD-796 §7), certification evidence meets §5.5 tolerances at both quantities with echo matched and cleanup verified, and every changed file matches:

<!-- fixture-heal-class-s:begin -->
- `provider-integrations/*/locators.v*.json`
- `provider-integrations/*/fixtures/locators.v*.html`
<!-- fixture-heal-class-s:end -->

Classes P, F, E, C and H, missing or failing `heal-guard`, or any other changed file go to the owner's approval card. Until `heal-guard` runs in hosted CI (OVD-823) and the eligibility check (OVD-845) reads its verdict, no PR qualifies.

Revoke by removing this subsection; once OVD-822 lands, setting `revoked_at` on the standing-approval row also revokes it. Rollback is `git revert` of the squash commit. Operator procedure: [fixture-heal runbook](docs/runbooks/fixture-heal.md).

## Sensitive paths (single shared list)

<<<<<<< HEAD
`docs/sensitive-paths.json` is the source of truth. Triage, the Jev PR screen and the merge gates read it only through `scripts/lib/sensitive-paths.mjs` (no copied globs); gates read the base checkout's copy. A Linear issue touching it routes to the Claude thread first (`architect_first`); a PR touching it gets Opus review whatever the Jev score. Globs use picomatch semantics, dotfiles included, case ignored. The list below must match the JSON exactly in both directions. Adding a glob is free; removing, narrowing or reclassifying one is gate_loosening. Its defining and applying files are infra_ci, so editing them is sensitive.
=======
`docs/sensitive-paths.json` is the source of truth. Triage, the Jev PR screen and the merge gates read it only through `scripts/lib/sensitive-paths.mjs` (no copied globs); gates read the base checkout's copy. A Linear issue touching it routes to the Claude thread first (`architect_first`); a PR touching it gets Opus review whatever the Jev score. Globs use picomatch semantics, dotfiles included, case ignored. The list below must match the JSON exactly in both directions (`scripts/validate-agent-contract.mjs`). Adding a glob is free; removing, narrowing or reclassifying one is gate_loosening. Its defining and applying files are infra_ci, so editing them is sensitive.
>>>>>>> origin/main

<!-- sensitive-paths:begin -->
- **schema** (database schema): `**/*.sql`, `supabase/config.toml`, `docs/migration-drafts/**`, `**/*.{pgsql,psql}`, `scripts/check-lock-order.mjs`
- **migrations** (migrations): `supabase/migrations/**`
- **auth** (auth, RLS, permissions, sessions): `**/*auth*{,/**}`, `**/{rls,*-rls,*_rls}*{,/**}`, `**/*.rls*{,/**}`, `**/*permission*{,/**}`, `**/*session*{,/**}`, `**/*,rls*{,/**}`, `scripts/run-supabase-policy-tests*`, `supabase/functions/job-archive-fallback/**`, `supabase/functions/create-project-fallback/**`, `supabase/functions/dev-login/**`, `supabase/functions/engineering-interpretation/**`, `supabase/functions/engineering-worker/**`, `supabase/functions/worker-wake/**`, `supabase/functions/engineering-worker-task/**`, `api/admin-operations.ts`, `server/admin-operations/**`
- **payments** (payments, pricing, billing): `**/*payment*{,/**}`, `**/*billing*{,/**}`, `**/*stripe*{,/**}`, `**/*pricing*{,/**}`, `**/*invoice*{,/**}`, `**/*checkout*{,/**}`, `**/*chec?out*{,/**}`
- **provider_dispatch** (provider dispatch): `**/*dispatch*{,/**}`, `worker/src/adapters/**`, `**/*provider-admission*{,/**}`, `**/*provider-upload*{,/**}`, `**/*providerAdmission*{,/**}`, `**/*providerUpload*{,/**}`, `**/*provider_admission*{,/**}`, `**/*provider_upload*{,/**}`, `**/*provider*{admission,upload}*{,/**}`, `**/*provider/{admission,upload}*{,/**}`, `**/*provider*/**/*{admission,upload}*{,/**}`, `**/*provider*{,/**}`, `**/*adapter*{,/**}`, `scripts/provider-kill*`
- **secrets** (secrets and env): `**/*secret*{,/**}`, `**/*credential*{,/**}`, `**/*.pem`, `**/*.key`, `**/keys/**`, `**/token{,s}.{json,yaml,yml,ts,js}`, `**/*vault*{,/**}`, `**/.env*`, `**/env.{ts,js,json}`, `**/.env*/**/*`, `worker/src/tools/vendorLogin*`, `worker/scripts/launchd/**`
- **infra_ci** (infra, CI): `.github/workflows/**`, `.github/actions/**`, `tools/guardrails/**`, `scripts/agent-instructions*`, `**/{infra,terraform,deploy,k8s,helm,ops}/**`, `**/*.tf`, `**/Dockerfile*`, `**/docker-compose*`, `**/{vercel.json,netlify.toml,fly.toml}`, `scripts/deploy*{,/**}`, `scripts/release*{,/**}`, `scripts/prod-backup*{,/**}`, `docs/sensitive-paths.json`, `AGENTS.md`, `scripts/lib/sensitive-paths*`, `scripts/lib/entry-point*`, `scripts/lib/fixed-binaries*`, `scripts/sensitive-paths*`, `scripts/fixtures/sensitive-paths/**`, `scripts/jev-pr-screen*`, `scripts/jev-client*`, `scripts/lib/jev-screen-marker*`, `scripts/validate-agent-contract*`, `docs/agent-graph/model-routing.yaml`, `scripts/model-routing-drift*`, `scripts/lib/jev-*`, `scripts/validate-pr-body.mjs`, `scripts/ephemeral-db-apply.mjs`, `scripts/run-supabase-policy-tests.mjs`, `scripts/provider-kill.mjs`, `scripts/staging-reset-guard.mjs`, `scripts/run-ovd*-production-*`, `**/*import-boundary*`, `**/*import-boundary*/**`, `**/*import-boundaries*{,/**}`, `**/*importboundary*{,/**}`, `**/*importboundaries*{,/**}`, `**/*import_boundary*{,/**}`, `**/*import_boundaries*{,/**}`, `server/design-graph/index.ts`, `server/jarvis/design-graph-port.ts`, `**/*.tfvars`, `**/*.Dockerfile`, `scripts/sensitive-class*`, `scripts/proof-check*`, `scripts/ovd-merge-gate*`, `scripts/approval-record*`, `scripts/verdict-schema*`, `scripts/emit-verdict*`, `scripts/agent-graph/built-by*`, `scripts/fixtures/agent-graph/model-routing*`, `scripts/preflight.sh`, `scripts/ci-job-selection*`, `scripts/ci-rerun-once.mjs`, `scripts/symphony-preflight.sh`, `scripts/symphony-agent.sh`, `scripts/validate-pr-body*`, `scripts/provider-enablement-detect.mjs`, `scripts/check-sourcing-worker-scope.mjs`, `scripts/extraction-gate-decision.mjs`, `scripts/verify-skill-drift.mjs`, `scripts/migration-drift.mjs`, `scripts/lint-security-definer.mjs`, `scripts/security-definer-baseline.json`, `scripts/check-rls-deny-coverage.mjs`, `scripts/rls-deny-baseline.json`, `scripts/lint-rls-new-tables*`, `scripts/rls-new-tables-baseline.json`, `scripts/supabase-target-guard.mjs`, `scripts/run-supabase-policy-tests*{,/**}`, `scripts/migration-timestamp*`, `scripts/free-quote-*`, `scripts/fixtures/free-quote-*`, `scripts/qualification/free-quote-*`, `scripts/generate-free-quote-fixtures*`, `scripts/native/**`, `scripts/native-{companion-inert-ci,first-loop-vitest,result-reader,storage-qualification}*`, `scripts/{verify-,}ovd420-*`, `scripts/ovd{462,510,518,520,527,561,570,576,577,591}-*`, `scripts/quote-selection-expiry-rehearsal.mjs`, `scripts/selection-publication-rehearsal.mjs`, `scripts/window-1/**`, `**/AGENTS.md`, `**/AGENTS.override.md`, `**/CLAUDE.md`, `**/CLAUDE.local.md`, `scripts/check-migration-immutability*`, `scripts/check-migration-function-collisions*`, `scripts/agent-control/**`, `scripts/api-request-quote.test.mjs`, `scripts/local-quote-test-target.mjs`, `scripts/catalog-parity-diff*`, `scripts/test-sourcing-intent.mjs`, `scripts/test-lane-contract*`, `scripts/test-reconcile-claim-fence.mjs`, `scripts/collect-ovd410-operational-envelope.mjs`, `scripts/default-deny-execution*`, `scripts/inventory-worktrees*`, `scripts/ovd419-{cloud-run-metadata-contract,cloud-run-task-contract,diagnostic-adapter,diagnostic-bindings,diagnostic-budget,diagnostic-manifest,digest-contract,failure-vocabulary,job-diagnostic}*`, `scripts/run-ovd419-final-digest-release*`, `scripts/prepare-sourcing-schema-restore*`, `scripts/provider-{check,kill,manifest,permissions-check,permissions-verify,readiness-doc,registry,sync}*`, `scripts/reviewed-envelope-check*`, `scripts/seed-dev*`, `scripts/stripe-catalog-setup*`, `scripts/verify-{migration-lineage,mobile-auth-build,public-assets,xometry-stable-egress}*`, `scripts/xometry-stable-egress-contract*`, `scripts/window2-packet*`, `**/WORKFLOW.md`, `scripts/symphony*{,/**}`, `scripts/vite-*`, `**/GEMINI.md`, `**/.codex/config*`, `**/.codex/hooks*{,/**}`, `**/.claude/settings*`, `**/.claude/hooks/**`, `**/.claude/rules/**`, `**/.claude/launch.json`, `**/.mcp.json`, `**/{.husky,.githooks,.git-hooks}/**`, `scripts/{hooks,git-hooks,githooks}/**`, `**/{lefthook,.lefthook}*`, `**/.pre-commit-config.yaml`, `scripts/qa-handoff/**`, `scripts/claude-pr-review/**`, `scripts/check-secret-paths*`, `scripts/check-cla*`, `scripts/verify-result-judge*{,/**}`, `scripts/qualify-ovd417-*`, `scripts/verify-ovd417-*`, `scripts/prepare-ovd373-schema-restore*`, `scripts/compare-ovd372-app-schema*`, `scripts/vendor-pr-serialization*`, `.github/workflows/vendor-pr-serialization.yml`, `**/.gitleaks.toml`, `**/.gitleaksignore`, `scripts/test-support/source-only-network-marker*`, `scripts/test-support/source-only-network.cjs`, `docs/agent-graph/**`, `docs/ci/gate-event-matrix.md`, `scripts/merge-queue-workflows*`, `scripts/validate-agent-graph*`
- **deps** (new dependencies): `**/package.json`, `**/{package-lock.json,npm-shrinkwrap.json,yarn.lock,pnpm-lock.yaml,bun.lockb,deno.lock}`, `**/requirements*.txt`, `**/{pyproject.toml,uv.lock,poetry.lock}`, `**/{Cargo.toml,Cargo.lock,go.mod,go.sum}`, `**/{bun.lock,Pipfile,Pipfile.lock,Gemfile,Gemfile.lock}`, `supabase/functions/deno.json`
<!-- sensitive-paths:end -->

Classify a new gate, safety or infra file in its PR. New files under scripts/, .github/{workflows,actions}/ and supabase/migrations/ must match a sensitive-path glob or the scripts/ allow-list at scripts/fixtures/sensitive-paths/non-sensitive-allowlist.json. Gate-workflow edits update docs/ci/gate-event-matrix.md.

## Ownership and durable state

Repository state and the controller's durable run store are authoritative. Plans, chat, Linear comments, heartbeats, and Markdown status pages are projections.

- One writer owns each mutable target; read-only reviewers may run in parallel.
- Record owner, host, worktree, branch, revision, completion, actions, verification, budget and failure family for nontrivial units.
- Use the guarded launcher/assignment protocol in `docs/agent-development-control-plane.md` before controlled dispatch; launch prerequisites only with evidence-bound dependency relevance. Reuse valid terminal results and equivalent review results.
- Only the controller changes scheduling state. A governor observes liveness and protected boundaries.
- Transfer ownership only at a durable checkpoint. Preserve unique commits, uncommitted work, live-process identity, and evidence.
- Never infer that a disconnected host stopped a process. Destructive cleanup remains protected.

## Issue and PR ownership

- Give each implementation issue one bounded, independently testable change and normally one main PR. Before implementation, confirm the change can meet source acceptance criteria; merging cannot complete issues with post-merge criteria remaining.
- A separate change or acceptance criterion gets its own child issue before a PR. Fix CodeRabbit, Opus and QA findings before merge. A follow-up is a new criterion, or a vendor-file split opened before either PR merges. After merge, reuse the issue only to repair the original criteria, and record why.
- Release-outcome parents coordinate qualification/live gates; never use their IDs for source-change PRs. Name the bounded child issue on new source PRs; preserve historical links.
- Aim for PRs of about 200 changed lines or fewer, excluding generated files, fixtures and lockfiles. Split larger work into stacked or sequential PRs, each independently reviewable and revertible. Feature-flag risky or user-visible behavior (default off) for early merge, activation or rollback without a revert. A PR over the guideline states why it cannot be split.
- Land a sensitive-path or CI-drift stack before it absorbs `main` (merge `main` parent-first; never rebase a reviewed one). One open PR at a time, drafts included, per vendor-adapter file (`worker/src/adapters/**`, `worker/src/tools/vendor*`); `vendor-pr-serialization` fails the newer.
- At final PR head, inspect Sonar issues, actual bot-review coverage and threads. Green quality gates, rate-limit notices, or stale reviews aren't evidence of no actionable findings; record the gap and disposition.

## Complexity and verification

Complexity guides evidence, not approval. Split independently testable High-complexity work; if indivisible and within standing authorization, continue with independent Astra xhigh review required before integration.

- Prefer the smallest change achieving the requested outcome without silent narrowing.
- Plan verification from the observable failures in [TEST_STRATEGY.md](TEST_STRATEGY.md#verification-planning); use its layered coverage and test-retirement criteria. Run targeted checks first; run the repo integration gate at the PR boundary.
- Material UI behavior needs real browser evidence. Database changes need migration, access-control, concurrency, and rollback verification. Native/CAD claims need real native evidence.
- Bind acceptance to the exact source revision, check definition, fixture/toolchain identity, owner, and timestamp.
- Never convert skipped, timed-out, filtered, blocked, or stale checks into passes. Unit tests must not use an unanchored digit LIKE or a real fsync. Cloud QA runs scripts/cloud-qa-boot.sh before the browser lane.

Independent review is required for cross-cutting architecture, security-sensitive boundaries, disputed evidence, repeated failure, and protected-operation packets. Review confidence never replaces deterministic checks.

## Preflight, repair budget, and review sizing

Run `npm run preflight` (`scripts/preflight.sh`: lint, typecheck, unit tests) before opening or updating a PR. CI calls the same script for those stages, so a local pass predicts the hosted result. Paste its stage lines into the PR.

- Triage: before any LLM, ovd-auto-triage asks jev (pinned jev-1.13.0, via scripts/jev-client.mjs) for route/tier; jev may only raise tiers; errors/low confidence require the conservative tier.
- Pools: heavy builds rotate across Codex, Claude Code and Cursor cloud agents by availability and budget; the dispatcher logs which pool it chose and why.
- One writer per PR owns every repair. Budget: 2 repair rounds across local and CI combined, each with all current failure logs at once, never check by check.
- Separate one-off infrastructure failures from code failures and structural CI failures per the [decision table](docs/agent-development-control-plane.md#failure-classes-and-recovery): `node scripts/ci-rerun-once.mjs` reruns infra once without a repair round; `cancelled` is never a pass; a repeated structural failure gets a bounded reliability change that keeps every check.
- After the budget, failing PRs become drafts with diagnostics comments: failing checks, log excerpts, each round's changes, and suspected cause. Do not weaken tests or checks to pass.
- Reviewer routing is owned by [model-routing.v2.yaml](scripts/fixtures/agent-graph/model-routing.v2.yaml) and enforced by [built-by.mjs](scripts/agent-graph/built-by.mjs); see [agent-pr-tags.md](docs/agent-pr-tags.md). A provider/customer-data PR also gets Opus review, whatever the Jev score. `docs/agent-graph/model-routing.yaml` is the source of truth for the Linear model labels (`model:opus`, `model:sonnet`, `model:codex`, `model:grok-overflow`) and the provider and model each routes to.
- Track cost per accepted PR and founder interventions: [agent-graph-metrics.md](docs/agent-graph-metrics.md).

## Merge gate and agent graph

[The draft graph](docs/agent-graph/graph.v1.yaml) owns the merge gate, verdict types, landing rules and agent routing, except reviewer routing, whose authoritative owners are above. This file owns approvals, the auto-merge allowlist and sensitive paths: it keeps the rules; the spec holds the structure. Gate loosening needs root agent countersign and the owner's OK.

## Completion and failure

Completion requires requested behavior, passing acceptance criteria and required current-revision verification, recorded artifacts, and no required action remaining. A draft, commit, PR, narrow test, or agent declaration alone is not completion.

At each checkpoint produce a durable artifact, verified state change, causal blocker, or bounded wait tied to a live handle. After 2 checkpoints without durable progress or 3 materially similar failures, stop only that unit; replan with stronger reasoning or independent review. Preserve accepted siblings.

Stop immediately for ownership collision, uncertain destructive target, possible secret exposure, unauthorized production/provider/customer scope, or evidence that the requested approach cannot satisfy product intent.

## Routing

Use a skill only when it materially improves the task:

- `linear-feature-scoper`: implementation-ready Linear decomposition;
- `verify-overdrafter` (`.agents/skills/verify-overdrafter/`): drive the real app to prove auth, quote and provider journeys;

Keep tool adapters thin; load procedures only when relevant. Astra medium: routine orchestration; high: difficult architecture/causal recovery; xhigh: independent high-impact review. The dispatcher selects model and effort.

Keep provider work behind `docs/provider-integration.md`, database releases behind the applicable runbook, and CAD work behind the engineering control-plane and native qualification documents. Product runtime retry rules do not automatically limit disposable development-test retries.
