# OverDrafter Architecture

Last updated: September 4, 2026

## Purpose

This document defines the major architectural boundaries in OverDrafter. It exists to keep product, engineering, and workflow discussions grounded in the same system model.

## How to read this document

Sections marked **As-built** describe what is deployed and must be verifiable against the tree. Sections marked **Target** describe intended direction and are not implemented.

Keep the two labelled and separate. When the two were written in the same voice, the document stopped functioning as a check on the code: two separate drawing-extraction implementations coexisted for months, with the eval harness measuring the one production never ran, and nothing in these pages made that visible. If you cannot point at the code for a paragraph in an As-built section, it belongs under Target.

## System overview (As-built)

OverDrafter turns CAD and drawing uploads into comparable manufacturing quotes.

Clients upload STEP and PDF files into project-scoped workspaces. An asynchronous worker extracts structured part requirements from those files, preferring deterministic label-anchored parsing and calling a vision model only when critical fields are missing, weak, or contested. Extraction output carries per-field confidence, evidence, and provenance, and fails closed rather than guessing. Reviewed capability profiles produce an immediate client-safe sourcing result. For Pro organizations, approved requirements can also drive server-side vendor portal automation, whose successful results normalize into the canonical quote model.

## System overview (Target)

The intended direction is a manufacturing co-pilot that may span design,
quoting, and authorized procurement work. Detailed future capabilities and
priority live in the Linear Product Portfolio & Future Capability Index. This
document records only architectural boundaries that must survive promotion.

## Subsystems

### 1. Web application layer
- authentication entry points
- client auth bootstrap performs one browser-local Supabase session restore before protected-route decisions run, and later session refreshes use live auth reads rather than the memoized startup snapshot
- route guards must wait for initial auth restoration before treating the user as signed out
- workspace-facing navigation and application shell
- client launch navigation presents `Projects | Assemblies | Parts` with a search box; `Project` remains the backing
  collaboration and procurement-workflow container, and quotes live on the part, assembly, or project they price
- client intake UI
- artifact-first client workspaces with contextual intelligence rails and chat as a secondary tool
- project browsing and creation flows remain reachable from part context and legacy routes
- assembly and part management inside a project
- internal estimator interfaces
- quote comparison and package publication surfaces
- route-local page composition for complex screens, with reusable quote-domain logic staying in `src/features/quotes/`

### 1a. iOS application layer

**As-built**

- the universal SwiftUI target lives under `ios/` and supports iPhone and iPad
- iPhone uses native Parts, Quotes, and Search tabs; iPad uses the same destinations in a native split view
- the first release hosts the corresponding access-controlled web workflow in a shared persistent `WKWebView`
  session so authentication, uploads, and quote mutations retain one implementation
- production and preview navigation is restricted to the configured HTTPS origin; unsupported or unsafe schemes are
  blocked and external main-frame HTTPS links leave the app; secure third-party subframes remain embedded for
  payment elements
- email/password authentication is the supported first-release path inside the app; social OAuth controls are hidden
  in `?app=ios` workspaces
- the native tabs still read Parts, Quotes, and Search; on the web `/quotes` redirects to Parts, but `/quotes?app=ios` keeps
  the quote list for the native Quotes tab, and `?app=ios` pages show a `Projects | Assemblies | Parts` row under the
  header. Remains: the native Quotes tab becomes Assemblies in a later iOS change, after which `/quotes?app=ios` can redirect too

**Approved target**

- signed-out launch is a native welcome surface that authenticates through the
  OverDrafter website in `ASWebAuthenticationSession`
- the production browser callback is a claimed, exact HTTPS route and contains
  only an opaque single-use handoff code and transaction state
- a dedicated bootstrap web view redeems the handoff through an HTTPS POST and
  establishes the Supabase session in the same persistent
  `WKWebsiteDataStore` used by workspace destinations
- workspace destinations are not created until bootstrap or cold-launch
  session restoration succeeds
- the native shell grows to `Inbox | Parts | Quotes | More` with a separate,
  capability-gated Ask action
- later fully native feature screens may replace individual web destinations
  without changing their domain routes or authorization boundaries

### 1b. Mobile browser-auth bridge (As-built server boundary)

The iOS browser and the app `WKWebView` are intentionally separate security and
storage contexts. The implemented website bridge connects them without placing Supabase
credentials in a callback URL or native persistence:

- `GET /auth/mobile/start` validates version, state, PKCE S256 challenge, and an
  allowlisted relative return route
- the website creates a ceremony-scoped, transfer-only Supabase session; social
  OAuth uses separate provider state/nonce/PKCE and a dedicated provider
  callback bound to the unpredictable browser transaction; only its PKCE
  verifier persists in namespaced `sessionStorage`
- browser completion atomically claims the transaction before refresh-token
  rotation, verifies that session, stores it in a short-lived encrypted server
  envelope, and redirects to the exact claimed HTTPS callback
- the callback fragment contains only opaque `code` and `state` values
- `POST /auth/mobile/bootstrap` verifies PKCE, atomically consumes the handoff,
  requires the fixed native request marker and host before session persistence,
  and runs `supabase.auth.setSession(...)` plus a server-backed
  `supabase.auth.getUser()` check in the shared app website data store
- handoff material is at least 256 bits, expires within two minutes, and is
  single-use under concurrent redemption
- logout, relaunch, revocation, and account switching clear subject-bound
  caches before a different session can be published

The public boundary is one same-origin Vercel Function at
`api/mobile-auth.ts`. Dedicated ceremony and bootstrap bundles are emitted at
stable first-party asset paths; neither ceremony imports the normal application
bundle. Credential-adjacent state is isolated in forced-RLS `private` tables and
is reachable only through fixed-search-path, service-role-only RPCs. The
database owns the atomic `authenticating -> verifying -> completed -> consumed`
transitions, source `auth.sessions` check, envelope clearing, persistent rate
counters, and bounded cleanup. Vercel Cron invokes cleanup daily with
`CRON_SECRET`; terminal rows are retained for seven days and safe audit metadata
for thirty days.

The versioned endpoint, storage, failure, lifecycle, and threat contracts are
canonical in
[`docs/mobile-authentication-contract.md`](docs/mobile-authentication-contract.md).
The server/browser half is implemented by `OVD-219`. The native welcome,
claimed-HTTPS callback capture, shared-store bootstrap host, local-scope logout,
and account switching remain the `OVD-221` target and must pass the physical
device release gate before this flow replaces the current embedded sign-in.

### 2. Backend data and domain layer
- persistence of workspaces, projects, parts, jobs, files, quotes, packages, and service request records
- role-aware data access
- workflow state transitions
- auditability for sensitive actions
- RFQ metadata boundaries that distinguish shared RFQ/project context from line-item requirements

### 3. Storage and file-reference layer
- storing uploaded CAD files and drawings
- associating files with jobs, parts, or projects
- preserving file metadata and provenance
- storing renderer-versioned CAD preview assets whose source CAD file remains explicit

### 4. Intake and reconciliation layer
- receiving uploaded files and prompt text
- creating draft/intake/job records
- reconciling uploaded files into candidate part groupings
- exposing newly uploaded parts in the client workspace immediately, before extraction finishes
- identifying or collecting the requested service type before service-specific parsing runs

### 5. Extraction and asynchronous worker layer
- extracting structured part requirements from files
- preserving raw drawing-derived values and evidence in `drawing_extractions`
- normalizing quote-facing requirement fields separately in `approved_part_requirements` / `spec_snapshot`
- generating previews and auto-approving extracted requirements for normal quote preparation
- generating deterministic isometric CAD previews during normal extraction and dedicated backfill tasks
- supporting preview-only debug reruns in `debug_extraction_runs` without mutating canonical extraction or approved requirements
- failing closed into review when field confidence is low or candidates conflict
- running long-lived or queued work
- surfacing processing status and failures without blocking part navigation

