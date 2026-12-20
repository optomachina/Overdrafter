# Gate event matrix

Update this document and `scripts/fixtures/sensitive-paths/gate-event-matrix.json` in the same pull request as any edit to a workflow under `.github/workflows/` that adds or removes `merge_group`, `issue_comment`, `pull_request_target`, or `push`. `scripts/validate-agent-contract.mjs` fails when the workflow, the JSON, and this document disagree.

The machine-readable rows live in the JSON. This page is the map of what each event is allowed to do. Week of 2026-10-26, these paths failed in production and were patched afterwards: `merge_group` (`#1005`, `secret-scan` was required and did not run on the queue), `issue_comment` writer cancels and secondary rate limits (`#972`, `#1007`, `#1009`), and `push` to `main` (`#1013`, vendor PR overlaps failed `main`). `#1010` then keyed required-check concurrency on the head sha so an unrelated `edited` event could not cancel them.

## Rules the check enforces

- Every workflow that triggers on `merge_group`, `issue_comment`, `pull_request_target`, or `push` has a row. Schedule-only workflows (for example `required-checks-rerun.yml`) do not.
- Every workflow writes `on:` as a block with two-space event keys. An inline `on: push` or `on: [push]`, a tab, another indent, no top-level `on:` at all, a `merge_group:` value other than a block, an inline map (`merge_group: { types: [checks_requested] }`) or an empty value (a bare key, `null` or `~`), or a nested `types:` list with an item at another indent or a line that is not an item, fails the check, because the check could not read its triggers and would otherwise treat it as having none. A leading UTF-8 BOM, CRLF line endings, trailing comments, and blank or comment lines between `types:` items are read normally.
- A row marked `required: true` matches `REQUIRED_CHECKS` in `scripts/merge-queue-workflows.test.mjs`. It declares `merge_group` types `checks_requested`, no `paths` filter, and concurrency keyed on `github.event.pull_request.head.sha`.
- `issue_comment` runs only through `commentFilterExpression()` in `scripts/ovd-merge-gate.mjs`. Relay, progress, and the sticky status comment start no job. Fixture: `scripts/fixtures/sensitive-paths/gate-issue-comments.json`.
- The merge-gate client retries a rate-limited 403 or 429 (`retry-after`, or a remaining quota of 0 within the wait cap) and does not retry any other 403. Fixture: `scripts/fixtures/sensitive-paths/gate-rate-limit.json`.
- `push: commit` tests the pushed commit and may fail `main`. `push: report-only` is the only push that may scan other open PRs (`--all`), and that step must pass `--report-only`. Open-PR overlap is not a defect of `main`.
- `merge_group` has no `paths` filter. `verify.yml` omits `types`; every other `merge_group` workflow lists `checks_requested`. Making `verify.yml` required means setting `types: [checks_requested]` in the same PR.

The authenticated browser job in `ci.yml` installs the worker, Poppler and Tesseract for the synthetic drawing journey. Before the shared suite, one browser test checks an empty loopback queue and waits for its own drawing. Only that invocation may use the global claim RPC. The shared tests continue to stage their own attempts. No long-running worker is started. Events, job selection and required checks are unchanged.

For `ci.yml`, pull requests select jobs from the merge-base diff; unknown paths, configuration or CI changes, and unavailable or empty diffs run every job. Push and merge-group runs always run every job. The aggregate accepts a skipped job only when selection explicitly omitted it. Report-only jobs remain report-only.

## Workflows

