# OverDrafter Roadmap

Last updated: December 16, 2026

## Purpose

This file is the repository bridge between active product contracts and the
Linear portfolio. It intentionally does not duplicate the future-feature
inventory.

- [`docs/MISSION.md`](docs/MISSION.md) states what we are doing, why, how, and
  the phased route to get there. It is a direction document and does not
  override the contracts below.
- `PRD.md` defines stable product intent.
- `PLAN.md` defines the exact active execution queue.
- Numbered Linear release projects define release scope.
- The
  [OverDrafter Product Portfolio & Future Capability Index](https://linear.app/overdrafter/document/overdrafter-product-portfolio-and-future-capability-index-e5566af77774)
  is the single detailed home for deferred feature ideas.
- Incubator projects are routing categories, not implementation queues.

Git history preserves the superseded horizon, capability-map, TODO, and
speculative roadmap documents removed during the August 2026 consolidation.

## Independent creators (December 16, 2026)

[Mission](docs/MISSION.md#who-this-should-empower) describes the long-term
goal and the principle of anticipating the next useful decision. The
[portfolio index](https://linear.app/overdrafter/document/overdrafter-product-portfolio-and-future-capability-index-e5566af77774)
records the new ideas alongside existing marketplace and cost analysis
work. Keep the existing ownership and history:

- OVD-1239 and OVD-1240 cover the engineering stack and sketch intake.
  OVD-1260 and OVD-1263 cover concepts and decision records.
- Price versus lead time stays neutral in 1.0. OVD-303 covers deferred
  Pareto emphasis. Quantity comparisons do not authorize new supplier calls.
- OVD-1230 and OVD-1234 cover the shop network and capacity routing.

These examples change no release gate, date, provider, priority or active
queue. The 1.0 journey ends at vendor handoff. Commercial concepts remain
subject to the [promotion gate](#promotion-gate).

## Direction (December 4, 2026)

OverDrafter is evolving from a CAD and manufacturing quoting tool into the
upstream design-engineering layer of the hardware stack: requirements capture,
PDM as the system of record, automated quoting and supplier matching, a clean
factory handoff bundle, and later generative design against load cases and cost
targets. The full statement is in [`docs/MISSION.md`](docs/MISSION.md).

What changes in this file:

Decisions on the open questions, December 4, 2026:

- CAD package import and PDM (the **design lifecycle** below) are in 1.0 scope.
  They have gates in `ACCEPTANCE_CRITERIA.md`.
- The target customer is a multidisciplinary engineering contracting firm with
  limited mechanical capability and no SolidWorks (it might have Onshape) that
  must prototype and then produce a product. The first such customer, building a
  wireless power product enclosure, is on a free beta. Its name is withheld from
  this public repository on purpose. Import must work from STEP or an Onshape
  export, without SolidWorks Pack and Go (`OVD-1215`; a roadmap item, not built).
- The 1.0 date is the soonest available because a live customer is waiting. The
  November 13 and 20 dates are retired as targets.
- The launch set is six providers: SendCutSend and OSH Cut moved from 1.1 into
  1.0. The promotion gate and the portfolio rules below are unchanged.

## Direction added December 7, 2026

Four direction items added on December 7, 2026. All are direction, not 1.0
scope, and none changes a 1.0 gate or the 1.0 provider set. Detail is in
[`docs/MISSION.md`](docs/MISSION.md), section "Direction added December 7, 2026".

- **Shop network.** Add more shops than anybody else, as quickly and safely as
  possible. Adding a shop should take minutes and use AI tools, especially voice
  agents and text messaging for brick-and-mortar shops. The goal is every shop
  in the world listed and quality tracked, as a possible option for someone to
  get services through, with jobs routed across shops like global load
  balancing. Linear: epic `OVD-1230` (Supplier Network incubator) with
  `OVD-1231` (onboard a shop in minutes), `OVD-1232` (voice and text-message
  agents), `OVD-1233` (global directory with quality tracking) and `OVD-1234`
  (routing). It extends existing items such as `OVD-708`, `OVD-713`, `OVD-716`
  and `OVD-965`.
- **Text-to-CAD.** It is already prototyped and in daily use; it
  needs wiring up. Rollout: (1) on the founder's own machine for friends and beta users;
  (2) bring your own machine, with a Windows installer that connects to the
  user's OverDrafter account. Decided December 7, 2026: OverDrafter pays for
  the model calls by default, and "Connect your ChatGPT" is an optional path
  for power users who want to run on their own subscription;
  (3) virtual machines with short-term CAD
  licenses, offered as a service. This revises the December 4 statement that
  OverDrafter is not a CAD authoring tool. Linear: epic `OVD-1235` with stages
  `OVD-1236`, `OVD-1237` and `OVD-1238`.
- **Full engineering stack (December 7, 2026).** Direction: the whole
  stack from ideation to user reviews: text-to-CAD, image-to-CAD, point-cloud and
  other odd-format input to CAD, any-format CAD in and out (CAD license seats one
  at a time, until plugins, helper apps and user harnesses can be developed; for
  example NX in, SolidWorks out; design in any CAD on our cloud fleet or the
  user's own license), analysis (FEA, Ansys-class), reviews (design review, DFM,
  DFA and other DFx), assembly instructions, inspection aid, CAM, CMM
  programming, manufacturing through the shop network, and user reviews. The
  text-to-CAD epic `OVD-1235` is one pillar. Umbrella: `OVD-1239`, with new
  pillar issues `OVD-1240` to `OVD-1249`. Direction only, not 1.0 scope. The
  lifecycle map is in [`docs/MISSION.md`](docs/MISSION.md).
- **ChatGPT integration (December 7, 2026, 7:19 PM).** Sign in with ChatGPT to
  power the OverDrafter agent. Direction only, not 1.0 scope. The repository has
  a disabled local ChatGPT plugin prototype (`server/chatgpt/`,
  `docs/chatgpt-plugin-foundation.md`) that is intended to let ChatGPT read
  authorized job and quote summaries once connected, a different direction.
  Linear: `OVD-1253` (Backlog, CAD &
  Design Lifecycle incubator), linked to `OVD-1235`. Other ideas
  (an OverDrafter app or connector inside ChatGPT, using the user's ChatGPT for
  reviews) are open questions, not commitments.
- **Native CAD conversion off the Workstation (December 7, 2026, 7:21 PM).**
  Near term, the converter gets its own SolidWorks process, separate from the
  user's session (`OVD-1251`). Next, evaluate a Linux CAD conversion SDK:
  open-source cadmpeg first, then one commercial SDK (HOOPS Exchange, with
  Datakit as backup), run as a Docker worker on the existing conversion claim
  API. The Workstation converter stays as a fallback until the STEP output
  matches. It is also expected to remove the desktop-license limit on automated
  conversion, for the formats the replacement supports, subject to evaluation
  and to the SDK's license terms.
  Linear: `OVD-1254`, a child of `OVD-1242` (any-format CAD in and out).

## Now, next, later (December 4, 2026)

Statuses are from GitHub and Linear on December 4, 2026. `PLAN.md` carries the
detail and the exit criteria are in `docs/MISSION.md`.

### Finish first

| Item | Status |
|---|---|
| Pack and Go and assembly-STEP import (`OVD-1205`) | Reader, STEP splitter, import schema and worker merged (#1100 to #1103). Upload screen (S5) not started. Follow-ups open in Backlog: `OVD-1211` (do before S5), `OVD-1209`, `OVD-1212`, `OVD-1213`, `OVD-1206`. A path that works without SolidWorks (STEP or Onshape export) is `OVD-1215`, Backlog and not built. |
| Beta vendor work | #1073, #1074 and #1076 open and mergeable with a failing merge gate; #1076 also fails vendor-pr-serialization. #1075 is a draft, conflicts with main and fails `test` and `ci`. Issues `OVD-199`, `OVD-1177`, `OVD-1178`, `OVD-1179`, `OVD-520` In Progress. `OVD-319` (certify and enable the beta) in Backlog. SendCutSend (`OVD-1177`) and OSH Cut (`OVD-1055`) are now 1.0 gates. The November 13 target and November 20 fallback in the launch plan have passed and are retired; the 1.0 date is the soonest available. |
| Export-control preference follow-ups | `OVD-1204` Done (#1099). `OVD-1207` and `OVD-1208` in Backlog. |

### Then, in order

1. **PDM as the system of record** (now). Base exists: items, versions,
   revisions, release states, BOM snapshots, version history and release UI.
   Remaining: approval flow, configuration picker (`OVD-1189`), purchased-part
   flag in the product (`OVD-1194`), delete block for released parts in Trash
   (`OVD-1193`), metadata model (`OVD-323`). All Backlog. Released versions get
   a state machine, not tags: Released to Obsolete (required reason, blocks new
   orders, points to the replacement) and Released to Superseded, each logged
   with actor and reason (`OVD-1214`). Free-form tags stay separate. Approve and
   release keep the item write check (`pdm_version_writable`); only a separate
   approver role is deferred (`OVD-1216`). An admin mode for the owner
   account is `OVD-1217`.
2. **Requirements capture** (now, alongside 1). Structured requirements per part
   version, plus new load-case and cost-target fields. No issue yet for the new
   fields. Drawing title-block extraction already feeds the base. This is also
   where the **prototype and production stage** design sits: a stage on the part
   version with a policy table (`OVD-1218`), revision labels by stage
   (`OVD-1219`), a release-to-Production gate checklist (`OVD-1220`) and one
   services catalog marked required, suggested or optional per stage
   (`OVD-1221`). Prototype uses revisions 01, 02, 03, quantity of about 1 to 10
   and lead-time quotes. Production resets to A, takes quantity from estimated
   annual usage and quotes for unit cost at volume. Failed gate checks become a
   to-do list. Detail is in `docs/MISSION.md`. Nothing is built.
3. **Automated quoting and supplier matching** (next). Builds on the costed BOM
   and the vendor work. `OVD-1192`, `OVD-1172` in Backlog.
4. **Factory handoff bundle** (next). One versioned bundle per released part.
   First step is to get the target system's input specification. Nothing in the
   repository describes one. Hadrian's Opus is an example target only; there is
   no partnership or integration.
5. **Generative design against load cases and cost** (later). No code. Needs 2
   and 3, then one narrow test case.

## Product wedge

**One upload. One trustworthy quote decision.**

The wedge is the first release, not the destination (see Direction above).

OverDrafter's lead customer (December 4, 2026) is a multidisciplinary
engineering contracting firm with limited mechanical capability and no
SolidWorks that has to prototype and then produce a product. It also serves
hands-on buyers who need a price for a manufacturable part: individual
tinkerers, students, freelance engineers, and very small companies. Later
releases may serve engineers with purchasing authority and procurement
professionals whose time is expensive.

## Release ladder

### 1.0 — Controlled Founding Beta: Part to Quote

[Linear project](https://linear.app/overdrafter/project/overdrafter-10-controlled-beta-part-to-quote-1b4d94414424)

Prove that invited buyers independently complete the exact authenticated,
supported-part-to-safely-confirmed-multi-provider-quotes-to-vendor-handoff
journey. The 1.0 launch set (set October 20, 2026, widened December 4, 2026)
is six automatic quote providers, each independently admitted and
production-certified for its own envelope: Xometry, Fictiv and Quickparts for the
CNC validation package and RMFG, SendCutSend and OSH Cut for the sheet-metal
validation package. Weerg and Geomiq are 1.1.
The CNC-first comparison requires Xometry, Fictiv and Quickparts to return
current live offers for the same disclosed package. RMFG, SendCutSend and OSH
Cut each require a qualified process-specific route and are never counted as a
CNC quote without certification for that exact envelope. CAD package import and
PDM are also in 1.0 scope, and the 1.0 date is the soonest available because a
live customer is waiting. The beta is free.
Account existence and source integration do not establish live quoting or
production certification. This is not general availability, billing,
purchasing, or a promise of broader part coverage.

### 1.1 — Provider Expansion and Quote Reliability

[Linear project](https://linear.app/overdrafter/project/overdrafter-11-provider-expansion-and-quote-reliability-d3964d2f26a6)

Immediately after 1.0, expand beyond the six-provider launch set by certifying
Weerg, Geomiq and other providers compatible with a qualified 1.0
package envelope under the same per-provider safety contract. Harden measured
quote reliability,
extraction quality, session recovery, and truthful failure handling one bounded
gap at a time.

### 1.2 — Monetization and First Paid Pilot

[Linear project](https://linear.app/overdrafter/project/overdrafter-12-monetization-and-first-paid-pilot-b8595bf411d2)

Use Founding Beta evidence to choose one commercial model, validate
subscription access, and onboard the first paid organization. Provider,
process, or package expansion beyond the supported 1.0 envelope remains
evidence-gated and may not weaken the per-provider safety contract.

### 2.0 — Team Procurement

[Linear project](https://linear.app/overdrafter/project/overdrafter-20-team-procurement-6bef19d4d389)

Add durable team decisions, repeat-sourcing intent, and audited procurement
handoffs without implying unconfirmed purchase orders, spend, or delivery
commitments.

## Incubator routing

Deferred capabilities live in the portfolio index and route to one project:

- [Supplier Network](https://linear.app/overdrafter/project/incubator-supplier-network-125e906d0457)
- [Manufacturing Intelligence](https://linear.app/overdrafter/project/incubator-manufacturing-intelligence-292d715bc3c5)
- [CAD & Design Lifecycle](https://linear.app/overdrafter/project/incubator-cad-and-design-lifecycle-ee2229ff978d)
  (CAD package import and PDM are active as the design lifecycle track above;
  the rest of this project stays deferred)
- [Native & Cross-platform Apps](https://linear.app/overdrafter/project/incubator-native-and-cross-platform-apps-65f3c7856fc7)
- [Compliance, Quality & Managed Services](https://linear.app/overdrafter/project/incubator-compliance-quality-and-managed-services-1d364989fee2)

Do not add speculative milestones or narrative parent issues to incubators.

## Promotion gate

A deferred capability may enter a numbered release only when all are true:

1. A named target customer has a repeatedly observed problem.
2. Evidence is linked: an interview, failed quote, usage, support burden, or
   paid commitment.
3. The intended outcome and success measure fit in one sentence.
4. The smallest safe slice fits one bounded issue or an explicitly decomposed
   parent.
5. Dependencies, compliance implications, and opportunity cost are explicit.
6. It does not delay the active release gate.

Technical curiosity, competitor parity, a prototype, or existing partial code
is insufficient.

## Portfolio rules

- Only one numbered release is active at a time.
- Normally only one product issue is `In Progress`.
- Linear priority is meaningful only inside the active release.
- Add a new idea to the portfolio index with its evidence link; do not create an
  issue during the same brainstorm.
- Create issues only for promoted bounded slices or active-release defects.
- Incubators have no active priority, target date, or speculative milestones.
- At weekly review ask: **What is the smallest proof still missing from the
  active release?**

## Terminology

- **Item, version, revision, release:** the PDM records in
  `docs/pdm-versions-revisions.md`. A version is never overwritten; a revision
  labels one version; release locks it.
- **Handoff bundle:** the planned versioned package for one released part (STEP,
  BOM, requirements, chosen supplier). Not built yet.

- **Validation part:** CAD model used to exercise a live beta/provider path.
- **Validation package:** validation part plus frozen requirements and exact
  provider scope.
- **Reference part:** synthetic or curated estimator/characterization benchmark.
- **Test fixture / fixture mode:** reserved for software tests, mocks,
  extraction corpora, and developer tooling.

Public availability of a validation part does not prove distribution rights or
provider-upload permission.