### 6. Quote orchestration layer
- validating whether a client-facing part package is ready for quote collection
- recording quote request intent and collection mode separately from quote run execution
- returning ranked provider recommendations and official RFQ links for supported packages without creating worker or operator work
- resolving the organization-level `automatic_quote_collection` entitlement before automatic vendor work is queued
- initiating automated quote retrieval where supported
- retaining manual quote entry and imported quote paths as internal-only compatibility mechanisms
- normalizing quote outputs into a canonical internal model
- materializing spreadsheet or manual lane data into `vendor_quote_results` and canonical per-lane `vendor_quote_offers`
- snapshotting each outbound vendor/part/quantity disclosure into an immutable `quote_request_lanes` record with an internal-only versioned fingerprint
- storing vendor-stated offer validity, its normalized source/duration, original terms, and provenance separately from collection freshness
- exposing a fingerprint-free lane eligibility projection to clients while keeping scope fingerprints and lane rows service-only
- previewing one server-computed Xometry beta disclosure scope only for an eligible member of the exact organization; the preview binds the current notice, explicit inch/millimeter model-unit declaration, trusted file hashes, reviewed requirements, provider, and quantity
- rendering that server-computed scope in a dedicated Xometry confirmation dialog; all three affirmations begin unchecked, and any organization, provider, units, fingerprint, policy, or envelope change discards the prior approval state before another request can be submitted
- atomically recording a private append-only dispatch permit and its one matching Xometry request/run/result/lane/task only after three explicit authority, export-control, and quote-only affirmations; compatibility automatic-request RPCs fail closed until that confirmation contract is used
- reauthorizing the claimed task through a service-role-only preflight after file staging and immediately before adapter invocation; the preflight rechecks the immutable permit/task/lane identities, current beta and entitlement state, rollout, exact Xometry-only provider configuration, and both staged and current scope fingerprints, while the live Xometry adapter independently refuses browser launch without that bounded non-export-controlled authorization
- requiring billing-admin capability, AAL2, a reason, and an append-only audit event before invalidating an offer and releasing one immediate replacement request
- exposing client-safe quote comparison data through `public.api_list_client_quote_workspace`, rather than direct client reads from internal-only quote tables
- validating adapter results before they can become offers (`OVD-463`, as-built, pure) through `worker/src/providerResultValidation.ts`: `validateProviderResult` binds a candidate to the authorized provider, task, lane, permit, run, envelope and policy revision, package identity and quantity, then checks USD currency, finite prices consistent with quantity, lead time, HTTPS destination allowlist, collection freshness and vendor validity, typed geographic origin with provider text evidence, unique offer identifiers and complete option sets. It rejects simulated results, adapter admission claims and credential material, and it fails closed with one typed `ProviderResultRejection` (finite code, retry disposition, bounded issue paths, never adapter values) that `toAdminRejectionDiagnostic` shapes for admin visibility. `toDeliveryObservation` feeds validated offers into the OVD-569 projection with fees, tax and shipping left unknown. Nested provenance values, quote URL query strings and fragments, and the adapter revision are scanned for credentials, `validUntil` is inclusive to match the OVD-569 projection, a vendor stated duration is turned into an expiry from the quote time, and `retryBudget` is a fixed per code cap that the caller must enforce. `OVD-464` wires it into the generic provider route before persistence and enforces that cap
- projecting delivered cost and arrival (`OVD-569`, as-built, pure) through `shared/delivered-cost-arrival.ts`: `projectDeliveredCostAndArrival` takes one immutable provider observation plus a hypothetical order instant, business calendar, and at most `MAX_SHIPPING_SCENARIOS` shipping scenarios, and returns a frozen, versioned projection of component costs and arrival with `confirmed`/`estimated`/`unknown` provenance. Unstated tax, fees, shipping, transit, lead time, and expiry stay unknown; caller assumptions are labeled estimated; fixed provider delivery dates override lead-time duration. `src/features/quotes/delivered-cost-arrival-input.ts` maps `ClientQuoteSelectionOption` into it. It reads no clock, persists nothing, and changes no quote evidence, validity, or dispatch behavior

Hosted Xometry session boundary (as-built and active target):

- the private worker restores one exact generation of a closed Camoufox profile
  and its versioned launch identity into local ephemeral storage; browser profile
  databases never run on Cloud Storage FUSE or another network filesystem
- bootstrap, cold relaunch, the no-upload authentication Job, and live adapter
  share the same profile and fingerprint contract, while snapshot replacement
  uses generation preconditions and the documented credential-revocation path
- the production worker and authentication Job share the exact OVD-410 custom
  subnet and manually addressed Public NAT path with all-traffic Direct VPC
  egress; the sanitized live verifier confirms the bounded configuration, and
  two independent one-task, zero-retry fresh-instance probes authenticated the
  dashboard without interaction, file selection, mutation, or persistence
- interactive recovery uses the exact retained worker image on one short-lived
  Compute Engine VM in that subnet with no external address, an IAP-only SSH
  rule, a localhost-only browser display, and a dedicated service account that
  can read only the worker Artifact Registry repository; it cannot access the
  snapshot bucket, Supabase, or Cloud Run. The browser container is also denied
  access to the Compute Engine metadata endpoint. The VM, rule, binding, live
  profile, and local transfer archive are removed before either fresh-instance
  probe
- `OVD-410` owns the owner-approved High-complexity and cost-bearing target:
  its shared-egress cloud postconditions, exact-path recovery, verified export
  and teardown, generation-zero reseed, narrow-access restoration, and two
  fresh-instance no-upload probes passed. This proves the governed session and
  network contract for OVD-410 only; it does not authorize OVD-419 deployment,
  OVD-206 quote traffic, or any upload, quote, order, rollout, or billing action
- both interactive recovery commands use the same versioned OVD-420 launcher:
  an internal Docker network can reach only host-bound allowlist DNS and a TCP
  gateway that routes an approved exact TLS SNI to install-time resolved,
  public-IPv4-only pinned backends. A bounded, loop-free DNS CNAME chain may
  connect the exact policy hostname to those terminal addresses, but aliases
  remain resolution metadata and never become browser DNS or SNI policy. The
  gateway does not perform runtime DNS resolution. Readiness revalidates the
  canonical, exact-policy-scoped, public-IPv4-only pinned map and rendered
  gateway configuration; it does not re-query mutable upstream DNS after the
  install-time map is accepted. Ordered host firewall denies
  prevent direct, metadata, private,
  alternate-DNS, UDP/QUIC, and IPv6 bypasses. A canonical policy digest derived
  in the protected operator environment—not instance metadata—is checked before
  and after each browser lifecycle. The launcher shares host IPC only on the
  dedicated, single-tenant recovery VM so the browser can render through the
  host Xvfb display; the VM is deleted before any later probe and must not carry
  another application workload
- the OVD-420 provider-free network proof establishes the enforcement mechanism,
  not the production hostname inventory or provider authentication. OVD-410
  owns review of the exact production policy and every live recovery,
  cold-relaunch, reseed, and fresh-instance proof

Provider admission registry (as-built, metadata only):

- `private.quote_provider_admission_policies` records one explicit default-off
  policy for every current provider enum value, including reviewed evidence,
  permission basis, supported process/file envelope, session ownership, and
  expiry where applicable
- `private.quote_provider_admission_policy_history` preserves every policy
  revision as append-only typed evidence; current rows cannot be deleted or
  rewritten without a never-reused policy revision
- evidence references are restricted to Linear issue IDs, while permission
  basis and change reason use bounded non-sensitive vocabularies; credentials,
  provider accounts, browser sessions, files, hashes, and raw responses do not
  belong in either registry table or the resolver response
- generic approval requires a permission basis of provider terms that allow
  automation, written provider authorization, or owner approval
  (`owner_approved`, OVD-641), plus the same complete evidence, envelope,
  session ownership, reviewer, and unexpired review as every other basis;
  account ownership and the specialized Xometry controlled-beta basis cannot
  authorize generic dispatch
- the text-input private resolver is executable only by `service_role`, treats
  missing, unknown, incomplete, expired, disabled, and non-generic policies as
  non-dispatchable, and has no client-visible API
- Xometry is recorded as `controlled_beta_only` with generic dispatch disabled;
  every other current provider is disabled
- admission metadata is not a dispatch permit, customer confirmation,
  entitlement, rollout grant, session authorization, or adapter configuration;
  the only consumer is the default-off `OVD-458` generic permit request below,
  which additionally requires an active reviewed envelope; no routing,
  preflight, or worker behavior consumes it