| Workflow | Events | Push | merge_group types | Required |
| --- | --- | --- | --- | --- |
| `.github/workflows/ci.yml` | pull_request, push, merge_group | commit | checks_requested | yes |
| `.github/workflows/claude-pr-review.yml` | pull_request_target, workflow_run, workflow_dispatch | | | |
| `.github/workflows/companion-artifact.yml` | pull_request, push | commit | | |
| `.github/workflows/companion-task.yml` | pull_request, push | commit | | |
| `.github/workflows/jev-pr-screen.yml` | pull_request_target, workflow_dispatch | | | |
| `.github/workflows/native-sql-proofs.yml` | pull_request, push, workflow_dispatch | commit | | |
| `.github/workflows/ovd-merge-gate.yml` | pull_request_target, issue_comment, workflow_dispatch, merge_group | | checks_requested | |
| `.github/workflows/pr-body-gate.yml` | pull_request, merge_group | | checks_requested | yes |
| `.github/workflows/proof-check.yml` | pull_request, merge_group | | checks_requested | |
| `.github/workflows/secret-scan.yml` | pull_request, merge_group | | checks_requested | yes |
| `.github/workflows/security-definer-lint.yml` | pull_request, merge_group | | checks_requested | |
| `.github/workflows/sensitive-class.yml` | pull_request, merge_group | | checks_requested | |
| `.github/workflows/stop-observer.yml` | pull_request, push | commit | | |
| `.github/workflows/vendor-pr-serialization.yml` | pull_request, merge_group, push, schedule | report-only | checks_requested | |
| `.github/workflows/verify.yml` | pull_request, merge_group | | (types omitted) | |

`claude-pr-review.yml` runs Opus plus a Sonnet seat on sensitive PRs and Sonnet alone on other PRs, except that a non-sensitive Claude-built PR gets one fresh-session Opus seat and no Sonnet seat, and a sensitive Claude-built PR gets Opus plus a second, separate fresh-session Opus seat in place of Sonnet (OVD-1276). The second Opus posts as `opus-reviewer-2` with `Reviewer-Run: gha-<run id>-opus2`, distinct from the first Opus seat, and `ovd-merge-gate` accepts the two distinct fresh Opus passes for that PR. That fresh Opus is the review `ovd-merge-gate` requires for it (`requiredReviewModels`); any other non-sensitive PR passes on Sonnet or Opus. The workflow does not run on body edits, so after a Built-by change from another builder to Claude, re-run it with `workflow_dispatch`.

On a PR whose Built-by families are all Claude, `claude-pr-review.yml` also runs a read-only Codex seat that posts `Architect review (codex)` as `codex-reviewer` (model family `codex`). It adds no event and no permission, it gets the `OPENAI_API_KEY` secret and no GitHub token, and it is dormant (writes `{}`, exits 0) until that secret exists. `ovd-merge-gate` uses a counted Codex PASS or PASS_NOTES only to excuse `reviewer_same_family` for the Claude reviewers of that PR; it fills no seat.

A `workflow_run` or `workflow_dispatch` run of `claude-pr-review.yml` posts nothing for a seat that already has a verdict at the head, except that QA posts again when every earlier QA verdict at that head recorded `readiness.checks` `pending` or `red` and the current CHECKS snapshot is green. `ovd-merge-gate` already takes the newest QA PASS for `checks_not_green` and any green QA for `qa_not_pass`, so that newer green verdict clears both without a new commit.

`ovd-merge-gate.yml` writes the queue check as a no-op success on `merge_group` and evaluates the pull request on `pull_request_target`, `issue_comment`, and `workflow_dispatch`. The queue job does not check out the merge group ref.

## iPhone Simulator

The optional `ios-simulator.yml` runs only on pull requests touching the iOS project or its check, from the same public repository. It adds no merge queue requirement. A standard macOS runner checks out the PR head with read-only contents access. The app uses loopback during testing. The log records the revision, Xcode version, simulator, passing XCTest count and unsigned Release simulator build. A skipped or missing job supplies no native evidence.

With Xcode 16 or later and an installed iOS 17+ iPhone Simulator, run `./ios/verify-simulator.sh` from the repository root. Pass an optional simulator UDID to select a specific iPhone. The script prints a temporary directory with the result bundle and summary. It does not archive, sign or distribute an app. TestFlight and real-device acceptance remain separate.
