#!/usr/bin/env bash
# Fetch --base and --head into a temp git repo for emit-verdict.
# Auth is a local http.extraheader Basic credential (x-access-token:TOKEN),
# never a Bearer header, never a token in the remote URL, and never printed.
# This script never enables xtrace and unsets git/curl trace variables that
# would log the header.
set +x
set -euo pipefail
unset GIT_TRACE GIT_TRACE_PACKET GIT_TRACE_PERFORMANCE GIT_TRACE_SETUP \
  GIT_CURL_VERBOSE GIT_TRACE_CURL GIT_TRACE_CURL_NO_DATA GIT_TRACE2 \
  GIT_TRACE2_EVENT GIT_TRACE2_PERF || true

REPO_RE='^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$'
SHA_RE='^[0-9a-f]{40}$'

die() {
  printf '%s\n' "claude-pr-review/fetch-emit-repo: $*" >&2
  exit 1
}

if [ -z "${GITHUB_TOKEN:-}" ]; then
  die "GITHUB_TOKEN is required"
fi
if [ -z "${REPOSITORY:-}" ] || [[ ! "$REPOSITORY" =~ $REPO_RE ]]; then
  die "REPOSITORY must be owner/repo"
fi
if [ -z "${BASE_SHA:-}" ] || [[ ! "$BASE_SHA" =~ $SHA_RE ]]; then
  die "BASE_SHA must be a 40-character lowercase commit SHA"
fi
if [ -z "${SHA:-}" ] || [[ ! "$SHA" =~ $SHA_RE ]]; then
  die "SHA must be a 40-character lowercase commit SHA"
fi

DEST="${DEST:-${RUNNER_TEMP:+$RUNNER_TEMP/emit}}"
if [ -z "${DEST}" ]; then
  die "DEST or RUNNER_TEMP is required"
fi

origin_url="https://github.com/${REPOSITORY}.git"
if [ -n "${FETCH_EMIT_ORIGIN:-}" ]; then
  case "$FETCH_EMIT_ORIGIN" in
    /*|file://*) origin_url="$FETCH_EMIT_ORIGIN" ;;
    *) die "FETCH_EMIT_ORIGIN must be a local path or file:// URL" ;;
  esac
fi

encode_basic() {
  # No line wraps: a broken header is silently ignored and git prompts for a username.
  if printf x | base64 -w0 >/dev/null 2>&1; then
    printf 'x-access-token:%s' "$GITHUB_TOKEN" | base64 -w0
  else
    printf 'x-access-token:%s' "$GITHUB_TOKEN" | base64 | tr -d '\n'
  fi
}

# Unscoped http.extraheader on this temp repo only, so a URL-key mismatch
# (missing path, :443, etc.) cannot drop the header. Unset before exit.
clear_auth() {
  git -C "$DEST" config --unset-all http.extraheader >/dev/null 2>&1 || true
  git -C "$DEST" config --unset-all http.https://github.com/.extraheader >/dev/null 2>&1 || true
}

mkdir -p "$DEST"
git -C "$DEST" init --quiet
git -C "$DEST" remote remove origin >/dev/null 2>&1 || true
git -C "$DEST" remote add origin "$origin_url"
trap clear_auth EXIT

git -C "$DEST" config --local http.extraheader "AUTHORIZATION: basic $(encode_basic)"

export GIT_TERMINAL_PROMPT=0
export GIT_ASKPASS=true
git -C "$DEST" fetch --quiet --depth=1 origin "$BASE_SHA" "$SHA"

depth=1
while ! git -C "$DEST" merge-base -- "$BASE_SHA" "$SHA" >/dev/null 2>&1; do
  if [ "$depth" -ge 1024 ]; then
    die "could not resolve merge-base of BASE_SHA and SHA after deepening"
  fi
  next=$((depth * 2))
  git -C "$DEST" fetch --quiet --deepen=$((next - depth)) origin
  depth=$next
done

git -C "$DEST" cat-file -e --end-of-options "${BASE_SHA}^{commit}"
git -C "$DEST" cat-file -e --end-of-options "${SHA}^{commit}"

# Drop the header before any later step uses this repo (emit-verdict, logs).
clear_auth
trap - EXIT
