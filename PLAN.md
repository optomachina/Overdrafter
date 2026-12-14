# OverDrafter Execution Plan

Last updated: December 7, 2026

## Purpose

This is the active execution queue. `PRD.md` defines the product contract,
`ROADMAP.md` bridges to the release ladder and promotion rules, and Linear
holds the detailed deferred-feature index plus issue-level state for human
visibility.

[`docs/MISSION.md`](docs/MISSION.md) states the product direction behind this
queue: from a quoting tool to the upstream design-engineering layer. It does not
override this plan.

If another document or Linear priority implies a different next task, this plan
wins until it is deliberately updated.

Status routing follows `AGENTS.md` and is strict:

- `Human Review` means the complete validation checklist is checked, the PR is
  published and linked, and the rolling comment is `Ready for review`.
- `Blocked` means currently admitted work cannot proceed because of a decision,
  dependency, or required decomposition.
- `Backlog` means the work is deferred or dependency-sequenced and is not
  currently eligible.

## Active release

**OverDrafter 1.0 — Part to Quote (controlled design-partner beta)**

Target customer (decision, December 4, 2026): a multidisciplinary engineering
contracting firm with limited mechanical capability and no SolidWorks (it might
have Onshape) that has to prototype and then produce a product. The first such
customer is on a free beta and is building the enclosure for a novel wireless
power product. Its name is withheld from this public repository on purpose.
The earlier target, a hands-on buyer at an individual, student, freelance or
very small-company scale who needs a trustworthy price for a manufacturable
part, remains a supported user, not the lead one.

Release outcome: an invited buyer independently completes the authenticated,
production journey from one package inside the exact CNC validation envelope
to trustworthy, comparable quote decisions from the six independently
admitted and production-certified, package-eligible sources in the 1.0 launch
set (October 20, 2026, widened December 4, 2026). A CNC package is
quoted by the CNC sources and a sheet-metal package by the sheet-metal sources:
Xometry, Fictiv and Quickparts for the CNC validation package and RMFG, SendCutSend and OSH Cut for
the sheet-metal validation package, each only for its own envelope. Weerg and
Geomiq are 1.1. Inapplicable providers do not count as CNC quotes. CAD package
import and PDM are also in 1.0 scope (December 4, 2026), so a customer without
SolidWorks can bring a CAD package in through STEP or an Onshape export, hold
released versions in PDM, and then get quotes. This release remains controlled;
it is not public general availability.

The 1.0 date is the soonest available: a live customer is waiting (decision,
December 4, 2026). The earlier November 13 beta target and November 20 fallback
are retired and are not targets. Release is evidence-based. “Bug-free” is not a
usable gate, and a first paid customer belongs to the 1.2 commercial pilot: the
beta is free. The measurable 1.0 gates are in `ACCEPTANCE_CRITERIA.md`.

## Status and direction update — December 4, 2026

This section is newer than the numbered queue below and wins where they differ.
The sequencing was confirmed the same day (see the December 4 sentence
below); the direction itself is recorded in the decision log.

### Where the old queue is out of date

- `OVD-419` and `OVD-206` are Done in Linear. `OVD-199` is In Progress. The
  "Next: `OVD-419`" sentence and the `OVD-199` Blocked line below are history.
- The November 13 beta target and November 20 fallback in
  `docs/plans/beta-launch-plan.md` have passed and are retired as targets.
  `OVD-319` is still in Backlog, so the beta is not enabled. The new
  1.0 date was set on December 4, 2026: the soonest available, because a live customer
  is waiting.
- `OVD-1168` (urgent, Backlog): a live Xometry quote failed with
  `login_required` because the hosted session was not authenticated.

### Finish first

1. **Pack and Go and assembly-STEP import (`OVD-1205`, In Progress).** Merged:
   SOLIDWORKS reader (#1100), STEP splitter (#1101), import schema (#1102),
   import worker (#1103). Not started: upload screen (S5). Open follow-ups, all
   Backlog: `OVD-1211` (deny file and network access in the STEP reader's sandbox before S5 queues imports),
   `OVD-1209`, `OVD-1212`, `OVD-1213`, `OVD-1206`. Related: `OVD-1203` (read
   SOLIDWORKS properties) is In Progress; `OVD-1189`, `OVD-1192` and `OVD-1194`
   are Backlog. Behavior is in `docs/cad-package-import.md`. The customer has
   no SolidWorks Pack and Go, so import must also work from STEP or an Onshape
   export (`OVD-1215`, a roadmap item: not built, and not claimed as working).
2. **Beta vendor work (all three are now 1.0 gates).** #1073 (RMFG stock,
   `OVD-1178`), #1074 (SendCutSend sheet lane, `OVD-1177`) and #1076 (OSH Cut
   cart configuration, `OVD-1055`) are open and mergeable; #1073 and #1074 fail only the merge gate, #1076 also fails
   vendor-pr-serialization. Draft #1075 (`OVD-1179`, vendor set with
   parent-bound permits) conflicts with main and fails `test` and `ci`. Also
   `OVD-199`, `OVD-380`, `OVD-1176`, `OVD-1180`, `OVD-520` (Jarvis; due date
   November 20 has passed; it must not hold 1.0).