Capability observation ledger and service boundary (`OVD-512`, `OVD-513`, `OVD-514`):

- `private.capability_observations` retains bounded provider-upload observations
  indefinitely with server-generated insert time, a maximum 26-hour observation
  TTL, and a five-minute future-clock limit; raw account, customer, session,
  file, credential, and provider-response material is excluded
- the owner-only append primitive normalizes observed formats before ordered
  transaction locks; only identical key, scoped revision, and canonical payload
  replay returns the original row, while every conflict rejects
- updates, deletes, truncation, and direct table or sequence access by application
  roles are denied; the two public-schema RPCs are executable only by
  `service_role` and grant no direct access to the private append primitive
- the record RPC returns a scoped observation revision, never the private row ID;
  the resolver compares all tied-newest observations, including expiry, before
  classifying freshness, and returns bounded formats and an exact revision only
  for current unambiguous observations
- the worker wrapper over service-only RPCs records bounded observations and validates
  one current sanitized resolver row before using the existing capability decision
  contract; missing, stale, malformed, or contradictory observations fail closed
- the wrapper is not called by production queue or adapter dispatch; no client
  projection, provider action, or dispatch authority is added
- disabling the RPCs by revoking service execution preserves retained rows and
  append-only enforcement

Provider integration kit (as-built, non-authoritative):

- one closed, versioned manifest under `provider-integrations/<provider>/`
  records first-party identity/evidence, conservative capability knowledge,
  presentation metadata, adapter shape, and invariant quote-only/session rules
- generated web and worker catalogs project presentation and integration
  metadata only; they contain no admission, certification, permit, dispatch, or
  production-authority state, and the manually reviewed production-certified
  allowlist remains separate
- the provider-neutral portal kernel owns exact authorized bytes, isolated
  storage state, exact allowed origins, bounded browser behavior, sanitized
  artifacts, anchored offer trust, finite terminal states, and the unreachable
  checkout/order boundary; declarative definitions and custom adapters satisfy
  the same contract without replacing existing provider-specific safety gates
- standalone evaluation records versioned local evidence and cannot persist a
  customer offer, mutate admission, or enable routing
- `docs/provider-integration.md` defines the three separately gated provider
  lifecycle stages and the exact-file live-continuation boundary

Standalone live-provider evaluation (`OVD-407`):

- the worker exposes an operator-invoked evaluation harness that calls a named
  live adapter directly, outside Supabase queue routing and customer state
- the evaluation-only adapter registry invokes Xometry's dedicated evaluation
  entry point and applies
  `VendorQuoteAdapterInput.executionContext = "live_evaluation"`; the normal
  adapter entry point remains authorization-gated even if a caller supplies
  that context
- evaluation may use an authenticated provider session and operator-selected
  CAD plus a drawing where the adapter has a verified drawing flow, without
  provider admission, customer disclosure,
  entitlement/rollout, Xometry dispatch authorization, immediate production
  preflight, anti-bot certification, or order-prevention affirmations
- before upload, the harness requires an operator's non-export-controlled
  confirmation, copies the selected files into a private staging directory,
  binds the confirmation to their SHA-256 digests, and captures the verified
  bytes into in-memory upload payloads before browser work; provider adapters
  upload those captured bytes after any session, navigation, or selector waits,
  while generic portal adapters reject a selected drawing before browser launch
  until a provider-specific drawing control is verified
- evaluation output is local JSON and browser evidence; the harness does not
  write `vendor_quote_results`, create canonical offers, or admit a provider
- production queue execution goes through the dispatch routing seam below; it
  never sets the evaluation context and keeps the existing Xometry
  authorization contract

Provider-neutral dispatch envelope contract (`OVD-457`, as-built TypeScript contract; SQL producer `OVD-458`, worker consumer `OVD-459` via OVD-381 routing):

- `worker/src/providerDispatchEnvelope.ts` defines `provider-dispatch-envelope.v1`:
  one provider, one reviewed provider envelope, the OVD-379 admission policy
  revision/evidence reference, the Founding Beta notice revision, quote-only
  purpose and affirmations, actor/organization/job/part, exact source and
  outbound (v1: identity) file hashes, the opaque quote-lane scope fingerprint,
  request/run/result/lane/task identity, permit identity, an opaque session-
  binding identifier, the automatic-quote rollout revision, and issue/expiry
- parsing is exact-key and fail-closed; denials use one closed vocabulary in
  which only `preflight_unavailable` is retryable
- canonical text is byte-identical to PostgreSQL `jsonb::text`, so SQL and
  TypeScript fingerprints agree; `test-fixtures/provider-dispatch-envelope/v1.json`
  is the shared golden, substitution, malformed, evidence, and legacy matrix
- parsing and evidence reads copy own plain data once, including the nested
  admission-resolver arrays; class instances, accessors, and unknown evidence
  keys fail closed
- the session-binding identifier is bound and compared only; its liveness,
  lease ownership, and expiry are not evaluated by this contract and remain
  OVD-462 work, so no consumer may treat a matching binding as a live session
- OVD-462 adds the standalone worker lease manager
  (`worker/src/providerSessionLease.ts`; see `docs/provider-session-lease.md`):
  one owner per provider/account/environment session binding, generation
  fencing, bounded renewal, idempotent release and blocking manual-follow-up
  outcomes, all over opaque references. Its Postgres storage is the
  migration `supabase/migrations/20261012212325_ovd462_provider_session_lease.sql` applied in migration window 1,
  and the generic provider route holds the lease around the adapter call when
  `WORKER_PROVIDER_SESSION_LEASE=on` (OVD-381, `worker/src/providerTaskLeasePort.ts`;
  default off, Xometry not leased)
- admission requires the authoritative stored binding, the current service-only
  admission resolver row, rollout control, and permit state to agree; envelope
  fields, the reviewed-envelope list, and runtime observations can only deny
- legacy Xometry permit columns, task payload keys, worker authorization keys,
  and scope-preview keys map field-for-field; the legacy `policyRevision` key is
  the notice revision, not the admission policy revision. Bindings a legacy
  permit never recorded must be supplied explicitly and are never defaulted.
  Lifting a legacy permit takes file hashes from the supplied scope snapshot
  only when the caller-attested `private.quote_scope_fingerprint` of that exact
  snapshot equals the permit's `scope_fingerprint`; this module does not
  recompute that fingerprint
- resolver `reviewed_at`/`expires_at` must be offset-qualified ISO-8601 instants
  (PostgREST `timestamptz` text); offset-less, non-ISO, or unparseable values
  classify as `admission_evidence_malformed`, so the result never depends on the
  host time zone
- `outboundFiles` may be any non-empty subset of `sourceFiles` that contains the
  `cad` file; a drawing-less outbound set is valid
- the permit-state evidence carries no permit identity; it is trusted only
  together with the authoritative stored binding passed as `expected`
- the evidence clock `now` is caller-attested and decides permit expiry,
  admission expiry, and review-time checks. It must be canonical UTC
  millisecond text (`YYYY-MM-DDTHH:MM:SS.mmmZ`); any other form, including raw
  PostgreSQL `timestamptz` text such as `2026-10-03T12:05:00.123456+00:00`, is
  denied as `current_evidence_malformed`
- the existing Xometry RPCs, permits, fingerprints, and worker preflight are
  unchanged

Generic provider dispatch permit (`OVD-458`, as-built, off by default):

- `public.api_request_provider_dispatch` mints one
  `private.provider_dispatch_permits` row together with its exact
  request/run/result/lane/task in one transaction, or nothing. Xometry calls
  only delegate to `api_request_xometry_beta_dispatch` (and the preview to the
  unchanged legacy preview); the generic table rejects Xometry
- both admission paths take their row locks fail-fast: before validating, a
  fresh request locks the job and its quote line item FOR NO KEY UPDATE, its
  parts, approved requirements and CAD/drawing files FOR SHARE and its
  project FOR KEY SHARE (the generic path also its admission policy and
  reviewed envelope rows FOR SHARE), all NOWAIT, and refuses at once with
  `xometry_beta_job_busy` or `provider_dispatch_job_busy` while another
  transaction holds one of them (OVD-598, OVD-628); previews and exact replays
  take no row lock
