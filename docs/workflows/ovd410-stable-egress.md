# OVD-410 Stable Xometry Egress

Last updated: August 28, 2026

This workflow provisions and verifies the single cost-governed outbound path
owned by `OVD-410`. It does not authorize Xometry login, profile rotation,
snapshot replacement, authentication-Job execution, CAD upload, quote creation,
ordering, or the separate `OVD-408` production release.

As verified on August 28, 2026, the fixed resources below exist, the isolated
OVD-410 runtime and authentication Job share the same fixed all-traffic path,
and the sanitized live verifier passes. The governed recovery ceremony completed
revocation, deletion of old generations, exact-runtime reauthentication and cold
relaunch, offline export, recovery-host teardown, generation-zero reseeding, and
narrow worker-access restoration. Two distinct one-task, zero-retry probes from
fresh instances then authenticated the dashboard without interaction, file
selection, mutation, or profile persistence. The snapshot generation remained
unchanged, no execution or temporary recovery residue remained, and an
independent audit passed. This acceptance did not promote the combined OVD-408
worker or authorize upload, quote, order, rollout, or billing actions.

## Fixed production contract

| Resource                     | Required value                                                                 |
| ---------------------------- | ------------------------------------------------------------------------------ |
| Project                      | `overdrafter-worker-9133`                                                      |
| Region                       | `us-west1`                                                                     |
| Network                      | `overdrafter-xometry-egress`                                                   |
| Subnet                       | `overdrafter-xometry-egress-us-west1`                                          |
| Subnet range                 | `10.81.0.0/26`                                                                 |
| Reserved address             | `overdrafter-xometry-egress-ip`                                                |
| Reserved-address resource ID | `7266654960671511103`                                                          |
| Router                       | `overdrafter-xometry-egress-router`                                            |
| Public NAT                   | `overdrafter-xometry-egress-nat`                                               |
| Worker service               | `overdrafter-cad-worker`                                                       |
| Authentication Job           | `overdrafter-xometry-auth-probe`                                               |
| Runtime service account      | `overdrafter-worker-runner@overdrafter-worker-9133.iam.gserviceaccount.com`    |
| Temporary recovery VM        | `overdrafter-xometry-auth-recovery` in `us-west1-b`                            |
| Recovery service account     | `overdrafter-xometry-recovery@overdrafter-worker-9133.iam.gserviceaccount.com` |
| Recovery firewall rule       | `overdrafter-xometry-auth-recovery-iap`                                        |
| Recovery image repository    | `cloud-run-source-deploy` (`roles/artifactregistry.reader` only)               |
| Temporary access API         | `iap.googleapis.com` (restored to disabled after teardown)                     |

The `/26` custom subnet is the smallest supported Direct VPC egress range. The
subnet has Private Google Access enabled. Public NAT covers only that subnet,
uses exactly one manually reserved Premium IPv4 address, and records errors
only. Never paste the raw address into Linear, application logs, screenshots,
or ordinary evidence.

## Mandatory containment preflight

Before any change:

1. Confirm the `OVD-410` High-complexity and cloud-cost override is recorded.
2. Confirm billing self-service and every commercial rollout control are off
   using [Commercial Rollout Controls](commercial-rollout-controls.md).
3. Confirm zero queued or running vendor tasks and no active Cloud Run Job
   execution.
4. Record the current service revision, Job configuration, snapshot generation
   and size, and service/Job/project public-IAM result. Before initial
   provisioning, record the absence of VPC annotations. After provisioning,
   require the exact fixed network, subnet, and all-traffic annotations instead;
   absence is then rollback state, not a passing preflight. Do not record
   environment values, account identifiers, profile data, or a raw address.
5. Confirm the installed Google Cloud CLI exposes `--network`, `--subnet`, and
   `--vpc-egress` for `gcloud run jobs deploy`, plus Cloud Run service
   `describe` and `replace`. The configuration-only service helper uses a
   sanitized manifest because the installed service-update command does not
   expose the Direct VPC flags.

Stop if any containment check fails or the network state differs from the phase
being performed. Do not enable rollout to test networking.

## Provision the cost-bearing path

Create only the fixed resources above. Every command is intentionally explicit;
the ordinary worker deployment script never creates or deletes infrastructure.

```bash
gcloud services enable compute.googleapis.com \
  --project overdrafter-worker-9133

gcloud services enable cloudresourcemanager.googleapis.com \
  --project overdrafter-worker-9133

gcloud services enable networkconnectivity.googleapis.com \
  --project overdrafter-worker-9133

gcloud compute networks create overdrafter-xometry-egress \
  --project overdrafter-worker-9133 \
  --subnet-mode=custom \
  --bgp-routing-mode=regional

gcloud compute networks subnets create overdrafter-xometry-egress-us-west1 \
  --project overdrafter-worker-9133 \
  --region us-west1 \
  --network overdrafter-xometry-egress \
  --range 10.81.0.0/26 \
  --enable-private-ip-google-access

gcloud compute addresses create overdrafter-xometry-egress-ip \
  --project overdrafter-worker-9133 \
  --region us-west1 \
  --network-tier PREMIUM

gcloud compute routers create overdrafter-xometry-egress-router \
  --project overdrafter-worker-9133 \
  --region us-west1 \
  --network overdrafter-xometry-egress

gcloud compute routers nats create overdrafter-xometry-egress-nat \
  --project overdrafter-worker-9133 \
  --region us-west1 \
  --router overdrafter-xometry-egress-router \
  --nat-custom-subnet-ip-ranges overdrafter-xometry-egress-us-west1:ALL \
  --nat-external-ip-pool overdrafter-xometry-egress-ip \
  --enable-logging \
  --log-filter ERRORS_ONLY
```

If any named resource already exists, stop and inspect it. Do not adopt, mutate,
or replace an existing resource merely because its name matches.

## Bind without shipping unrelated worker code

The configuration-only service script preserves the currently deployed image;
it does not build from the working tree and therefore does not deploy the
separately gated `OVD-408` worker revision. The Job script resolves and preserves
its currently deployed image, updates configuration, and never uses
`--execute-now`. Both replacement manifests retain Cloud Run's `resourceVersion`
so a stale service or Job update fails instead of overwriting a concurrent
deployment. Both helpers reject any target outside the checked-in production
contract, and any post-dispatch client failure is an ambiguous outcome that
requires the read-only verifier before retry.

```bash
GOOGLE_CLOUD_PROJECT=overdrafter-worker-9133 \
CLOUD_RUN_REGION=us-west1 \
CLOUD_RUN_SERVICE_ACCOUNT=overdrafter-worker-runner@overdrafter-worker-9133.iam.gserviceaccount.com \
CLOUD_RUN_NETWORK=overdrafter-xometry-egress \
CLOUD_RUN_SUBNET=overdrafter-xometry-egress-us-west1 \
CLOUD_RUN_VPC_EGRESS=all-traffic \
XOMETRY_PROFILE_SNAPSHOT_BUCKET=<current-private-snapshot-bucket> \
XOMETRY_PROFILE_SNAPSHOT_OBJECT=<current-profile-snapshot-object> \
worker/scripts/configure-xometry-auth-probe-job.sh

GOOGLE_CLOUD_PROJECT=overdrafter-worker-9133 \
CLOUD_RUN_REGION=us-west1 \
CLOUD_RUN_SERVICE_ACCOUNT=overdrafter-worker-runner@overdrafter-worker-9133.iam.gserviceaccount.com \
CLOUD_RUN_NETWORK=overdrafter-xometry-egress \
CLOUD_RUN_SUBNET=overdrafter-xometry-egress-us-west1 \
CLOUD_RUN_VPC_EGRESS=all-traffic \
node scripts/configure-xometry-worker-egress.mjs
```

The worker update explicitly preserves `WORKER_MODE=live`,
`WORKER_LIVE_ADAPTERS=xometry`, trace capture off, scale-to-zero, max instances
one, and the current capacity mode. That mode is either always-on CPU with
concurrency one, or request-based CPU with concurrency four when the service
container sets `WORKER_DRAIN_ON_REQUEST=on` exactly, as a literal value and
not from a secret. Any other pairing fails
closed. The verifier admits the drain-mode pairing on the same condition. The
synthetic full-Service contract derives drain mode from the same literal flag
in the validated container environment; because that contract is closed, it
rejects a present flag that is duplicated, secret-sourced or not exactly `on`. The Job update pins the bounded no-upload command,
replaces its environment with the Camoufox snapshot allowlist, clears secret
bindings, and preserves one task, parallelism one, zero retries, and the worker
service account. Resolve the existing snapshot identifiers in a protected
operator session; do not paste their values into ordinary evidence.

## Read-only verification

Run the verifier before any profile or provider operation:

```bash
GOOGLE_CLOUD_PROJECT=overdrafter-worker-9133 \
CLOUD_RUN_REGION=us-west1 \
CLOUD_RUN_SERVICE_ACCOUNT=overdrafter-worker-runner@overdrafter-worker-9133.iam.gserviceaccount.com \
CLOUD_RUN_NETWORK=overdrafter-xometry-egress \
CLOUD_RUN_SUBNET=overdrafter-xometry-egress-us-west1 \
CLOUD_RUN_SUBNET_RANGE=10.81.0.0/26 \
CLOUD_RUN_ROUTER=overdrafter-xometry-egress-router \
CLOUD_RUN_NAT=overdrafter-xometry-egress-nat \
CLOUD_RUN_NAT_ADDRESS=overdrafter-xometry-egress-ip \
CLOUD_RUN_NAT_ADDRESS_ID=7266654960671511103 \
npm run verify:xometry-egress
```

The verifier reads only bounded Cloud Run, service/Job/project IAM, VPC, subnet,
route, router, NAT, mapping, address, and completed-Job metadata. It proves the
ready revision receives all traffic, the service and Job retain the same
immutable image and snapshot/browser identity, the governed address resource
is in use, no competing route or active execution is present, and the fixed
regional `/26` IPv4-only subnet contract holds. It emits stable control codes,
not resource values or the raw address. A pass proves configuration only; it
does not prove that Xometry binds the authenticated session to source network
identity.

The configuration verifier does not inspect executable code inside the shared
image. The August 23, 2026 retained image predated the current no-upload probe
contract, and the later merged worker/probe runtime contained separately gated
OVD-408 modules while production lacked their migrations and reconciliation RPC.
Neither image was eligible for the final OVD-410 proof. The accepted recovery
and probes instead used a separately built and qualified clean pre-OVD-408 image
containing only the current probe lifecycle repair and stable-egress deployment
guard. Its deployed digest was independently bound to the recovery and both
probe executions. Keep rollout disabled and work quiescent until OVD-419's
qualified migration-first release restores the complete merged worker to both
governed resources. Do not treat a shared image as proof of the executable
contract unless its deployed digest is inspected for the intended bounded
contents.

A source deployment creates a temporary Direct VPC/NAT mapping while Cloud Run
starts and validates the new revision, even with minimum instances set to zero.
The ordinary verifier must fail closed until that mapping drains. On August 23,
2026, the deployment mapping drained about fifteen minutes after revision
creation. When exactly one mapping is the verifier's only failure, the
CLI reports pending NAT quiescence and continues to block provider-facing
execution. Direct VPC mappings can be returned without a Compute instance name;
an empty string is therefore a valid name field for this count-only gate, while
a missing or non-string field remains malformed. The mapping alone proves
neither an active instance nor a completed
scale-down, and it is not by itself evidence of a failed deployment or a
rollback trigger. Observe only the sanitized mapping count; do not force a
second revision, scale mutation, or rollback to accelerate teardown. Rerun the
full verifier once after the count reaches zero. Malformed mapping metadata,
more than one mapping, or any additional failure code remains a control failure
and requires incident review before continuing.

After a pass, recheck every rollout and billing control, zero queued/running
work, snapshot generation and size, private invocation, service scaling, Job
retry controls, and the retained image identity. A verifier pass alone does not
authorize provider work; the applicable issue and action gates still control it.

