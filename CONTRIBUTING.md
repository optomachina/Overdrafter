# Contributing to OverDrafter

Last updated: December 1, 2026

## Purpose

This document explains how to contribute to OverDrafter in a way that matches the repository’s intended workflow. It applies to both human contributors and coding agents.

## License and contributor agreement

OverDrafter is licensed under the GNU Affero General Public License, version 3
only. See `LICENSE`.

By contributing, you agree to the Individual Contributor License Agreement in
`CLA.md`. You keep ownership of your contribution. The agreement grants Blaine
Wilson a copyright and patent license, including the right to relicense the
project and to offer commercial licenses.

In each pull request, check the Contributor License Agreement box in the pull
request template, or include a `Signed-off-CLA: Your Name` line in the pull
request body. The repository owner and bot authors are exempt from the
automated check. The check is advisory and is not a required GitHub status
check.

## Read these first

Before starting nontrivial work, read:
- `PRD.md`
- `PLAN.md`
- `ROADMAP.md`
- `ARCHITECTURE.md`
- `TEST_STRATEGY.md`
- `ACCEPTANCE_CRITERIA.md`
- `AGENTS.md`

For work on the active 1.0 release, also read `docs/1-0-beta-runbook.md`. For
Founding Beta recruitment, operation, measurement, or reporting, also read
`docs/founding-beta-program.md`.

## Source-of-truth rules

Use this hierarchy:
1. `PRD.md`
2. `PLAN.md`
3. `ROADMAP.md`
4. `ARCHITECTURE.md`
5. `TEST_STRATEGY.md`
6. `ACCEPTANCE_CRITERIA.md`
7. specialized docs
8. `README.md`

Do not let a lower-priority doc silently override a higher-priority one.
`ROADMAP.md` precedence is limited to sequencing and classification; it cannot
weaken architecture, security, privacy, testing, acceptance, or implementation
constraints.

Deferred feature detail belongs in the Linear Product Portfolio & Future
Capability Index. Add a new idea there with evidence and one incubator route;
create an issue only after the promotion gate in `ROADMAP.md` passes.

## Before you start

For meaningful work:
- create an isolated branch or worktree
- understand the relevant subsystem before editing
- check whether the task affects product behavior, architecture, testing, or repo workflow
- identify which docs may need updates

Before you start editing, confirm you are in the real OverDrafter repo root.
Minimum check:
- `README.md` starts with `# OverDrafter`
- root contains `PRD.md`, `PLAN.md`, `AGENTS.md`, and `package.json`
- root contains `worker/` and `supabase/`

If that check fails, stop and correct the workspace instead of trying to interpret the ticket from the wrong repo.
If you are using Symphony, launch it against this repo's `WORKFLOW.md` and keep the repo-local
skills in `.codex/skills/` and `scripts/symphony-preflight.sh` in sync with that workflow.
Symphony issue runs must switch to an issue branch in the workspace hook before any edits; they
must not make implementation changes on `main`.

## Recurring workflows

Use `docs/recurring-workflows.md` as the concise operating guide for repeated issue motions.

- use the root docs for stable rules and policy
- use `WORKFLOW.md` for Symphony state and handoff rules
- use the repo-local skills in `.codex/skills/` for `pull`, `commit`, `push`, `linear`, and `land`
- do not rely on custom prompt snippets when the repo already documents the workflow locally

## Git requirements

Review tooling that computes `git patch-id --verbatim` (the OVD-851 verdict
tooling) needs git 2.39 or newer, and local and CI must use the same git
version and the same `.gitattributes`. See
`docs/review-tooling-git-requirements.md`.

Optional pre-push hook: `git config core.hooksPath scripts/git-hooks` turns on
`scripts/git-hooks/pre-push`, which runs a whitespace check, ESLint and the
affected `tsc` projects on the files a push changes. It is a quick local
warning; `npm run preflight` and CI still run the full checks.

## Package manager

- Use `npm` for both the repo root and the `worker/` package.
- Treat the committed `package-lock.json` files as authoritative.
- Do not introduce Bun, pnpm, or Yarn lockfiles unless the repo docs are intentionally changed first.

## Recommended branch naming

- `feature/...`
- `fix/...`
- `refactor/...`
- `docs/...`
- `spike/...`

Keep one focused problem per branch whenever practical.

## When to use a worktree

Use a worktree for:
- larger feature work
- risky refactors
- concurrent threads of work
- schema or migration changes
- any task where clean isolation is helpful

Skip a worktree only for small, clearly safe edits.

## Verification expectations

See `TEST_STRATEGY.md` for the full policy.
Use `docs/recurring-workflows.md` and `docs/debugging-workflows.md` when you need to map a change type to a verification lane or debugging setup.