- every other provider requires the OVD-379 registry to report it generically
  dispatchable and one active row in
  `private.provider_dispatch_envelope_reviews`; neither is seeded. Turning
  either off (new registry revision or envelope withdrawal) is the rollback
  switch and leaves the Xometry path untouched
- the transaction rechecks job authority, Founding Beta notice, commercial
  entitlement (the free-beta meter stays Xometry-only), rollout, explicit
  provider enablement, confirmed destination, one part, admitted process and
  file extensions, no special requirements, one quantity lane, exact scope
  fingerprint, notice, and envelope revision, plus the three affirmations.
  It holds the row locks above from validation through issuance and requires
  the created lane snapshot to equal the validated one, so a concurrent edit
  either committed first and is validated, makes the request refuse at once
  with `provider_dispatch_job_busy` while it is uncommitted, or waits for the
  permit transaction
- the permit stores the canonical `provider-dispatch-envelope.v1` text built in
  SQL; check constraints require it to equal the columns' canonical
  construction and its SHA-256 fingerprint. pgTAP proves byte parity with the
  shared OVD-457 golden
- approval references share the legacy organization-scoped advisory lock;
  exact replay is acknowledged only while the permit is unexpired and every
  fresh-path gate still holds, any differing replay is rejected, and a
  reference already used by the other path is rejected in both directions (a
  before-insert trigger guards the unchanged legacy Xometry table).
  Permits/revocations are append-only; revocation records the effective API
  role read from `request.jwt.claims` (PostgREST v12+ sets only that JSON;
  direct SQL without claims records the login role). Revocation and permit state (`active`, `revoked`, `expired`) are
  `service_role`-only private functions for OVD-459
- the rollback switches stop new generic permits only; permits and tasks
  already issued stay active until revoked explicitly
- each permit reserves the session-binding identifier `lease:<permit id>`;
  OVD-462 leases must adopt that identifier for the permit's task. It asserts
  no live session
- the live worker routes generic-permit tasks to the OVD-459 preflight (see
  worker routing below); with no reviewed generic envelope they are still
  denied before adapter launch
- the permit is not the only writer of `run_vendor_quote` rows: internal
  staff memberships can still insert `work_queue` rows through the pre-existing
  `work_queue_manage_internal` RLS policy (client roles cannot). Such a row has
  no permit, and the OVD-459 preflight below answers `permit_state_missing`
  for it

Service-role provider preflight (`OVD-459`, as-built, called by worker routing below):

- `public.api_authorize_provider_worker_dispatch` (service_role only, same
  inputs as the Xometry preflight) returns the legacy
  `api_authorize_xometry_beta_worker_dispatch` decision verbatim whenever the
  staged scope names Xometry; the specialized RPC itself is unchanged
- for generic permits it locks, in order, the claimed task and the permit row
  `FOR UPDATE` (a revocation either commits first and is seen or waits), then
  the result, quote request, and job `FOR SHARE` (client cancellation locks the
  request first, so it serializes the same way), then the job's parts,
  requirements, and files `FOR SHARE` in the OVD-458 issuance order, then
  registry/envelope rows
  and the shared Founding Beta and rollout advisory locks used by the OVD-458
  request path. Because the OVD-628 request path locks the job
  `FOR NO KEY UPDATE NOWAIT` first, a concurrent request on the same job is
  refused with `provider_dispatch_job_busy` (no wait) while a preflight holds
  the job `FOR SHARE`. It rechecks in that snapshot: claim/task/result/lane/request
  identity and lifecycle, job not archived and manufacturing-quote-only, task payload permit, envelope revision and
  fingerprint, permit state and expiry against the database clock, current
  registry revision/evidence and generic dispatchability, the active reviewed
  envelope, Founding Beta notice and enrollment, commercial entitlement,
  rollout enabled and unchanged revision, provider enablement, current source
  bytes, and staged plus current scope (one candidate evaluation). After every
  lock is held it re-samples the database clock and repeats the permit
  lifetime, admission expiry, and entitlement window checks against it.
  Vendor-configuration and lane rows are read without row locks (follow-up
  with OVD-567/568)
- it answers `provider-dispatch-authorization.v1`: either the stored canonical
  envelope text, fingerprint, expiry, session binding, and same-snapshot
  evidence (database clock, permit state, the OVD-379 resolver row, rollout
  control), or one terminal OVD-457 denial. It is read-only. Tasks without a
  generic permit (internal, service-created, legacy) get `permit_state_missing`
- `worker/src/providerDispatchPreflight.ts` strictly parses that response,
  verifies the fingerprint and canonical bytes, binds it to the worker's own
  claim, and re-runs `evaluateProviderDispatchAdmission`. Transport
  failures, timeouts, transient SQLSTATEs and PostgREST pool codes, and
  HTTP 0/408/500/502/503/504 responses that carry no SQLSTATE or PostgREST
  code are the only retryable outcome (`preflight_unavailable`); permission,
  argument, raised SQL errors, any other SQLSTATE (even on a 500), and
  other 4xx are terminal (`preflight_rejected`). A decision older than 5 s on the worker's monotonic
  clock (or with a non-finite or negative measured age) is refused as the
  same retryable `preflight_unavailable`, and remaining permit lifetime is measured from the
  returned database timestamp plus that age. The adapter runs only after an
  admitted decision. Generic admission also
  requires a code-reviewed envelope in `REVIEWED_PROVIDER_DISPATCH_ENVELOPES`,
  which lists none, so nothing is admitted in production
- rollback: revoke execute from service_role; Xometry keeps its specialized
  preflight. The wrapper is `SECURITY DEFINER` and delegates Xometry scopes to
  the specialized function, so revoking only the specialized Xometry RPC does
  not remove Xometry authority reached through the wrapper: a Xometry rollback
  must also revoke the wrapper (or drop the Xometry function, which makes the
  wrapper fail closed)

Provider-neutral worker routing (`OVD-381`/`OVD-464`, as-built):

- `worker/src/dispatchRouting.ts` is the single seam `handleVendorQuoteTask`
  uses to pick the dispatch boundary. Simulate mode and every Xometry task
  keep `quoteWithDispatchPreflight` unchanged (generic permit keys on a
  Xometry task are ignored)
- a live non-Xometry task whose payload carries both
  `providerDispatchPermitId` and `providerDispatchEnvelopeFingerprint` as
  strings runs `worker/src/providerTaskPipeline.ts` (OVD-464) through
  `providerTaskRoute.ts`, in this order: read the registered lane, the
  OVD-459 preflight, a byte check against the authorized outbound files, the
  OVD-462 session lease (only when `WORKER_PROVIDER_SESSION_LEASE=on`; default
  off, and on fails closed with `session_lease_unavailable` until the lease
  module lands), the OVD-461 seam around exactly the registered adapter, the
  OVD-463 validator (expectation from the authorization, candidate binding
  from worker state), one atomic `reconcile_vendor_quote_offers` write, then
  lease release. Every denial records a finite lane and task state with zero
  adapter calls; the claim is built only from the worker's own claimed task
  and result row
- retry on that route has one authority, `decideProviderTaskRetry`, keyed on
  `work_queue.attempts` as returned by `api_claim_next_task` (incremented
  atomically at claim, so a start that crashes still counts): only the first
  claim may requeue, and only for a pre dispatch transient
  (`preflight_unavailable`, lease contended or unavailable) where the adapter
  never started. Nothing requeues after an adapter start until OVD-734 makes
  permit consumption durable: the seam has already consumed the permit in the
  process local replay record, so a requeued claim on the same process could
  only end `authorization_replayed` while another process could still run it.
  An adapter failure that `isRetryableVendorTaskError` accepts before any
  provider mutation therefore settles to manual follow up as `adapter_failed`
  with no retry time, and the lane keeps `adapterStarted` and
  `providerMutationPossible` true. The
  pipeline runs the adapter in its own mutation phase and keeps the thrown
  error; any mutation evidence (the phase started or
  `providerMutationPossible`) settles to manual follow up as
  `adapter_failed_after_mutation`, deterministic codes and `unsupported` or
  `selector_drift` terminal states never requeue, and a validator refusal
  after a completed adapter run never requeues (the provider already holds
  the quote), whatever its `bounded` budget; a claim past
  `PROVIDER_TASK_MAX_CLAIMS` (2) settles to `attempts_exhausted` before the
  preflight, so at most one adapter start happens per task (the claim counter
  also counts requeues made before the pipeline, such as spend cap or
  staging retries, and the note says so); the claim RPC refusing such tasks
  itself is OVD-734 (window 2); terminal outcomes never requeue, and
  `provider_blocked` or `account_banned` also turn the provider off in that
  worker until the next UTC midnight. Today that day switch is reachable
  only through a `ProviderExecutionTerminalError` (`blocked` or `banned`)
  or a lease outcome; no `VendorAutomationError` code maps to a block or ban