Every top-level `probe_failed` result must include an allowlisted
`failureStage`. The stage may identify only configuration, snapshot restore,
browser launch, bounded-probe setup, guard setup or verification, network
activation, navigation/inspection, operation timeout, network re-isolation,
context cleanup, or unknown. Never emit caught errors, paths, profile metadata,
provider content, or raw browser diagnostics. A generic failure from an older
deployed image is containment evidence only and is not sufficient to choose a
repair or authorize another retry.

For snapshot-restore failures, `snapshotRestore` adds a fixed `phase` and
allowlisted `reason`. Phases distinguish profile locking, runtime credentials,
object metadata, generation-pinned download/body reading, archive validation,
local filesystem work, extraction, manifest/identity validation, cleanup and
restore postconditions. Reasons retain known snapshot validation and filesystem
codes; all other errors become `unknown`. No error messages, causes, status
bodies, resource identifiers or session data are serialized. A phase records
where the failure occurred, not its proven root cause. Cleanup failures may
replace an earlier failure under the existing restore semantics and are labeled
as cleanup. Failure remains `probe_failed`, exits unsuccessfully and never
permits a retry or bypasses any restore validation. Synthetic regression tests
exercise these diagnostics without production credentials or profile data.

For navigation/inspection failures, `navigationOrInspection` adds a fixed
`subStage` (`goto`, `inspection` or `fingerprint`) and a closed `cause`
(`timeout`, `navigation_aborted`, `context_destroyed`, `net_error` or `other`).
The `fingerprint` sub-stage covers the whole tail after classification, including building the result.
The cause is derived from the browser error's name and first message line and
never carries that text, URLs or page content. `timeout` means a browser
deadline expired; a network-level timeout code is `net_error`. The guarded cold
relaunch prints the same two values on its fixed error line. Like a restore
phase, they record where and how the step failed, not its proven root cause.

## Exact-runtime recovery through the fixed path

The earlier local recovery container proved the production image and the fixed
Cloud NAT deployment proved the network path, but those two independent facts
do not prove that an interactive login used the fixed source network. OVD-410's
provider proof therefore requires one short-lived private Compute Engine host
on the exact governed subnet. The host runs the immutable worker image without
an external address and uses an IAP-only SSH tunnel for the localhost display.
Its dedicated service account can only pull from the worker Artifact Registry
repository; it cannot read or write the profile bucket, invoke Cloud Run, or
access Supabase.

Creating the service account, repository binding, firewall rule, VM, or logging
in to Xometry is a separately authorized, cost-bearing operation. Do not run
this section under a general deployment or probe approval. Before provisioning,
repeat the mandatory containment preflight, require the temporary resources to
be absent, and resolve the retained immutable image without printing it. Run
all blocks in this section from the same dedicated operator shell so the
recorded preflight state remains available; a missing variable must stop the
ceremony rather than be reconstructed from memory:

```bash
set -euo pipefail

OVD410_WORKER_IMAGE="$(gcloud run services describe overdrafter-cad-worker \
  --project overdrafter-worker-9133 \
  --region us-west1 \
  --format='value(spec.template.spec.containers[0].image)')"

printf '%s' "$OVD410_WORKER_IMAGE" \
  | grep -Eq '^.+@sha256:[0-9a-f]{64}$'

if gcloud compute instances describe overdrafter-xometry-auth-recovery \
  --project overdrafter-worker-9133 \
  --zone us-west1-b >/dev/null 2>&1; then
  echo "Recovery VM already exists; stop and inspect." >&2
  exit 1
fi

if gcloud iam service-accounts describe \
  overdrafter-xometry-recovery@overdrafter-worker-9133.iam.gserviceaccount.com \
  --project overdrafter-worker-9133 >/dev/null 2>&1; then
  echo "Recovery identity already exists; stop and inspect." >&2
  exit 1
fi

if gcloud compute firewall-rules describe \
  overdrafter-xometry-auth-recovery-iap \
  --project overdrafter-worker-9133 >/dev/null 2>&1; then
  echo "Recovery firewall already exists; stop and inspect." >&2
  exit 1
fi

OVD410_IAP_STATE="$(gcloud services list \
  --enabled \
  --project overdrafter-worker-9133 \
  --filter='config.name=iap.googleapis.com' \
  --format='value(config.name)')"
test -z "$OVD410_IAP_STATE"
OVD410_IAP_INITIAL_STATE='DISABLED'
export OVD410_IAP_INITIAL_STATE
unset OVD410_IAP_STATE

OVD410_RECOVERY_MEMBER='serviceAccount:overdrafter-xometry-recovery@overdrafter-worker-9133.iam.gserviceaccount.com'
gcloud artifacts repositories get-iam-policy cloud-run-source-deploy \
  --project overdrafter-worker-9133 \
  --location us-west1 \
  --format=json \
  | jq -e --arg member "$OVD410_RECOVERY_MEMBER" \
    '[.bindings[]? | select(.members[]? == $member)] | length == 0' >/dev/null

# Resolve the separately authorized operator without printing the account. The
# exact operator must not already hold Token Creator on the worker identity.
OVD410_OPERATOR_ACCOUNT="$(gcloud config get-value account 2>/dev/null)"
printf '%s' "$OVD410_OPERATOR_ACCOUNT" \
  | grep -Eq '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
OVD410_OPERATOR_MEMBER="user:$OVD410_OPERATOR_ACCOUNT"
export OVD410_OPERATOR_ACCOUNT OVD410_OPERATOR_MEMBER
gcloud iam service-accounts get-iam-policy \
  overdrafter-worker-runner@overdrafter-worker-9133.iam.gserviceaccount.com \
  --project overdrafter-worker-9133 \
  --format=json \
  | jq -e --arg member "$OVD410_OPERATOR_MEMBER" \
    '[.bindings[]? | select(.role == "roles/iam.serviceAccountTokenCreator") | .members[]? | select(. == $member)] | length == 0' \
    >/dev/null
```

Provision only the fixed recovery identities. If the service account or
firewall rule already exists, stop instead of adopting it. The current Ubuntu
LTS host installs only Docker and the localhost display bridge; the browser,
Camoufox assets, application code, and every dashboard classifier come from the
exact retained worker image. The host uses a Standard `n2-standard-2`
machine because E2 Standard VMs cannot select the required `TERMINATE`
maintenance policy and Spot capacity can be reclaimed during owner-controlled
login. The host disables automatic restart and is still deleted immediately
after verified transfer.

`OVD420_RECOVERY_EGRESS_POLICY_FILE` must be the separately reviewed exact-
hostname policy for this recovery attempt. OVD-420 supplies and tests the
enforcement mechanism but does not guess the production hostname inventory;
OVD-410 owns that qualification. Keep the reviewed production policy
uncommitted. The checked-in control validates it and derives the canonical
SHA-256 in the protected operator environment before any cloud resource is
created; carry that digest forward as
`OVD420_RECOVERY_EGRESS_POLICY_SHA256` rather than deriving trust from instance
metadata.

Before entering the block below, set
`OVD410_NO_INDEPENDENT_IAP_USE_CONFIRMED=TRUE` only when the project owner has
provided the current session-specific confirmation or the standing pre-beta
confirmation remains valid. The ceremony-level trap is armed before IAP is
enabled and remains the controlling compensation boundary until the teardown
helper has completed its independent residue readbacks. It also owns any local
credential archive created later, so do not replace or clear this trap in the
dedicated operator shell.

