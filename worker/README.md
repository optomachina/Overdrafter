# Worker Service

This package is the long-running orchestration worker for the curated CNC quote platform.

Use `npm` as the authoritative package manager here. Install and run worker dependencies from `worker/`
with `npm`, and do not add alternate lockfiles unless the repo policy changes.

## Responsibilities

- Claim queue items from `public.work_queue`
- Run hybrid extraction for `extract_part`
- Execute deterministic vendor adapters for `run_vendor_quote`
- Support readiness-driven publish automation in later iterations
- Record adapter failures for offline repair analysis

## Runtime Modes

- `simulate` (default): produces deterministic extraction and vendor quote data so the full orchestration loop can be exercised without live credentials.
- `live`: enables Playwright-backed vendor automation for adapters listed in `WORKER_LIVE_ADAPTERS`.
  Adapters that are still stubs fail closed and are routed to `manual_vendor_followup` with explicit failure metadata.

## Environment

Required:

- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`

Optional:

- `WORKER_MODE=simulate|live`
- `WORKER_LIVE_ADAPTERS=xometry` (required for every 1.0 beta run; additional
  adapters are internal/deferred validation only)
- `WORKER_NAME=quote-worker-1`
- `WORKER_POLL_INTERVAL_MS=5000`
- `WORKER_QUANTITY_PRICING_LADDER=1,10,100,1000`
- `WORKER_VENDOR_RATE_LIMIT_MS=0`
- `WORKER_PRICING_MODEL_ENABLED=false`
- `WORKER_PRICING_MODEL_MIN_CONFIDENCE=0.7`
- `WORKER_HTTP_HOST=0.0.0.0`
- `WORKER_TEMP_DIR=/root/.cache/overdrafter-worker`
- `QUOTE_ARTIFACT_BUCKET=quote-artifacts`
- `PORT=8080`
- `PLAYWRIGHT_HEADLESS=true`
- `PLAYWRIGHT_CAPTURE_TRACE=false`
- `PLAYWRIGHT_BROWSER_TIMEOUT_MS=30000`
- `PLAYWRIGHT_DISABLE_SANDBOX=false`
- `PLAYWRIGHT_DISABLE_DEV_SHM_USAGE=true`
- `XOMETRY_STORAGE_STATE_PATH=/absolute/path/to/xometry-storage-state.json`
- `XOMETRY_STORAGE_STATE_JSON={"cookies":[],"origins":[]}`
- `XOMETRY_PROFILE_SNAPSHOT_BUCKET=private-xometry-profile-bucket`
- `XOMETRY_PROFILE_SNAPSHOT_OBJECT=profiles/production.tgz`
- `XOMETRY_PROFILE_SNAPSHOT_MAX_BYTES=268435456`
- `FICTIV_STORAGE_STATE_PATH=/absolute/path/to/fictiv-storage-state.json`
- `FICTIV_STORAGE_STATE_JSON={"cookies":[],"origins":[]}`
- `OPENAI_API_KEY=...` with `DRAWING_EXTRACTION_MODEL=gpt-5.4`
- `ANTHROPIC_API_KEY=...` with `DRAWING_EXTRACTION_MODEL=claude-sonnet-4-6`
- `DRAWING_EXTRACTION_ENABLE_MODEL_FALLBACK=true|false`

## Evidence Capture and Redaction (OVD-611)

**Screenshots are not captured** for Xometry and Fictiv, because deterministic image masking does not exist. This matches the provider portal kernel's metadata-only evidence policy.

**HTML snapshots** are uploaded after passing through `redactProviderPortalHtml()`.

**Trace capture:** `PLAYWRIGHT_CAPTURE_TRACE=true` still records a trace, but it is discarded when the run ends: no `trace.zip` is uploaded or written to disk. Traces contain unredacted DOM snapshots and request headers.

**Known limitations:** Names and addresses in visible text, and account identifiers written with a space after the separator (`account id: ABC-123`), are not redacted. See `worker/docs/OVD-611-evidence-redaction-decisions.md`.

## Bootstrap Live Vendor Login State

Create a local env file first:

```bash
cd worker
cp .env.example .env
```

Fill in at least:

- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY`
- `XOMETRY_STORAGE_STATE_PATH`

For production secret managers, prefer `XOMETRY_STORAGE_STATE_JSON` when
mounting a stable file path is awkward. Fictiv state is required only for an
explicitly approved non-1.0 internal test.

Install the Playwright Chromium browser once:

```bash
cd worker
npm run install:browsers
```

Create a Xometry authenticated storage-state file:

```bash
cd worker
npm run auth:xometry
```

Or save it to an explicit path:

```bash
cd worker
npm run auth:xometry -- /absolute/path/to/xometry-storage-state.json
```

The script will:

1. Open a Chromium window.
2. Let you log in to Xometry manually.
3. Save the authenticated Playwright `storageState` file after you press Enter.

Fictiv is not a 1.0 beta lane. For separately approved internal/deferred
validation only, create a Fictiv authenticated storage-state file:

```bash
cd worker
npm run auth:fictiv
```

Or save it to an explicit path:

```bash
cd worker
npm run auth:fictiv -- /absolute/path/to/fictiv-storage-state.json
```

The script will:

1. Open a Chromium window.
2. Let you log in to Fictiv manually.
3. Save the authenticated Playwright `storageState` file after you press Enter.

After that, point the worker at the saved file:

```bash
export XOMETRY_STORAGE_STATE_PATH=/absolute/path/to/xometry-storage-state.json
export WORKER_MODE=live
export WORKER_LIVE_ADAPTERS=xometry
```