- the replay key is the permit and envelope fingerprint alone, so a second
  dispatch on one permit in the same worker process (a requeue included) is
  refused `authorization_replayed`; durable per permit dispatch tracking
  across processes is OVD-734 (window 2)
- once the result and offers are written atomically, a later bookkeeping
  failure (request status read, job status sync, task completion) never
  overwrites `vendor_quote_results`: the task is marked failed with
  `post_persist_bookkeeping_failed`, best effort. The legacy Xometry path
  shares that guard; its success writes are unchanged
- every non persisted lane write (the generic outcome and the legacy catch
  path) is a compare and set that updates `vendor_quote_results` only while it
  is `queued` or `running`. If no row matched, the row is read back: an
  `instant_quote_received` or `official_quote_received` row means
  `reconcile_vendor_quote_offers` committed but its response was lost, so the
  result and live offers stand, the job status is synced, and the task is
  marked failed with `persist_ack_lost` and `vendorQuoteResultPersisted`
  true, never retried. Any other settled row is left as is and the generic
  task is failed with `lane_already_settled`
- any other live non-Xometry task stays on the specialized path and is
  refused with `dispatch_live_provider_not_permitted` before launch
- generic denials are recorded with their OVD-457 code as `failureCode` and
  `manualFollowUpReason`; only `preflight_unavailable` schedules a retry, and
  the generic error is a structured error for advisory triage
- a provider without a reviewed generic envelope, or without a registered
  adapter, is refused before the preflight; there is no fallback
- rollback: revert the OVD-464 branch in `handleVendorQuoteTask`; generic
  tasks then return to `quoteWithProviderDispatchPreflight`

Provider-neutral dispatch envelope SQL obligations (requirements for every SQL producer and consumer of the envelope, including the `OVD-458` permit builder above and the `OVD-459` preflight):

- build `sourceFiles` and `outboundFiles` in canonical role order (`cad` before
  `drawing`); jsonb preserves array order, so any other order produces a
  different fingerprint
- compute the fingerprint with schema-qualified built-ins,
  `pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(envelope::text, 'UTF8')), 'hex')`,
  not an unqualified extension `digest()`
- when lifting a legacy permit, compute the caller-attested
  `private.quote_scope_fingerprint` over the same scope snapshot value in the
  same statement that supplies the snapshot
- take the evidence clock `now` from the authoritative server clock (the
  database `now()` read in the same statement as the evidence), never from a
  client or the envelope, and render it as canonical UTC millisecond text, for
  example `to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`

Provider-neutral 1.0 target (remaining work, not yet as-built):

- beta activation requires an explicit effective provider set containing all
  six 1.0 providers, each independently admitted and production-certified for
  its own supported envelope: Xometry, Fictiv and Quickparts for the CNC
  validation package and RMFG, SendCutSend and OSH Cut for the sheet-metal
  validation package (Blaine, October 20, 2026; SendCutSend and OSH Cut added
  December 4, 2026); Weerg and Geomiq are 1.1
- enum/catalog presence, legacy fallback, manual-RFQ availability, evaluation-
  only execution, or a bare provider count cannot satisfy that set
- every set member retains its own current policy, envelope, confirmation,
  permit, session, task/lane binding, preflight, monitoring, rollback, and no-
  order evidence
- the Xometry permit and worker preflight become a compatible provider-neutral
  contract with versioned provider envelopes while preserving existing Xometry
  permits and behavior
- every provider receives a separate exact confirmation and immediate worker-
  side authorization recheck bound to provider, policy/envelope revision, exact
  source and derivative bytes, immutable scope, session, lane, task, and actor
- provider adapters remain isolated behind one bounded upload, poll,
  normalization, provenance, retry, terminal-failure, and manual-follow-up
  contract; no production/customer route may fall back to an unadmitted
  provider or aggregator
- customer comparison consumes canonical offers and never treats admission,
  a recommendation, an estimate, or stale provider data as a returned quote

Provider recommendations and automatic collection are separate technical access contracts. They are not Founding Beta enrollment:

- Founding Beta enrollment is an explicit append-only organization grant/revoke event, independent of billing, entitlement, and application roles
- every acting member accepts the current versioned beta notice for that organization; the authoritative state is `not_enrolled`, `revoked`, `notice_required`, or `eligible`
- job and draft creation fail closed at both current RPCs and the direct `jobs` insert policy unless the acting user is eligible; existing-data reads remain available after revocation
- file preparation, organization-blob reuse, finalization, direct `job_files` inserts, and both modern and legacy Storage write paths independently recheck that state; revocation therefore takes effect between upload steps while existing file reads and deletion workflows remain unchanged
- finalization accepts only the `job-files` bucket, the server-derived organization/hash/name path, and an object already present at that exact path; the former arbitrary-path attachment RPC is retired fail-closed
- only an MFA-authenticated platform administrator may grant or revoke enrollment; the platform-admin enrollment control reads the authoritative state and writes exclusively through the audited grant/revoke RPC, and internal validation organizations use that same path
- customer upload and draft surfaces query that authoritative state for the exact target organization, fail closed while it is unresolved, and recheck before opening a picker, accepting selected files, or creating a draft; only `notice_required` offers the current revision acceptance action
- client gating is explanatory and does not replace the database and Storage checks; server enforcement errors refresh the displayed state, while existing-data navigation remains available
- provider recommendations rank only reviewed capability profiles and never represent a potential provider as a returned quote
- `automatic` retains vendor fan-out and requires a server-resolved automatic-quote entitlement
- client UI explains enabled or unavailable automatic access without pricing, paid-plan, or enrollment claims; UI state is never the enforcement boundary
- entitlement lookup and vendor automation failures fail closed for automatic execution while preserving recommendations and direct RFQ links
- only successful offers from the currently admitted and production-certified
  provider policy, no older than 14 days, may produce the
  `live_offers_available` sourcing outcome; the `OVD-206` baseline admits only
  Xometry, and adding a provider requires its own reviewed admission evidence
- operational rate limits and pending-cost ceilings continue to protect automatic execution but are not customer quotas

`quote_requests` is intentional Phase 1 scaffolding, not the permanent home for service intent. It exists to cleanly separate client-safe request intent from quote-run execution records, which is a necessary boundary even in the final model. However, the authoritative unit of requested work in the next phase is the service request line item described in `docs/service-request-taxonomy.md`. Future schema and feature work should treat `quote_requests` as a `manufacturing_quote`-scoped specialization that will coexist with, not be replaced by, the broader line-item model once that model ships. Do not build general service-intent fields into `quote_requests`; those belong on the future service request line item entity.

### 7. Internal operations layer
- estimator review of exceptions and manual holds
- correction of structured data when auto-approved defaults need intervention
- quote comparison
- pricing-policy application
- package curation and publication

Internal review implementation boundary:

- the `/internal/jobs/:jobId` route is now a composition shell backed by route-local modules in `src/pages/internal-job-detail/`
- reusable quote-state shaping, normalization, and API calls remain in `src/features/quotes/` and `src/features/quotes/api/`
- `src/features/quotes/api.ts` is no longer a behavior-bearing service module; concrete implementations live under `src/features/quotes/api/*`

### 8. Collaboration and project-sharing layer
- project grouping
- collaborator invitation and access
- project-scoped visibility boundaries
- project-level navigation that does not treat assemblies as the umbrella container
- current project-ledger assignee bubbles derive from `project_jobs.created_by` joined to auth user profile metadata; this is the minimum safe source of truth until a dedicated part-assignee relation exists because each ledger row is still a project-job row owned by its creator

