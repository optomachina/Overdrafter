#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$SCRIPT_DIR"

# Live-adapter allow-list, session-secret names, and mount paths come from
# provider-integrations/provider-registry.v1.json via provider:sync.
# shellcheck source=generated/provider-secrets.sh
source "$SCRIPT_DIR/scripts/generated/provider-secrets.sh"

SERVICE_NAME="${SERVICE_NAME:-overdrafter-cad-worker}"
PROJECT_ID="${GOOGLE_CLOUD_PROJECT:-}"
REGION="${CLOUD_RUN_REGION:-us-west1}"
SUPABASE_URL="${SUPABASE_URL:-}"
OVERDRAFTER_DEPLOY_ENV="${OVERDRAFTER_DEPLOY_ENV:-}"
# Must match STAGING_SUPABASE_REF in server/operations/deploy-diagnostics.ts.
STAGING_SUPABASE_REF="ldmambwtksfvqdufhaam"
SUPABASE_SERVICE_ROLE_SECRET_NAME="${SUPABASE_SERVICE_ROLE_SECRET_NAME:-supabase-service-role-key}"
XOMETRY_STORAGE_STATE_SECRET_NAME="${XOMETRY_STORAGE_STATE_SECRET_NAME:-xometry-storage-state}"
XOMETRY_PROFILE_SNAPSHOT_BUCKET="${XOMETRY_PROFILE_SNAPSHOT_BUCKET:-}"
XOMETRY_PROFILE_SNAPSHOT_OBJECT="${XOMETRY_PROFILE_SNAPSHOT_OBJECT:-}"
XOMETRY_PROFILE_SNAPSHOT_MAX_BYTES="${XOMETRY_PROFILE_SNAPSHOT_MAX_BYTES:-268435456}"
OPENAI_API_KEY_SECRET_NAME="${OPENAI_API_KEY_SECRET_NAME:-}"
ANTHROPIC_API_KEY_SECRET_NAME="${ANTHROPIC_API_KEY_SECRET_NAME:-}"
# OVD-462 provider session lease (on by default; WORKER_PROVIDER_SESSION_LEASE=off
# opts out). Secret Manager name only; the key value never passes through here.
WORKER_PROVIDER_SESSION_NAMESPACE_KEY_SECRET_NAME="${WORKER_PROVIDER_SESSION_NAMESPACE_KEY_SECRET_NAME:-worker-provider-session-namespace-key}"
WORKER_PROVIDER_SESSION_LEASE="${WORKER_PROVIDER_SESSION_LEASE:-on}"
WORKER_MODE="${WORKER_MODE:-live}"
WORKER_LIVE_ADAPTERS="${WORKER_LIVE_ADAPTERS:-xometry}"
WORKER_POLL_INTERVAL_MS="${WORKER_POLL_INTERVAL_MS:-5000}"
if [[ -z "${WORKER_BUILD_VERSION:-}" ]]; then
  WORKER_BUILD_VERSION="$(git rev-parse --short HEAD 2>/dev/null || echo unknown)"
  if [[ "$WORKER_BUILD_VERSION" != "unknown" ]] && [[ -n "$(git status --porcelain --untracked-files=normal -- . 2>/dev/null)" ]]; then
    WORKER_BUILD_VERSION="${WORKER_BUILD_VERSION}-dirty"
  fi
