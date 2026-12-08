# `pull_request_target` on a public repository

Since 2026-12-02 GitHub Actions blocks `pull_request_target` by default in public
repositories unless an Actions event policy allows it. A blocked run ends in
`startup_failure` with zero jobs and the generic text "This run likely failed because of
a workflow file issue". No workflow file is wrong.

## What it broke here

Every `pull_request_target` run of these workflows failed to start from 2026-12-03:

- `ovd-merge-gate.yml`: no gate check on a new push, so the gate was only re-evaluated by
  a verdict comment or a manual dispatch.
- `jev-pr-screen.yml`: no `jev-screen` marker, so `jev_not_pass`.
- `claude-pr-review.yml`: its `pull_request_target` leg never ran. Its `workflow_run`
  leg (the main path) is unaffected.

## How to tell

```bash
gh run list --workflow ovd-merge-gate.yml --json event,conclusion,createdAt \
  -q '.[]|select(.event=="pull_request_target")|[.conclusion,.createdAt]|@tsv' | head
gh api repos/optomachina/Overdrafter/actions/runs/<run id>/jobs -q .total_count   # 0
```

## Fix: one scoped repository policy

The policy allows the event for the two workflows that only read the PR as data (they
check out the default branch, never the PR head, and run no PR code). Every other
workflow stays under GitHub's default.

`allowed_events` is an allow-list for the matching workflows, not an exception for one
extra event, so it must name every event those workflows already use, or the policy would
stop them: `ovd-merge-gate.yml` uses `pull_request_target`, `issue_comment`,
`workflow_dispatch` and `merge_group`; `jev-pr-screen.yml` uses `pull_request_target` and
`workflow_dispatch`. One policy with the union is enough, because a workflow cannot be
started by an event it does not declare.

```bash
gh api -X POST repos/optomachina/Overdrafter/actions/policies \
  -H "Accept: application/vnd.github+json" -H "X-GitHub-Api-Version: 2026-03-10" \
  --input - <<'JSON'
{
  "name": "Allow pull_request_target for the trusted gate workflows",
  "enforcement": "active",
  "conditions": {
    "workflow_path": {
      "include": [".github/workflows/ovd-merge-gate.yml", ".github/workflows/jev-pr-screen.yml"],
      "exclude": []
    }
  },
  "rules": [{ "type": "restrict_action_events", "parameters": { "allowed_events": ["pull_request_target", "issue_comment", "workflow_dispatch", "merge_group"] } }]
}
JSON
```

Changing this policy is a repository settings change and needs Blaine's approval. Do not
add a workflow to the `include` list unless it never checks out or executes PR code.

## Prove it

Open a disposable docs-only PR, wait for `OVD merge gate` and `Jev PR screen` to reach a
job on `pull_request_target`, then close the PR unmerged.