```bash
set -euo pipefail

require_ovd410_classifier_tty() {
  if [[ ! -t 0 ]]; then
    printf '%s\n' 'classifier-local-tty=fail' >&2
    return 1
  fi
  printf '%s\n' 'classifier-local-tty=pass'
}
require_ovd410_classifier_tty

: "${OVD420_RECOVERY_EGRESS_POLICY_FILE:?set the reviewed policy JSON path}"
test -f "$OVD420_RECOVERY_EGRESS_POLICY_FILE"
OVD420_RECOVERY_EGRESS_POLICY_SHA256="$(
  scripts/ovd420-recovery-egress-control.sh validate \
    "$OVD420_RECOVERY_EGRESS_POLICY_FILE"
)"
printf '%s' "$OVD420_RECOVERY_EGRESS_POLICY_SHA256" \
  | grep -Eq '^[0-9a-f]{64}$'
export OVD420_RECOVERY_EGRESS_POLICY_SHA256

test "${OVD410_IAP_INITIAL_STATE:?recorded by the containment preflight}" = 'DISABLED'
: "${OVD410_NO_INDEPENDENT_IAP_USE_CONFIRMED:?set TRUE only after current owner confirmation}"
test "$OVD410_NO_INDEPENDENT_IAP_USE_CONFIRMED" = 'TRUE'
export OVD410_IAP_INITIAL_STATE OVD410_NO_INDEPENDENT_IAP_USE_CONFIRMED

OVD410_RECOVERY_TEARDOWN_REQUIRED='TRUE'
OVD410_LOCAL_ARCHIVE_CLEANUP_REQUIRED='FALSE'
OVD410_LOCAL_ARCHIVE_DELETION_ALLOWED='FALSE'
OVD410_LOCAL_DIR=''

ovd410_operator_file_mode() {
  local target="$1"
  local mode=''
  if mode="$(stat -f '%Lp' -- "$target" 2>/dev/null)" &&
     [[ "$mode" =~ ^[0-7]{3,4}$ ]]; then
    printf '%s\n' "$mode"
    return 0
  fi
  stat -c '%a' -- "$target" 2>/dev/null
}

validate_ovd410_local_archive_parent() {
  local parent_mode=''
  local parent_path=''
  [[ "$OVD410_LOCAL_DIR" =~ ^/[A-Za-z0-9._/-]+$ ]] || return 1
  [[ "$OVD410_LOCAL_DIR" != '/' &&
     "$OVD410_LOCAL_DIR" != *'//'* &&
     "$OVD410_LOCAL_DIR" != *'/./'* &&
     "$OVD410_LOCAL_DIR" != *'/../'* &&
     "$OVD410_LOCAL_DIR" != *'/.' &&
     "$OVD410_LOCAL_DIR" != *'/..' ]] || return 1
  parent_path="$(dirname -- "$OVD410_LOCAL_DIR")" || return 1
  [[ -d "$parent_path" && ! -L "$parent_path" && -O "$parent_path" ]] \
    || return 1
  parent_mode="$(ovd410_operator_file_mode "$parent_path")" || return 1
  [[ "$parent_mode" == '700' ]] || return 1
}

validate_ovd410_local_archive_target() {
  local archive_path=''
  local archive_mode=''
  local directory_mode=''
  local unexpected_entry=''
  validate_ovd410_local_archive_parent || return 1
  [[ -d "$OVD410_LOCAL_DIR" && ! -L "$OVD410_LOCAL_DIR" &&
     -O "$OVD410_LOCAL_DIR" ]] || return 1
  directory_mode="$(ovd410_operator_file_mode "$OVD410_LOCAL_DIR")" || return 1
  [[ "$directory_mode" == '700' ]] || return 1
  archive_path="$OVD410_LOCAL_DIR/profile.tgz"
  [[ -f "$archive_path" && ! -L "$archive_path" && -O "$archive_path" ]] \
    || return 1
  archive_mode="$(ovd410_operator_file_mode "$archive_path")" || return 1
  [[ "$archive_mode" == '600' ]] || return 1
  unexpected_entry="$(find "$OVD410_LOCAL_DIR" -mindepth 1 \
    ! -path "$archive_path" -print -quit)" || return 1
  [[ -z "$unexpected_entry" ]]
}

cleanup_ovd410_local_archive() {
  validate_ovd410_local_archive_target || return 1
  rm -f -- "$OVD410_LOCAL_DIR/profile.tgz" || return 1
  rmdir -- "$OVD410_LOCAL_DIR" || return 1
  OVD410_LOCAL_ARCHIVE_CLEANUP_REQUIRED='FALSE'
  OVD410_LOCAL_ARCHIVE_DELETION_ALLOWED='FALSE'
  OVD410_LOCAL_DIR=''
}

# Set before the worker's snapshot-bucket binding is revoked. Failure cleanup
# always re-adds that binding and proves it with a readback before exiting.
OVD410_WORKER_BINDING_REMOVED='FALSE'
restore_ovd410_worker_binding() {
  gcloud storage buckets add-iam-policy-binding \
    "gs://$XOMETRY_PROFILE_SNAPSHOT_BUCKET" \
    --project overdrafter-worker-9133 \
    --member='serviceAccount:overdrafter-worker-runner@overdrafter-worker-9133.iam.gserviceaccount.com' \
    --role='roles/storage.objectUser' >/dev/null || return 1
  gcloud storage buckets get-iam-policy \
    "gs://$XOMETRY_PROFILE_SNAPSHOT_BUCKET" \
    --project overdrafter-worker-9133 \
    --format=json \
    | jq -e \
      'any(.bindings[]?; .role == "roles/storage.objectUser" and ((.members // []) | index("serviceAccount:overdrafter-worker-runner@overdrafter-worker-9133.iam.gserviceaccount.com") != null))' \
      >/dev/null || return 1
  OVD410_WORKER_BINDING_REMOVED='FALSE'
  printf '%s\n' 'ovd410-worker-binding-restored=TRUE' >&2
}

cleanup_ovd410_recovery_ceremony() {
  local original_code="${1:-1}"
  local local_cleanup_code=0
  local resource_teardown_code=0
  local token_binding_cleanup_code=0
  local worker_binding_restore_code=0
  local compensation_ran='FALSE'
  trap - EXIT
  trap '' HUP INT TERM
  set +e
  if [[ "${OVD410_TOKEN_BINDING_ADDED:-FALSE}" == 'TRUE' ]]; then
    compensation_ran='TRUE'
    cleanup_ovd410_token_binding
    token_binding_cleanup_code=$?
  fi
  if [[ "${OVD410_WORKER_BINDING_REMOVED:-FALSE}" == 'TRUE' ]]; then
    compensation_ran='TRUE'
    restore_ovd410_worker_binding
    worker_binding_restore_code=$?
    if [[ "$worker_binding_restore_code" -ne 0 ]]; then
      printf '%s\n' 'ovd410-worker-binding-restored=FALSE' >&2
    fi
  fi
  if [[ "$OVD410_LOCAL_ARCHIVE_CLEANUP_REQUIRED" == 'TRUE' ]]; then
    compensation_ran='TRUE'
    if [[ "$OVD410_LOCAL_ARCHIVE_DELETION_ALLOWED" == 'TRUE' ]]; then
      cleanup_ovd410_local_archive
      local_cleanup_code=$?
    else
      # Before the private seed and IAM readbacks pass, validation is mandatory
      # but deletion could destroy the only recoverable local archive state.
      if validate_ovd410_local_archive_target; then
        printf 'ovd410-local-archive-preserved=%s\n' "$OVD410_LOCAL_DIR" >&2
      fi
      local_cleanup_code=2
    fi
  fi
  if [[ "$OVD410_RECOVERY_TEARDOWN_REQUIRED" == 'TRUE' ]]; then
    compensation_ran='TRUE'
    GOOGLE_CLOUD_PROJECT=overdrafter-worker-9133 \
    OVD410_IAP_INITIAL_STATE="$OVD410_IAP_INITIAL_STATE" \
    OVD410_NO_INDEPENDENT_IAP_USE_CONFIRMED="$OVD410_NO_INDEPENDENT_IAP_USE_CONFIRMED" \
      node scripts/teardown-ovd410-recovery-host.mjs
    resource_teardown_code=$?
  fi
  set -e
  if [[ "$token_binding_cleanup_code" -ne 0 ||
        "$worker_binding_restore_code" -ne 0 ||
        "$local_cleanup_code" -ne 0 ||
        "$resource_teardown_code" -ne 0 ]]; then
    exit 2
  fi
  if [[ "$compensation_ran" == 'TRUE' && "$original_code" -eq 0 ]]; then
    original_code=1
  fi
  exit "$original_code"
}

trap 'cleanup_ovd410_recovery_ceremony "$?"' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

gcloud services enable iap.googleapis.com \
  --project overdrafter-worker-9133

gcloud iam service-accounts create overdrafter-xometry-recovery \
  --project overdrafter-worker-9133 \
  --display-name='OVD-410 temporary Xometry recovery'

# A newly created service account can be visible to IAM before Artifact
# Registry accepts it as a policy member. Retry only this idempotent binding for
# at most one minute; do not continue unless a successful write is observed.
OVD410_REPOSITORY_BINDING_ADDED='FALSE'
for _attempt in $(seq 1 12); do
  if gcloud artifacts repositories add-iam-policy-binding cloud-run-source-deploy \
    --project overdrafter-worker-9133 \
    --location us-west1 \
    --member='serviceAccount:overdrafter-xometry-recovery@overdrafter-worker-9133.iam.gserviceaccount.com' \
    --role='roles/artifactregistry.reader' >/dev/null 2>&1; then
    OVD410_REPOSITORY_BINDING_ADDED='TRUE'
    break
  fi
  sleep 5
done
test "$OVD410_REPOSITORY_BINDING_ADDED" = 'TRUE'
unset OVD410_REPOSITORY_BINDING_ADDED _attempt

gcloud compute firewall-rules create overdrafter-xometry-auth-recovery-iap \
  --project overdrafter-worker-9133 \
  --network overdrafter-xometry-egress \
  --direction INGRESS \
  --priority 1000 \
  --action ALLOW \
  --rules tcp:22 \
  --source-ranges 35.235.240.0/20 \
  --target-tags overdrafter-xometry-auth-recovery

gcloud compute instances create overdrafter-xometry-auth-recovery \
  --project overdrafter-worker-9133 \
  --zone us-west1-b \
  --machine-type n2-standard-2 \
  --network-interface=network=overdrafter-xometry-egress,subnet=overdrafter-xometry-egress-us-west1,no-address,stack-type=IPV4_ONLY \
  --image-family ubuntu-2404-lts-amd64 \
  --image-project ubuntu-os-cloud \
  --boot-disk-size 20GB \
  --boot-disk-type pd-balanced \
  --service-account overdrafter-xometry-recovery@overdrafter-worker-9133.iam.gserviceaccount.com \
  --scopes cloud-platform \
  --tags overdrafter-xometry-auth-recovery \
  --labels ovd410-purpose=xometry-auth-recovery,ovd410-contract=recovery-host-v1 \
  --metadata enable-oslogin=TRUE,block-project-ssh-keys=TRUE,serial-port-enable=FALSE,ovd410-worker-image="$OVD410_WORKER_IMAGE" \
  --metadata-from-file startup-script=scripts/ovd410-recovery-host-startup.sh,ovd420-recovery-egress-control=scripts/ovd420-recovery-egress-control.sh,ovd420-recovery-egress-policy="$OVD420_RECOVERY_EGRESS_POLICY_FILE" \
  --shielded-secure-boot \
  --shielded-vtpm \
  --shielded-integrity-monitoring \
  --no-can-ip-forward \
  --no-deletion-protection \
  --maintenance-policy TERMINATE \
  --no-restart-on-failure
```

The startup script does not launch a browser or send application traffic to
Xometry. It binds VNC and noVNC to loopback only, pulls the exact worker image,
removes the temporary registry login, installs the exact metadata-bound OVD-420
control and policy, and writes a readiness marker only after the internal
Docker network, allowlist DNS, SNI gateway, and ordered firewall denies pass.
It also atomically replaces a root-owned `0600` status file containing only an
allowlisted stage and numeric exit code. An `egress-install` failure may narrow
to one finite, root-owned sanitized substage (`dependencies`, `policy`,
`resolution`, `network`, `network-create`, `network-contract`, `network-ipv6`,
`network-ipv6-verify`, `configuration`, `firewall`, `services`, or
`verification`). Verification may narrow further to one of the finite
`verification-policy`, `verification-network`, `verification-ipv6`,
`verification-empty-network`, `verification-address-map`,
`verification-config`, `verification-units`,
`verification-dns-config`, `verification-gateway-config`,
`verification-dns-tcp`, `verification-dns-udp`,
`verification-gateway-listener`, `verification-firewall`,
`verification-gateway-dns`, or `verification-evidence` substages. It never
exposes command text, DNS answers, hostnames, package
versions, service output, or raw guest content. Before any full verifier or
provider operation, use the status-only probe below. It observes an actual 20-minute
elapsed startup window rather than counting fast-returning status calls. Every
IAP status call remains independently bounded to 30 seconds by the verifier;
the final in-flight call may therefore finish at most 30 seconds after the
20-minute deadline. The probe waits at most five seconds between observations,
prints only the last sanitized status, and treats only `ready/0` as success.
Do not collect serial output, `journalctl`, startup logs, or any other raw guest
output. Before provisioning, bind `OVD410_STARTUP_RESULT_FILE` to an unused
absolute path inside a retained operator-owned mode-`0700` directory. The probe
atomically publishes only its last locally validated sanitized line there
before teardown or successful handoff, so a catchable client disconnect cannot
discard the admissible result. The evidence file is never overwritten and
never authorizes reprovisioning or retry. If the probe does not reach `ready/0`,
perform mandatory teardown and stop without a retry. A longer observation
window is still the same single host attempt, not permission to reprovision or
restart it.

Install-time resolution permits only a fixed-depth, loop-free CNAME chain from
an exact reviewed policy hostname to terminal public IPv4 records. Alias names
are resolution metadata only: they are never served to the browser, added to the
allowed DNS/SNI set, or accepted as an alternate request hostname. A branch,
loop, disconnected owner, invalid alias, private address, or excess depth fails
at the sanitized `egress-resolution` boundary before the recovery network or
browser exists.

The accepted address map is immutable for that bounded recovery session.
Readiness revalidates its canonical bytes, exact policy hostname scope,
public-IPv4-only address sets, and exact rendered HAProxy configuration without
querying upstream DNS again. Later DNS rotation, outage, or rebinding therefore
cannot redirect the pinned gateway or turn mutable resolver state into a false
readiness failure.

Network installation keeps a finite sanitized vocabulary around the exact
Docker boundary: `egress-network-create`, `egress-network-contract`,
`egress-network-ipv6`, and `egress-network-ipv6-verify`. These stages expose no
command text or host state. They distinguish only whether the fixed internal
network could be created, matched the immutable topology, accepted the three
IPv6 boundary settings, and passed their readback. Any failure still tears down
and stops without raw guest output or retry. The contract compares Docker IPAM
semantics rather than one serializer's exact JSON object shape: the fixed
default driver, subnet, and gateway remain mandatory; optional range and
auxiliary-address fields are accepted only when absent or empty; custom IPAM
options, non-empty optional fields, and unknown configuration keys fail closed.