3. **Export-control preference follow-ups.** `OVD-1204` is Done (#1099).
   `OVD-1207` and `OVD-1208` are Backlog.

### Then, in order

1. **PDM as the system of record (now, in 1.0).** Add the approval flow with a
   defined approver, configuration picker (`OVD-1189`), purchased-part flag in
   the product (`OVD-1194`), delete block for released parts in Trash
   (`OVD-1193`) and the metadata model (`OVD-323`). The schema, version history,
   compare and release button already exist. Released versions follow a state
   machine, not tags: Released to Obsolete (required reason, blocks new orders,
   points to the replacement) and Released to Superseded when a newer revision
   releases, each transition logged with actor and reason (`OVD-1214`).
   Free-form tags stay separate and never gate ordering. Approve and release
   keep the existing item write check (`pdm_version_writable`); only a separate
   approver role is deferred (`OVD-1216`) until after the first beta.
2. **Requirements capture (now, alongside 1).** Structured requirements per part
   version with load-case and cost-target fields. No issue exists yet for those
   fields; start with a schema proposal. The prototype and production stage
   design sits here: a stage on the part version (`OVD-1218`), the revision
   scheme by stage (`OVD-1219`), the release-to-Production gate checklist
   (`OVD-1220`) and one engineering services catalog (`OVD-1221`). The design is
   in `docs/MISSION.md`.
3. **Automated quoting and supplier matching (next).** Built on the costed BOM
   (`src/features/assembly-bom`) and the vendor work.
4. **Factory handoff bundle (next).** Obtain the target system's input
   specification first. Hadrian's Opus is an example target, not a partner.
5. **Generative design against load cases and cost (later).** No code. Needs 2
   and 3, then one narrow test case.

Exit criteria for each phase are in `docs/MISSION.md`.

### Admission note

The promotion gate in `ROADMAP.md` and the work admission rule below still
apply. CAD import and PDM moved into 1.0 on December 4, 2026. Items 1 and
2 are 1.0 scope, and `ACCEPTANCE_CRITERIA.md` carries their gates. Items 3 to 5
are still later work. No safety, provider-admission or no-order gate is relaxed
to make room for them. With the date set to the soonest available, anything that
is not on the shortest path to the waiting customer's journey (import, PDM,
requirements, quote, handoff) waits.

## Scope

### Included

- responsive web only
- sign-in before upload
- the exact non-ITAR CNC-milled aluminum 6061-T6 package envelope in
  `docs/1-0-beta-runbook.md`
- optional PDF requirements, with unsupported or uncertain facts made explicit
- buyer review/correction of quote requirements
- Xometry as the first production-certified security baseline
- Fictiv and Quickparts as the additional CNC-first automatic quote sources,
  each requiring independent package eligibility, admission, live-offer proof,
  and production certification
- RMFG, SendCutSend and OSH Cut as the process-specific 1.0 sheet-metal
  integration and qualification work; keep inapplicable packages unsupported
  and manual-review outcomes distinct from automatic live offers
- one provider-neutral permit, preflight, session-isolation, finite-failure,
  and normalized-offer contract with versioned provider envelopes
- honest live-offer, provider-guidance, and unsupported terminal states
- comparison and selection for trustworthy offers
- safe official-vendor handoff
- monitoring, bounded recovery, and rollback
- external design-partner validation of the complete journey
- approved customer file-disclosure confirmation, data-handling notice, and
  support path before any proprietary external upload
- design lifecycle (December 4, 2026): CAD package import (including a path
  that works without SolidWorks Pack and Go), PDM with a released-version
  state machine, and requirements capture with the prototype and production
  stage model, as listed in the status update above. The stage model records
  sign-offs and checklists; it does not run automated DFM, DFA or FEA in 1.0.

### Excluded

- anonymous quote creation or account claim/transfer
- subscription activation, manufacturing payment, or in-app ordering
- unadmitted or uncertified automatic vendor integrations
- Weerg and Geomiq as 1.0 automatic quote sources; they are 1.1 (decision,
  October 20, 2026), and no owner clearance, merged adapter or local live
  evaluation adds them to the launch set
- supplier directory and outreach agents (the December 7, 2026 shop-network
  vision below is direction only and stays outside 1.0)
- geometry/cost intelligence and automated DFM/DFA/FEA execution (the services
  catalog and the stage checklists are captured as requirements, not run)
- CAD/drawing generation, reconstruction, or editing (PDM and CAD package import
  moved into 1.0 scope on December 4, 2026). Text-to-CAD is prototyped
  (December 7, 2026) and needs wiring up; it is not 1.0 scope.
- inspection, warehousing, shipping, and fulfillment
- native mobile, desktop, or CAD plug-in release work
- team procurement workflow

Excluded work remains captured in the Linear Product Portfolio & Future
Capability Index and routed through the projects linked from `ROADMAP.md`.
Excluded does not mean rejected; it means not allowed to delay 1.0.

## Exact execution queue

Only the first incomplete item is eligible to be the primary product task.

The September 7, 2026 approved offline wave may proceed alongside that primary
lane: Quickparts `OVD-429`, Weerg `OVD-432`, and Geomiq `OVD-435`, after their
provider-envelope and portal-kernel dependencies are confirmed complete. Each
lane owns only its provider definition/hooks, local evaluation seams, scrubbed
synthetic fixtures and tests in an isolated worktree. One coordinator owns
shared-file integration. No browser/provider interaction, account/session change,
file disclosure, production admission or certification is admitted by this
parallel coding decision. Missing reviewed portal anchors remain an explicit
prelaunch blocker; synthetic fixtures are not operational evidence.

