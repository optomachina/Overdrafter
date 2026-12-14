# Hosted Claude PR QA and review

GitHub Actions workflow `.github/workflows/claude-pr-review.yml` runs
independent QA and a separate code review on each Overdrafter PR, using
Blaine's Claude Pro/Max subscription (`CLAUDE_CODE_OAUTH_TOKEN` from
`claude setup-token`) rather than API billing. Sonnet is the default model;
Opus is used when `docs/sensitive-paths.json` (from the default branch)
matches a changed path.

## Why comments are posted as `overdrafter-verifier[bot]`

`ovd-merge-gate` only counts verdict comments from `overdrafter-verifier[bot]`.
A comment posted with `GITHUB_TOKEN` is authored by `github-actions[bot]`,
would not count, and would not even retrigger the gate (`GITHUB_TOKEN`
comments do not start `issue_comment` workflows). Trusting
`github-actions[bot]` would be a gate change (a loosening) and is not part of
this workflow.

Instead the job mints an installation token from the existing repo secret
`OVERDRAFTER_VERIFIER_APP_KEY` and variable `OVERDRAFTER_VERIFIER_APP_ID`,
then posts `overdrafter.verdict/v1` comments through
`scripts/emit-verdict.mjs`. Reviewer comments start with the Architect header
the gate requires; verifier ids are `cloud-qa`, `opus-reviewer` and
`sonnet-reviewer`.

The verifier App token is minted only in this job and is never passed to
`anthropics/claude-code-action`.

## Triggers

- `workflow_run` of `CI` (main path): a counted PASS needs a successful
  `ci.yml` or `verify.yml` run at the exact SHA.
- `pull_request_target` (`opened` / `synchronize` / `reopened` /
  `ready_for_review`): skipped while required checks are still pending, so
  Claude is not spent twice.
- `workflow_dispatch` with `pr`.

A `workflow_run` or dispatch waits up to 10 minutes (20 polls, 30 s apart) for the three
required checks, and stops waiting if the PR head moves. If they are still pending it skips
with a reason instead of spending Claude turns on a verdict that cannot be posted (a counted
verdict needs green checks and a `ci-run` evidence URL). The CI run that finishes the checks
starts its own `workflow_run`. If a required check from another workflow (`secret-scan`,
`provider-go-live`) finishes after the wait, nothing starts a review automatically: run
`gh workflow run claude-pr-review.yml -f pr=<n>` once the checks are green.

`pull_request_target` runs only if the repository's Actions policy allows that event for
this workflow; GitHub blocks it in public repositories by default since 2026-12-02 (every
run ends in `startup_failure` with no jobs). The `workflow_run` path does not depend on it.

Fork PRs and drafts are skipped. Concurrency cancels a superseded run for the
same PR. The workflow is not a required check: a missing secret skips with
exit 0.

`pull_request_target` and `workflow_run` always load this file and the trusted
scripts from the default branch, so those paths start using a change only after
it is merged. `workflow_dispatch` loads the workflow file from the dispatched
`--ref` and checks out that same commit for scripts, so a fix can be verified
with `gh workflow run claude-pr-review.yml --ref <branch> -f pr=<n>` before
merge.

## Reviewers

A PR that matches a sensitive path gets an Opus review, and `ovd-merge-gate` also needs a
distinct Sonnet review (`opus_not_pass`, `sonnet_not_pass`), so the job runs both seats on
the same prompt and posts `opus-reviewer` and `sonnet-reviewer` verdicts. Other PRs get
Sonnet only. A sensitive PR whose Built-by line names a Claude builder runs the second seat as a separate fresh-session Opus review instead of Sonnet (OVD-1276); it posts as `opus-reviewer-2` with its own `Reviewer-Run` id (`gha-<run id>-opus2`), and the gate accepts the two distinct fresh Opus passes in place of Opus plus Sonnet. The gate blocks on any entry in `findings` whatever its severity, so the
reviewer prompt asks for high and medium problems as findings and for low and info
observations as notes. A seat that returns nothing is logged; the other verdicts still post.

## One verdict per seat and head

`post-verdicts.mjs` posts at most one verdict per head SHA, role and verifier id
(`alreadyPosted`). One exception: if every earlier QA (`cloud-qa`) verdict at the head
recorded `readiness.checks` `pending` or `red`, and this run's CHECKS snapshot is green, QA
posts again. `ovd-merge-gate` counts only a QA verdict with green checks (`qa_not_pass`), so
without this a QA run that raced a CI re-run would need a new commit (PR #1137). A green or
unreadable earlier QA verdict still dedupes, so a head gets at most one green QA verdict.
The poster reads every page of PR comments, so a re-post past the first 100 still counts.
Reviewer seats always dedupe.

## Secrets and setup

Add one new repository secret (do not replace the verifier App key):

1. On a machine already signed in to Blaine's Claude account, run
   `claude setup-token`.
2. Paste the token as the repo secret `CLAUDE_CODE_OAUTH_TOKEN`
   (Settings → Secrets and variables → Actions).
3. After merge, dispatch this workflow against an open PR or wait for the
   next push / CI completion.

The token can expire; generate a fresh one with `claude setup-token` and
update the secret.

Already present, not changed by this PR:

- `OVERDRAFTER_VERIFIER_APP_KEY` (secret)
- `OVERDRAFTER_VERIFIER_APP_ID` (variable)

## What this does not do

- It does not loosen or edit `ovd-merge-gate`.
- It does not skip QA for `tier:low`. The mini runner did; the gate requires a
  QA PASS with green checks at every tier, so a skip would leave those PRs
  unmergeable.
- There is no Codex fallback. No OpenAI/Codex Actions secret exists in this
  repository, so a clean hosted path was not available.
- It never merges, never approves, never prints secret or env values, and
  never touches prod.