```bash
set -euo pipefail

OVD410_STARTUP_TEARDOWN_REQUIRED='TRUE'
OVD410_STARTUP_STATUS='startup-status-unavailable'
OVD410_STARTUP_RESULT_FILE="${OVD410_STARTUP_RESULT_FILE:-}"
readonly OVD410_STARTUP_STATUS_PATTERN='^stage=(bootstrap|packages|docker|display|metadata|registry-auth|image-pull|egress-install|egress-dependencies|egress-policy|egress-resolution|egress-network|egress-network-create|egress-network-contract|egress-network-ipv6|egress-network-ipv6-verify|egress-configuration|egress-firewall|egress-services|egress-verification|egress-verification-policy|egress-verification-network|egress-verification-ipv6|egress-verification-empty-network|egress-verification-address-map|egress-verification-config|egress-verification-units|egress-verification-dns-config|egress-verification-gateway-config|egress-verification-dns-tcp|egress-verification-dns-udp|egress-verification-gateway-listener|egress-verification-firewall|egress-verification-gateway-dns|egress-verification-evidence|egress-verify|display-verify|ready) exit=([0-9]|[1-9][0-9]|1[0-9]{2}|2[0-4][0-9]|25[0-5])$'
# Resources already exist when this probe starts. Arm teardown before defining
# the persistence helpers, then replace this function in place once they exist.
cleanup_ovd410_startup_probe() {
  local original_code="${1:-1}"
  local teardown_code=0
  trap - EXIT
  trap '' HUP INT TERM
  set +e
  if [[ "$OVD410_STARTUP_TEARDOWN_REQUIRED" == 'TRUE' ]]; then
    GOOGLE_CLOUD_PROJECT=overdrafter-worker-9133 \
    OVD410_IAP_INITIAL_STATE=DISABLED \
    OVD410_NO_INDEPENDENT_IAP_USE_CONFIRMED=TRUE \
      node scripts/teardown-ovd410-recovery-host.mjs
    teardown_code=$?
  fi
  set -e
  if [[ "$teardown_code" -ne 0 ]]; then
    exit 2
  fi
  if [[ "$original_code" -eq 0 ]]; then
    original_code=1
  fi
  exit "$original_code"
}
trap 'cleanup_ovd410_startup_probe "$?"' EXIT
trap 'exit 130' HUP INT TERM

ovd410_local_file_mode() {
  local target="$1"
  local mode=''
  if mode="$(stat -f '%Lp' -- "$target" 2>/dev/null)" &&
     [[ "$mode" =~ ^[0-7]{3,4}$ ]]; then
    printf '%s\n' "$mode"
    return 0
  fi
  stat -c '%a' -- "$target" 2>/dev/null
}
validate_ovd410_startup_result_path() {
  local result_directory=''
  local result_directory_mode=''
  [[ "$OVD410_STARTUP_RESULT_FILE" == /* ]] || return 1
  result_directory="$(dirname -- "$OVD410_STARTUP_RESULT_FILE")"
  [[ -d "$result_directory" && ! -L "$result_directory" && -O "$result_directory" ]] || return 1
  result_directory_mode="$(ovd410_local_file_mode "$result_directory")" || return 1
  [[ "$result_directory_mode" == '700' ]] || return 1
  [[ ! -e "$OVD410_STARTUP_RESULT_FILE" &&
     ! -L "$OVD410_STARTUP_RESULT_FILE" ]] || return 1
}
persist_ovd410_startup_status() {
  local status="$1"
  local result_mode=''
  local temporary_result=''
  if [[ "$status" != 'startup-status-unavailable' &&
        ! "$status" =~ $OVD410_STARTUP_STATUS_PATTERN ]]; then
    status='startup-status-unavailable'
  fi
  validate_ovd410_startup_result_path || return 1
  temporary_result="$(mktemp "$OVD410_STARTUP_RESULT_FILE.tmp.XXXXXX")" || return 1
  if ! chmod 0600 "$temporary_result" ||
     ! printf '%s\n' "$status" >"$temporary_result" ||
     ! ln -- "$temporary_result" "$OVD410_STARTUP_RESULT_FILE"; then
    rm -f -- "$temporary_result"
    return 1
  fi
  if ! rm -f -- "$temporary_result"; then
    return 1
  fi
  result_mode="$(ovd410_local_file_mode "$OVD410_STARTUP_RESULT_FILE")" || return 1
  [[ -f "$OVD410_STARTUP_RESULT_FILE" &&
     ! -L "$OVD410_STARTUP_RESULT_FILE" &&
     -O "$OVD410_STARTUP_RESULT_FILE" &&
     "$result_mode" == '600' ]]
}
cleanup_ovd410_startup_probe() {
  local original_code="${1:-1}"
  local persistence_code=0
  local teardown_code=0
  trap - EXIT
  trap '' HUP INT TERM
  set +e
  persist_ovd410_startup_status "$OVD410_STARTUP_STATUS"
  persistence_code=$?
  if [[ "$OVD410_STARTUP_TEARDOWN_REQUIRED" == 'TRUE' ]]; then
    GOOGLE_CLOUD_PROJECT=overdrafter-worker-9133 \
    OVD410_IAP_INITIAL_STATE=DISABLED \
    OVD410_NO_INDEPENDENT_IAP_USE_CONFIRMED=TRUE \
      node scripts/teardown-ovd410-recovery-host.mjs
    teardown_code=$?
  fi
  set -e
  if [[ "$persistence_code" -ne 0 || "$teardown_code" -ne 0 ]]; then
    exit 2
  fi
  if [[ "$original_code" -eq 0 ]]; then
    original_code=1
  fi
  exit "$original_code"
}

: "${OVD410_STARTUP_RESULT_FILE:?set an unused absolute local result path}"
if ! validate_ovd410_startup_result_path; then
  exit 2
fi
OVD410_STARTUP_READY='FALSE'
OVD410_STARTUP_EXIT_CODE=''
readonly OVD410_STARTUP_OBSERVATION_SECONDS=1200
OVD410_STARTUP_DEADLINE=$((SECONDS + OVD410_STARTUP_OBSERVATION_SECONDS))
while :; do
  set +e
  OVD410_STARTUP_CANDIDATE="$(
    GOOGLE_CLOUD_PROJECT=overdrafter-worker-9133 \
      node scripts/verify-xometry-recovery-host.mjs --startup-status \
      2>/dev/null
  )"
  OVD410_STARTUP_CODE=$?
  set -e
  if [[ "$OVD410_STARTUP_CANDIDATE" =~ $OVD410_STARTUP_STATUS_PATTERN ]]; then
    OVD410_STARTUP_STATUS="$OVD410_STARTUP_CANDIDATE"
    OVD410_STARTUP_EXIT_CODE="${BASH_REMATCH[2]}"
  else
    OVD410_STARTUP_STATUS='startup-status-unavailable'
    OVD410_STARTUP_EXIT_CODE=''
  fi
  if [[ "$OVD410_STARTUP_CODE" -eq 0 && "$OVD410_STARTUP_STATUS" == 'stage=ready exit=0' ]]; then
    OVD410_STARTUP_READY='TRUE'
    break
  fi
  if [[ "$OVD410_STARTUP_CODE" -eq 1 && -n "$OVD410_STARTUP_EXIT_CODE" && "$OVD410_STARTUP_EXIT_CODE" != '0' ]]; then
    break
  fi
  if (( SECONDS >= OVD410_STARTUP_DEADLINE )); then
    break
  fi
  OVD410_STARTUP_REMAINING_SECONDS=$((OVD410_STARTUP_DEADLINE - SECONDS))
  if (( OVD410_STARTUP_REMAINING_SECONDS > 0 )); then
    OVD410_STARTUP_SLEEP_SECONDS=5
    if (( OVD410_STARTUP_REMAINING_SECONDS < OVD410_STARTUP_SLEEP_SECONDS )); then
      OVD410_STARTUP_SLEEP_SECONDS="$OVD410_STARTUP_REMAINING_SECONDS"
    fi
    sleep "$OVD410_STARTUP_SLEEP_SECONDS"
  fi
done
printf '%s\n' "$OVD410_STARTUP_STATUS"
if [[ "$OVD410_STARTUP_READY" != 'TRUE' ]]; then
  exit 1
fi
persist_ovd410_startup_status "$OVD410_STARTUP_STATUS" || exit 2
OVD410_STARTUP_TEARDOWN_REQUIRED='FALSE'
trap - EXIT HUP INT TERM
unset OVD410_STARTUP_CANDIDATE OVD410_STARTUP_CODE \
  OVD410_STARTUP_READY OVD410_STARTUP_STATUS OVD410_STARTUP_EXIT_CODE \
  OVD410_STARTUP_DEADLINE OVD410_STARTUP_REMAINING_SECONDS \
  OVD410_STARTUP_SLEEP_SECONDS OVD410_STARTUP_TEARDOWN_REQUIRED \
  OVD410_STARTUP_RESULT_FILE
unset -f cleanup_ovd410_startup_probe persist_ovd410_startup_status \
  validate_ovd410_startup_result_path ovd410_local_file_mode
trap 'cleanup_ovd410_recovery_ceremony "$?"' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
```

After startup completes, run the
recovery-aware verifier. It rechecks the entire stable-egress contract while
allowing exactly one NAT mapping—the named private recovery VM—and rejects an
external IPv4/IPv6 address, alias range, broad or competing firewall/host,
project-level recovery role, recovery access to the snapshot bucket,
mutable/different-repository worker image, missing bucket control, competing
mapping, public principal, service/Job/access-policy drift, changed OVD-420
control bytes, non-root control ownership, non-0700 control mode, unstable
installed-control readback, malformed policy, metadata/runtime policy drift
from the operator-supplied canonical digest, unhealthy gateway/DNS, competing
internal-network container, or firewall drift. The verifier independently
fingerprints the installed control over IAP before and after runtime evidence
collection and compares its SHA-256 with both the checked-in bytes and metadata;
it does not accept the installed control's JSON as self-authenticating. Browser
containers cannot use the Compute Engine resolver or token endpoint directly: their
internal network can reach only the host's exact allowlist DNS and SNI gateway.

The ordinary verifier command below requires the worker's narrow snapshot role
to remain present. If a verified host is replaced after the role has already
been revoked, rerun the same command with
`XOMETRY_RECOVERY_SNAPSHOT_ACCESS_PHASE=revoked`; that phase accepts only total
worker-role absence and still rejects recovery-host bucket access.

```bash
set -euo pipefail

: "${OVD420_RECOVERY_EGRESS_POLICY_SHA256:?set from the reviewed uncommitted policy}"
printf '%s' "$OVD420_RECOVERY_EGRESS_POLICY_SHA256" \
  | grep -Eq '^[0-9a-f]{64}$'

GOOGLE_CLOUD_PROJECT=overdrafter-worker-9133 \
CLOUD_RUN_REGION=us-west1 \
CLOUD_RUN_SERVICE_ACCOUNT=overdrafter-worker-runner@overdrafter-worker-9133.iam.gserviceaccount.com \
CLOUD_RUN_NETWORK=overdrafter-xometry-egress \
CLOUD_RUN_SUBNET=overdrafter-xometry-egress-us-west1 \
CLOUD_RUN_SUBNET_RANGE=10.81.0.0/26 \
CLOUD_RUN_ROUTER=overdrafter-xometry-egress-router \
CLOUD_RUN_NAT=overdrafter-xometry-egress-nat \
CLOUD_RUN_NAT_ADDRESS=overdrafter-xometry-egress-ip \
CLOUD_RUN_NAT_ADDRESS_ID=7266654960671511103 \
OVD420_RECOVERY_EGRESS_POLICY_SHA256="$OVD420_RECOVERY_EGRESS_POLICY_SHA256" \
npm run verify:xometry-recovery-host

gcloud compute ssh overdrafter-xometry-auth-recovery \
  --project overdrafter-worker-9133 \
  --zone us-west1-b \
  --tunnel-through-iap \
  --command='set -euo pipefail
    image="$(curl -fsS -H "Metadata-Flavor: Google" http://metadata.google.internal/computeMetadata/v1/instance/attributes/ovd410-worker-image)"
    sudo test -f /run/ovd410-recovery-host-ready
    sudo docker image inspect "$image" >/dev/null
    ! sudo iptables -C DOCKER-USER -p udp -d 169.254.169.254/32 --dport 53 -j ACCEPT 2>/dev/null
    ! sudo iptables -C DOCKER-USER -p tcp -d 169.254.169.254/32 --dport 53 -j ACCEPT 2>/dev/null
    sudo iptables -C DOCKER-USER -d 169.254.169.254/32 -j REJECT
    sudo /usr/local/sbin/ovd420-recovery-egress-control verify
    sudo systemctl is-active --quiet ovd410-xvfb.service
    sudo systemctl is-active --quiet ovd410-x11vnc.service
    sudo systemctl is-active --quiet ovd410-novnc.service
    printf "%s\n" "Recovery runtime readiness passed."'
```