fi
QUOTE_ARTIFACT_BUCKET="${QUOTE_ARTIFACT_BUCKET:-quote-artifacts}"
PLAYWRIGHT_HEADLESS="${PLAYWRIGHT_HEADLESS:-true}"
PLAYWRIGHT_CAPTURE_TRACE="${PLAYWRIGHT_CAPTURE_TRACE:-false}"
PLAYWRIGHT_BROWSER_TIMEOUT_MS="${PLAYWRIGHT_BROWSER_TIMEOUT_MS:-45000}"
# TODO(OVD-610): default to false (sandbox on) once a Cloud Run smoke proves
# sandboxed Chromium and Camoufox run as the non-root pwuser, and the pinned
# release-tuple contracts (scripts/ovd419-*, verify-xometry-stable-egress,
# configure-xometry-auth-probe-job) are updated with it. Until then the deploy
# default must match those contracts.
PLAYWRIGHT_DISABLE_SANDBOX="${PLAYWRIGHT_DISABLE_SANDBOX:-true}"
PLAYWRIGHT_DISABLE_DEV_SHM_USAGE="${PLAYWRIGHT_DISABLE_DEV_SHM_USAGE:-true}"
XOMETRY_BROWSER_ENGINE="${XOMETRY_BROWSER_ENGINE:-playwright}"
CLOUD_RUN_SERVICE_ACCOUNT="${CLOUD_RUN_SERVICE_ACCOUNT:-}"
# Defaults scale to zero: an idle worker is not billed. The Oct 29 min=1,
# always-on-CPU stopgap cost about $90 a month; see
# docs/runbooks/worker-scale-to-zero.md before overriding either default.
CLOUD_RUN_MIN_INSTANCES="${CLOUD_RUN_MIN_INSTANCES:-0}"
# on (default): the worker claims tasks only inside POST /drain (Cloud
# Scheduler), so the service runs with request-based CPU and scales to zero
# between drains. off restores the continuous poll loop with background CPU.
WORKER_DRAIN_ON_REQUEST="${WORKER_DRAIN_ON_REQUEST:-on}"
CLOUD_RUN_MAX_INSTANCES="${CLOUD_RUN_MAX_INSTANCES:-1}"
CLOUD_RUN_NETWORK="${CLOUD_RUN_NETWORK:-}"
CLOUD_RUN_SUBNET="${CLOUD_RUN_SUBNET:-}"
CLOUD_RUN_VPC_EGRESS="${CLOUD_RUN_VPC_EGRESS:-}"
GCLOUD_BIN="${GCLOUD_BIN:-gcloud}"

report_sanitized_gcloud_failure() {
  local diagnostic
  local primary_status
  local raw_diagnostic
  raw_diagnostic="$(< "$1")"
  primary_status=""

  if [[ "$raw_diagnostic" =~ (^|[^[:alnum:]_])(PERMISSION_DENIED|UNAUTHENTICATED|QUOTA_EXCEEDED|RATE_LIMIT_EXCEEDED|RESOURCE_EXHAUSTED|CONNECTION_ERROR|DEADLINE_EXCEEDED|NETWORK_ERROR|UNAVAILABLE|FAILED_PRECONDITION|INVALID_ARGUMENT|NOT_FOUND): ]]; then
    primary_status="${BASH_REMATCH[2]}"
  fi

  case "$primary_status" in
    "PERMISSION_DENIED"|"UNAUTHENTICATED")
      echo "Cloud CLI failure category: authentication or authorization." >&2
      return
      ;;
    "QUOTA_EXCEEDED"|"RATE_LIMIT_EXCEEDED"|"RESOURCE_EXHAUSTED")
      echo "Cloud CLI failure category: quota or rate limit." >&2
      return
      ;;
    "CONNECTION_ERROR"|"DEADLINE_EXCEEDED"|"NETWORK_ERROR"|"UNAVAILABLE")
      echo "Cloud CLI failure category: network or service availability." >&2
      return
      ;;
    "FAILED_PRECONDITION"|"INVALID_ARGUMENT"|"NOT_FOUND")
      echo "Cloud CLI failure category: resource or configuration." >&2
      return
      ;;
  esac

  diagnostic="$(printf '%s' "$raw_diagnostic" | LC_ALL=C tr '[:upper:]' '[:lower:]')"

  case "$diagnostic" in
    *"permission denied"*|*"not authenticated"*|*"authentication failed"*|*"credentials are invalid"*|*"invalid credentials"*|*"active account"*|*"auth login"*)
      echo "Cloud CLI failure category: authentication or authorization." >&2
      ;;
    *"quota exceeded"*|*"rate limit"*)
      echo "Cloud CLI failure category: quota or rate limit." >&2
      ;;
    *"timed out"*|*"network error"*|*"network failure"*|*"network timeout"*|*"network unreachable"*|*"connection error"*|*"connection failed"*|*"connection refused"*|*"connection reset"*|*"dns error"*|*"dns failure"*|*"service unavailable"*|*"temporarily unavailable"*)
      echo "Cloud CLI failure category: network or service availability." >&2
      ;;
    *"not found"*|*"does not exist"*|*"invalid argument"*|*"unknown project"*)
      echo "Cloud CLI failure category: resource or configuration." >&2
      ;;
    *)
      echo "Cloud CLI failure category: unclassified." >&2
      ;;
  esac
}