Do not add Fictiv or another adapter to a 1.0 worker. A later roadmap release
must explicitly promote and certify each additional production lane. Use the
standalone evaluation command below for non-production live evaluation.

The storage-state commands above are local or legacy evaluation tools, not the
hosted 1.0 maintenance path. For the hosted snapshot, use the governed
revocation, exact-runtime re-authentication, generation-zero reseed, and two-
probe procedure below. Use `npm run auth:fictiv` only for an explicitly approved
non-1.0 internal test.

### Standalone live-provider evaluation

`OVD-407` permits direct live-provider evaluation without Supabase production
routing, customer disclosure, provider admission, entitlement/rollout,
dispatch-permit/preflight, anti-bot-certification, or order-prevention
affirmations. The harness uses a dedicated evaluation adapter entry point,
passes `executionContext = "live_evaluation"`, uploads the operator-selected
local files, and writes its result JSON under the system temporary directory.
The normal production adapter entry point does not honor a caller-supplied
evaluation context as a bypass. The harness does not write customer quote rows
or canonical offers. Before reading or uploading files, it requires an explicit
non-export-controlled confirmation and binds that confirmation to SHA-256
digests of private staged copies of the exact CAD and optional drawing bytes.
The evaluation-only adapter registry captures the verified bytes into in-memory
upload payloads before browser work, then uploads those captured bytes after
any session, navigation, or selector waits. Xometry and Fictiv have verified
drawing flows. Generic portal adapters accept CAD only and fail before browser
launch when a drawing is selected, rather than silently omitting it.

RMFG uses an existing, separately authorized API key and no browser session.
Run it alone with one confirmed STEP/STP, no drawing, quantity one and the
reviewed grade and thickness. The reviewed `provider-portal-approval.v1` must
specify `rmfg`, `api_key`, only `https://api.rmfg.com`, `quote_only`, and
`["cad_upload","scrubbed_local_evidence"]`. Bind the canonical CAD path and
hash, set drawing fields to null and use `[1]`. The descriptor does not encode
stock. Include stock and command in the owner review. A digest alone does not
grant permission. The shared supplier switch and dispatch limits still apply.
Use `--quantities 1` once. The evaluator rejects `--quantity`, inline values
such as `--quantities=10`, and repeated quantity flags.

For browser-based evaluation vendors, authenticate with the existing
`auth:xometry`, `auth:fictiv`, or `auth:vendor` command and configure the
corresponding storage-state/profile variables before running the harness.
`auth:vendor` saves only the cookies and local storage of the provider's exact
reviewed hosts, because the portal kernel refuses any session that also holds
third-party analytics or CAPTCHA state. SendCutSend's manifest lane performs
only local manifest and envelope admission and does not require or prepare a
provider session; its quote-only sheet lane uses `auth:vendor sendcutsend`.
Example commands:

```bash
npm run eval:live-provider -- --vendor rmfg --cad /absolute/path/plate.step --quantities 1 --rmfg-grade 6061-T6 --rmfg-thickness-in 0.125 --approval-file /absolute/path/rmfg-approval.json --approval-file-sha256 <sha256> --confirm-non-export-controlled
npm run eval:live-provider -- --vendor xometry --cad /absolute/path/part.step --confirm-non-export-controlled
npm run eval:live-provider -- --vendor fictiv --cad /absolute/path/part.step --drawing /absolute/path/drawing.pdf --confirm-non-export-controlled
npm run eval:live-provider -- --vendor oshcut,weerg --cad /absolute/path/part.step --quantities 1,5 --oshcut-process laser_cutting --oshcut-material aluminum_6061_t6 --oshcut-geometry flat_sheet --confirm-non-export-controlled
npm run eval:live-provider -- --vendor sendcutsend --cad /absolute/path/part.step --quantities 1,5 --sendcutsend-manifest /absolute/path/reviewed-sendcutsend.json --confirm-non-export-controlled
npm run eval:live-provider -- --vendor sendcutsend --cad /absolute/path/plate.step --quantities 1 --approval-file /absolute/path/sendcutsend-approval.json --approval-file-sha256 <sha256> --sendcutsend-process sheet_laser_cutting --sendcutsend-material "6061-T6 aluminum" --sendcutsend-thickness-in 0.125 --confirm-non-export-controlled
```

The command sets its own live adapter selection. Provider login expiry,
CAPTCHA, anti-detection behavior, selector drift, and portal failures are
reported with local evidence; they do not require a production rollout or
provider-admission change before another evaluation attempt.

#### Vendor sessions: unattended login and agent checks (OVD-1060)

Quickparts, Geomiq and Weerg sessions can be refreshed or re-created without
Blaine logging in by hand. See
[docs/vendor-unattended-login.md](../docs/vendor-unattended-login.md) for setup,
the Bitwarden unlock tradeoffs and the LaunchAgent.

- `npm run login:vendors` signs in from Bitwarden and saves each session scoped
  to the reviewed hosts. **Only Blaine's terminal or his LaunchAgent runs it.
  Agents never invoke `login:vendors`**, never read its Bitwarden items, and
  never type a password or solve a CAPTCHA; running it retrieves real
  credentials, a protected action. It stops a vendor, with a macOS
  notification and a scrubbed log line, at a visible CAPTCHA, a second-factor
  prompt, an unknown page or a failed login.
- `npm run session:check -- quickparts,geomiq,weerg` prints `valid`,
  `login_required`, `missing`, `unopenable_by_kernel` or `check_failed` per
  vendor. `npm run session:refresh` re-saves a still-valid session after a
  visit that sends only GET and HEAD requests to the vendor. Neither reads
  credentials, fills a form or uploads, so agents may run both.