### Classifier-only diagnostic after probe A

Do not execute this diagnostic without its separate provider authorization and
the OVD-410-reviewed production hostname policy. OVD-420 supplies one shared,
versioned control for this classifier and the full credential-recovery command:
the browser runs on an internal Docker network, exact allowed names resolve only
to the host SNI gateway, and all direct or bypass routes remain denied. The
command fails before browser launch when the policy digest, services, topology,
firewall, DNS, or gateway has drifted.

One recovery-only exception may be authorized after probe A solely to classify
the exact-runtime
interactive dashboard and its guarded closed-browser cold relaunch. This
exception does **not** begin or partially perform the full
recovery/reseed ceremony below. In particular, do not revoke the production
worker's bucket role and do not download, delete, replace, export, archive,
transfer, or otherwise mutate any production snapshot generation. The protected
operator may perform only the required generation/size and IAM metadata
readbacks; the recovery host and classifier receive no snapshot identifier or
credential.

This exception is safe only while all of these conditions remain true:

1. rollout and billing controls remain off, queues and requests remain empty,
   the Cloud Run Job execution baseline is exactly 11 historical completed
   executions and zero active executions, and the exact execution inventory,
   snapshot generation, size, and worker IAM binding are recorded before the
   diagnostic and rechecked with no delta afterward;
2. the owner's standing pre-beta confirmation that no independent consumer or
   writer exists remains current for the entire diagnostic. Stop on contrary
   project evidence, owner revocation, beta readiness, or any admitted schema or
   RPC migration; point-in-time queue/request proofs are insufficient without
   this external quiescence invariant;
3. the recovery-aware verifier passes in its default `granted` phase, proving
   the temporary recovery identity has no snapshot-bucket or project role and
   the private host has only the fixed Artifact Registry reader binding;
4. the image is an approved immutable digest from the fixed repository and is
   byte-for-byte the image used by the governed service and Job;
5. authorization records both that immutable image digest and the SHA-256 of
   the exact classifier command text below; any text or digest change requires
   new authorization; and
6. the mode is classifier-only: the only provider operation is interactive
   dashboard classification followed by the built-in guarded cold relaunch.
   Export, SCP, archive creation, snapshot environment variables, storage CLI
   calls, and retention of the host/profile after classification are forbidden.

In the dedicated operator shell, set the separately approved image and payload
hash without printing either. The payload includes the fixed mode, both copies
of the approved/observed image digest, and the exact classifier command. The
trailing newline is part of the hash. Do not edit or reconstruct the payload
after approval.

First, open the exception's own loopback-only display tunnel in a separate
terminal and leave it open until classification ends:

```bash
set -euo pipefail

gcloud compute ssh overdrafter-xometry-auth-recovery \
  --project overdrafter-worker-9133 \
  --zone us-west1-b \
  --tunnel-through-iap \
  --ssh-flag='-N' \
  --ssh-flag='-L127.0.0.1:6080:127.0.0.1:6080'
```

Visit `http://127.0.0.1:6080/vnc.html?autoconnect=1&resize=scale` locally. The
human account owner performs all provider interaction in that view. Never put a
password or MFA value in a command, metadata, logs, or the repository. Return
to the original dedicated operator shell for the hash-locked launch below; do
not borrow the later full-recovery tunnel across its destructive gate.

```bash
set -euo pipefail

OVD410_CLASSIFIER_DIAGNOSTIC_IMAGE='<approved-immutable-image-digest>'
OVD410_CLASSIFIER_PAYLOAD_SHA256='<approved-sha256-of-complete-payload>'
: "${OVD420_RECOVERY_EGRESS_POLICY_SHA256:?reuse the digest validated and exported during provisioning}"
OVD410_CLASSIFIER_REMOTE_PAYLOAD='/run/ovd410-classifier-payload.sh'
printf '%s' "$OVD420_RECOVERY_EGRESS_POLICY_SHA256" | grep -Eq '^[0-9a-f]{64}$'
test "${OVD410_IAP_INITIAL_STATE:?}" = 'DISABLED'
OVD410_NO_INDEPENDENT_IAP_USE_CONFIRMED='TRUE'
export OVD410_IAP_INITIAL_STATE OVD410_NO_INDEPENDENT_IAP_USE_CONFIRMED

cleanup_ovd410_classifier_diagnostic() {
  local classifier_status="${1:-$?}"
  # Cleanup is the fail-closed boundary. Defer termination signals until every
  # independent compensation and final readback has completed.
  trap '' HUP INT TERM
  set +e
  GOOGLE_CLOUD_PROJECT=overdrafter-worker-9133 \
  OVD410_NO_INDEPENDENT_IAP_USE_CONFIRMED="$OVD410_NO_INDEPENDENT_IAP_USE_CONFIRMED" \
    node scripts/teardown-ovd410-recovery-host.mjs
  local teardown_status="$?"
  set -e
  if [[ "$teardown_status" -ne 0 ]]; then
    return 1
  fi
  return "$classifier_status"
}
trap 'ovd410_status=$?; trap "" HUP INT TERM; trap - EXIT; cleanup_ovd410_classifier_diagnostic "$ovd410_status"; exit $?' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

OVD410_CLASSIFIER_COMMAND="$(cat <<'OVD410_CLASSIFIER_COMMAND_EOF'
set -euo pipefail
test "${OVD410_RECOVERY_MODE:?}" = 'classifier-only'
test "${OVD410_APPROVED_IMAGE:?}" = "${OVD410_HOST_IMAGE:?}"
readonly OVD410_RECOVERY_PHASE_PATH='/run/ovd410-recovery-phase/last-stage'
printf '%s' "$OVD410_APPROVED_IMAGE" \
  | grep -Eq '^us-west1-docker\.pkg\.dev/overdrafter-worker-9133/cloud-run-source-deploy/.+@sha256:[0-9a-f]{64}$'
sudo install -d -m 0700 /var/lib/ovd410-classifier-diagnostic
if ! classifier_entries="$(
  sudo find /var/lib/ovd410-classifier-diagnostic -mindepth 1 -print -quit
)"; then
  exit 1
fi
test -z "$classifier_entries"
unset classifier_entries
export OVD420_RECOVERY_EGRESS_POLICY_SHA256 OVD410_RECOVERY_PHASE_PATH
sudo --preserve-env=OVD420_RECOVERY_EGRESS_POLICY_SHA256,OVD410_RECOVERY_PHASE_PATH \
  /usr/local/sbin/ovd420-recovery-egress-control launch \
  classifier-only \
  "$OVD410_APPROVED_IMAGE" \
  /var/lib/ovd410-classifier-diagnostic
sudo test ! -e /var/lib/ovd410-classifier-diagnostic/profile.tgz
OVD410_CLASSIFIER_COMMAND_EOF
)"

OVD410_CLASSIFIER_EXECUTION_BASELINE="$(gcloud run jobs executions list \
  --job overdrafter-xometry-auth-probe \
  --project overdrafter-worker-9133 \
  --region us-west1 \
  '--format=json(metadata.name,status.completionTime,status.runningCount)' \
  | jq -c 'sort_by(.metadata.name)')"
jq -e '
  length == 11 and
  all(.[]; (.status.completionTime | type == "string") and ((.status.runningCount // 0) == 0))
' <<<"$OVD410_CLASSIFIER_EXECUTION_BASELINE" >/dev/null

# Snapshot identifiers and the service-role secret remain in the protected
# operator shell. None are included in the staged payload or sent to the host.
: "${XOMETRY_PROFILE_SNAPSHOT_BUCKET:?}"
: "${XOMETRY_PROFILE_SNAPSHOT_OBJECT:?}"
collect_ovd410_operational_envelope() {
  local service_role_secret=''
  local envelope=''
  local collector_status=0

  if ! service_role_secret="$(gcloud secrets versions access latest \
    --secret supabase-service-role-key \
    --project overdrafter-worker-9133)"; then
    unset service_role_secret
    return 1
  fi
  if envelope="$(SUPABASE_SERVICE_ROLE_KEY="$service_role_secret" \
    node scripts/collect-ovd410-operational-envelope.mjs)"; then
    collector_status=0
  else
    collector_status="$?"
  fi
  unset service_role_secret
  if [[ "$collector_status" -ne 0 ]]; then
    return "$collector_status"
  fi
  printf '%s\n' "$envelope"
}
OVD410_CLASSIFIER_OPERATIONAL_BASELINE="$(collect_ovd410_operational_envelope)"
OVD410_CLASSIFIER_SNAPSHOT_BASELINE="$(gcloud storage objects describe \
  "gs://$XOMETRY_PROFILE_SNAPSHOT_BUCKET/$XOMETRY_PROFILE_SNAPSHOT_OBJECT" \
  --project overdrafter-worker-9133 \
  --format='json(generation,size)' | jq -cS .)"
collect_ovd410_snapshot_iam() {
  # Installed gcloud 558 requests IAM policy version 3 internally but returns
  # only the observable bindings and etag fields. Do not assert an unreturned
  # top-level version. Validate the response shape, then canonicalize the entire
  # returned JSON so binding conditions, etag, and any other returned field are
  # retained byte-for-byte in the before/after comparison.
  gcloud storage buckets get-iam-policy \
    "gs://$XOMETRY_PROFILE_SNAPSHOT_BUCKET" \
    --project overdrafter-worker-9133 \
    --format=json \
    | jq -ceS '
        if ((type != "object") or
            ((.bindings // []) | type != "array") or
            (.etag | type != "string")) then
          error("invalid bucket IAM policy response")
        else
          .
        end
      '
}
OVD410_CLASSIFIER_SNAPSHOT_IAM_BASELINE="$(collect_ovd410_snapshot_iam)"

OVD410_HOST_IMAGE="$(gcloud compute ssh overdrafter-xometry-auth-recovery \
  --project overdrafter-worker-9133 \
  --zone us-west1-b \
  --tunnel-through-iap \
  --command='curl -fsS -H "Metadata-Flavor: Google" http://metadata.google.internal/computeMetadata/v1/instance/attributes/ovd410-worker-image')"
test "$OVD410_HOST_IMAGE" = "$OVD410_CLASSIFIER_DIAGNOSTIC_IMAGE"

OVD410_CLASSIFIER_PAYLOAD="$({
  printf 'readonly OVD410_RECOVERY_MODE=%q\n' 'classifier-only'
  printf 'readonly OVD410_APPROVED_IMAGE=%q\n' "$OVD410_CLASSIFIER_DIAGNOSTIC_IMAGE"
  printf 'readonly OVD410_HOST_IMAGE=%q\n' "$OVD410_HOST_IMAGE"
  printf 'readonly OVD420_RECOVERY_EGRESS_POLICY_SHA256=%q\n' "$OVD420_RECOVERY_EGRESS_POLICY_SHA256"
  printf '%s\n' "$OVD410_CLASSIFIER_COMMAND"
})"
OVD410_CLASSIFIER_ACTUAL_SHA256="$(
  printf '%s\n' "$OVD410_CLASSIFIER_PAYLOAD" | shasum -a 256 | cut -d ' ' -f 1
)"
printf '%s' "$OVD410_CLASSIFIER_PAYLOAD_SHA256" | grep -Eq '^[0-9a-f]{64}$'
test "$OVD410_CLASSIFIER_ACTUAL_SHA256" = "$OVD410_CLASSIFIER_PAYLOAD_SHA256"

# Stage only the already-hashed bytes. The provider command is not run here.
printf '%s\n' "$OVD410_CLASSIFIER_PAYLOAD" \
  | gcloud compute ssh overdrafter-xometry-auth-recovery \
      --project overdrafter-worker-9133 \
      --zone us-west1-b \
      --tunnel-through-iap \
      --command='set -euo pipefail
        sudo rm -f -- /run/ovd410-classifier-payload.sh.tmp
        sudo install -o root -g root -m 0700 /dev/stdin /run/ovd410-classifier-payload.sh.tmp
        sudo mv -f -- /run/ovd410-classifier-payload.sh.tmp /run/ovd410-classifier-payload.sh'

OVD410_CLASSIFIER_REMOTE_SHA256="$(gcloud compute ssh overdrafter-xometry-auth-recovery \
  --project overdrafter-worker-9133 \
  --zone us-west1-b \
  --tunnel-through-iap \
  --command='sudo sha256sum /run/ovd410-classifier-payload.sh | cut -d " " -f 1')"
test "$OVD410_CLASSIFIER_REMOTE_SHA256" = "$OVD410_CLASSIFIER_PAYLOAD_SHA256"
OVD410_CLASSIFIER_REMOTE_MODE="$(gcloud compute ssh overdrafter-xometry-auth-recovery \
  --project overdrafter-worker-9133 \
  --zone us-west1-b \
  --tunnel-through-iap \
  --command="sudo stat --format='%U:%G:%a' /run/ovd410-classifier-payload.sh")"
test "$OVD410_CLASSIFIER_REMOTE_MODE" = 'root:root:700'

# Reverify the staged bytes inside the same interactive shell immediately before
# execution. The operator's stdin was verified before provisioning; recheck it
# before SSH, then force and reverify the remote PTY before Docker receives
# interactive stdin. The owner can press Enter after browser confirmation
# through noVNC. The recovery control keeps stdin attached but discards raw
# container/tool stdout and stderr; only a validated finite phase is reported.
require_ovd410_classifier_tty
report_ovd410_classifier_launch_status() {
  case "$1" in
    0)
      printf '%s\n' 'classifier-launch=pass'
      ;;
    91)
      printf '%s\n' 'classifier-launch=remote-tty-fail' >&2
      ;;
    92)
      printf '%s\n' 'classifier-launch=payload-fail' >&2
      ;;
    *)
      printf '%s\n' 'classifier-launch=transport-fail' >&2
      ;;
  esac
}
OVD410_CLASSIFIER_STARTED_AT="$(date -u +'%Y-%m-%dT%H:%M:%SZ')"
set +e
gcloud compute ssh overdrafter-xometry-auth-recovery \
  --project overdrafter-worker-9133 \
  --zone us-west1-b \
  --tunnel-through-iap \
  --ssh-flag='-tt' \
  --command="set -euo pipefail
    if [[ ! -t 0 || ! -t 1 ]]; then
      printf '%s\n' 'classifier-remote-tty=fail' >&2
      exit 91
    fi
    printf '%s\n' 'classifier-remote-tty=pass'
    if ! test \"\$(sudo sha256sum '$OVD410_CLASSIFIER_REMOTE_PAYLOAD' | cut -d ' ' -f 1)\" = '$OVD410_CLASSIFIER_PAYLOAD_SHA256'; then
      printf '%s\n' 'classifier-launch=payload-fail' >&2
      exit 92
    fi
    if ! sudo bash '$OVD410_CLASSIFIER_REMOTE_PAYLOAD'; then
      printf '%s\n' 'classifier-launch=payload-fail' >&2
      exit 92
    fi"
OVD410_CLASSIFIER_STATUS="$?"
set -e
report_ovd410_classifier_launch_status "$OVD410_CLASSIFIER_STATUS"
trap '' HUP INT TERM
trap - EXIT
# Cleanup receives zero here so `set -e` cannot skip the mandatory containment
# checks below. The captured classifier status remains authoritative and is
# returned only after every postcondition passes.
cleanup_ovd410_classifier_diagnostic 0
trap - HUP INT TERM

OVD410_CLASSIFIER_EXECUTION_AFTER="$(gcloud run jobs executions list \
  --job overdrafter-xometry-auth-probe \
  --project overdrafter-worker-9133 \
  --region us-west1 \
  '--format=json(metadata.name,status.completionTime,status.runningCount)' \
  | jq -c 'sort_by(.metadata.name)')"
test "$OVD410_CLASSIFIER_EXECUTION_AFTER" = "$OVD410_CLASSIFIER_EXECUTION_BASELINE"

# Complete the containment envelope before returning the preserved classifier
# status. Normal signal handling is restored because compensating teardown and
# its final temporary-resource readbacks have already succeeded.
GOOGLE_CLOUD_PROJECT=overdrafter-worker-9133 \
CLOUD_RUN_REGION=us-west1 \
CLOUD_RUN_SERVICE_ACCOUNT=overdrafter-worker-runner@overdrafter-worker-9133.iam.gserviceaccount.com \
CLOUD_RUN_NETWORK=overdrafter-xometry-egress \
CLOUD_RUN_SUBNET=overdrafter-xometry-egress-us-west1 \
CLOUD_RUN_SUBNET_RANGE=10.81.0.0/26 \
CLOUD_RUN_ROUTER=overdrafter-xometry-egress-router \
CLOUD_RUN_NAT=overdrafter-xometry-egress-nat \
CLOUD_RUN_NAT_ADDRESS=overdrafter-xometry-egress-ip \
CLOUD_RUN_NAT_ADDRESS_ID=7266654960671511103 \
npm run verify:xometry-egress

node scripts/verify-ovd373-billing-disabled.mjs

OVD410_CLASSIFIER_OPERATIONAL_AFTER="$(collect_ovd410_operational_envelope)"
test "$OVD410_CLASSIFIER_OPERATIONAL_AFTER" = "$OVD410_CLASSIFIER_OPERATIONAL_BASELINE"
OVD410_CLASSIFIER_SNAPSHOT_AFTER="$(gcloud storage objects describe \
  "gs://$XOMETRY_PROFILE_SNAPSHOT_BUCKET/$XOMETRY_PROFILE_SNAPSHOT_OBJECT" \
  --project overdrafter-worker-9133 \
  --format='json(generation,size)' | jq -cS .)"
test "$OVD410_CLASSIFIER_SNAPSHOT_AFTER" = "$OVD410_CLASSIFIER_SNAPSHOT_BASELINE"
OVD410_CLASSIFIER_SNAPSHOT_IAM_AFTER="$(collect_ovd410_snapshot_iam)"
test "$OVD410_CLASSIFIER_SNAPSHOT_IAM_AFTER" = "$OVD410_CLASSIFIER_SNAPSHOT_IAM_BASELINE"

# Run this last. Three timestamp-only observations with two 15-second gaps give
# request-log ingestion an explicit bounded 30-second settling window. Raw log
# entries, request fields, URLs, headers, and provider content are never read.
for OVD410_LOG_OBSERVATION in 1 2 3; do
  OVD410_CLASSIFIER_SERVICE_REQUEST="$(gcloud logging read \
    "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"overdrafter-cad-worker\" AND resource.labels.location=\"us-west1\" AND logName=\"projects/overdrafter-worker-9133/logs/run.googleapis.com%2Frequests\" AND timestamp>=\"$OVD410_CLASSIFIER_STARTED_AT\"" \
    --project overdrafter-worker-9133 \
    --limit=1 \
    --format='json(timestamp)')"
  jq -e 'type == "array" and length == 0' \
    <<<"$OVD410_CLASSIFIER_SERVICE_REQUEST" >/dev/null
  if [[ "$OVD410_LOG_OBSERVATION" -lt 3 ]]; then
    sleep 15
  fi
done
unset OVD410_LOG_OBSERVATION OVD410_CLASSIFIER_SERVICE_REQUEST
exit "$OVD410_CLASSIFIER_STATUS"
```