### 9. Commercial access and operations layer

**As-built**

- organization is the commercial account, Stripe Customer, subscription, and entitlement boundary
- membership roles remain authorization roles and do not encode Free or Pro
- local billing-account and subscription projections retain Stripe object identifiers and synchronized lifecycle state
- effective product access is resolved server-side from active manual grants, eligible synchronized subscription state, the seven-day delinquency grace period, and the Free fallback
- trial and complimentary grants are explicit, revocable, time-aware records rather than synthetic Stripe subscriptions or mutable `paid` flags
- automatic quote collection is enforced at the server boundary from the effective organization entitlement and the independent default-off rollout control; the shared quote guard linearizes disablement against in-flight automatic request transactions while manual quotes and uploads remain available
- commercial-account search, exact-organization detail, quote activity, entitlement history, and billing-lane audit are exposed through guarded RPCs rather than direct reads from private commercial tables or `auth.users`
- commercial-account reads require the stable `billing_admin` capability and accept AAL1 or AAL2 sessions; grant and revoke mutations additionally require AAL2, idempotency, append-only audit, and the default-off `commercial_admin_mutations` rollout control; the shared mutation guard uses the rollout setter's advisory-lock key so disablement linearizes against in-flight writes without interfering with organization-deletion cascades
- the capability-first `/internal/commercial` directory and exact-account detail routes remain available to provisioned billing administrators without requiring customer membership; trial, complimentary, and revocation controls use TOTP step-up and never impersonate the customer or label a manual grant as paid
- platform viewers and organization administrators cannot read or mutate commercial-account administration state unless they separately hold the required commercial capability

**Target**

- Stripe owns economic subscription, invoice, coupon, and promotion-code facts
- the local projection plus audited manual grants is authoritative for application access decisions
- subscription webhooks are signature-verified, durably deduplicated by Stripe Event ID, replayable, and reconciled
- the signature-only `stripe-events` Edge Function verifies the raw body and uses service-role-only database functions; its private inbox records livemode, API version, receipts, attempts, terminal state, and bounded failure context
- subscription and invoice projection updates run while the event inbox row is locked; event creation time plus deterministic same-second status precedence prevents reordered delivery from overwriting newer state
- subscription projections grant Pro only when the verified Stripe Price ID and
  test/live mode match the server-managed Pro price allowlist; price rotation
  preserves historical IDs for existing subscriptions while exactly one Price
  per mode remains enabled for new Checkout Sessions
- the authenticated `billing-sessions` Edge Function accepts only an
  organization ID plus `checkout` or `portal`; the server owns the Stripe
  Customer, the Pro monthly catalog Price ID ($99, lookup key
  `od_pro_month_v1`, validated against
  `supabase/functions/_shared/billingCatalogPrices.json`), mode, and return URLs
- the oldest active organization membership is the launch billing owner;
  internal organization administrators also retain billing-owner access, while
  later members and cross-organization callers are denied server-side
- Checkout redirects are informational only; Pro access changes exclusively
  after the signed Stripe event is synchronized into the subscription
  projection
- new Checkout creation is serialized by a durable organization-scoped
  reservation whose token is reused as the Stripe idempotency key; failed
  pre-session reservations expire without operator intervention
- Checkout remains feature-flagged until its configured Stripe Product and
  Price are active, test/live-mode matched, USD 49.00, and monthly recurring
- failed or pending events are replayed through `api_replay_stripe_event` or bounded `api_reconcile_stripe_events` calls rather than by editing commercial projection tables directly
- platform viewers remain read-only; billing and order mutations require separately granted stable-ID capabilities, AAL2, server-side authorization, idempotency, and append-only audit
- subscription promotion codes never adjust manufacturing quote or order totals
- explicit orders are distinct from projects and retain immutable selected-offer, quantity, vendor, price, currency, and procurement-handoff snapshots
- the first order-administration slice records manual or externally confirmed state and does not authorize cards, issue POs, or place supplier orders

### 10. General orchestration & CAD-native layer (Target)

No general agent harness or customer CAD-native service exists in the codebase today.
Vendor automation is implemented as per-vendor Playwright adapters under
`worker/src/adapters/`.

The internal engineering-control-plane foundation is specified in
[`docs/engineering-control-plane.md`](docs/engineering-control-plane.md).
It separates accepted intent, realized artifacts and authoritative adoption,
reuses canonical part/package identity, and requires version-bound evidence.
Its pure TypeScript contracts and synthetic tests are not a native executor,
persisted engineering service, customer pilot or engineering release authority.

The separate internal prepared-assembly lane now composes those contracts with
a bounded local conversation and a manually operated native dimension adapter.
`/dev/engineering` requires a development build, explicit opt-in and a loopback
host. Text yields clarification or a context-bound proposal; only explicit
confirmation records an accepted evaluation. Browser execution state still
comes from imported request-bound results, never simulated progress or an
inference response. Accepted work persists; provisional conversation is tab-only.

Its CAD panel uses the existing STEP renderer with separately imported exact
baseline/candidate export bundles. Preview digests, native file closure and
candidate request/result bindings are revalidated before display and on refresh.
Preview provenance is an imported claim, not authenticated release authority.
The new exporter retains its own native qualification gate. This lane adds no
production database/service, inference-provider call or automatic CAD dispatch;
see [`docs/prepared-dimension-workflow.md`](docs/prepared-dimension-workflow.md).

If design or agent workflows are promoted, they must preserve exact geometry,
parametric and manufacturing intent, editable source artifacts, provenance,
review state, and version identity independently of any one CAD format.
Precision changes require structured controls and explicit confirmation;
external submissions and commercial commitments require scoped authorization,
idempotency, and audit. A conversational surface must not weaken those
boundaries.

Generated or reconstructed design work must retain the customer's reproduction
and sharing authorization and screen for export-controlled, proprietary,
regulated, or safety-critical content before release, quoting, or vendor
transmission. Original artifacts remain immutable source evidence. Unresolved
critical ambiguity, conflicting evidence, missing manufacturing intent, or an
unverifiable rebuild blocks engineering release. Release requires a separately
authorized signer and an immutable record of the version, validation results,
resolved critical findings, and customer authorization; ordinary project
membership or a generic reviewed state is insufficient.

Cross-version topology remapping requires recorded provenance and confidence;
split, merged, deleted, or ambiguous mappings invalidate affected associations
until explicitly repaired. Every derivative export remains bound to its source
version and content hash and declares its editability and translation loss.
Untrusted native-CAD execution requires per-tenant ephemeral isolation,
dangerous-content suppression, malware scanning, restricted network and file
paths, short-lived credentials, output quarantine and validation, complete
audit, bounded retention, and verified teardown. Failure of any control blocks
artifact release and external transmission.

### 10a. Supplier directory and assisted-RFQ layer (Target — not implemented)

- canonical supplier companies remain separate from physical facilities
- capability and certification claims retain source provenance and verification history
- quote adapters remain separate from directory suppliers and never imply qualification
- sponsored placement remains separate from organic eligibility and match scoring

## Domain hierarchy

The top-level persisted collaboration and procurement-workflow container is `Project`, not `Assembly`. The organization is the separate commercial account, subscription, and entitlement boundary.

Assembly authorization inherits from its project. There is no separate
assembly-membership boundary.

The client launch information architecture is collection-first. Responsive web
uses `Projects | Assemblies | Parts` with a search box; the approved iOS target uses
`Inbox | Parts | Quotes | More` and maps Search/Projects contextually. Neither
presentation removes or flattens Project. Project remains the scope that groups
collaborators, mixed manufacturing requests, files, quote rounds, and later
order records; it is revealed from the work that needs that context.

A project is the commercial and workflow scope for mixed manufacturing requests. It can contain:

- multiple assemblies
- standalone parts that are not attached to any assembly
- drawings, PDFs, spec sheets, and other supporting documents
- quote rounds, curated quote packages, and downstream review or order records

An assembly remains a technical structure nested inside a project. It should model engineering hierarchy such as
subassemblies and parts. Projects remain the unit of intake, sharing, and collaboration; a cross-project Assemblies list
is a sidebar destination beside Projects and Parts (owner-approved IA, 2026-12-01), not a replacement container. Until immutable assembly/BOM identity ships, the Assemblies list holds only parts whose CAD file is a native
assembly and must not fabricate assembly membership.