- Agents run `session:check` before a live run. If any vendor is not `valid`,
  they batch the re-login request: one message to Blaine naming every vendor
  that needs a login.

#### OSH Cut evaluation

OSH Cut uses the versioned `oshcut-sheet-laser-6061-t6.v1` provider envelope.
Selecting `--vendor oshcut` never supplies that classification: the evaluation
command also requires the operator to provide the exact process, material, and
geometry flags shown above before it stages files or invokes the adapter. It
accepts only explicitly classified flat-sheet laser-cutting packages in
Aluminum 6061-T6, one supported CAD upload without a separate drawing, and a
whole-number quantity from 1 through 10,000. CNC milling, formed sheet, tube,
other materials, unsupported formats, separate drawings, and out-of-range
quantities fail closed without opening the portal. The envelope records the
first-party OSH Cut process, file, quantity, material, and geometry-catalog
evidence reviewed on August 26, 2026.

This adapter does not make OSH Cut a production provider. Simulated and
production-path calls return a finite unavailable result with no disclosure.
Only the standalone, digest-authorized `live_evaluation` path may reach the
generic portal workflow, and its local evidence is never a customer live
offer. Provider admission, exact action-time customer disclosure, immediate
service-side preflight, and isolated production session authorization remain
blocked on the provider-neutral dispatch contract; neither the envelope nor an
evaluation authorizes checkout, payment, order placement, or a purchase order.

#### SendCutSend evaluation

SendCutSend evaluation requires a complete reviewed
`sendcutsend-evaluation-manifest.v1` JSON document whose exact CAD/drawing
filenames, SHA-256 digests, CNC process, 6061-T6 material, as-machined finish,
0.005-inch tolerance, and quantity list match the selected invocation. The
export-control confirmation is required before the manifest or selected files
are read. The harness rechecks staged authorization digests before constructing
configuration, registry, or adapter objects, skips provider credential/session
preparation, and returns only the adapter's finite local evaluation outcome; it
does not open a browser or contact SendCutSend. `--vendor all` includes
SendCutSend and therefore also requires `--sendcutsend-manifest`, in addition to
the Fabworks and OSH Cut metadata required by those providers; the sheet lane
below runs only as a single-vendor invocation, because its approval names one
provider.

The quote-only sheet lane (OVD-1056) is selected by the exact package flags
shown above plus an operator approval file (`provider-portal-approval.v1`,
digest-pinned) for exactly `https://app.sendcutsend.com` and
`https://main.realtime.ably.net` (the quote page calls Ably on load); the
approval is compared exactly, so no other origin may be listed. It admits
one flat STEP plate, laser cut from 6061-T6 aluminum at 0.125 in, quantity 1
through 100, with no drawing; the thinnest bounding dimension of the uploaded
model must be a straight extrusion of the stock thickness (planar,
straight-edged, every vertex on one of the two caps, edges between the caps
parallel to the thin axis, identical cap profiles; tapers, pockets, steps,
bends, holes with arcs and curves are refused). The harness reads the kill switch before
launch and guards each quote like any provider-reaching vendor. The portal
kernel walks the quote wizard (Sheet Cutting, Metals, Aluminum, 6061 T6
Aluminum, `.125`) and reads the side-summary price only while signed in (before
upload the app's own `/users/current` must report a user with an id and an
explicit `guest: false`; a header without a LOGIN link is not enough), with
the dialog's material breadcrumbs ending in "Metals, Aluminum, 6061 T6
Aluminum", once the dialog shows no loading overlay and the price reads the
same for 2.5 seconds. It never clicks
the wizard footer, so nothing is added to the cart. A missing or disabled 0.125 in stock
stops in `configuration_required` instead of quoting another thickness.
SendCutSend shows a ship date rather than a duration, so lead time stays null
and the date is kept as `shipReceiveBy`. The uploaded part stays in the
account's parts library. Save the operator's own session first:

```bash
QUOTE_VENDOR_STORAGE_STATE_DIR=/absolute/path/worker/state npm run auth:vendor -- sendcutsend
```

The tool keeps only the exact-host cookies (the kernel refuses a session with
any other) and saves nothing unless SendCutSend reports a signed-in, non-guest
user both before and after that filter. A cookie on the parent domain
(`.sendcutsend.com`) is rescoped to `app.sendcutsend.com`, so it never rides
along on requests to `cdn.sendcutsend.com` (the kernel ends a run on any
off-host request that carries a cookie); a session file saved before this
rule that still holds a parent-domain cookie is refused and must be saved
again. A parent-domain cookie the site sets during a run still stops that run
as `unexpected_origin`. The
sheet lane has no production dispatch and does not change the provider
registry.

#### Xometry evaluation runtime

Camoufox is the Xometry anti-bot compatibility engine added in PR #236 after
Patchright sessions were silently degraded by Cloudflare. PR #277 later made
standard Playwright the default because it loaded the material API correctly
with the same production storage state. The current private Cloud Run deployment
now uses Camoufox profile snapshot mode and a pinned launch identity. It restores
the closed-browser archive into disposable local storage on each instance; it
does not mount network storage as the live profile or inject the legacy
Playwright storage-state secret. OVD-410 completed the exact-runtime recovery and
two independent fresh-instance authentication probes on the shared verified
static-egress path without interaction, file selection, mutation, or profile
persistence. This establishes the session/network prerequisite, not automatic-
quote reliability; the OVD-419 migration-first release and OVD-206 quote proofs
remain separately gated.

### Durable hosted profile snapshots