if [[ -z "$PROJECT_ID" ]]; then
  echo "GOOGLE_CLOUD_PROJECT is required."
  exit 1
fi

if [[ -z "$SUPABASE_URL" ]]; then
  echo "SUPABASE_URL is required."
  exit 1
fi

# OVD-838: a staging worker targets only the staging Supabase project, runs
# non-live, and binds only `-staging` names, so no production credential or
# supplier session reaches it. See docs/staging-env-wiring.md.
require_staging_name() {
  # $1 = variable name, $2 = value; empty is allowed only when $3 is "optional".
  if [[ -z "$2" && "${3:-}" == "optional" ]]; then
    return 0
  fi
  if [[ "$2" != ?*-staging ]]; then
    echo "A staging worker requires $1 to end in -staging."
    exit 1
  fi
}
if [[ "$OVERDRAFTER_DEPLOY_ENV" == "staging" ]]; then
  if [[ "$SUPABASE_URL" != "https://${STAGING_SUPABASE_REF}.supabase.co" ]]; then
    echo "A staging worker requires the staging Supabase URL."
    exit 1
  fi
  if [[ "$WORKER_MODE" == "live" ]]; then
    echo "A staging worker must not run live supplier dispatch; set WORKER_MODE=simulate."
    exit 1
  fi
  require_staging_name SERVICE_NAME "$SERVICE_NAME"
  require_staging_name SUPABASE_SERVICE_ROLE_SECRET_NAME "$SUPABASE_SERVICE_ROLE_SECRET_NAME"
  if [[ -n "$XOMETRY_PROFILE_SNAPSHOT_BUCKET" ]]; then
    require_staging_name XOMETRY_PROFILE_SNAPSHOT_BUCKET "$XOMETRY_PROFILE_SNAPSHOT_BUCKET"
  else
    # Bound as XOMETRY_STORAGE_STATE_JSON even in simulate mode; the default is the production secret.
    require_staging_name XOMETRY_STORAGE_STATE_SECRET_NAME "$XOMETRY_STORAGE_STATE_SECRET_NAME"
  fi
  require_staging_name FICTIV_STORAGE_STATE_SECRET_NAME "$FICTIV_STORAGE_STATE_SECRET_NAME" optional
  require_staging_name QUICKPARTS_STORAGE_STATE_SECRET_NAME "$QUICKPARTS_STORAGE_STATE_SECRET_NAME" optional
  require_staging_name WEERG_STORAGE_STATE_SECRET_NAME "$WEERG_STORAGE_STATE_SECRET_NAME" optional
  require_staging_name OPENAI_API_KEY_SECRET_NAME "$OPENAI_API_KEY_SECRET_NAME" optional
  require_staging_name ANTHROPIC_API_KEY_SECRET_NAME "$ANTHROPIC_API_KEY_SECRET_NAME" optional
  require_staging_name WORKER_PROVIDER_SESSION_NAMESPACE_KEY_SECRET_NAME "$WORKER_PROVIDER_SESSION_NAMESPACE_KEY_SECRET_NAME" optional
elif [[ -n "$OVERDRAFTER_DEPLOY_ENV" ]]; then
  echo "OVERDRAFTER_DEPLOY_ENV must be empty or staging."
  exit 1
elif [[ "$SUPABASE_URL" == *"${STAGING_SUPABASE_REF}"* ]]; then
  echo "The staging Supabase URL requires OVERDRAFTER_DEPLOY_ENV=staging."
  exit 1