## Quote launch identity bridge (As-built)

Sourcing intent reuses the organization's effective shipping address and each
approved part requirement's requested-by date. Private event histories record
field edits as inferred and exact authorized confirmations as confirmed. An
address edit or part revision/date edit revokes the prior confirmation without
removing history. Confirmation rechecks verified identity and current organization
or job authority after acquiring the row lock, so revocation while waiting cannot
append a confirmation. Expired confirmed dates have no active deadline. The quote
lane scope includes the exact confirmed address, its confirmation revision, and
active confirmed date. Restoring and reconfirming an earlier address cannot revive
an old disclosure permit;
Xometry preview, permit, and worker preflight share a server-side candidate
filter that excludes an unconfirmed destination before disclosure. The existing account and part editors
remain optional entry points; neither geolocation nor an onboarding step is
required to retain an unconfirmed request. Scope changes intentionally stop matching
historical lane fingerprints; old quote/cooldown evidence remains attached to its
original scope. A newly confirmed scope can be requestable. Rollout must account
for these expected re-requests and budgets; the migration enqueues no work.

- quote collection/detail routes use a stable six-character display code derived from the already access-controlled
  job identity
- the display code is a locator, never an authorization secret; route resolution occurs only across jobs already
  available to the signed-in workspace
- collisions fail closed rather than opening an arbitrary quote
- quote links are currently login-gated; password grants and anyone-with-link grants remain target capabilities
- supported vendor quote URLs may be shown inside that authenticated buyer workspace as outbound purchasing links;
  only HTTPS URLs allowed by the current admitted-provider policy and its reviewed destination-domain allowlist are
  client-visible, the `OVD-206` controlled-beta baseline remains Xometry-only, and the vendor remains responsible for
  guest access, sign-in, and purchasing authorization
- the editable customer reference in the first release is browser-local and explicitly labeled as such; a future
  persisted Quote/Round/Grant schema must replace that bridge without changing the immutable code or access boundary


## Canonical workspace/artifact primitives (As-built)

The shared domain contract is:

- `workspace` as the tenancy and collaboration boundary
- `artifact` as deterministic file identity (`sha256`, filename, source path, media metadata)
- `review` as explicit approval/rejection state linked to an artifact
- `override` as immutable, provenance-tagged human/system adjustments keyed to an artifact field

Implementation reference: `src/lib/north-star-domain.ts`. This module is intentionally schema-adjacent and pure so backend, worker, and UI layers can converge on the same baseline contract before pipeline and reveal-state work is layered on top.

## STEP normalization contract

For the STEP-only normalization slice (`OVD-142`), the worker canonical contract is:

- `worker/src/extraction/stepGeometryMetadata.ts` emits `canonical-part-geometry.v1`
- downstream pipeline stages consume canonical typed geometry metadata rather than raw STEP entity parsing
- normalized topology identifiers are deterministic within the artifact (`body-*`, `shell-*`, `face-*`, `edge-*`, `vertex-*`)
- the normalized surface carries source header metadata, normalized length units, topology structure, and bounding boxes needed by later extraction consumers

This slice is intentionally pure and independently testable before PDF extraction or artifact persistence is layered on top.

## Persistent CAD preview contract

The first persistent CAD-preview slice is part-scoped and STEP-only:

- `cad_preview_assets` stores renderer-versioned `isometric` assets per part and display style, recording the source CAD file, source hash, dimensions, and storage location. `sketch` is the collection-thumbnail default; `hidden_lines_removed` remains a supported stored style for the later selector.
- `generate_cad_preview` queue tasks backfill existing STEP-backed parts without rerunning drawing extraction; normal `extract_part` tasks refresh the preview after CAD changes.
- the worker writes a deterministic drafting-paper sketch SVG with tessellation seams suppressed, boundary/crease edges retained, a restrained warm face wash, and doubled graphite contours.
- the client accepts an asset only when `source_cad_file_id` matches the part's current `cad_file_id`, then loads it through authenticated Storage access.
- the collection UI falls back to local browser rendering while the persistent asset is missing, stale, loading, or unavailable.

The display-style selector, user preferences, additional SolidWorks-style modes, and assembly previews are later slices. Assembly assets must not ship until immutable assembly/BOM identity exists.

## Request-model boundary

- projects are the grouping and collaboration boundary, not the only place where service intent lives
- parts preserve technical identity, revision, and manufacturing context
- service request line items hold the requested work type, scheduling, status, and service-specific detail
- quote-specific fields such as requested quote quantities belong to `manufacturing_quote` line items rather than to a universal project request blob
- quote requests record user intent and lifecycle for starting quote collection
- quote runs record execution instances launched from a quote request or an internal-only kickoff
- vendor quote records remain vendor-specific execution output attached to a quote run
- supplier directory matches are sourcing candidates and do not become vendor quote results until an actual quote is received or entered
- instant quote execution and assisted supplier discovery may coexist for the same manufacturing request without sharing lifecycle state

See `docs/service-request-taxonomy.md` for the canonical service types and mixed-service modeling rules.

## Client-triggered quote request lifecycle

The current client-triggered request flow keeps the existing queue and worker path, but adds a separate client-safe request-intent record:

- client part or project workspace validates the package and calls a quote request RPC
- the backend creates an idempotent quote request record when no active request already exists
- the backend creates a linked quote run execution record
- the backend resolves org-enabled client-request vendors, intersects them with part-level applicable vendors, and seeds one vendor lane per part, quantity, and enabled vendor
- the backend enforces per-user throttling plus an org-level pending-cost circuit breaker before new client-triggered vendor work is enqueued
- the backend enqueues `run_vendor_quote` work items in `work_queue`
- the worker claims the task, stages the files, and calls the adapter named in the queue payload vendor lane
- vendor result transitions roll up into both request lifecycle state and existing job lifecycle state
- client UI reads the latest quote request, with quote-run fallback for pre-existing data, to show request status
- client-visible failed request reasons are allowlisted and sanitized; raw worker exception text stays in internal logs or internal-only records

The controlled-beta access contract extends that lifecycle without replacing internal compatibility paths:

- organizations without automatic quote access receive client-safe provider recommendations without submitting a customer-facing manual request
- internal manual requests may still create request/run records and follow-up visibility, but they are hidden and non-critical to launch fulfillment
- only organizations with the effective `automatic_quote_collection` entitlement may submit `automatic` requests
- the database/RPC boundary enforces automatic access even when a client bypasses the UI
- the automatic entitlement is not Founding Beta enrollment; the audited enrollment boundary is enforced for new jobs/drafts, and `OVD-362` requires both controls before external dispatch
- clients without automatic access may still receive the legacy internal `pro_required` result, but the UI renders a neutral unavailable state with no pricing or upgrade path
- failed, disabled, timed-out, or login-blocked vendor lanes degrade to reviewed recommendations rather than an indefinite customer state

Request lifecycle meanings:

- `not_requested`
- `queued`
- `requesting`
- `received`
- `failed`
- `canceled`

As-built Xometry Phase 1 vendor boundary:

- controlled-beta client dispatch requires an explicit effective provider set of exactly Xometry; missing configuration, legacy fallback, empty, multiple, or preference-altered provider sets fail closed
- the older client automatic-request RPCs no longer fan out or queue work directly; they return `dispatch_confirmation_required`, while the new exact-scope permit RPC is the sole client-authenticated automatic queue path
- internal-admin quote-run and service-role queue paths may still create tasks, but the live worker rejects every provider task without the matching immutable permit and current service-role preflight authorization before any browser launch or external disclosure
- provider onboarding notifications are platform-scoped, append-only operational records: a new disabled admission-policy identity creates one idempotent event in `private.platform_admin_notifications`, current platform-admin authority is rechecked by the guarded read RPC, and the event cannot admit a provider or reach any quote, upload, order, or checkout path
- live worker readiness requires exactly one configured adapter, Xometry; empty, multiple, or non-Xometry live-adapter sets fail startup readiness
- the historical automatic-vendor resolver still falls back to `xometry`, `fictiv`, and `protolabs` for non-dispatch compatibility projections; manual-only vendors are kept outside that resolver so they cannot alter the controlled-beta permit boundary
- hidden live-adapter candidates (`oshcut`, `fabworks`, `ponoko`, `quickparts`, `rapiddirect`, `geomiq`, `weerg`, `protolabsnetwork`) are enum-registered for internal workflow validation, but are not part of default client quote fan-out
- new manual quote requests select `emachineshop` by default, and the internal requirement/manual-intake surfaces expose it; its admission policy remains disabled, it has no live adapter, and it is excluded from automatic-provider resolution and dispatch
- existing internal and manual quote ingestion paths remain intact
- request intent remains on `quote_requests`; execution remains on `quote_runs` and `vendor_quote_results`