When Xometry rejects a fresh storage-state browser, use snapshot mode instead
of mounting a live browser profile on network storage. The worker downloads one
exact generation of a closed-browser profile archive, validates and extracts it
to `WORKER_TEMP_DIR/xometry-profile`, runs the browser only from that local
directory, closes the browser, and replaces the object with a generation
precondition. A conflict or snapshot failure stops the task without an
automatic resend when provider mutation may already have occurred.

Configure `XOMETRY_PROFILE_SNAPSHOT_BUCKET` and
`XOMETRY_PROFILE_SNAPSHOT_OBJECT` together. Do not also configure
`XOMETRY_STORAGE_STATE_PATH`, `XOMETRY_STORAGE_STATE_JSON`, or
`XOMETRY_USER_DATA_DIR`; snapshot mode manages the local directory. The deploy
script sets the service environment with `--set-env-vars`, which replaces the
service's entire variable set, so any legacy plain
`XOMETRY_STORAGE_STATE_PATH`, `XOMETRY_STORAGE_STATE_JSON`, or
`XOMETRY_USER_DATA_DIR` bindings are dropped on a snapshot-mode deploy, and it
removes the old storage-state secret binding with `--remove-secrets`. Treat
the archive as a credential: keep the bucket private, prevent public access,
enable object versioning with lifecycle cleanup, and grant the worker only the
required object read/write permissions.

Never use a Cloud Storage FUSE or NFS mount as Chromium's live user-data
directory. Those paths do not provide the locking semantics its profile
databases require. Seed and verify the snapshot under the exact production
Linux browser/runtime while rollout is disabled, then prove an authenticated
dashboard with both independent fresh-instance no-upload Job executions before
requesting permission for any provider transmission.