fi

if ! [[ "$CLOUD_RUN_MIN_INSTANCES" =~ ^[0-9]+$ && "$CLOUD_RUN_MAX_INSTANCES" =~ ^[0-9]+$ ]]; then
  echo "CLOUD_RUN_MIN_INSTANCES and CLOUD_RUN_MAX_INSTANCES must be non-negative integers."
  exit 1
fi

if (( 10#$CLOUD_RUN_MAX_INSTANCES < 1 )); then
  echo "CLOUD_RUN_MAX_INSTANCES must be at least 1."
  exit 1
fi

if (( 10#$CLOUD_RUN_MIN_INSTANCES > 10#$CLOUD_RUN_MAX_INSTANCES )); then
  echo "CLOUD_RUN_MIN_INSTANCES cannot exceed CLOUD_RUN_MAX_INSTANCES."
  exit 1
fi

if { [[ -n "$XOMETRY_PROFILE_SNAPSHOT_BUCKET" ]] && [[ -z "$XOMETRY_PROFILE_SNAPSHOT_OBJECT" ]]; } ||
  { [[ -z "$XOMETRY_PROFILE_SNAPSHOT_BUCKET" ]] && [[ -n "$XOMETRY_PROFILE_SNAPSHOT_OBJECT" ]]; }; then
  echo "XOMETRY_PROFILE_SNAPSHOT_BUCKET and XOMETRY_PROFILE_SNAPSHOT_OBJECT must be configured together."
  exit 1
fi

# Production live adapters and required session-secret names come from the
# provider registry. Listing an adapter here never grants production authority.
provider_registry_parse_live_adapters
provider_registry_require_session_secrets

stable_egress_configured=false
if [[ -n "$CLOUD_RUN_NETWORK" || -n "$CLOUD_RUN_SUBNET" || -n "$CLOUD_RUN_VPC_EGRESS" ]]; then
  if [[ -z "$CLOUD_RUN_NETWORK" || -z "$CLOUD_RUN_SUBNET" || -z "$CLOUD_RUN_VPC_EGRESS" ]]; then
    echo "CLOUD_RUN_NETWORK, CLOUD_RUN_SUBNET, and CLOUD_RUN_VPC_EGRESS must be configured together."
    exit 1
  fi
  if [[ "$CLOUD_RUN_VPC_EGRESS" != "all-traffic" ]]; then
    echo "CLOUD_RUN_VPC_EGRESS must be all-traffic when stable egress is configured."
    exit 1
  fi
  # Must match STABLE_EGRESS_LIVE_ADAPTER_VALUES in
  # scripts/xometry-stable-egress-contract.mjs: required adapter, then the
  # enabled optional adapters in canonical registry order.
  stable_egress_canonical_adapters="$(provider_registry_stable_egress_canonical_adapters)"
  if [[ "$WORKER_MODE" != "live" || "$xometry_live_enabled" != "true" || "$WORKER_LIVE_ADAPTERS" != "$stable_egress_canonical_adapters" ]]; then
    provider_registry_stable_egress_restriction_message
    exit 1
  fi
  if [[ "$CLOUD_RUN_MIN_INSTANCES" != "0" || "$CLOUD_RUN_MAX_INSTANCES" != "1" ]]; then
    echo "Stable egress deployment requires min-instances=0 and max-instances=1."
    exit 1
  fi
  if [[ "$PLAYWRIGHT_CAPTURE_TRACE" != "false" ]]; then
    echo "Stable egress deployment requires browser trace capture to remain disabled."
    exit 1
  fi
  if [[ -z "$CLOUD_RUN_SERVICE_ACCOUNT" ]]; then
    echo "Stable egress deployment requires the governed Cloud Run service account."
    exit 1
  fi
  if [[ -z "$XOMETRY_PROFILE_SNAPSHOT_BUCKET" || -z "$XOMETRY_PROFILE_SNAPSHOT_OBJECT" ]]; then
    echo "Stable egress deployment requires the governed profile snapshot."
    exit 1
  fi
  if [[ "$XOMETRY_BROWSER_ENGINE" != "camoufox" ]]; then
    echo "Stable egress deployment requires the Camoufox browser identity."
    exit 1
  fi
  stable_egress_configured=true
fi

if [[ "$PROJECT_ID" == "overdrafter-worker-9133" && "$SERVICE_NAME" == "overdrafter-cad-worker" ]]; then
  if [[ "$stable_egress_configured" != "true" ]]; then
    echo "The production Xometry worker requires the explicit stable-egress tuple."
    exit 1
  fi
  if [[
    "$REGION" != "us-west1" ||
    "$CLOUD_RUN_NETWORK" != "overdrafter-xometry-egress" ||
    "$CLOUD_RUN_SUBNET" != "overdrafter-xometry-egress-us-west1" ||
    "$CLOUD_RUN_SERVICE_ACCOUNT" != "overdrafter-worker-runner@overdrafter-worker-9133.iam.gserviceaccount.com"
  ]]; then
    echo "The production Xometry worker stable-egress identity is invalid."
    exit 1
  fi
fi

SNAPSHOT_BUCKET_PREFLIGHT_SCRIPT="$SCRIPT_DIR/../scripts/verify-snapshot-bucket-controls.mjs"
if [[ -n "$XOMETRY_PROFILE_SNAPSHOT_BUCKET" ]]; then
  if ! command -v node >/dev/null 2>&1; then
    echo "node is required to run the snapshot bucket control preflight."
    exit 1
  fi
  if ! [[ -f "$SNAPSHOT_BUCKET_PREFLIGHT_SCRIPT" ]]; then
    echo "Snapshot bucket control preflight script is missing: $SNAPSHOT_BUCKET_PREFLIGHT_SCRIPT"
    exit 1
  fi

  GCLOUD_PREFLIGHT_STDERR_FILE="$(mktemp "${TMPDIR:-/tmp}/overdrafter-gcloud-preflight.XXXXXX")"
  cleanup_gcloud_preflight_stderr() {
    rm -f "$GCLOUD_PREFLIGHT_STDERR_FILE"
  }
  trap cleanup_gcloud_preflight_stderr EXIT

  if ! TARGET_PROJECT_NUMBER="$("$GCLOUD_BIN" projects describe "$PROJECT_ID" --format='value(projectNumber)' 2>"$GCLOUD_PREFLIGHT_STDERR_FILE")"; then
    report_sanitized_gcloud_failure "$GCLOUD_PREFLIGHT_STDERR_FILE"
    echo "Target project number could not be resolved; refusing to deploy snapshot mode." >&2
    exit 1
  fi
  if ! [[ "$TARGET_PROJECT_NUMBER" =~ ^[1-9][0-9]*$ ]]; then
    echo "Target project number is invalid; refusing to deploy snapshot mode." >&2
    exit 1
  fi

  echo "Verifying snapshot bucket ownership and controls (public access prevention, uniform bucket-level access, versioning, lifecycle)..."
  : > "$GCLOUD_PREFLIGHT_STDERR_FILE"
  if "$GCLOUD_BIN" storage buckets describe "gs://$XOMETRY_PROFILE_SNAPSHOT_BUCKET" \
      --project "$PROJECT_ID" \
      --raw \
      --format='json(projectNumber,iamConfiguration.publicAccessPrevention,iamConfiguration.uniformBucketLevelAccess.enabled,versioning.enabled,lifecycle)' \
      2>"$GCLOUD_PREFLIGHT_STDERR_FILE" \
      | node "$SNAPSHOT_BUCKET_PREFLIGHT_SCRIPT" --expected-project-number "$TARGET_PROJECT_NUMBER"; then
    :
  else
    PREFLIGHT_PIPELINE_STATUSES=("${PIPESTATUS[@]}")
    if (( PREFLIGHT_PIPELINE_STATUSES[0] != 0 )); then
      report_sanitized_gcloud_failure "$GCLOUD_PREFLIGHT_STDERR_FILE"
    fi
    echo "Snapshot bucket control preflight failed; refusing to deploy snapshot mode." >&2
    exit 1
  fi

  cleanup_gcloud_preflight_stderr
  trap - EXIT
fi

env_vars=(
  "SUPABASE_URL=${SUPABASE_URL}"
  "WORKER_MODE=${WORKER_MODE}"
  "WORKER_LIVE_ADAPTERS=${WORKER_LIVE_ADAPTERS}"
  "WORKER_NAME=${SERVICE_NAME}"
  "WORKER_POLL_INTERVAL_MS=${WORKER_POLL_INTERVAL_MS}"
  "WORKER_BUILD_VERSION=${WORKER_BUILD_VERSION}"
  "WORKER_HTTP_HOST=0.0.0.0"
  "WORKER_TEMP_DIR=/root/.cache/overdrafter-worker"
  "QUOTE_ARTIFACT_BUCKET=${QUOTE_ARTIFACT_BUCKET}"
  "PLAYWRIGHT_HEADLESS=${PLAYWRIGHT_HEADLESS}"
  "PLAYWRIGHT_CAPTURE_TRACE=${PLAYWRIGHT_CAPTURE_TRACE}"
  "PLAYWRIGHT_BROWSER_TIMEOUT_MS=${PLAYWRIGHT_BROWSER_TIMEOUT_MS}"
  "PLAYWRIGHT_DISABLE_SANDBOX=${PLAYWRIGHT_DISABLE_SANDBOX}"
  "PLAYWRIGHT_DISABLE_DEV_SHM_USAGE=${PLAYWRIGHT_DISABLE_DEV_SHM_USAGE}"
  "XOMETRY_BROWSER_ENGINE=${XOMETRY_BROWSER_ENGINE}"
)

secret_vars=(
  "SUPABASE_SERVICE_ROLE_KEY=${SUPABASE_SERVICE_ROLE_SECRET_NAME}:latest"
)
remove_secret_vars=()

if [[ -n "$XOMETRY_PROFILE_SNAPSHOT_BUCKET" ]]; then
  env_vars+=(
    "XOMETRY_PROFILE_SNAPSHOT_BUCKET=${XOMETRY_PROFILE_SNAPSHOT_BUCKET}"
    "XOMETRY_PROFILE_SNAPSHOT_OBJECT=${XOMETRY_PROFILE_SNAPSHOT_OBJECT}"
    "XOMETRY_PROFILE_SNAPSHOT_MAX_BYTES=${XOMETRY_PROFILE_SNAPSHOT_MAX_BYTES}"
  )
  remove_secret_vars+=("XOMETRY_STORAGE_STATE_JSON")
else
  secret_vars+=("XOMETRY_STORAGE_STATE_JSON=${XOMETRY_STORAGE_STATE_SECRET_NAME}:latest")
fi

if [[ -n "$OPENAI_API_KEY_SECRET_NAME" ]]; then
  secret_vars+=("OPENAI_API_KEY=${OPENAI_API_KEY_SECRET_NAME}:latest")
else
  remove_secret_vars+=("OPENAI_API_KEY")
fi

if [[ -n "$ANTHROPIC_API_KEY_SECRET_NAME" ]]; then
  secret_vars+=("ANTHROPIC_API_KEY=${ANTHROPIC_API_KEY_SECRET_NAME}:latest")
else
  remove_secret_vars+=("ANTHROPIC_API_KEY")
fi

provider_registry_apply_session_secrets

# OVD-462: the lease flag is only deployed together with its namespace key.
if [[ -n "$WORKER_PROVIDER_SESSION_LEASE" && "$WORKER_PROVIDER_SESSION_LEASE" != "on" && "$WORKER_PROVIDER_SESSION_LEASE" != "off" ]]; then
  echo "WORKER_PROVIDER_SESSION_LEASE must be on or off." >&2
  exit 1
fi
if [[ "$WORKER_PROVIDER_SESSION_LEASE" == "on" && -z "$WORKER_PROVIDER_SESSION_NAMESPACE_KEY_SECRET_NAME" ]]; then
  echo "WORKER_PROVIDER_SESSION_LEASE=on requires WORKER_PROVIDER_SESSION_NAMESPACE_KEY_SECRET_NAME." >&2
  exit 1
fi
if [[ -n "$WORKER_PROVIDER_SESSION_NAMESPACE_KEY_SECRET_NAME" ]]; then
  secret_vars+=("WORKER_PROVIDER_SESSION_NAMESPACE_KEY=${WORKER_PROVIDER_SESSION_NAMESPACE_KEY_SECRET_NAME}:latest")
fi
if [[ -n "$WORKER_PROVIDER_SESSION_LEASE" ]]; then
  env_vars+=("WORKER_PROVIDER_SESSION_LEASE=${WORKER_PROVIDER_SESSION_LEASE}")
fi

cloud_run_concurrency=1
cloud_run_cpu_flag=--no-cpu-throttling
case "$WORKER_DRAIN_ON_REQUEST" in
  off) ;;
  on)
    env_vars+=("WORKER_DRAIN_ON_REQUEST=on")
    # A drain holds its request open, so CPU is allocated for the whole drain.
    # Concurrency above 1 lets an overlapping wake join the running drain.
    cloud_run_concurrency=4
    cloud_run_cpu_flag=--cpu-throttling
    ;;
  *)
    echo "WORKER_DRAIN_ON_REQUEST must be on or off." >&2
    exit 1
    ;;
esac

if (( ${#vendor_storage_state_paths[@]} > 0 )); then
  env_vars+=("QUOTE_VENDOR_STORAGE_STATE_PATHS={$(IFS=,; echo "${vendor_storage_state_paths[*]}")}")
fi

# Customer drawing extraction must never inherit a previously configured
# OpenRouter credential from the Cloud Run service.
remove_secret_vars+=("OPENROUTER_API_KEY")

# gcloud splits --set-env-vars on commas, so a multi-adapter list needs its
# alternate-delimiter form. Single-adapter deploys keep the plain form.
set_env_vars_arg="$(IFS=,; echo "${env_vars[*]}")"
if [[ "$WORKER_LIVE_ADAPTERS" == *","* ]]; then
  for assignment in "${env_vars[@]}"; do
    if [[ "$assignment" == *"@"* ]]; then
      echo "Environment values may not contain @ when WORKER_LIVE_ADAPTERS lists several adapters."
      exit 1
    fi
  done
  set_env_vars_arg="^@^$(IFS=@; echo "${env_vars[*]}")"
fi

deploy_cmd=(
  "$GCLOUD_BIN" run deploy "$SERVICE_NAME"
  --project "$PROJECT_ID"
  --region "$REGION"
  --source .
  --execution-environment gen2
  --min-instances "$CLOUD_RUN_MIN_INSTANCES"
  --max-instances "$CLOUD_RUN_MAX_INSTANCES"
  --concurrency "$cloud_run_concurrency"
  --cpu 2
  --memory 2Gi
  --timeout 3600
  "$cloud_run_cpu_flag"
  --no-allow-unauthenticated
  --set-env-vars "$set_env_vars_arg"
  --update-secrets "$(IFS=,; echo "${secret_vars[*]}")"
)

if [[ -n "$CLOUD_RUN_SERVICE_ACCOUNT" ]]; then
  deploy_cmd+=(--service-account "$CLOUD_RUN_SERVICE_ACCOUNT")
fi

if [[ "$stable_egress_configured" == "true" ]]; then
  deploy_cmd+=(
    --network "$CLOUD_RUN_NETWORK"
    --subnet "$CLOUD_RUN_SUBNET"
    --vpc-egress "$CLOUD_RUN_VPC_EGRESS"
  )
fi

if (( ${#remove_secret_vars[@]} > 0 )); then
  deploy_cmd+=(--remove-secrets "$(IFS=,; echo "${remove_secret_vars[*]}")")
fi

printf 'Deploying %s to project %s in %s\n' "$SERVICE_NAME" "$PROJECT_ID" "$REGION"
"${deploy_cmd[@]}"