`OVD-419` remains the primary release lane. Offline work does not reserve a
permanently fixed release source: any proposed production operation must bind
one deliberately selected, freshly qualified source/image and recheck its
applicable production prerequisites. Later source changes must be assessed for
release impact rather than silently inheriting an older image's qualification.


1. **Completed prerequisite: `OVD-359` — Approve and enforce the beta safety contract**
   - The human owner approved the Terms, Privacy, retention/deletion,
     external-provider disclosure, non-ITAR attestation, support contract, and
     exact validation-package boundary.
   - `OVD-360` removed the former public validation assets, prevents their
     republication, retires the premature paid offer, and records the required
     deployment/history/cache response. Public availability is not permission
     to send.
   - `OVD-361` publishes the approved policies and adds a distinct audited beta-
     enrollment, notice-acceptance, and upload boundary that cannot be widened
     by a manual entitlement or Stripe subscription.
   - `OVD-362` adds the immutable disclosure permit, exact Xometry-only provider
     boundary, and immediate worker-side recheck before external dispatch.
   - `OVD-373` deployed and verified the required enforcement with every
     commercial rollout control off. `OVD-359` and all three children are Done.
2. **Completed prerequisite: `OVD-408` — Collect and compare every Xometry quote variant**
   - Depend on `OVD-394` for stable no-order connectivity, then replace the
     singular live-adapter and worker-persistence assumption with the bounded
     one-to-many Xometry offer contract.
   - Preserve every purchasable option's provider identifiers, total and unit
     price, lead or arrival time, manufacturing tier, and explicit geographic
     sourcing provenance in a typed `vendor_quote_offers.geographic_origin`
     field that is separate from legacy descriptive `sourcing` text.
   - Include the additive constrained-field migration, generated type updates,
     and an `unknown` compatibility backfill; never infer old-row origin.
   - Group variants under Xometry and provide truthful US-only versus
     all-sourcing comparison. Unknown provenance remains visible as unknown and
     is excluded from US-only results.
   - Keep this implementation separate from `OVD-206` hosted repeatability and
     from `OVD-199` additional-provider certification.
   - PR #377 is squash-merged. The migration and worker revision still require
     a separately authorized production deployment before certification begins.
3. **Completed prerequisite: `OVD-410` — Pin hosted Xometry authentication to stable outbound egress**
   - The isolated OVD-410 runtime and authentication Job share the verified
     Direct VPC/Public NAT path and the reviewed OVD-420 default-deny,
     exact-hostname recovery policy.
   - The governed recovery ceremony revoked snapshot access, removed every old
     generation, reauthenticated and cold-relaunched the exact retained image,
     exported the recovered session offline, tore down the recovery host and
     archive, seeded generation zero, and restored only narrow worker access.
   - Two distinct one-task, zero-retry probes from fresh instances authenticated
     the Xometry dashboard without interaction, file selection, mutation, or
     profile persistence. The snapshot generation remained unchanged, no probe
     execution remained active, and the stable-egress verifier and independent
     residue audit passed.
   - The combined OVD-408 worker was not promoted during this proof. OVD-206
     remains gated on the separate OVD-419 migration-first release and hosted
     readback of the complete OVD-408 worker.
4. **`OVD-419` — Promote and prove the final OVD-408 worker digest**
   - PR #441 merged the offline bounded-evidence improvement that preserves an
     allowlisted probe failure stage and code plus whether an execution identity
     was independently observed, without retaining protected identifiers or raw
     errors. The same PR fixed the Cloud Run execute flag contract; its squash
     merge is `4a3492d08761ad82ff1bce9e1580b80d2f30207e`.
   - Follow `docs/workflows/ovd419-final-digest-release.md` without weakening
     its single-owner, fresh-evidence, rollback, containment, or no-retry rules.
   - This plan does not authorize another controller. The merged offline
     repairs do not qualify a new image or renew the consumed live authority.
     Any later live attempt requires fresh final-digest qualification and
     preconditions, new private evidence and authorization paths, and fresh
     exact owner authorization.
   - Completion requires migration-first deployment of the complete OVD-408
     worker, Job/Service candidate parity, hosted readback, the required no-
     upload proofs, and verified final containment.
   - Until this closes, `OVD-206` and every later provider-certification task
     remain dependency-blocked.
5. **`OVD-206` — Validate hosted Xometry automatic quote path**
   - The `OVD-359` safety prerequisite and all dispatch-blocking children are
     closed with deployed evidence.
   - Prove the existing lane on an Xometry-only hosted worker and an explicitly
     Xometry-only organization with the owner-approved validation package in
     `docs/1-0-beta-runbook.md` and no-order/spend guardrails.
   - Capture a real price, lead time, source URL/identifier, lifecycle evidence,
     and a bounded terminal outcome when the vendor cannot quote.
   - This becomes the primary production-certification task only after
     `OVD-419` completes the merged OVD-408 release and hosted readback.