Profile bytes and the pinned Camoufox launch identity are necessary but do not
by themselves prove session durability across hosted instances. [Cloud Run uses
a dynamic outbound pool](https://cloud.google.com/run/docs/configuring/static-outbound-ip)
unless the service and Job are explicitly attached to an all-traffic VPC/Cloud
NAT path. If a profile passes guarded cold relaunch but
a fresh hosted probe returns `login_required`, stop after that one execution,
keep rollout disabled, and treat outbound-network identity as unproven. Do not
provision cost-bearing network resources or retry the provider probe implicitly.
`OVD-410` owns the bounded static-egress proof and rollback contract; its cloud-
cost approval is recorded and the live configuration verifier passes, while
provider execution remains separately gated.

### Stable Xometry egress contract

Use [`docs/workflows/ovd410-stable-egress.md`](../docs/workflows/ovd410-stable-egress.md)
for the exact production names, `/26` subnet, cost envelope, containment checks,
read-only verifier, and teardown order. Infrastructure creation and deletion
remain explicit operator steps; the ordinary deployment script never provisions
or removes a VPC, address, router, or NAT.

`deploy-cloud-run.sh` accepts `CLOUD_RUN_NETWORK`, `CLOUD_RUN_SUBNET`, and
`CLOUD_RUN_VPC_EGRESS` only as one complete tuple. Stable egress requires
`all-traffic`, the live Xometry-only worker, trace capture off, scale-to-zero,
and max instances one. Partial or weaker configuration fails before any cloud
preflight or deployment call.

The completed OVD-410 production experiment did not build or promote the merged
worker tree because that would also deploy the separately gated OVD-408 worker.
The governed diagnostic image was proved to contain those worker modules even
though the required production migration and reconciliation RPC were absent.
Disabled rollout and an empty vendor queue contain that mixed state, but it
cannot serve quote work. The accepted no-upload proof instead used a reviewed,
clean pre-OVD-408 worker source containing only the OVD-410 probe lifecycle
repair and stable-egress deployment guard. A separately qualified migration-
first release must promote the complete merged worker to both the service and
Job before OVD-206. For configuration-only changes, continue to use
`../scripts/configure-xometry-worker-egress.mjs` and
`scripts/configure-xometry-auth-probe-job.sh`, which preserve their existing
images and never execute the Job. Then run `npm run verify:xometry-egress` from
the repository root.

An exact image run on an operator workstation does not prove that interactive
authentication traversed the fixed NAT. Before replacing the governed snapshot,
follow the separately authorized
[`OVD-410` exact-runtime recovery procedure](../docs/workflows/ovd410-stable-egress.md#exact-runtime-recovery-through-the-fixed-path).
It uses a temporary no-external-address VM in the governed subnet, IAP-only SSH,
a loopback-only display, an Artifact-Registry-read-only identity, and the shared
OVD-420 default-deny exact-hostname recovery launcher; it removes the host and
live profile before either fresh-instance probe. The provider-free OVD-420 proof
does not qualify the production hostname policy or replace OVD-410's separately
authorized live recovery and fresh-instance evidence.

### Required snapshot bucket controls

A snapshot bucket must satisfy all five of the following before any
snapshot-mode deployment may proceed:

- The bucket belongs to the same Google Cloud project passed as
  `GOOGLE_CLOUD_PROJECT`.
- Public access prevention is `enforced`.
- Uniform bucket-level access is enabled.
- Object versioning is enabled.
- A lifecycle configuration with well-formed rules and at least one cleanup
  action whose `action.type` is `Delete`; an absent, empty, malformed, or
  non-deleting lifecycle configuration does not satisfy the gate.

`./scripts/deploy-cloud-run.sh` enforces this gate: when snapshot mode is
configured it resolves the target project's numeric identifier, describes the
bucket, and pipes both values through
`../scripts/verify-snapshot-bucket-controls.mjs`, refusing to deploy when any
control is absent, the project identifiers differ, or either metadata source
cannot be read. The preflight reads the installed gcloud storage CLI's raw API
metadata (`projectNumber`, `iamConfiguration.publicAccessPrevention`,
`iamConfiguration.uniformBucketLevelAccess.enabled`, `versioning.enabled`,
`lifecycle.rule`) and normalizes it in memory before evaluation. It fails
closed on absent fields, unexpected types, a bucket owned by another project,
malformed lifecycle rules, or lifecycle policies without a deletion action. The
explicit `--project` on the bucket lookup is not treated as ownership proof;
the returned bucket project number must equal the resolved target project
number. Cross-project buckets are not supported. Enable a missing control with:

```bash
gcloud storage buckets update gs://PRIVATE_BUCKET --public-access-prevention
gcloud storage buckets update gs://PRIVATE_BUCKET --uniform-bucket-level-access
gcloud storage buckets update gs://PRIVATE_BUCKET --versioning
gcloud storage buckets update gs://PRIVATE_BUCKET --lifecycle-file=/path/to/lifecycle.json
```

### Rollback and snapshot-credential revocation

Rollback (documented only; never run automatically):

1. Confirm automatic quote rollout is disabled and the work queue is empty.
2. List revisions with `gcloud run revisions list --service overdrafter-cad-worker`
   and pick the last-known-good revision.
3. Verify that revision's secret/env bindings still resolve (a snapshot-mode
   deploy removes the `XOMETRY_STORAGE_STATE_JSON` binding, so a pre-snapshot
   revision needs that secret to still exist), then shift traffic with
   `gcloud run services update-traffic overdrafter-cad-worker --region "$CLOUD_RUN_REGION" --to-revisions=REVISION=100`.
4. After rollback, treat stored provider credentials as unauthenticated until
   re-proven, keep `max-instances=1` and `concurrency=1`, and leave rollout
   disabled. Fail closed: do not retry provider work automatically.

Snapshot-credential revocation (documented only; preserves fail-closed
readiness):

1. Disable rollout and confirm the work queue is empty with no probe or quote
   task running.
2. Revoke the worker service account's object role on the bucket so no further
   restore or persist can succeed.
3. Terminate or replace every existing worker instance. Deleting or revoking
   bucket access does not erase a profile that a running instance already
   restored into its memory or local disk.
4. Delete every object version of the profile archive; versioning keeps old
   generations, so delete each one.
5. Rotate the Xometry session by re-authenticating so prior cookies stop
   working.
6. Call revocation proven only after a fresh instance, started without bucket
   access or profile, fails readiness/authentication closed while rollout
   remains disabled. Re-seed an absent object exactly once with
   `--if-generation-match=0` before any deployment uses it again.

The production image installs pinned Playwright, Patchright, Camoufox and
uBlock Origin artifacts and verifies the downloaded Camoufox assets by SHA-256.
GeoIP database acquisition and lookup are disabled in every supported Camoufox
launch path. Saved identity values (including timezone/locale) remain unchanged;
this does not change customer geography or offer-origin semantics.

The image runs the worker as the non-root `pwuser` with `HOME=/home/pwuser`.
The service and job Chromium launchers (the Xometry launch and persistent
context, Fictiv, the provider portal kernel and the Xometry auth probe) pass
`chromiumSandbox: !PLAYWRIGHT_DISABLE_SANDBOX`. Playwright adds `--no-sandbox`
whenever `chromiumSandbox` is not `true`, so the setting must be passed
explicitly. The config default is `PLAYWRIGHT_DISABLE_SANDBOX=false`, which
requests the sandbox. An environment that cannot run it then fails at launch
with Playwright's "Chromium sandboxing failed!" and must set
`PLAYWRIGHT_DISABLE_SANDBOX=true`. Chromium's own log names the cause: "Running
as root without --no-sandbox is not supported" as root, or "No usable sandbox!"
without unprivileged user namespaces.
`scripts/deploy-cloud-run.sh` still defaults to `true`, so deployed Chromium
runs unsandboxed. That stays the deploy default until a protected Cloud Run
smoke shows sandboxed Chromium and Camoufox working as `pwuser` and the pinned
release-tuple contracts change with it.

The headed operator auth tools (`auth:xometry` with a Chromium engine,
`auth:fictiv` and `auth:vendor`) do not read `PLAYWRIGHT_DISABLE_SANDBOX`, so
Playwright launches their Chromium with `--no-sandbox`. The synthetic
browser-recovery comparison harness does not use the helper either, but it
passes `chromiumSandbox: true` itself, and the fixture launchers in the
recovery tests do the same, so the sandbox is required there.
`src/chromiumLaunchOptions.test.ts` keeps the list of launchers outside the
helper exact.

Camoufox assets live under `/home/pwuser/.cache/camoufox`. The files are
root-owned and not writable by `pwuser`, so the worker cannot modify them in
place. The parent directory belongs to `pwuser`, so permissions do not prevent
the runtime user from replacing the tree as a whole, and the launch preflight
checks structure and versions only. The Playwright base image also ships
`/ms-playwright`, where the Chromium builds live, world-writable (mode 0777),
so the runtime user can replace those browsers too. The pinned `WORKER_TEMP_DIR`
(`/root/.cache/overdrafter-worker`) is pre-created and owned by `pwuser`.

The recovery-host launcher (`scripts/ovd420-recovery-egress-control.sh`) runs
this same image with an explicit `--user 0:0`. Its recovery-phase directory,
phase marker and credential directory are root-owned with mode 0700, and the
in-container phase reporter requires a uid-0 marker, so `pwuser` could not write
them. The launcher still drops every capability and sets `no-new-privileges`;
`HOME` stays `/home/pwuser`. Without capabilities uid 0 has no DAC override,
so the image makes `/home/pwuser` traverse-only (0711) and uid 0 reaches the
root-owned Camoufox assets through it. The documented credential/profile export
run in `docs/workflows/ovd410-stable-egress.md` also passes `--user 0:0`, because
it reads that root-owned profile and writes the archive into the same directory.

None of these paths has run against an image built from this Dockerfile yet.
OVD-610 tracks the first real recovery-host launch with `--user 0:0` (including
the profile export), the first sandboxed Chromium and Camoufox launches as
`pwuser`, and the deploy-default flip together with the pinned release-tuple
contracts. All three are protected.

Use `npm --prefix worker run install:camoufox` for local browser installation.
The repository installer supplies the pinned browser and add-on without invoking
upstream `camoufox-js fetch`, which also downloads a GeoIP database. Direct
upstream fetch/test commands are not supported setup paths. An existing cache
containing an MMDB requires a separate retention/removal decision; the installer
must not erase it automatically. New image builds check MMDB absence, and fresh
image qualification must independently confirm it. Historical database-bearing
images/caches and their retirement obligations are unaffected by this change.

A Camoufox profile export excludes Firefox's
singleton `lock` only after confirming its owner process has stopped, alongside
Chromium's `Singleton*` links; all other links remain invalid and fail snapshot
validation.

Bootstrap, export, restore, probe, and live profile operations use one atomic
sidecar lock directory for the full credential lifecycle. A sidecar left by a
crashed process is not reclaimed automatically: first prove no browser or worker
still owns the profile, then remove only that exact sidecar before retrying.

Camoufox profiles also include a private, versioned launch-identity file. The
bootstrap holds the profile lifecycle lock, then atomically moves any existing
verified identity to a recovery-only path before it opens the interactive
browser. This keeps the exact fingerprint available after an interrupted or
failed attempt without allowing export, probing, or live use. If the interactive
dashboard classifier passes, the bootstrap closes that browser and
cold-relaunches the same profile and fingerprint under the production probe's
bounded request, browser-worker, WebSocket, WebRTC, WebTransport,
service-worker, and timeout guards.
The fresh context starts offline, closes restored tabs, disables page-created
network workers, and is brought online only after HTTP and WebSocket guards are
installed. It recreates the verified identity marker and confirms export
eligibility only after that fresh context also positively classifies the
authenticated dashboard. A positive
interactive bootstrap by itself is insufficient. Any bootstrap or cold-proof
failure leaves the marker absent. Export, restore, probing, and live quoting
fail closed when the identity is absent, invalid, or the cold relaunch returns
login, anonymous, provider-error, CAPTCHA, or ambiguous evidence. Hosted
Camoufox uses its virtual display rather than true headless mode, so the restored
launch keeps the headed rendering characteristics used during bootstrap while
reusing the exact saved fingerprint configuration. Local recovery and probing
on non-Linux hosts keep that same headed rendering mode without requesting the
Linux-only virtual display; the browser window remains visible for the bounded
cold-relaunch proof.

After authenticating a dedicated profile under the exact production Linux
browser/runtime and closing the browser, create the seed archive with:

```bash
cd worker
XOMETRY_USER_DATA_DIR=/absolute/path/to/dedicated-profile \
XOMETRY_BROWSER_ENGINE=camoufox \
npm run export:xometry-profile -- /secure/temp/xometry-profile.tgz
```

The exporter refuses an active browser profile, writes the required manifest,
checks the engine-specific cookie database, excludes Chromium singleton links,
and validates archive paths, entry types, and size. During the separately
approved infrastructure step, seed an absent object exactly once:

```bash
gcloud storage cp --if-generation-match=0 \
  /secure/temp/xometry-profile.tgz \
  gs://PRIVATE_BUCKET/profiles/production.tgz
```

Delete the local archive securely after verifying the private object. Never
overwrite an existing seed without first disabling rollout and following the
credential-revocation procedure.

Before any CAD transmission, run the exact deployed image in two independent
single-task Cloud Run Job executions with the snapshot bucket/object and the
same worker service account. Configure the Job with `--tasks=1`,
`--parallelism=1`, and `--max-retries=0` so a failed or ambiguous probe is never
repeated automatically. Let the first execution terminate fully, confirm the
profile generation was not replaced, and start the second as a genuinely fresh
execution. Override the Job command with:

```text
node dist/tools/probeXometryProfileAuth.js
```

The probe restores one exact snapshot generation, launches the configured
production Playwright or Camoufox persistent context offline, closes restored
tabs, disables page-created network workers, installs its HTTP and WebSocket
guards, brings the guarded context online, and navigates only to the quote
dashboard. It allows only Xometry-owned HTTPS GET/HEAD/OPTIONS requests plus
query-only GraphQL POSTs to Xometry's two dashboard endpoints, blocks
WebSockets, WebRTC, and WebTransport, disables Camoufox service workers before
the restored profile starts, performs no click or file-selection action, does not
persist the locally changed profile, and emits sanitized JSON evidence on stdout
(classification, bounded route category, engine, generation, and blocked method
names). It fails closed on login, anonymous quote-home, CAPTCHA, provider-error,
missing/corrupt/incompatible snapshot, or ambiguous dashboard evidence. Do not
capture a screenshot, raw DOM, trace, request body, cookie, or account
identifier for this credential proof.

Only when the result is `authenticated_dashboard_not_confirmed` does the probe
also write one `fixtureHealFingerprint` JSON line to stderr, for selector
repair. That line is a read-only structural summary of the same page: route
class, landmark and element counts, the reviewed UI labels and test IDs that
appear, and per-selector match counts for the locator groups. No raw DOM, HTML,
other page text, screenshot or trace is captured or emitted, which is what the
evidence's `domCaptured: false` attests. See the "Selector repair" section of
[`docs/provider-integration.md`](../docs/provider-integration.md#auth-probe-result-authenticated_dashboard_not_confirmed).

This evidence proves the worker's client-side transport allowlist, disabled
alternate page transports, and absence of user-input interaction or file
selection. It does not claim knowledge of arbitrary server-side behavior behind
an allowed provider GET or query-only resolver; record the result as "no
client-observed mutating request," not as absolute proof of provider internals.

For a local dry run against the same environment contract:

```bash
cd worker
XOMETRY_PROFILE_SNAPSHOT_BUCKET=PRIVATE_BUCKET \
XOMETRY_PROFILE_SNAPSHOT_OBJECT=profiles/production.tgz \
XOMETRY_BROWSER_ENGINE=camoufox \
npm run probe:xometry-auth
```

Both Cloud Run Job executions must use the worker service account so metadata-server
credentials can read the private object; it does not need the Supabase service
role secret. Keep automatic quote rollout disabled and confirm the work queue
is empty before and after every probe. One success, a local dry run, or a
historical success is insufficient. Do not proceed if either execution is
ambiguous, returns `login_required`, changes the object generation, or records a
blocked method or interaction.

## Production Build

Build the production bundle:

```bash
cd worker
npm run build
```

Run the production entrypoint locally:

```bash
cd worker
node dist/index.js
```

The worker now starts a lightweight HTTP server on `PORT` and exposes:

- `/health`
- `/healthz` for non-Cloud Run environments
- `/ready`
- `/readyz` for non-Cloud Run environments

Cloud Run reserves some paths ending in `z`, and its frontend can intercept
those requests before they reach the container. Use `/health` for Cloud Run
liveness checks and `/ready` for worker readiness.

Debug routes are intentionally not part of the deployed contract. `/debug/events`,
`/debug/extraction/models`, `/debug/extraction/models/refresh`, and
`/debug/extraction/preview` are available only from loopback clients while the worker
is running in a non-live mode. When `WORKER_MODE=live`, those routes return HTTP 403.

## Cloud Run Deployment

This worker is packaged for Cloud Run as a service, not a Cloud Run job.

Why:

- The runtime is a long-lived queue poller.
- Browser automation runs longer than a typical webhook request.
- The deploy script defaults to `min-instances=0` with `WORKER_DRAIN_ON_REQUEST=on`:
  the worker claims tasks only inside an authenticated `POST /drain` from Cloud
  Scheduler, runs with request-based CPU (`--cpu-throttling`), and is not billed
  while idle. See [the scale-to-zero runbook](../docs/runbooks/worker-scale-to-zero.md).
- `WORKER_DRAIN_ON_REQUEST=off` restores the continuous poll loop with
  `--no-cpu-throttling`. Combined with `CLOUD_RUN_MIN_INSTANCES=1` it keeps an
  instance billed around the clock (about $90 a month at 2 vCPU and 2 GiB), so
  use it only as a deliberate, temporary override.

Grant the validation caller `roles/run.invoker`, then wake the private worker while
queued work is waiting:

```bash
gcloud run services add-iam-policy-binding overdrafter-cad-worker \
  --region "$CLOUD_RUN_REGION" \
  --member "user:your-email@example.com" \
  --role roles/run.invoker

SERVICE_URL="$(gcloud run services describe overdrafter-cad-worker \
  --region "$CLOUD_RUN_REGION" \
  --format='value(status.url)')"

curl -fsS -X POST \
  -H "Authorization: Bearer $(gcloud auth print-identity-token)" \
  "$SERVICE_URL/drain"
```

In drain mode (the default) `POST /drain` wakes the worker to claim queued
tasks; `GET /health` only answers the probe and claims nothing.

Create the secrets once:

```bash
printf '%s' "$SUPABASE_SERVICE_ROLE_KEY" | gcloud secrets create supabase-service-role-key \
  --replication-policy=automatic \
  --data-file=-

gcloud secrets create xometry-storage-state --replication-policy=automatic
gcloud secrets versions add xometry-storage-state \
  --data-file=/absolute/path/to/xometry-storage-state.json
```

If the secret already exists, add a new version instead:

```bash
printf '%s' "$SUPABASE_SERVICE_ROLE_KEY" | gcloud secrets versions add supabase-service-role-key \
  --data-file=-
```

Drawing model fallback can use the direct OpenAI or Anthropic API. Create one
provider secret and pass its name during deployment:

```bash
printf '%s' "$ANTHROPIC_API_KEY" | gcloud secrets create anthropic-api-key \
  --replication-policy=automatic \
  --data-file=-
```

Deploy from the `worker/` directory:

```bash
cd worker
XOMETRY_PROFILE_SNAPSHOT_BUCKET=private-xometry-profile-bucket \
XOMETRY_PROFILE_SNAPSHOT_OBJECT=profiles/production.tgz \
XOMETRY_BROWSER_ENGINE=camoufox \
GOOGLE_CLOUD_PROJECT=your-project-id \
CLOUD_RUN_REGION=us-west1 \
SUPABASE_URL=https://your-project.supabase.co \
./scripts/deploy-cloud-run.sh
```

Those three Xometry settings are required for the controlled 1.0 deployment.
Omitting them selects the script's legacy Playwright storage-state mode and is
not an approved 1.0 deployment.

The deploy script already defaults to no idle instance (`CLOUD_RUN_MIN_INSTANCES=0`);
setting it explicitly is equivalent:

```bash
CLOUD_RUN_MIN_INSTANCES=0 \
XOMETRY_PROFILE_SNAPSHOT_BUCKET=private-xometry-profile-bucket \
XOMETRY_PROFILE_SNAPSHOT_OBJECT=profiles/production.tgz \
XOMETRY_BROWSER_ENGINE=camoufox \
GOOGLE_CLOUD_PROJECT=your-project-id \
CLOUD_RUN_REGION=us-west1 \
SUPABASE_URL=https://your-project.supabase.co \
./scripts/deploy-cloud-run.sh
```

For a staging worker against the staging Supabase project, set
`OVERDRAFTER_DEPLOY_ENV=staging` with `WORKER_MODE=simulate` and a
`SERVICE_NAME` and secret names ending in `-staging`; the script refuses live
mode and any other name. See
[docs/staging-env-wiring.md](../docs/staging-env-wiring.md).

To inject a provider key from Secret Manager, add either
`OPENAI_API_KEY_SECRET_NAME=openai-api-key` or
`ANTHROPIC_API_KEY_SECRET_NAME=anthropic-api-key`. Production deployments
remove any previously configured `OPENROUTER_API_KEY` secret binding.

The worker image build preserves the committed `package.json` and
`package-lock.json` byte-for-byte. It snapshots their SHA-256 values before
`npm ci`, verifies them after installation, and runs production pruning with
`npm prune --omit=dev --no-save` before verifying them again. Pruning still
removes development-only packages; it must not rewrite the reviewed lockfile
with recalculated peer metadata. Any package-input mutation fails the build.
Image qualification still checks the original source lock, installed package
versions, and compiled-file hashes; a passing build alone is not qualification.

The deploy script:

- builds from `worker/Dockerfile`
- configures a single-instance Cloud Run service
- injects `SUPABASE_SERVICE_ROLE_KEY` from Secret Manager
- injects `XOMETRY_STORAGE_STATE_JSON` from Secret Manager only for the legacy/default storage-state deployment
- when both snapshot settings are present, configures the private profile object and removes the storage-state binding; this is the current private 1.0 deployment mode
- accepts Direct VPC `network`, `subnet`, and `all-traffic` egress only as one
  complete fail-closed tuple and preserves the bounded Xometry validation controls
- optionally injects direct `OPENAI_API_KEY` or `ANTHROPIC_API_KEY` credentials from Secret Manager
- enables the Chromium flags that are typically needed in Cloud Run

In Cloud Run, treat `/health` and `/ready` as the only supported HTTP endpoints.
The worker debug routes are disabled because the deployed service runs with
`WORKER_MODE=live`.

Recommended first-pass settings:

- `min-instances=0` with drain-on-request mode and the authenticated `POST /drain` scheduler wake
- `max-instances=1`
- `concurrency=4` in drain mode (`1` with the poll loop)
- `cpu=2`
- `memory=2Gi`
- `timeout=3600`

Notes:

- The worker service should stay private. The deploy script uses `--no-allow-unauthenticated`.
- `XOMETRY_STORAGE_STATE_JSON` is written to a temporary file only in legacy storage-state mode. Profile snapshot mode is mutually exclusive.
- When the hosted Xometry snapshot no longer authenticates, stop without retry and follow the governed revocation, exact-runtime re-authentication, generation-zero reseed, and two-execution fresh no-upload probe procedure. Fictiv requires a separately reviewed deployment.
- If production runs with `WORKER_MODE=simulate`, the worker logs an explicit warning at startup.

## Notes

- The web app in the repo uses Supabase RPCs and direct table access.
- This worker intentionally lives outside the Vite app so browser automation can run in a proper long-lived process.
- `sendcutsend` is modeled as a CNC manual-follow-up lane in v1; its quote-only sheet lane serves only operator-approved live evaluation.
- The live Xometry and Fictiv adapters fail closed if login or captcha is encountered.

## OpenClaw Task A Gate

Use the OpenClaw validation gate after a live quote run to decide if Task B can proceed.
The gate inspects persisted `vendor_quote_results` rows for `xometry` and `fictiv` and classifies each vendor as:

- `real_quote`
- `blocked`
- `synthetic_or_stub`
- `insufficient_evidence`

Run:

```bash
cd worker
npm run validate:openclaw-gate -- --quote-run-id <quote-run-id>
```

Optional report file:

```bash
cd worker
npm run validate:openclaw-gate -- --quote-run-id <quote-run-id> --out /tmp/openclaw-gate-report.json
```

Exit codes:

- `0`: gate pass (both target vendors have real quote evidence with persisted price + lead time)
- `1`: gate fail (anti-detection, stub/simulation, or insufficient evidence)
- `2`: invalid CLI input or runtime error

## Spreadsheet Quote Import

Use the generic workbook importer for spreadsheets shaped like `Quotes Spreadsheet.xlsx`:

```bash
cd worker
npm run import:quotes -- --workbook /absolute/path/to/Quotes\ Spreadsheet.xlsx --organization-id <org-id> --existing-shared-project-jobs
```

Notes:

- `All Quotes` is the source of truth for scatter-chart quote data.
- `Finishing Quotes` is not imported into `vendor_quote_results` or `vendor_quote_offers`.
- `--existing-shared-project-jobs` resolves workbook batches like `QB00001` to existing shared-project jobs by project name, part number, and normalized revision, replaces quote data in place for overlapping jobs, and creates a missing shared-project job inside the existing batch project when the workbook contains a new part that does not already exist there.
- Batches with no supported `All Quotes` supplier rows are skipped explicitly.
