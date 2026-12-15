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
the gate requires; verifier ids are `cloud-qa`, `opus-reviewer`,
`sonnet-reviewer`, `opus-reviewer-2` and `codex-reviewer`.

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
Sonnet only. A sensitive PR whose Built-by line names a Claude builder runs the second seat as a separate fresh-session Opus review instead of Sonnet (OVD-1276); it posts as `opus-reviewer-2` with its own `Reviewer-Run` id (`gha-<run id>-opus2`), and the gate accepts the two distinct fresh Opus passes in place of Opus plus Sonnet. The gate counts a PASS_NOTES
that carries only low or medium findings and notes as a pass, and blocks on a high finding or
high note, a FAIL or `CHANGES_REQUIRED`, or a plain PASS that carries findings. So the reviewer
prompt asks for problems that must change before merge as high findings with
`CHANGES_REQUIRED`, and lets PASS_NOTES carry non-blocking low and medium findings and notes.
`parse.mjs` promotes a passing seat to `CHANGES_REQUIRED` only when a finding is high. A seat
that returns nothing is logged; the other verdicts still post.

## Codex seat (cross-family review of Claude-built PRs)

When every Built-by family is `claude` (`prepare.mjs` output `codex_seat`), the job also runs a
Codex review after the Claude seats: `codex-review.sh` installs the pinned `@openai/codex`
(0.162.1) and `codex-review.mjs` runs `codex exec` read-only (sandbox `read-only`, web search off, ephemeral, no
user config or rules) in the PR head checkout, with the same review prompt plus the base...head
diff from the emit repo, and the seat schema (`seat.schema.json`, made strict for the OpenAI
API). It writes `$RUNNER_TEMP/review-codex.json` (`{}` when unavailable), and the post step
posts it as `Architect review (codex) @ <sha>` with verifier id `codex-reviewer` and model
family `codex`, deduped per head like the other seats. A Codex-built or mixed build keeps its
Claude review only.

The seat is dormant until a repository secret named `OPENAI_API_KEY` exists: without it the
script writes `{}` and exits 0, and nothing is posted. The secret is passed only to that step
(and only to the `codex` process, as `CODEX_API_KEY`); the Claude steps never see it and the
Codex step gets no GitHub or verifier App token. The step has `continue-on-error`, so a Codex
failure never blocks the Claude verdicts.

The step is read-only and has no network egress beyond the model API. `codex-review.sh` hands
the key to Node on a file descriptor (`OPENAI_API_KEY_FD`) rather than in its environment, and
`codex-review.mjs` reads it once and deletes both names from its own environment, so only the
`codex` child holds the key (its `/proc` entry still does). Because the review reads untrusted
PR content, a prompt-injected command could still try to read the key and echo it into the
review. The compensating control is an output scrub: when any string in the saved seat or the
raw last message contains the key (plain, reversed, hex, base64 or base64url) or an `sk-`
style token, the whole output is discarded and `{}` is written (fail closed), with only a
generic log line.

Seat findings follow the same rules as the Claude seats: a seat that answered plain `PASS` but
listed any finding posts `CHANGES_REQUIRED`; `PASS_NOTES` with only low/medium findings
passes, and a high finding blocks. A high finding, or one with a missing or unknown severity,
whose file is missing, `n/a` or unsafe cannot be posted as a finding, so it blocks the seat
through a high note instead of being dropped. Unplaceable low/medium/info findings are dropped.

In `ovd-merge-gate` a counted Codex PASS or PASS_NOTES at the exact head, on a Claude-only build,
excuses only `reviewer_same_family` for the Claude reviewers; the Opus and Sonnet seat rules
are unchanged. A Codex `CHANGES_REQUIRED` blocks like any reviewer FAIL. A Codex review run on
a box (outside this workflow) is advisory only: only `overdrafter-verifier[bot]` verdicts count,
and that App's key exists only in GitHub secrets.

### Residual risk

The Codex seat runs an LLM agent over the PR head with the model API key held by the codex process. The step is read-only, has no network egress beyond the model API, and only runs for same-repo, non-fork PRs, whose authors already have write access. The key reaches only that step. The output scrub (exact and encoded forms of the key, and sk-style tokens) is a compensating control; it cannot catch a key that is split across fields. Adding the `OPENAI_API_KEY` secret is therefore an owner decision: use a key with a low spend cap, and rotate it if a review ever looks odd. The codex install is version-pinned with `--ignore-scripts` but is not hash-verified.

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

Optional: add `OPENAI_API_KEY` (an OpenAI API key) to turn on the Codex seat.

Already present, not changed by this PR:

- `OVERDRAFTER_VERIFIER_APP_KEY` (secret)
- `OVERDRAFTER_VERIFIER_APP_ID` (variable)

## What this does not do

- It does not change the `ovd-merge-gate` seat rules (see the Codex seat above for the one
  same-family exception).
- It does not skip QA for `tier:low`. The mini runner did; the gate requires a
  QA PASS with green checks at every tier, so a skip would leave those PRs
  unmergeable.
- The Codex seat is no fallback for a Claude seat: it fills no seat, and it stays dormant
  until the `OPENAI_API_KEY` secret is added.
- It never merges, never approves, never prints secret or env values, and
  never touches prod.