6. **`OVD-199` — Certify multi-provider quoting for the 1.0 Founding Beta**
   - `OVD-378` reconciled this contract across the canonical docs, and
     `OVD-379` added the private default-off admission registry. Both are
     complete; the registry remains metadata-only and is not a dispatch grant.
   - After `OVD-206` freezes the Xometry baseline, generalize its permit and
     immediate worker preflight in `OVD-380` without weakening existing
     behavior.
   - Keep the required upload-capability contract chain `OVD-411`–`OVD-414`
     in the 1.0 project: `OVD-411` is complete; the remaining ledger, dispatch
     and pre-file-selection gates stay dependency-sequenced. `OVD-461`,
     `OVD-462` and `OVD-463` retain their dependencies on this chain and
     `OVD-380`. Correcting project routing does not admit implementation of
     that database/authorization chain or renew a historical scope override.

   - Certify Fictiv first. RapidDirect is outside the named 1.0
     portfolio and is not a release gate; consider it for 1.1 only if it fits
     an existing qualified 1.0 envelope.
   - The 1.0 launch set (October 20, 2026; widened December 4, 2026) is
     Xometry, Fictiv and Quickparts for the CNC validation package and RMFG,
     SendCutSend and OSH Cut for the sheet-metal validation package. Weerg and
     Geomiq are 1.1. RMFG, SendCutSend and OSH Cut each require evidence-backed
     process-specific qualification and are never CNC sources.
     Candidate status, account existence, and source integration are not
     admission or proof of live quoting. A substitution cannot silently remove
     a named provider from the six-provider 1.0 commitment; shipping with
     fewer than six or with a substitute is an explicit owner decision
     (`TODO(Blaine)` B1 in `docs/1-0-beta-runbook.md`).
   - Keep eMachineShop available as a default-on manual RFQ source. It has no
     live adapter, so its admission policy and browser dispatch stay disabled.
   - Require all six providers to be independently admitted and
     production-certified, each for its own envelope: Xometry, Fictiv and
     Quickparts for the CNC-first comparison and RMFG, SendCutSend and OSH Cut
     for the sheet-metal validation package, before `OVD-319` may enable the beta. Only a
     separately admitted automatic route may be presented as a production live
     source.
7. **`OVD-319` — Certify and enable the scoped 1.0 production beta**
   - Depend on `OVD-408`, `OVD-206`, and `OVD-199`, not billing, and verify the
     published, implemented behavior of the approved safety, complete-offer,
     and multi-provider contracts.
   - Certify the complete signed-in upload-to-handoff journey, monitoring,
     rollback, and truthful failure behavior.
   - Keep automatic rollout bounded to the validated 1.0 lane.
8. **`OVD-358` — Run the Founding Beta and record the decision**
   - Use the program in `docs/founding-beta-program.md`. Invite the founder's
     qualified personal contacts first under the same safeguards as every
     participant; friendship is not an access or eligibility bypass.
   - Recruit at least three target users who bring their own eligible parts;
     target five participants if capacity and useful segment diversity support
     it. Public recruitment is optional, not a release prerequisite.
   - Observe unaided completion, record where they stall, and fix only problems
     that block the committed journey or product truth.
   - Require five total production attempts across the participants, with every
     attempt reaching a truthful terminal state and at least three live offers
     received.
   - Before release, require at least one unaided eligible CNC participant
     attempt to return one current, independently traceable live offer from each
     of Xometry, Fictiv and Quickparts for the same disclosed package and scope,
     and at least one sheet-metal attempt to return a live offer from each of
     RMFG, SendCutSend and OSH Cut inside its own applicable process envelope, without counting an inapplicable provider
     as a CNC quote or treating manual guidance as a live offer.
   - Stop at four weeks from first activation or twenty automatic-provider runs
     under the default program, and publish the sanitized value, effort,
     reliability, support, and economics report that feeds the 1.2 paid-pilot
     decision. Any higher-cap routing is a separately approved experiment whose
     revised spend/run boundary must be recorded in this plan and
     `ACCEPTANCE_CRITERIA.md` before participant activation.
9. **Release the controlled 1.0 beta**
   - Review every checkbox in `ACCEPTANCE_CRITERIA.md`.
   - Record known non-blocking defects and operating owner.
   - Publish the narrow supported-package promise; do not imply broader CAD,
     DFM, vendor, purchasing, or fulfillment capability.

## Current portfolio disposition

### Current release routing

- `OVD-206`: keep `Blocked`. `OVD-394` proved the dedicated local Xometry
  profile, guarded cold relaunch, and one current no-order standalone quote.
  The profile has now been promoted through the governed hosted revocation and
  generation-zero reseed path, and `OVD-410` completed the governed recovery
  ceremony plus two independent fresh-instance authentication probes. The five
  quote runs, forced failure/recovery, and rollback evidence remain blocked
  until `OVD-419` completes the migration-first OVD-408 release and hosted
  readback.
- `OVD-408`: Done and squash-merged in PR #377. Read-only inspection of the
  governed diagnostic image proves its multi-offer worker modules are already
  present, while the production migration ledger, `geographic_origin` column,
  and reconciliation RPC are absent. Disabled rollout and an empty vendor queue
  contain this incompatible partial release; it is not production
  certification. `OVD-410` used an isolated repaired no-upload image that
  excluded OVD-408. A separately qualified migration-first release must still
  deploy the complete merged worker; that release and hosted readback remain a
  prerequisite before any `OVD-206` quote transmission.
- `OVD-410`: Complete. The exact governed recovery path passed through the
  verified fixed-NAT and OVD-420 exact-hostname controls, including cold
  relaunch, offline export, teardown, generation-zero reseed, and narrow access
  restoration. Two distinct one-task, zero-retry fresh-instance probes then
  authenticated the dashboard without interaction, file selection, mutation,
  or profile persistence. The snapshot remained unchanged, no execution residue
  remained, and the stable-egress verifier and independent audit passed. No
  OVD-408 worker image was promoted as part of this acceptance.