The fixed payload passes only the classifier mode and the two already-compared
immutable image values into the root shell; it does not forward the operator
environment. Never interpolate other values into the payload. Staging does not
execute the image or contact the provider. The root-owned mode-0700 file is
verified after staging and again in the same TTY-backed shell immediately before
execution. The browser remains visible only through noVNC, while the TTY exists
only so the owner can press Enter after visually confirming the dashboard. The
authoritative requirements are an exact approved payload hash, exact metadata
digest match, and no snapshot/archive/export/transfer command or credential in
the payload. If any requirement cannot be met, do not run this exception.

The optional recovery-only phase channel is a root-owned mode-0700 runtime
directory bind-mounted into the exact container. Its single mode-0600 marker is
atomically replaced and may contain only the next allowlisted stage:
`control-preverify`, `container-start`, `tool-start`, `profile-ready`,
`browser-launch`, `provider-navigation`, `owner-wait`,
`interactive-verified`, `cold-relaunch`, `cold-verified`,
`identity-promoted`, `control-postverify`, or `payload-complete`. A failed
launch reports only the last validated stage. A malformed, stale, insecure, or
unwritable channel fails closed without reflecting its contents. This marker
must never contain a URL, filesystem location, profile data, provider response,
or raw error.

Whether either classifier passes or fails, the exit/signal trap preserves the
classifier status while running the compensating teardown helper and changes
the result to failure if teardown fails. Close the tunnel after that helper's
independent residue readbacks complete. Cleanup begins directly with the bounded
helper; it performs no preliminary SSH call that could delay mandatory
compensation. Successful VM-absence readback is the proof that neither the
staged `/run` payload nor profile survived. Signals are ignored only while
compensating teardown runs, so Node cannot be interrupted between resource
attempts or final readbacks. Normal signal handling is restored immediately
after that boundary. Interrupting a later postcondition records no result while
leaving the already-proven-absent temporary resources fail closed.

Before the block returns the preserved diagnostic status, it executes the
complete containment envelope in the protected operator session: the ordinary
stable-egress verifier proves zero NAT mappings and private service, Job, and
project IAM; the canonical Cloud Run execution inventory is compared
byte-for-byte with the pinned baseline of exactly 11 historical completed and
zero active executions; the checked-in sanitized operational-envelope collector
proves the four commercial rollout controls are off (it tolerates, but does not
certify, the OVD-987 `controlled_beta_user_quantity` control, applied in production
on 2026-11-02 with the switch OFF) and compares queue/request counts and ID/status-only
fingerprints with their zero-active baseline; the hosted billing-disabled
verifier runs; and production snapshot generation, size, and full bucket IAM
are compared unchanged, including the full canonical bindings-and-etag document
returned by gcloud 558 and every returned binding condition. Last, three
timestamp-only request-log lookups across a bounded 30-second settling window
require empty JSON arrays for the fixed Cloud Run service. Any failed or
unreadable check overrides the classifier result and keeps both hosted probes
and all provider transmission blocked.

Do not proceed to export, transfer, seeding, or either hosted probe from this
exception. A future actual credential recovery still starts at the full
destructive revocation ceremony below; classifier-only success cannot satisfy
or shorten any of its gates.

### Full credential recovery ceremony (separately authorized)

Do not begin the destructive ceremony or open the provider without its exact
OVD-410 authorization. The OVD-420 control must already pass with the reviewed
production hostname-policy digest, but that infrastructure readiness neither
authorizes provider interaction nor relaxes any revocation, deletion, transfer,
or reseed gate below.