Typical nontrivial change:
- run `npm run verify` before handoff
- use narrower commands early in the loop when helpful
- run broader verification for high-risk changes

Canonical local commands:
- repo gate: `npm run verify`
- root app loop: `npm run lint`, `npm run typecheck`, `npm run test`, `npm run build`
- worker loop: `npm run verify:worker` from repo root or `npm --prefix worker run verify`

Do not rely on “it compiles” as your only signal.

## Code review workflow

OverDrafter uses Codex as a review layer on top of the existing Linear and Symphony workflow.

- Linear remains the issue and status source of truth.
- Symphony remains the orchestration and planning layer.
- Codex CLI is the local implementation and pre-PR review tool.
- Codex GitHub review is the native GitHub PR review layer backed by your subscription.
- CI remains the automated verification layer.
- GitHub Actions should fan CI out into parallel lanes and keep a single aggregate `ci` gate as the protected required check.

Before opening a PR for nontrivial work:

1. run the relevant local verification commands
2. run Codex CLI `/review` against the working tree, commit, or base branch diff
3. address material findings or be ready to explain why a finding is not actionable
4. render the PR body from structured input with `npm run render:pr-body -- <path-to-json>`, create or update the PR with `--body-file`, and validate it with `gh pr view --json body --jq .body | npm run validate:pr-body -- --stdin`

After the PR opens:

- native GitHub Codex review should be treated as advisory review feedback
- `@codex review` can be used for a fresh manual pass after meaningful updates
- Codex review does not replace tests, CI, or human approval
- this repo does not use API-key Codex Actions for review or CI diagnosis

## Tests

General rules:
- bug fixes should add or update tests when practical
- behavior changes should include test evidence or explain why tests were omitted
- access control, async workflows, quote logic, and publication flows deserve extra care
- add TSDoc for shared exported utilities, worker orchestration helpers, repo scripts, and non-obvious domain helpers when the signature alone does not make intent clear
- do not add boilerplate docstrings to routine components or trivial helpers just to satisfy a quota

## Documentation updates

Update docs in the same change when you modify:
- product behavior
- workflow rules
- testing expectations
- architecture boundaries
- contributor/agent workflow

Likely docs to touch:
- `PRD.md`
- `PLAN.md`
- `ARCHITECTURE.md`
- `TEST_STRATEGY.md`
- `ACCEPTANCE_CRITERIA.md`
- `AGENTS.md`
- `README.md`

## Pull requests

Every meaningful PR should include:
- problem statement
- scope
- verification evidence
- tests added or updated
- migration notes where applicable
- rollback/risk notes where applicable
- docs updated or explicit reason none were needed
- a checked CLA agreement (or a `Signed-off-CLA` line), unless you are the repository owner or a bot
- a rendered PR body created from `npm run render:pr-body -- <path-to-json>` and applied with `gh pr create --body-file` or `gh pr edit --body-file`
- a PR body that passes `gh pr view --json body --jq .body | npm run validate:pr-body -- --stdin`

Use the repo PR template.

### PR size

- Aim for about 200 changed lines or fewer per PR (generated files, fixtures and lockfiles excluded).
- Split bigger changes into a sequence of small PRs that each pass CI and can be reverted alone.
- Put risky or user-visible behavior behind a feature flag that defaults off; turn it on in a separate, small change.
- If a PR has to exceed the guideline, say why in the scope section.

## What not to do

- do not mix unrelated work into one PR
- do not casually modify lockfiles or migrations
- do not change product behavior without checking source-of-truth docs
- do not leave verification implicit
- do not assume prior chat context is enough when the repo should hold the instruction

## High-risk areas

Be especially careful in:
- auth and access control
- workspace/project visibility boundaries
- internal vs client data separation
- file upload and reconciliation
- worker and async processing
- quote normalization and publication
- schema and migration history

## If you find drift

If docs, code, and behavior disagree:
- prefer the source-of-truth hierarchy
- correct the stale doc or flag the drift clearly
- do not paper over the inconsistency

## Required pre-push check and CI rerun cap

Before every push, run `bash scripts/pre-push.sh --body <file>` with the actual
PR body. This runs all preflight stages and the base-copy PR-body gate; no skip
flag is allowed. Full body validation warns only. Add `--verdict <file>` when
checking a verdict comment before posting; every verdict must match HEAD.

Use `node scripts/ci-rerun-once.mjs --pr <n> --sha <full-head-sha>` for the
one-rerun-per-SHA cap. It accepts only current-head infrastructure failures and
uses GitHub attempt counters shared across hosts. A capped rerun leaves the
check failing; fix code failures with a new commit. See
[the runbook](docs/runbooks/ci-reruns.md) for options and exit codes.

Part B (the optional ci.yml run_attempt summary step, card C1) is not built yet.
It must not use job-level `if:` or `continue-on-error`.