- `OVD-199`: keep `Blocked`; `OVD-378` and the metadata-only `OVD-379`
  admission registry are complete. `OVD-380` permit/preflight integration and
  later provider worker changes reuse the OVD-408 one-to-many contract and wait
  for `OVD-206` to freeze the complete Xometry baseline.
- `OVD-319`: keep in `Backlog` behind `OVD-408`, `OVD-206`, and `OVD-199`; its
  certification scope is independent of the 1.2 billing decision.
- `OVD-359`: Done with all three implementation children and governed hosted
  verification recorded. Any later policy, enrollment, file, permit, or worker
  regression in the production/customer path reopens a fail-closed release
  blocker; it does not silently widen customer-facing provider authority.
- `OVD-407`: Done under the owner-approved High-complexity override. The merged
  standalone live-provider harness bypasses production routing, customer
  disclosure, provider admission, entitlement/rollout, and dispatch permits
  while retaining file-bound non-export-controlled confirmation and local-only
  evidence. `OVD-394` subsequently proved its Xometry path with the public
  synthetic demo bracket; that result is not a customer offer or a
  production-certified lane.
- `OVD-336`: keep in `Backlog`. Preserve completed journey-progression work;
  split any remaining UI need from a later pricing or entitlement decision if
  customer evidence promotes it.

### Move behind 1.0

- `OVD-228` and `OVD-320`: 1.2 Monetization and First Paid Pilot.
- Weerg, Geomiq and other providers beyond the six named 1.0 sources
  that fit an existing certified envelope: the first 1.1 execution lane
  immediately after 1.0.
- process, material, or package expansion beyond the qualified 1.0 provider
  envelopes: 1.2 unless separately promoted through the evidence gate. RMFG,
  SendCutSend and OSH Cut process-specific 1.0 sheet-metal work is not deferred
  by this rule.
- internal manual-request operations: 1.2 unless external validation proves it
  is required for a trustworthy 1.0 outcome.
- all CAD-native, supplier-network, intelligence, fulfillment, and mobile work:
  2.0 or an incubator as routed in `ROADMAP.md`, except CAD package import and
  PDM, which are the active design lifecycle track (December 4, 2026).

### Close or de-duplicate during normal triage

- merge the duplicated synthetic-corpus trees (`OVD-272/316/317/318` versus
  `OVD-326/327/328/329`) into the newer surviving set
- reconcile overlapping Protolabs (`OVD-200`, `OVD-297`) work before promotion;
  reconcile historical OSH Cut (`OVD-211`, `OVD-299`) records with its current
  owner `OVD-402` (1.1 work from October 20 to December 4, 2026; in 1.0 since
  December 4, 2026) without creating a second
  provider implementation
- treat archived hosting and adapter tasks still marked In Progress as stale
  history, not active work; supersede them where `OVD-206` owns the remaining
  launch proof

This cleanup is portfolio hygiene, not permission to start the surviving
future issues.

## Work admission rule

Before starting any issue, answer all five questions:

1. Which unchecked 1.0 acceptance criterion does it satisfy?
2. What customer evidence makes it necessary now?
3. What is the smallest reversible slice?
4. What current work stops if this begins?
5. What measurable result closes it?

If question 1 has no direct answer, add the idea and its evidence link to the
Linear portfolio index and return to the head of the queue. Do not create an
issue during that brainstorm. A production/security incident may interrupt the
queue; feature curiosity may not.

## Weekly operating cadence

Run a 30-minute review once a week:

1. Read production evidence and the active Linear issue's rolling comment.
2. Update the 1.0 gate checklist with verified facts only.
3. Choose the single smallest missing proof.
4. Move ordinary paused or dependency-sequenced work to `Backlog`; move
   currently admitted work stopped by decisions, dependencies, or decomposition
   to `Blocked`; reserve `Human Review` for work that satisfies the complete
   validation, linked-PR, and `Ready for review` rolling-comment gate in
   `AGENTS.md`.
5. Add new ideas to the Linear portfolio index with an evidence link and one
   incubator route; create no issue unless the promotion gate passes.
6. End by writing one sentence: `Next: <issue> because <missing proof>.`

Current sentence (superseded by the December 4, 2026 sentence below; kept as history):

> **Next: `OVD-419` because the `22ac6bba` image was built and inspected but is
> not promotion-eligible: production database readback did not precede its build.
> Complete current-code database, advisor, and billing qualification before
> building and inspecting a new immutable image. Promotion then requires fresh
> preflight and exact action-time authority for the worker change and two
> sequential no-upload authentication checks. The approved three-provider
> offline wave proceeds independently, with operational criteria left unproven.**

December 4, 2026 sentence (sequencing confirmed the same day, with
CAD import and PDM now in 1.0 scope and SendCutSend and OSH Cut now 1.0 gates):

> **Next: finish the three in-flight items (import behind `OVD-1211`, the beta
> vendor pull requests, `OVD-1207` and `OVD-1208`), then PDM and requirements
> capture together, because they are already underway and everything after them
> depends on a released, requirement-carrying part version.**

## Decision log

### December 7, 2026 (7:19 PM) — Text-to-CAD model costs and ChatGPT integration

- Decision: for bring-your-own-machine text-to-CAD
  (`OVD-1237`), OverDrafter pays for model calls by default with a per-user
  usage cap. "Connect your ChatGPT" is an optional path for power users who hit
  the cap and want to keep going on their own subscription. Decision: the cap is
  $20 per user per month. OverDrafter pays up to that amount; after that, users
  can connect their own ChatGPT. The earlier open question on the cap amount and
  period is answered.