Bridge ownership during the service-line-item migration:

- `service_request_line_items` owns manufacturing service intent, scope, and service-specific request detail for the authoritative `manufacturing_quote` line item
- `quote_requests` remains the client-safe lifecycle record and current workspace-facing request status surface
- `quote_runs` remains the execution record launched from a request or internal kickoff and must not absorb user-intent fields
- `vendor_quote_results` remains vendor-lane execution output, traceable through `quote_runs.quote_request_id` and `quote_requests.service_request_line_item_id`

As-built offer cardinality boundary:

- `vendor_quote_offers` and the client aggregate/normalization path are
  one-to-many: one `vendor_quote_result` can expose multiple independently
  selectable canonical offer rows with distinct keys, prices, lead or arrival
  facts, tier, sourcing text, provider reference, and raw provenance
- the current nullable `sourcing` text is provider/importer wording and is
  overloaded by legacy values such as `automated`, `USA`, and `International`;
  it is not a typed geographic-origin contract
- manual and spreadsheet ingestion already materialize multiple offer rows, and
  client selection tests exercise multiple lanes from one provider
- adapter output carries a complete `offers` array while retaining singular
  price/lead summary fields for compatibility; each offer has stable provider
  identity, commercial facts, typed origin, and container-scoped provenance
- Xometry enumerates every supported purchasable option container after the
  reviewed configuration is saved; missing price or timing evidence and
  duplicate provider identifiers fail closed
- worker persistence upserts the complete stable-key set, removes options no
  longer returned by that same result, and fails the task if reconciliation is
  incomplete
- client sourcing scope is a visibility boundary shared by recommendation,
  chart, table, summary, and selection: US-only contains explicit domestic
  options, while All sourcing contains domestic, foreign, and unknown options

Implemented 1.0 offer cardinality boundary (`OVD-408`):

- a provider adapter returns every currently purchasable option with stable
  provider identifiers, price, unit price, lead or arrival time, manufacturing
  tier, and explicit geographic sourcing provenance
- the worker idempotently reconciles that option set into one
  canonical `vendor_quote_offers` row per provider option while retaining a
  deterministic singular compatibility summary for older readers
- an additive migration introduces `vendor_quote_offers.geographic_origin`,
  constrained to `domestic`, `foreign`, or `unknown`, separately from the
  provider's descriptive `sourcing` text; existing rows default/backfill to
  `unknown` and are never reclassified from provider identity or free text
- only explicit provider evidence may assign `domestic` or `foreign`; missing
  or ambiguous evidence persists as `unknown`, and client normalization reads
  the typed field directly rather than inferring origin from `sourcing`
- the client groups variants under their provider, keeps each independently
  selectable, filters US-only to explicitly domestic options, and uses an
  all-sourcing view for domestic, foreign, and unknown options

## Key cross-cutting concerns
- authorization
- provenance
- auditability
- observability
- data separation

## Untrusted-input contract (As-built)

Anything the system does not compute deterministically — model output, and equally the DOM of a vendor portal we do not control — carries its provenance, and one policy decides what that provenance is permitted to do.

- `worker/src/extractedValue.ts` defines `ValueSource` (`selector` | `body_text` | `none`) and the gate applied to scraped vendor values.
- A vendor price is publishable only when anchored to a locator the adapter declares for that vendor. An unanchored price means every declared locator missed, so the adapter's contract with the vendor UI is broken; the lane routes to `manual_review_pending`, the observed number is retained under `unanchoredPriceObservedUsd` as evidence, and `locatorDriftDetected` is set for alerting. Lead time inherits the price's trust decision.
- Drawing extraction expresses the same idea through per-field confidence, evidence, and `reviewNeeded` in `drawing_extractions`, and fails closed on parser/model disagreement.

Do not add a new reader of untrusted input that returns a bare value. Return the provenance with it and route the decision through the shared policy.

## Extraction model contract (As-built)

One implementation serves production, the eval harness, and the debug lab. When they were separate, the harness ran with deterministic sampling and full usage accounting while production ran with neither, so eval numbers described a configuration no customer received.

- `worker/src/extraction/schema.ts` — prompt and response schema.
- `worker/src/extraction/policy.ts` — confidence thresholds, sufficiency rules, and prompt versioning. Prompt version is a content hash of the prompt and schema in the build, not a hand-maintained string.
- `worker/src/extraction/modelRegistry.ts` — provider inference, capability flags, and the cost table. Single source of truth for model identity; the web extraction lab mirrors it in `src/features/quotes/extraction-models.ts` for the degraded path only.
- `worker/src/extraction/modelProvider.ts` — shared OpenAI, Anthropic, and OpenRouter implementations. Customer drawing fallback and the internal Extraction Lab permit only the direct OpenAI and Anthropic APIs; provider-qualified ids, missing direct credentials, and injected OpenRouter providers fail closed. OpenRouter remains available only to offline evaluation tooling using controlled test data.
- `worker/src/extraction/callModel.ts` — the only entry point for a model request. Owns the deadline, retry with full jitter, and token/latency/cost accounting. SDK-level retries are disabled so provider behavior is uniform.

Extraction completion events carry provider, prompt version, tokens, latency, cost, and attempt count, so `extraction_quality_summary` can attribute cost and speed changes rather than only accuracy drift.

## Extraction quality gate (As-built)

`worker/src/tools/extractEvalGate.ts` runs the production extraction path over a checked-in corpus and fails below per-field accuracy floors. The CI job reports skipped when no corpus or provider key is present, so an empty corpus never reads as a passing quality signal. Corpus layout and the intended coverage are documented in `worker/eval-corpus/README.md`.

## Extraction boundary

Drawing extraction is advisory evidence, not the canonical quote contract.

- `drawing_extractions.extraction` stores source-truth raw fields, field confidence, review-needed state, evidence, and debug candidate metadata.
- the worker should prefer deterministic label-anchored parsing first and call `gpt-5.4` fallback only when critical fields are missing, weak, or conflicting.
- preview-only debug reruns should flow through Supabase and the worker queue using `debug_extract_part`, not direct browser-to-worker calls.
- `debug_extraction_runs` is the internal observability record for preview-only reruns and should persist worker build, extractor version, selected model, and raw result payload.
- extraction quality rollups should derive from immutable `audit_events` entries such as `worker.extraction_completed`, not from mutable per-part `drawing_extractions` rows that are updated in place.
- `public.extraction_quality_summary` is the daily UTC summary surface for completed extraction-run observability and calibration; alert evaluation stays downstream from that view so thresholding can be revised without changing the worker ledger.
- `approved_part_requirements` stores the normalized requirement record used by quoting and estimator workflows.
- `approved_part_requirements.spec_snapshot` is the transitional home for normalized quote-facing variants such as `quoteDescription`, `quoteFinish`, and field provenance or override state.
- Auto-approval may refresh auto-managed normalized fields from extraction output, but it must preserve reviewed user-managed values and must not silently promote low-confidence raw extraction into approved requirements.

### ChatGPT plugin foundation (disabled prototype)

`server/chatgpt/` contains read-only MCP tools, a user-scoped Supabase reader and
a loopback-only synthetic HTTP demo, and a disabled opaque OAuth bearer bridge.
It has no production route, authorization server, persistent grant store or
configured credentials; default calls fail closed. The [integration decision and remaining
gates](docs/chatgpt-plugin-foundation.md) separate plugin account authorization,
Overdrafter entitlements and approval-gated ChatGPT plan inference.
