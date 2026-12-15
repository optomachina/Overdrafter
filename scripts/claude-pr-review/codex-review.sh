#!/usr/bin/env bash
# Codex seat of claude-pr-review.yml: install the pinned @openai/codex CLI and
# run codex-review.mjs with it. Dormant (writes {} and exits 0) until the
# OPENAI_API_KEY repo secret exists. npm never sees the key, and nothing here
# prints it. Every failure leaves {} in OUT and exits 0.
#
# The step is read-only and has no network egress beyond the model API. Node
# gets the key on file descriptor 3 (OPENAI_API_KEY_FD), not in its
# environment; codex-review.mjs passes it only to the codex child, whose /proc
# entry still holds it. The compensating control for a prompt-injected read of
# the key is the output scrub in codex-review.mjs, which discards any review
# that contains it (fail closed).
set +x
set -euo pipefail

CODEX_VERSION="0.162.1"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT="${OUT:-${RUNNER_TEMP:?RUNNER_TEMP or OUT is required}/review-codex.json}"
export OUT

say() {
  printf '%s\n' "claude-pr-review/codex-review: $*"
}

umask 077
printf '{}\n' > "$OUT"

if [ -z "${OPENAI_API_KEY:-}" ]; then
  say "OPENAI_API_KEY is not set; the Codex seat is dormant"
  exit 0
fi

prefix="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/codex-cli-XXXXXX")"
if ! env -u OPENAI_API_KEY npm install --no-save --ignore-scripts --no-audit --no-fund \
  --prefix "$prefix" "@openai/codex@${CODEX_VERSION}"; then
  say "could not install @openai/codex@${CODEX_VERSION}; skipping the Codex seat"
  exit 0
fi

export CODEX_BIN="$prefix/node_modules/.bin/codex"
env -u OPENAI_API_KEY OPENAI_API_KEY_FD=3 node "$HERE/codex-review.mjs" 3<<<"$OPENAI_API_KEY" \
  || say "codex-review.mjs failed; skipping the Codex seat"
exit 0