- ChatGPT integration is added to the roadmap as direction, not 1.0 scope.
  Scope: signing in with ChatGPT to power the OverDrafter agent. Linear
  `OVD-1253` (Backlog, CAD & Design Lifecycle incubator), linked to `OVD-1235`
  and `OVD-1237`. The existing disabled ChatGPT plugin prototype
  (`docs/chatgpt-plugin-foundation.md`) is a different direction: ChatGPT
  reading authorized OverDrafter records once connected.
- Open questions, not commitments: an OverDrafter app or connector inside
  ChatGPT; using the user's ChatGPT for reviews; which plan and partner terms
  apply to plan-funded inference.

### December 7, 2026 (6:03 PM) — Full engineering stack, from ideation to user reviews

- Direction: best-in-class services across the lifecycle: text-to-CAD,
  image-to-CAD, odd-format input to CAD such as point clouds, analysis like FEA,
  reviews like design reviews, DFM and DFA, cross-platform CAD (any format in
  and out, license seats of everything one at a time, until
  plugins, helper apps and user harnesses can be developed), assembly instructions, inspection aid, CAM and CMM
  programming. Recorded as direction in `docs/MISSION.md` and `ROADMAP.md`. Not
  1.0 scope. Linear umbrella `OVD-1239`; the text-to-CAD epic `OVD-1235` and the
  shop-network epic `OVD-1230` are pillars of it.

### December 7, 2026 — Shop network vision and text-to-CAD correction

- Decision: build the largest shop network, adding shops as quickly and safely
  as possible. Adding a shop should take minutes and use the full scope of AI
  tools, especially voice agents and text messaging for brick-and-mortar shops.
  The goal is every shop in the world listed and quality tracked, as a possible
  option for someone to get services through, with jobs routed across shops like
  global load balancing. Recorded as direction in `docs/MISSION.md` and `ROADMAP.md`. Not
  1.0 scope. Linear epic `OVD-1230` and children `OVD-1231` to `OVD-1234`, in
  the Supplier Network incubator, linked to existing items (`OVD-708`,
  `OVD-713`, `OVD-716`, `OVD-965`).