Before opening the provider, complete the destructive half of
[Rollback and snapshot-credential revocation](../../worker/README.md#rollback-and-snapshot-credential-revocation):
keep rollout off and queues empty, revoke the worker's bucket access, prove the
worker identity cannot read the still-present object, use the exclusive recovery
NAT mapping to prove no old worker instance exists, delete every old generation,
and record the completed provider-session rotation. Resolve the protected
bucket/object values from the Job in the operator shell; do not print them. The
production worker's narrow bucket role is `roles/storage.objectUser`:

```bash
set -euo pipefail

OVD410_WORKER_BINDING_REMOVED='TRUE'
gcloud storage buckets remove-iam-policy-binding \
  "gs://$XOMETRY_PROFILE_SNAPSHOT_BUCKET" \
  --project overdrafter-worker-9133 \
  --member='serviceAccount:overdrafter-worker-runner@overdrafter-worker-9133.iam.gserviceaccount.com' \
  --role='roles/storage.objectUser'

OVD410_TOKEN_BINDING_ADDED='FALSE'
cleanup_ovd410_token_binding() {
  if [[ "$OVD410_TOKEN_BINDING_ADDED" == 'TRUE' ]]; then
    gcloud iam service-accounts remove-iam-policy-binding \
      overdrafter-worker-runner@overdrafter-worker-9133.iam.gserviceaccount.com \
      --project overdrafter-worker-9133 \
      --member="$OVD410_OPERATOR_MEMBER" \
      --role='roles/iam.serviceAccountTokenCreator'
  fi
}

gcloud iam service-accounts add-iam-policy-binding \
  overdrafter-worker-runner@overdrafter-worker-9133.iam.gserviceaccount.com \
  --project overdrafter-worker-9133 \
  --member="$OVD410_OPERATOR_MEMBER" \
  --role='roles/iam.serviceAccountTokenCreator'
OVD410_TOKEN_BINDING_ADDED='TRUE'

OVD410_BUCKET_ENCODED="$(node -e \
  'process.stdout.write(encodeURIComponent(process.argv[1]))' \
  "$XOMETRY_PROFILE_SNAPSHOT_BUCKET")"
OVD410_OBJECT_ENCODED="$(node -e \
  'process.stdout.write(encodeURIComponent(process.argv[1]))' \
  "$XOMETRY_PROFILE_SNAPSHOT_OBJECT")"
# IAM grants and revocations propagate asynchronously. Retry the revocation
# proof for about two minutes; only an observed 403 passes. Each attempt logs a
# reason code, never the token, bucket, or object.
OVD410_WORKER_TOKEN=''
OVD410_REVOKED_STATUS=''
for _attempt in $(seq 1 24); do
  if [[ -z "$OVD410_WORKER_TOKEN" ]]; then
    OVD410_WORKER_TOKEN="$(gcloud auth print-access-token \
      --lifetime=300s \
      --impersonate-service-account=overdrafter-worker-runner@overdrafter-worker-9133.iam.gserviceaccount.com \
      2>/dev/null)" || OVD410_WORKER_TOKEN=''
  fi
  if [[ -z "$OVD410_WORKER_TOKEN" ]]; then
    printf 'worker-revocation-check attempt=%s/24 reason=token-unavailable\n' "$_attempt" >&2
  else
    OVD410_REVOKED_STATUS="$({
      printf 'header = "Authorization: Bearer %s"\n' "$OVD410_WORKER_TOKEN"
      printf '%s\n' 'silent' 'output = "/dev/null"' 'write-out = "%{http_code}"'
    } | curl --config - \
      "https://storage.googleapis.com/storage/v1/b/$OVD410_BUCKET_ENCODED/o/$OVD410_OBJECT_ENCODED" 2>/dev/null)" \
      || OVD410_REVOKED_STATUS='curl-error'
    [[ "$OVD410_REVOKED_STATUS" == "403" ]] && break
    printf 'worker-revocation-check attempt=%s/24 reason=status-%s\n' "$_attempt" "${OVD410_REVOKED_STATUS:-none}" >&2
  fi
  sleep 5
done
unset _attempt
test "$OVD410_REVOKED_STATUS" = "403" \
  || { printf 'STOP: worker-revocation-check failed after 24 attempts; last=%s\n' "${OVD410_REVOKED_STATUS:-token-unavailable}" >&2; exit 1; }
unset OVD410_WORKER_TOKEN OVD410_BUCKET_ENCODED OVD410_OBJECT_ENCODED OVD410_REVOKED_STATUS

cleanup_ovd410_token_binding
OVD410_TOKEN_BINDING_ADDED='FALSE'
gcloud iam service-accounts get-iam-policy \
  overdrafter-worker-runner@overdrafter-worker-9133.iam.gserviceaccount.com \
  --project overdrafter-worker-9133 \
  --format=json \
  | jq -e --arg member "$OVD410_OPERATOR_MEMBER" \
    '[.bindings[]? | select(.role == "roles/iam.serviceAccountTokenCreator") | .members[]? | select(. == $member)] | length == 0' \
    >/dev/null

gcloud storage rm --all-versions \
  "gs://$XOMETRY_PROFILE_SNAPSHOT_BUCKET/$XOMETRY_PROFILE_SNAPSHOT_OBJECT" \
  --project overdrafter-worker-9133

# This command returns live and noncurrent versions and exits nonzero on lookup
# failures; an empty successful response is therefore the only accepted absence.
OVD410_OLD_GENERATIONS="$(gcloud storage objects list \
  "gs://$XOMETRY_PROFILE_SNAPSHOT_BUCKET/$XOMETRY_PROFILE_SNAPSHOT_OBJECT" \
  --project overdrafter-worker-9133 \
  --limit=1 \
  --format='value(name,generation)')"
test -z "$OVD410_OLD_GENERATIONS"
unset OVD410_OLD_GENERATIONS
```

Only after the verifier and readiness check pass may the separately authorized
revocation and provider ceremony begin. Open an IAP SSH tunnel that forwards the
loopback-only noVNC endpoint, then visit
`http://127.0.0.1:6080/vnc.html?autoconnect=1&resize=scale` locally. The human
account owner controls login and MFA in that view. Do not paste a password into
a command, metadata, Linear, logs, or this repository. This first terminal is
tunnel-only: leave it open, do not type recovery commands into it, and close it
only after verified transfer.

```bash
set -euo pipefail

gcloud compute ssh overdrafter-xometry-auth-recovery \
  --project overdrafter-worker-9133 \
  --zone us-west1-b \
  --tunnel-through-iap \
  --ssh-flag='-N' \
  --ssh-flag='-L127.0.0.1:6080:127.0.0.1:6080'
```

Return to the original dedicated operator shell, which is the second terminal
beside the tunnel-only terminal above. Run the interactive IAP SSH lifecycle
there so its exit status remains inside the ceremony-level trap. Do not open a
third untrapped terminal for recovery commands:

```bash
set -euo pipefail

# Run from the original trapped operator shell; do not add -N or port forwarding.
gcloud compute ssh overdrafter-xometry-auth-recovery \
  --project overdrafter-worker-9133 \
  --zone us-west1-b \
  --tunnel-through-iap
```

In that interactive recovery shell, run the independently approved
exact image against a new dedicated profile. Copy the already validated image
digest and policy digest from the original dedicated operator shell and paste
those exact values at the two prompts below. The host metadata image is evidence
only: it must equal the independently approved fixed-repository digest before
the control launches the approved value. The command opens only the interactive
login/dashboard flow. Images that contain the recovery orchestrator also
perform the guarded closed-browser cold relaunch before returning success. The
container shares the dedicated temporary host's IPC namespace so Camoufox's
X11 shared-memory frames reach the host-owned virtual display; do not reuse this
command on a multi-tenant host.

```bash
set -euo pipefail

OVD410_HOST_WORKER_IMAGE="$(curl -fsS \
  -H 'Metadata-Flavor: Google' \
  http://metadata.google.internal/computeMetadata/v1/instance/attributes/ovd410-worker-image)"
read -r -p 'Paste the operator-approved immutable worker image: ' OVD410_APPROVED_WORKER_IMAGE
printf '%s' "$OVD410_APPROVED_WORKER_IMAGE" \
  | grep -Eq '^us-west1-docker\.pkg\.dev/overdrafter-worker-9133/cloud-run-source-deploy/.+@sha256:[0-9a-f]{64}$'
test "$OVD410_HOST_WORKER_IMAGE" = "$OVD410_APPROVED_WORKER_IMAGE"
read -r -p 'Paste the operator-validated policy SHA-256: ' OVD420_RECOVERY_EGRESS_POLICY_SHA256
printf '%s' "$OVD420_RECOVERY_EGRESS_POLICY_SHA256" | grep -Eq '^[0-9a-f]{64}$'
export OVD420_RECOVERY_EGRESS_POLICY_SHA256

sudo --preserve-env=OVD420_RECOVERY_EGRESS_POLICY_SHA256 \
  /usr/local/sbin/ovd420-recovery-egress-control launch \
  full-recovery \
  "$OVD410_APPROVED_WORKER_IMAGE" \
  /var/lib/ovd410-credential
```

If the retained exact image predates the built-in recovery orchestrator, close
the first successful browser lifecycle and rerun the exact same command against
the same closed profile. The second lifecycle must open the authenticated
dashboard without credential or MFA entry, and its dashboard classifier must
exit zero. This compatibility path is the cold-relaunch proof; it is not either
separately gated no-upload probe. Do not export unless the built-in orchestrator
passes or both exact-image dashboard-classifier lifecycles pass.

After the authenticated dashboard and cold-relaunch classifiers both pass,
export without network access, transfer the archive only through IAP, and keep
it in a new mode-0700 directory whose absolute path the operator has chosen and
privately recorded before transfer. Its existing parent must also be an
operator-owned, non-symlink mode-0700 directory. On a trapped failure, the only
local output is the validated directory path needed to recover the retained
archive state; it never includes archive contents. This still does not
authorize an object write.

```bash
set -euo pipefail

# The worker image defaults to the non-root pwuser. This export keeps uid 0
# explicitly: the credential directory and the profile the recovery launcher
# wrote into it are root-owned 0700, so pwuser could neither read the profile
# nor write the archive.
sudo docker run --rm \
  --user 0:0 \
  --network none \
  --env XOMETRY_BROWSER_ENGINE=camoufox \
  --env XOMETRY_USER_DATA_DIR=/credential/profile \
  --volume /var/lib/ovd410-credential:/credential \
  "$OVD410_APPROVED_WORKER_IMAGE" \
  node dist/tools/exportXometryProfile.js /credential/profile.tgz

sudo chown "$(id -u):$(id -g)" \
  /var/lib/ovd410-credential \
  /var/lib/ovd410-credential/profile.tgz
chmod 0700 /var/lib/ovd410-credential
chmod 0600 /var/lib/ovd410-credential/profile.tgz
```

From the operator machine:

```bash
set -euo pipefail

read -r -p \
  'Enter a new operator-known absolute local archive directory: ' \
  OVD410_LOCAL_DIR
validate_ovd410_local_archive_parent
test ! -e "$OVD410_LOCAL_DIR"
test ! -L "$OVD410_LOCAL_DIR"
(umask 077; mkdir -- "$OVD410_LOCAL_DIR")
chmod 0700 "$OVD410_LOCAL_DIR"
(umask 077; set -o noclobber; : > "$OVD410_LOCAL_DIR/profile.tgz")
chmod 0600 "$OVD410_LOCAL_DIR/profile.tgz"
validate_ovd410_local_archive_target
OVD410_LOCAL_ARCHIVE_CLEANUP_REQUIRED='TRUE'

gcloud compute scp \
  --project overdrafter-worker-9133 \
  --zone us-west1-b \
  --tunnel-through-iap \
  overdrafter-xometry-auth-recovery:/var/lib/ovd410-credential/profile.tgz \
  "$OVD410_LOCAL_DIR/profile.tgz"
chmod 0600 "$OVD410_LOCAL_DIR/profile.tgz"
validate_ovd410_local_archive_target
test "$(ovd410_operator_file_mode "$OVD410_LOCAL_DIR/profile.tgz")" = '600'

OVD410_REMOTE_SHA="$(gcloud compute ssh overdrafter-xometry-auth-recovery \
  --project overdrafter-worker-9133 \
  --zone us-west1-b \
  --tunnel-through-iap \
  --command='sha256sum /var/lib/ovd410-credential/profile.tgz | cut -d " " -f 1')"
OVD410_LOCAL_SHA="$(shasum -a 256 "$OVD410_LOCAL_DIR/profile.tgz" | cut -d ' ' -f 1)"
test "$OVD410_REMOTE_SHA" = "$OVD410_LOCAL_SHA"
unset OVD410_REMOTE_SHA OVD410_LOCAL_SHA
```

After the verified transfer, close the local SSH/IAP tunnel and delete the VM
immediately so its auto-deleted boot disk removes the live profile. Then remove
the IAP rule, repository binding, dedicated identity, and temporarily enabled
API. Do not retain the host merely to make recovery easier. Before running this
block, the `OVD410_NO_INDEPENDENT_IAP_USE_CONFIRMED=TRUE` value required before
provisioning must still be current. The August 23, 2026 owner declaration is
standing confirmation for pre-beta OVD-410 recovery sessions because no consumer
will exist before beta readiness; invalidate it at beta readiness, on owner
revocation, or on any contrary project evidence. Stop if the confirmation is no
longer valid.

```bash
set -euo pipefail

# The ceremony trap remains armed during this explicit compensation. Defer
# signals until the helper has completed every independent residue readback.
OVD410_EXPLICIT_TEARDOWN_RESIDUE_PROOF='FALSE'
trap '' HUP INT TERM
set +e
GOOGLE_CLOUD_PROJECT=overdrafter-worker-9133 \
OVD410_IAP_INITIAL_STATE="$OVD410_IAP_INITIAL_STATE" \
OVD410_NO_INDEPENDENT_IAP_USE_CONFIRMED="$OVD410_NO_INDEPENDENT_IAP_USE_CONFIRMED" \
  node scripts/teardown-ovd410-recovery-host.mjs
OVD410_EXPLICIT_TEARDOWN_STATUS=$?
set -e
if [[ "$OVD410_EXPLICIT_TEARDOWN_STATUS" -ne 0 ]]; then
  exit 2
fi
OVD410_EXPLICIT_TEARDOWN_RESIDUE_PROOF='TRUE'
test "$OVD410_EXPLICIT_TEARDOWN_STATUS" -eq 0
test "$OVD410_EXPLICIT_TEARDOWN_RESIDUE_PROOF" = 'TRUE'
OVD410_RECOVERY_TEARDOWN_REQUIRED='FALSE'
unset OVD410_EXPLICIT_TEARDOWN_STATUS \
  OVD410_EXPLICIT_TEARDOWN_RESIDUE_PROOF
trap 'cleanup_ovd410_recovery_ceremony "$?"' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
```

The helper compensates each resource independently: VM, firewall, repository
binding, recovery service account, and conditionally IAP. An absent resource or
one failed cleanup does not skip later cleanup. It then performs independent
list/policy/API readbacks and exits nonzero if any temporary residue remains or
any absence proof fails. Rerunning it is safe. IAP is disabled only when the
preflight recorded `DISABLED` and the no-independent-use confirmation is
`TRUE`. Only a zero exit after those residue proofs clears the resource-teardown
requirement; the ceremony trap remains armed for the local archive.

Recheck that the host resources and every old object generation are absent.
Then seed the absent object exactly once and restore only the worker's prior
narrow object access:

```bash
set -euo pipefail

OVD410_RECOVERY_MEMBER='serviceAccount:overdrafter-xometry-recovery@overdrafter-worker-9133.iam.gserviceaccount.com'

if gcloud compute instances describe overdrafter-xometry-auth-recovery \
  --project overdrafter-worker-9133 \
  --zone us-west1-b >/dev/null 2>&1; then exit 1; fi
if gcloud compute firewall-rules describe overdrafter-xometry-auth-recovery-iap \
  --project overdrafter-worker-9133 >/dev/null 2>&1; then exit 1; fi
if gcloud iam service-accounts describe \
  overdrafter-xometry-recovery@overdrafter-worker-9133.iam.gserviceaccount.com \
  --project overdrafter-worker-9133 >/dev/null 2>&1; then exit 1; fi

OVD410_IAP_STATE="$(gcloud services list \
  --enabled \
  --project overdrafter-worker-9133 \
  --filter='config.name=iap.googleapis.com' \
  --format='value(config.name)')"
if [[ "${OVD410_IAP_INITIAL_STATE:-UNKNOWN}" == 'DISABLED' && \
      "${OVD410_NO_INDEPENDENT_IAP_USE_CONFIRMED:-FALSE}" == 'TRUE' ]]; then
  test -z "$OVD410_IAP_STATE"
else
  test "$OVD410_IAP_STATE" = 'iap.googleapis.com'
fi
unset OVD410_IAP_STATE

gcloud artifacts repositories get-iam-policy cloud-run-source-deploy \
  --project overdrafter-worker-9133 \
  --location us-west1 \
  --format=json \
  | jq -e --arg member "$OVD410_RECOVERY_MEMBER" \
    '[.bindings[]? | select(.members[]? == $member)] | length == 0' >/dev/null

# As above, only an empty successful live-and-noncurrent listing proves absence.
OVD410_OLD_GENERATIONS="$(gcloud storage objects list \
  "gs://$XOMETRY_PROFILE_SNAPSHOT_BUCKET/$XOMETRY_PROFILE_SNAPSHOT_OBJECT" \
  --project overdrafter-worker-9133 \
  --limit=1 \
  --format='value(name,generation)')"
test -z "$OVD410_OLD_GENERATIONS"
unset OVD410_OLD_GENERATIONS

gcloud storage cp --if-generation-match=0 \
  "$OVD410_LOCAL_DIR/profile.tgz" \
  "gs://$XOMETRY_PROFILE_SNAPSHOT_BUCKET/$XOMETRY_PROFILE_SNAPSHOT_OBJECT" \
  --project overdrafter-worker-9133

gcloud storage buckets add-iam-policy-binding \
  "gs://$XOMETRY_PROFILE_SNAPSHOT_BUCKET" \
  --project overdrafter-worker-9133 \
  --member='serviceAccount:overdrafter-worker-runner@overdrafter-worker-9133.iam.gserviceaccount.com' \
  --role='roles/storage.objectUser'

OVD410_LOCAL_SIZE="$(wc -c < "$OVD410_LOCAL_DIR/profile.tgz" | tr -d ' ')"
OVD410_SEED_METADATA="$(gcloud storage objects describe \
  "gs://$XOMETRY_PROFILE_SNAPSHOT_BUCKET/$XOMETRY_PROFILE_SNAPSHOT_OBJECT" \
  --project overdrafter-worker-9133 \
  --format=json)"
test "$(jq -r '.size' <<<"$OVD410_SEED_METADATA")" = "$OVD410_LOCAL_SIZE"
jq -e '.generation | tonumber > 0' <<<"$OVD410_SEED_METADATA" >/dev/null
unset OVD410_LOCAL_SIZE OVD410_SEED_METADATA

gcloud storage buckets get-iam-policy \
  "gs://$XOMETRY_PROFILE_SNAPSHOT_BUCKET" \
  --project overdrafter-worker-9133 \
  --format=json \
  | jq -e \
    'any(.bindings[]?; .role == "roles/storage.objectUser" and ((.members // []) | index("serviceAccount:overdrafter-worker-runner@overdrafter-worker-9133.iam.gserviceaccount.com") != null))' \
    >/dev/null
OVD410_WORKER_BINDING_REMOVED='FALSE'
```

Delete the local archive immediately after the generation/size and restored-IAM
readbacks pass. Require the ordinary stable-egress verifier to pass again with
zero NAT mappings before requesting authorization for probe one. Do not run a
probe while the recovery VM, recovery identity/binding, or local archive exists.

```bash
set -euo pipefail

test "$OVD410_RECOVERY_TEARDOWN_REQUIRED" = 'FALSE'
test "$OVD410_LOCAL_ARCHIVE_CLEANUP_REQUIRED" = 'TRUE'
validate_ovd410_local_archive_target
OVD410_LOCAL_ARCHIVE_DELETION_ALLOWED='TRUE'
cleanup_ovd410_local_archive
test "$OVD410_LOCAL_ARCHIVE_CLEANUP_REQUIRED" = 'FALSE'
test "$OVD410_LOCAL_ARCHIVE_DELETION_ALLOWED" = 'FALSE'
test -z "$OVD410_LOCAL_DIR"
trap - EXIT HUP INT TERM
unset OVD410_RECOVERY_TEARDOWN_REQUIRED \
  OVD410_LOCAL_ARCHIVE_CLEANUP_REQUIRED \
  OVD410_LOCAL_ARCHIVE_DELETION_ALLOWED OVD410_LOCAL_DIR
unset -f cleanup_ovd410_recovery_ceremony cleanup_ovd410_local_archive \
  validate_ovd410_local_archive_target \
  validate_ovd410_local_archive_parent ovd410_operator_file_mode
```

If setup, login, cold relaunch, export, transfer, revocation, generation-zero
seeding, access restoration, or teardown is ambiguous, stop. Remove the
temporary host contract, keep provider rollout disabled, and do not run either
fresh-instance probe.

## Cost envelope

At current public list pricing, one reserved address used by Public NAT costs
`$0.005/hour` (about `$3.60` per 30-day month). Public NAT additionally charges
`$0.0014/hour` per assigned instance up to 32, `$0.045/GiB` processed, ordinary
data transfer, and Cloud Logging usage. Scale-to-zero limits runtime use but does
not release the reserved address. Record actual Billing-report evidence after
the experiment; do not describe this estimate as an invoice.

## Rollback and teardown

Rollback is configuration-first. Keep all rollout controls off and confirm no
Job execution or vendor task is active. Disconnect both Cloud Run resources:

```bash
GOOGLE_CLOUD_PROJECT=overdrafter-worker-9133 \
CLOUD_RUN_REGION=us-west1 \
CLOUD_RUN_SERVICE_ACCOUNT=overdrafter-worker-runner@overdrafter-worker-9133.iam.gserviceaccount.com \
worker/scripts/configure-xometry-auth-probe-job.sh --clear-network

GOOGLE_CLOUD_PROJECT=overdrafter-worker-9133 \
CLOUD_RUN_REGION=us-west1 \
CLOUD_RUN_SERVICE_ACCOUNT=overdrafter-worker-runner@overdrafter-worker-9133.iam.gserviceaccount.com \
node scripts/configure-xometry-worker-egress.mjs --clear-network
```

Verify both resources have no network annotations and the service remains
private. Cloud Run can retain subnet allocations for one to two hours after a
disconnect, so do not force deletion while dependencies remain. After the
subnet is no longer referenced, delete only these exact resources in order:

```bash
gcloud compute routers nats delete overdrafter-xometry-egress-nat \
  --project overdrafter-worker-9133 \
  --region us-west1 \
  --router overdrafter-xometry-egress-router

gcloud compute routers delete overdrafter-xometry-egress-router \
  --project overdrafter-worker-9133 \
  --region us-west1

gcloud compute addresses delete overdrafter-xometry-egress-ip \
  --project overdrafter-worker-9133 \
  --region us-west1

gcloud compute networks subnets delete overdrafter-xometry-egress-us-west1 \
  --project overdrafter-worker-9133 \
  --region us-west1

gcloud compute networks delete overdrafter-xometry-egress \
  --project overdrafter-worker-9133
```

Do not disable the Compute API as part of ordinary rollback. Record the exact
detach and deletion results in the rolling `OVD-410` comment. If authentication
integrity becomes uncertain later, use the separate full snapshot credential-
revocation procedure before any further provider-facing operation.

## References

- [Cloud Run static outbound IP](https://cloud.google.com/run/docs/configuring/static-outbound-ip)
- [Cloud Run Direct VPC egress](https://cloud.google.com/run/docs/configuring/vpc-direct-vpc)
- [Public NAT setup](https://cloud.google.com/nat/docs/set-up-manage-network-address-translation)
- [Cloud NAT pricing](https://cloud.google.com/nat/pricing)
- [IAP TCP forwarding](https://cloud.google.com/iap/docs/using-tcp-forwarding)
- [Public NAT for a VM without an external address](https://cloud.google.com/nat/docs/gce-example)