- Text-to-CAD is already prototyped and in daily use; it needs wiring
  up. Rollout: founder's own machine for friends and beta users; bring your own
  machine with a Windows installer connected to the user's OverDrafter account
  (model calls paid by OverDrafter by default with a $20 per user per month cap, with "Connect
  your ChatGPT" optional, decided December 7, 2026; see above); virtual machines with
  short-term CAD licenses as a service. Linear epic `OVD-1235`, stages
  `OVD-1236` to `OVD-1238`. This revises the December 4 statement that
  OverDrafter is not a CAD authoring tool.

### December 4, 2026 — Six-provider 1.0 launch set

- SendCutSend and OSH Cut moved into 1.0 (sheet-metal and plate parts).
  The launch set is now six automatic quote providers, each independently
  admitted and production-certified for its own envelope: Xometry, Fictiv and
  Quickparts for the CNC validation package and RMFG, SendCutSend and OSH Cut
  for the sheet-metal validation package. Weerg and Geomiq stay 1.1.
- This widens the October 20 four-provider set below, which is kept as history.
  The beta-enablement preflight fails unless all six qualify. A provider that
  fails is never dropped or replaced silently; shipping with fewer than six or
  with a substitute is an explicit owner decision (`TODO(Blaine)` B1 in
  `docs/1-0-beta-runbook.md`).
- The permissions matrix `in_1_0` flags, the registry `oneDotZero` list and
  the contract test pins were updated together in the same pull request. No
  runtime code reads them; live adapters, session secrets, egress and admission
  stay separate gates.

### December 4, 2026 — Scope, customer, date and lifecycle answers

- CAD package import and PDM are in 1.0 scope. Both have acceptance gates in
  `ACCEPTANCE_CRITERIA.md`.
- Target customer: a multidisciplinary engineering contracting firm with limited
  mechanical capability and no SolidWorks (it might have Onshape) that must
  prototype and then produce a product; the first customer is building a
  wireless power product enclosure. It is on a free beta. The company is not
  named here on purpose because this repository is public. Import must work
  without SolidWorks Pack and Go, from STEP or an Onshape export (`OVD-1215`).
  That path is a roadmap item and is not built.
- The 1.0 date is the soonest available because a live customer is waiting. The
  November 13 and November 20 dates are retired as targets.
- Released versions follow a lifecycle state machine, not tags (`OVD-1214`).
  PDM approve and release keep the item write check (`pdm_version_writable`);
  only a separate approver role is deferred (`OVD-1216`). An admin mode
  for the owner account, who is also a normal user, has a council
  recommendation recorded on `OVD-1217`; it is not implemented.
- Requirements capture includes the prototype and production stage model, the
  revision scheme by stage, the release-to-Production gate and the services
  catalog (`OVD-1218` to `OVD-1221`). Design in `docs/MISSION.md`.

### December 4, 2026 — Design-engineering direction

- Direction (December 4, 2026): the roadmap docs reflect the evolution of
  OverDrafter from a CAD and manufacturing quoting tool into the upstream
  design-engineering layer, and a mission document (`docs/MISSION.md`) records
  it. The sequencing above was set the same day.
- CAD package import and PDM were proposed as a track alongside 1.0. The
  decisions the same day (see the next entry) moved them into 1.0 scope.
- Import defaults from December 2 and 3 (reuse and duplicates, purchased parts,
  last-saved configuration, multi-body STEP) are in `docs/cad-package-import.md`
  and `OVD-1205`.
- The open questions were answered the same day; see the next entry.

### September 10, 2026 — Durable private engineering intake

- The user approved staged implementation of the automatic engineering
  request-to-result milestone, including cumulative native changes and durable
  conversation state in the existing authenticated application.
- OVD-496 supplies only the default-off database inbox: exact scoped snapshots,
  owner-private conversations, immutable messages and queued interpretation
  requests with atomic idempotent intake. Follow `docs/engineering-inbox.md`.
- Local migration/access/concurrency evidence does not enable a production
  database, AI provider, Windows companion or connected UI. Those remaining
  slices retain their own implementation, qualification and activation gates.

### September 10, 2026 — Automatic engineering loop implementation

- The user approved the High-complexity six-slice implementation plan in
  `docs/engineering-automatic-loop.md`: authenticated cross-device conversation,
  cumulative synthetic changes, bounded AI interpretation and an explicitly
  enabled Workstation companion. The full milestone is not yet implemented.
- OVD-495 supplies predecessor-bound v2 native contracts and a passing synthetic
  Workstation 5 → 8 → 9 → 7 mm qualification (21 mandatory checks). Existing v1
  local operator behavior remains separate. Durable dispatch, production
  activation and broader pilot capability remain pending. The native README
  records the exact qualified source and retained evidence.

- OVD-502 adds exact cumulative snapshot binding for STEP export and its consumer,
  preserving the v1 operator path. Real 9 mm / 7 mm cumulative exports passed
  Windows execution and independent Mac STEP parsing, including unchanged
  companion geometry and placement. Authenticated storage/UI integration remains
  a separate gate. Follow the prepared-preview README for exact source/evidence.

### September 8, 2026 — Conversational engineering and CAD comparison

- The user directed the next internal milestone toward conversational requests,
  focused context questions and decisions alongside the actual CAD view.
- OVD-492 supplies a bounded local dimension interpreter, OVD-493 the separate
  native STEP preview exporter experiment, and OVD-494 the conversational
  workbench with exact baseline/candidate preview binding. Sending text proposes;
  explicit evaluation confirmation records accepted intent.
- Keep manual JSON request/result handoff and truthful missing-geometry states.
  Accepted work and imported evidence persist locally; provisional conversation
  remains tab-only. No inference provider or automatic Windows connection is
  enabled. New exporter qualification remains a distinct native evidence gate.
- This local lane preserves Part-to-Quote priority, production boundaries and
  the broader roadmap. It does not promote the customer CAD pilot. Follow
  `docs/prepared-dimension-workflow.md` for its implementation and limits.

### September 8, 2026 — First internal prepared-assembly workflow

- After the native qualification increments, the user directed implementation
  of the first useful path: import a prepared assembly, queue a dimension
  change, execute it, verify and show its result.
- Implement the bounded synthetic workflow through OVD-489 (context and
  requests), OVD-490 (native adapter) and OVD-491 (local review workspace).
  The initial transport is an explicit operator request/result file handoff;
  it does not claim an automatically connected Windows worker.
- This separately reviewed internal work preserves Part-to-Quote priority and
  does not admit customer CAD, a production migration/service, PDM adoption,
  license/settings changes or a broader release. Follow
  `docs/prepared-dimension-workflow.md` for the exact scope and evidence.

### September 7, 2026 — Offline engineering-control-plane foundation

- The user approved the staged engineering-control-plane implementation plan
  and its existing OVD-476, OVD-472 and OVD-470 contract slices.
- Begin with isolated internal TypeScript contracts, deterministic tests and
  the architecture in `docs/engineering-control-plane.md`. These contracts do
  not add an active customer CAD workflow or a second release queue.
- Preserve Part-to-Quote release priority. The prepared-assembly pilot,
  persistent engineering service and native executor retain their separate
  customer-evidence, migration and Windows/SolidWorks qualification gates.
- No source-file mutation, PDM publication, provider disclosure or production
  worker/database operation follows from a pure contract or synthetic result.

### October 20, 2026 — Four-provider 1.0 launch set

- The 1.0 launch set was set to four automatic quote providers, each
  independently admitted and production-certified for its own envelope:
  Xometry, Fictiv and Quickparts for the CNC validation package and RMFG for
  the sheet-metal validation package. Recorded on `OVD-199` and `OVD-319`.
- Weerg, Geomiq and OSH Cut are 1.1, as are SendCutSend and the other
  providers beyond the four. A quote-only owner clearance, a merged adapter or
  a local live evaluation does not add any of them to the launch set.
- The beta-enablement preflight fails unless all four qualify. A provider that
  fails is never dropped or replaced silently; shipping with fewer than four or
  with a substitute is an explicit owner decision (`TODO(Blaine)` B1 in
  `docs/1-0-beta-runbook.md`).
- Supersedes the September 28 seven-provider portfolio and its five-CNC-source
  proof below. Source integration, live quote verification, provider admission
  and production certification stay separate evidence gates for every
  automatic route.
- The provider permissions matrix `in_1_0` flags and the registry `oneDotZero`
  list follow this set (`OVD-1004`).

### September 28, 2026 — Seven-provider 1.0 portfolio (superseded)

- Superseded by the October 20, 2026 decision above; kept as historical
  evidence.
- The 1.0 portfolio at that date was Xometry, Fictiv, Quickparts, Weerg,
  Geomiq, RMFG, and OSH Cut. The September 4 five-provider decision below
  remained historical evidence; its exclusion of RMFG and OSH Cut was
  superseded.
- Keep the CNC-first same-package proof for at least five CNC-qualified sources
  from the named 1.0 portfolio.
  Qualify RMFG and OSH Cut for their supported processes; do not require seven
  CNC offers or infer automatic live quoting from account or connector presence.
- Source integration, live quote verification, provider admission, and
  production certification are separate evidence gates for every applicable
  automatic route. A manual-only provider remains guidance until a real
  automatic route is proved and admitted.

### September 4, 2026 — Five-provider launch contract (superseded)

- Superseded the prior one-lane launch decision with a hard minimum of five
  independently admitted and production-certified automatic quote providers:
  Xometry plus at least four additional providers.
- Kept provider certification independent. Catalog or enum presence, manual RFQ
  guidance, evaluation-only execution, or one provider's permission and session
  cannot make another provider count toward the launch set.
- Made same-envelope providers beyond the launch set the first 1.1 execution
  lane immediately after 1.0; monetization remains a separate 1.2 decision.
- Preserved the existing safety, exact-file authorization, quote-only, no-order,
  rollback, and provider-specific evidence boundaries.

### August 12, 2026 — Release reset

- Chose a narrow 1.0 quote decision over the broader manufacturing co-pilot.
- Made authentication-before-upload the supported 1.0 path; anonymous claim is
  a later growth experiment.
- Separated production readiness (1.0) from monetization (then labeled 1.1;
  now 1.2 after the provider-expansion lane was placed first).
- Chose one certified live quote lane over expanding the vendor portfolio.
- Replaced a date and “bug-free” aspiration with repeatability, truthful
  outcomes, and external-user completion evidence.
- Defined 1.0 as a controlled design-partner beta; general availability remains
  unscheduled.
- Preserved broader ideas in one Linear portfolio index with incubators used
  only as routing categories.

## Completed foundation

The repository already contains substantial foundations for authentication,
upload, extraction/review, quote request persistence, multi-vendor fan-out,
manual fallback, comparison/selection, vendor links, billing, mobile, supplier,
and geometry work. Shipped code remains available; being built does not make a
capability part of the current release promise.

Historical milestones, prior plan reviews, and superseded launch sequences are
available in Git and Linear history. They are intentionally omitted here so
this file answers one question quickly: **what should I work on next?**

### September 10, 2026 — Ordered engineering change admission

- OVD-497 adds immutable interpretation/decision receipts, predecessor-bound
  accepted tasks, a five-change limit and exact unscheduled suffix cancellation.
- Follow `docs/engineering-change-queue.md`. This source slice remains default-off;
  native execution, verified finalization, AI, connected UI and activation remain
  subsequent parts of the approved automatic-loop milestone.

### September 10, 2026 — Private engineering worker identity

- OVD-498 adds single-use pairing, private credential digests and exact boot-bound
  owner grants lasting eight hours. Follow `docs/engineering-worker-sessions.md`.
- This default-off source contract establishes session eligibility only. The
  task coordinator, HTTPS/DPAPI companion, native qualification and activation
  remain required parts of the automatic request-to-result milestone.

### September 10, 2026 — Worker HTTPS session gateway

- OVD-499 connects raw worker credentials to the fixed pairing, boot and session
  APIs through a default-off Edge handler. Follow
  `docs/engineering-worker-gateway.md` for protocol, retry and activation details.
- Local handler and database tests do not qualify deployed HTTPS, the Windows
  companion or native execution. Claims, uploads, recovery, interpretation and
  the connected workspace remain required to complete the automatic loop.

### September 10, 2026 — Recoverable worker companion

- OVD-500 adds the default-off Windows companion session client, protected local
  credential journal and bounded HTTPS transport. Follow
  `scripts/native/worker-companion/README.md` for qualification requirements.
- Session connectivity is not native task execution. Actual Windows/DPAPI/HTTPS
  qualification, task coordination, file transport and the complete automatic
  request-to-result workflow remain outstanding before activation.

### September 10, 2026 — Native task ownership and recovery

- OVD-501 adds organization-wide execution slots, immutable attempt/job identity,
  bounded leases, admitted stop evidence, durable retry limits and recovery of
  exact failed suffixes. Follow `docs/engineering-task-coordinator.md`.
- A successful process exit awaits artifact verification; it cannot advance the
  candidate head. Private runtime/input/stop validators, artifact transport and
  finalization, connected companion execution and actual Windows interruption
  qualification remain required before default-off activation is admitted.

### September 11, 2026 — Bounded JARVIS evidence restart

- OVD-505 / draft PR #495 is narrowed to pure stored-byte/report and exact preview
  validation. The four unpublished finalization/authority/failure/association
  migrations and their clients are deferred, preserved at original head
  `125af011d11cc176f89ad685eafc6d203ed0ce98`; they are not current functionality.
- Require trusted handle-based input/candidate filesystem identity, reject aliases
  and missing admission, and label sanitized fixtures as derived evidence.
- Demonstrate one retained 7 mm STEP preview for the existing editable synthetic
  part. This replay is not new native execution or the connected request loop.
- Preserve merged PRs #484–491 and leave PR #492 unchanged pending exact-head
  Windows qualification. Follow `docs/jarvis-bounded-restart.md` for source split,
  remaining admission/transport gates, ownership and budget.
