# OverDrafter Mission

Last updated: December 16, 2026

Status: direction document, started on December 4, 2026 and
awaiting owner review. It states where the product is going and why. It does not
change the 1.0 release contract. `PRD.md`, `PLAN.md`, `ROADMAP.md` and
`ACCEPTANCE_CRITERIA.md` keep their precedence (see the order in `README.md`).
Where this document describes the current product, it is checked against the
repository and Linear as of December 4, 2026; the December 7 additions are
checked as of that day. Where it describes the future, it says so.

## Mission, in one line

From requirement to factory-ready part, in one record.

## Who this should empower

Our long-term ambition is to give a million independent creators the
capabilities of a manufacturing company. Someone with expertise, a vision
and good taste should be able to earn a living designing hardware, even
without formal credentials, a large team or capital to equip a factory.

> You bring the imagination, judgment and taste. We bring the organization.

For the first release, that starts with a concrete decision. A buyer with
a supported part needs to know what suppliers can offer and when. The
broader ambition leaves the current design partner and beta gates intact.

### Anticipate the next useful decision

This is a design principle for future work. Prepare reversible work within
the user's permissions. Speak up when a choice changes cost, schedule,
quality or intent. Explain the evidence and uncertainty, show what would
change, and make it easy to decline or defer. Stay quiet when a prompt
would add work without helping the decision.

For example, a creator sketching a consumer product might benefit from
comparing compatible finishes. Someone revising an assembly needs to know
which parts, drawings and offers the change affects. Keep each decision
tied to the version it concerns. Preserve human control over engineering
release, supplier disclosure, spending and publication.

Longer term, we want a creator to take a tested design to a first sale.
A private storefront draft, financing for a fabricator's tooling and
materials, and routing work across available global capacity are separate
possibilities. Each needs its own evidence and safeguards. Ordering a
prototype would never imply consent to list it for sale.

## Elevator pitch

OverDrafter is being built as the system of record for hardware design before
the part reaches a factory. The goal is one place that holds each part's
requirements, versions, release state and bill of materials, shows what the part
would cost to make as the design changes, and hands a released part to
production as one versioned bundle. The repository already has the groundwork:
readers for SOLIDWORKS and STEP files, a version and release model, requirement
extraction from drawings, a costed parts list, and quoting integrations being
prepared for a controlled beta with six manufacturers. The requirements,
cost-target and handoff pieces are not built yet.

## What we are doing

OverDrafter started as a quoting tool: upload a part, confirm the requirements,
compare live manufacturer offers. That is still the first release (1.0), and it
stays narrow on purpose.

The direction is wider. The decisions that decide cost, schedule and quality are
made while a part is being designed, and the tools that hold those decisions are
scattered. We are turning OverDrafter into the design-engineering layer that sits
upstream of manufacturing:

1. **Intake and requirements capture.** Requirements, drawings and models enter
   once and stay attached to the part version they belong to.
2. **PDM as the system of record.** Items, versions, revisions, release states,
   configurations and bills of materials, with history that cannot be edited
   after release.
3. **Automated quoting and supplier matching.** A cost signal for the designer,
   built on the costed bill of materials and the quoting providers.
4. **Factory handoff.** One versioned bundle per released part that a factory
   operating system can take without anyone re-typing it.
5. **Generative design against load cases and cost targets.** Later, and only
   after items 1 to 3 exist.

Items 1 and 2 are underway. Item 3 has working parts. Item 4 has no code. Item 5
has no code. Section "Roadmap" says what each needs.

## Why

### The problem

Getting a hardware part from a design to a factory is a chain of manual handoffs:

- Requirements live in emails, spreadsheets, drawing notes and people's heads,
  and are re-typed at every step.
- Version control for CAD is either a heavy PDM install or a folder of files with
  "final_v3" in the name. It is hard to say which version was quoted, released
  or built.
- Cost shows up after the design is finished, as a quote. By then the cheap
  changes have been spent.
- Every supplier wants the same part described in a different form, so the same
  facts are entered several times.
- The handoff to production is a loose pile: a STEP file, a PDF drawing, a
  spreadsheet BOM. Automation downstream can only be as good as that pile.

### Who it is for

Decision (December 4, 2026): the current target customer is a multidisciplinary
engineering contracting firm with limited mechanical capability. It has no
SolidWorks (it might have Onshape) and it has to prototype a product and then
produce it. The first such customer is on a free beta and is building the
enclosure for a novel wireless power product. Its name is withheld from this
public repository on purpose.

Two consequences follow. Import cannot depend on SolidWorks Pack and Go: it has
to work from a STEP file or an Onshape export. That path is a roadmap item
(OVD-1215), not something that works today. And the product has to carry a part
from prototype to production, which is why the stage model below exists.

The earlier 1.0 target, a hands-on buyer (an individual, student, freelance
engineer or very small company) who needs a price for a manufacturable part,
remains a supported user. No customer counts or usage figures belong in this
document until they are recorded with evidence.

### Why us, and why now

The repository already contains the pieces that make a design-first product
believable: a PDM schema with locked releases, a SOLIDWORKS reader and converter,
an assembly import worker, a costed bill of materials, drawing extraction, and a
multi-provider quoting stack with safety gates. They were built for quoting. They
are also the base for the system above.

## How

### Product principles

Each principle names the place in the repository where it already holds.

1. **Say only what is known.** A quote is shown as a live offer only when a
   provider returned one. Unsupported, manual-review and failed outcomes are
   shown as what they are. (`PRD.md`, `docs/1-0-beta-runbook.md`.)
2. **History is not edited.** Uploads and saves append new versions instead of
   overwriting. A released or obsolete version cannot be changed or deleted at the database
   level; a change is a new version and the next revision. One product path,
   deleting released parts through the bulk Trash flow, is not blocked yet
   (OVD-1193). (`docs/pdm-versions-revisions.md`.)
3. **People keep release authority.** Software proposes and checks; a person
   releases. (`docs/engineering-control-plane.md`.)
4. **Safety gates come before disclosure.** Export-control checks run before a
   file is sent to any supplier, and quoting never places an order.
   (`worker/src/exportControl.ts`, `docs/1-0-beta-runbook.md`.)
5. **Capture once, reuse everywhere (partly built).** Data read from a drawing,
   a model or a package should be stored against the version and reused by the
   BOM, the quote and the handoff. Today drawing data feeds the quote
   requirements, and package import feeds items, versions and BOM lines; the
   handoff is not built. (`docs/drawing-extraction.md`,
   `docs/cad-package-import.md`.)
6. **Native CAD stays where geometry is made.** OverDrafter reads and converts
   SOLIDWORKS and STEP data. The plan is that it also drives native CAD to
   create geometry from text, based on the founder's text-to-CAD prototype,
   which still needs wiring up (see "Text-to-CAD" below). It does not replace
   the native CAD system.
   *(Revised December 7, 2026. The December 4 text said "It is not a CAD
   authoring tool".)*
7. **Evidence before scope.** New capability enters a release through the
   promotion gate in `ROADMAP.md`: a named customer, a repeated problem, a
   measurable outcome and a bounded first slice.

### Architecture sketch

```text
 CAD packages, STEP, drawings (PDF)
        |
        v
 Intake  ->  Requirements  ->  PDM record  ->  Cost signal  ->  Handoff bundle
 (upload,    (title block,     (items,         (costed BOM,    (STEP, BOM,
  import,     review,           versions,       provider        requirements,
  export-     later: load       revisions,      quotes,         chosen
  control)    cases, cost       release,        supplier        supplier)
              targets)          configs)        matching)
```

Everything in the middle column is implemented in the repository and merged to
main. The import worker cannot be reached from the product yet: no upload screen
queues an import. Deployment state of each database migration is tracked in
Linear and the runbooks, not here.

| Stage | Implemented in the repository | Where |
|---|---|---|
| Intake | Authenticated upload of STEP and PDF; export-control gate with a remembered answer; SOLIDWORKS 2015+ file reader; Workstation converter from SOLIDWORKS to STEP; Pack and Go and assembly-STEP import worker (no upload screen yet) | `src/features/native-conversion`, `worker/src/cad-import`, `worker/src/exportControl.ts`, `docs/cad-package-import.md`, `docs/solidworks-file-reader.md`, `docs/native-cad-converter.md` |
| Requirements | Deterministic title-block extraction first, with a bounded model fallback when critical fields are missing, low-confidence or conflicting; buyer review and correction; approved requirements stored per part. No load-case or cost-target fields exist | `worker/src/extraction`, `docs/drawing-extraction.md`, `supabase/migrations/20260303101500_curated_cnc_quote_platform.sql` |
| PDM record | Items, versions, revisions, four states, BOM snapshots, share modes, version history and compare, release button | `supabase/migrations/20261128192000_pdm_item_versions_and_revisions.sql`, `src/features/pdm-history`, `docs/pdm-versions-revisions.md` |
| Cost signal | Costed parts list from STEP assembly trees; quoting through provider adapters behind permit and preflight gates | `src/features/assembly-bom`, `worker/src`, `provider-integrations`, `docs/providers` |
| Handoff | Nothing. The input format of a factory operating system has not been obtained | none |
| Generative design | Nothing. An engineering decision graph above native CAD adapters is staged, not proven | `docs/engineering-control-plane.md`, `server/design-graph` |

Supabase (Postgres with row-level security), a Node worker and a React web app
carry all of it. See `ARCHITECTURE.md` for the boundaries.

## Roadmap

The sequence below was set on December 4, 2026 and confirmed
the same day, with CAD import and PDM in 1.0 scope. The 1.0 date is the soonest
available because a live customer is waiting; the old November dates are
retired. "Finish first" items are already in flight. Phases 1 and 2 run
together. Statuses are as of December 4, 2026; `PLAN.md` carries the live
detail.

### Finish first

**A. Pack and Go and assembly-STEP import (OVD-1205).** The reader, the STEP
splitter, the import schema and the worker are merged. The upload screen (S5) is
not started. Review follow-ups are filed: OVD-1211 (the STEP reader's child process
already has memory and time limits; it still needs file and network access
denied, and must be done before imports are queued from the screen), OVD-1209, OVD-1212, OVD-1213
and OVD-1206.
*Exit:* a signed-in user uploads a real SOLIDWORKS Pack and Go or an assembly
STEP and gets items, versions, BOM lines and a readable report, checked
end to end with a real assembly from the Workstation. A second exit covers the
target customer: the same result from a STEP file or an Onshape export, without
SolidWorks (OVD-1215; not built, and the exact Onshape export format is still to
be confirmed with the customer).

**B. Beta vendor work.** Open pull requests #1073 (RMFG stock), #1074
(SendCutSend sheet lane), #1076 (OSH Cut cart configuration) and draft #1075
(vendor set with parent-bound permits), under OVD-199, OVD-1177, OVD-1178 and
OVD-1179, plus OVD-520. SendCutSend and OSH Cut are now 1.0 gates, alongside
RMFG. The old November launch dates have passed and are retired.
*Exit:* the 1.0 acceptance gates in `ACCEPTANCE_CRITERIA.md`. This document adds
none and removes none.

**C. Export-control preference follow-ups (OVD-1207, OVD-1208).** The
remembered-answer feature (OVD-1204) is merged. The follow-ups make the saved
choice safe across account switches and write it atomically on the server.
*Exit:* a saved preference can never attach to another user's session, with a
test for the account-switch case.

### Then, in order

**1. PDM as the system of record (now).**
Most of the base exists. Remaining: real approval and release flow with a
defined approver, configuration picker (OVD-1189), purchased-part flag in the
product (OVD-1194; stored on items by the import schema), refusal of deletes of
released parts in the Trash flow (OVD-1193), the canonical metadata model
(OVD-323).
*Exit:* a released version cannot be edited or deleted through any path in the
product; a user can submit, approve and release a version, and retire a
released version with a reason (see the lifecycle below); an assembly shows the
configuration it was built from; purchased parts are excluded from machining
quotes and never shown as unused.

*Released-version lifecycle (design, OVD-1214).* This is a state machine, not
tags. Tags answer "what is this about"; a state answers "what may happen to
this version", and the product must enforce that.

- Released to **Obsolete**: needs a required reason, blocks new orders and
  points to the replacement revision.
- Released to **Superseded**: happens when a newer revision of the same item
  releases.
- Every transition is logged with actor, reason and time. Released and obsolete
  rows stay immutable.
- Free-form tags stay a separate feature. They never gate ordering.

Today the database allows Obsolete only from the two pre-release states, so this
needs a model change. Whether Superseded only warns or also blocks new orders is
an open question; the proposal is to warn. Approval and release still require the existing item write check
(`pdm_version_writable`); only a separate approver role is deferred (OVD-1216).

**2. Requirements capture (now, alongside 1).**
Structured requirements on each part version, including new load-case and
cost-target fields. Drawing title-block extraction already feeds the base. No
issue exists yet for the new fields; the first step is a schema proposal.
*Exit:* requirements are stored per version, frozen when the version is
released, and a change creates a new version. A part can carry at least one
load case and one cost target, entered by a person or read from a drawing.

#### Prototype and production stage (design, not built)

The target customer prototypes first and then produces. The product models that
as a **stage** on each part version (Prototype or Production; an optional Pilot
stage may come later). The stage belongs to the version, not the part, because
one part moves from prototype to production over time. It sets defaults through a
policy table. It never locks anything away.

| | Prototype | Production |
|---|---|---|
| Revision labels | 01, 02, 03 and so on | Release resets to A, then B, C |
| Default quantity | About 1 to 10 | From estimated annual usage (EAU) |
| Quote optimizes | Lead time | Unit cost at volume |
| DFM check | Run on every revision | Sign-off required at release |
| FEA | Suggested when load cases exist | Checked against load cases at release |
| Other checks | Looser | The release gate below |
| First-article inspection | Not applicable | Suggested |

*Moving to Production* is a release step with a checklist: DFM and DFA sign-off,
FEA against the load cases, a cost-target check and a released drawing. First-article
inspection is suggested. A failed check becomes a to-do list the user can work
through, not a dead end.

*Services* (FEA, DFM, DFA and other analysis) are one shared catalog that reuses
the service kinds in `docs/service-request-taxonomy.md`. The stage only marks
each service Required, Suggested or Optional. A production part can still order
any service, and a prototype can order any too.

*How it ties in.* It depends on the load-case and cost-target fields above and
on the PDM states: only a released version can enter Production. The existing
revision model already uses numeric pre-release labels and letter release
labels, but a label is unique per item today, so "Production resets to A" needs
uniqueness per item, stage and label.

*Status and issues.* Nothing here is built. Linear: OVD-1218 (stage model and
policy table), OVD-1219 (revision scheme by stage), OVD-1220 (release-to-Production
gate checklist), OVD-1221 (services catalog). Open: how much of the DFM, DFA and
FEA checking is automated in 1.0. The proposal for 1.0 is that the gate records
sign-offs and checklists, and automated analysis comes later.

**3. Automated quoting and supplier matching (next).**
Builds on the costed BOM and the vendor work above, and gives the designer a
cost signal. Related open issues: OVD-1192 (BOM prices from published live
quotes), OVD-1172 (vendor parity).
*Exit:* for a released part or assembly version, the product shows a cost range
from live offers, says which lines are priced and which are not, and compares
it with the part's cost target.

**4. Factory handoff bundle (next).**
One versioned bundle per released part: STEP, BOM, requirements and the chosen
supplier. The first step is to get the input specification of a target factory
system. Nothing in the repository describes one. Hadrian's Opus is used as an
example of such a target; there is no partnership, contact or integration with
Hadrian.
*Exit:* a documented bundle format, generated from a released version, that
validates against a written input specification and can be reproduced from the
same version.

**5. Generative design against load cases and cost (later).**
No code. It needs items 2 and 3, then one narrow test case chosen with a real
user.
*Exit:* for one named part family, generated candidates are checked against
stored load cases and cost targets, and a person accepts or rejects each one.

## Direction added December 7, 2026

Four direction items added on December 7, 2026. All are direction. None is in
1.0 scope, and none changes a 1.0 gate. The work is tracked in Linear (see
each section) as Backlog items in incubator projects. Filing them records the
direction; it does not admit them to a numbered release. The promotion gate in
`ROADMAP.md` still decides that.

### Shop network: more shops than anybody else, added quickly and safely

Decision: build the largest shop network, adding shops as quickly and safely
as possible. Adding a shop should take minutes and use the full scope of AI
tools, especially voice agents and text messaging for brick-and-mortar shops.
The goal is every shop in the world listed and quality tracked, as a possible
option for someone to get services through, with jobs routed across shops like
global load balancing.

What that means for the product:

1. **Onboard a shop in minutes.** Adding a shop should be a short, guided step,
   not a custom integration. AI tools do the reading and drafting (website,
   capabilities, contact channels); a person or a policy approves before the shop
   can receive work. "Safely" means the existing provider rules stay: no dispatch,
   no credential storage and no vendor contact without explicit authorization.
   Related existing work: the website vendor intake queue (OVD-965) and providers
   as data (OVD-707).
2. **Voice and text-message agents for brick-and-mortar shops.** Many shops have
   no portal. They answer the phone or a text. Agents reach them on the channel
   they use, send the request, collect the answer and write it back to the shop
   record. Consent, disclosure that the caller is an AI, and recording rules
   apply (OVD-713, OVD-720).
3. **A global shop directory with quality tracking.** The goal is every shop in
   the world listed, with its capabilities and a quality record. A listing is
   also a possible option for someone to get services through. Existing work:
   supplier discovery (OVD-213), directory seeding (OVD-331) and quality
   scorecards (OVD-716).
4. **Route jobs across shops like global load balancing.** A job goes to the
   shops that fit it, weighing capability, capacity, quality, location, price and
   lead time, and it moves on when a shop cannot take it. This extends the
   existing quote fan-out; it is not built for traditional shops.

This does not change the 1.0 provider set (six providers) or the rule that
OverDrafter places no orders. Linear: epic OVD-1230 in the Supplier Network
incubator, with children OVD-1231 (onboard a shop in minutes), OVD-1232 (voice
and text-message agents), OVD-1233 (global directory with quality tracking) and
OVD-1234 (routing like global load balancing).

### Text-to-CAD (correction, December 7, 2026)

Text-to-CAD is already prototyped and in daily use; it just needs wiring up.
The repository does not contain that prototype, so this is recorded as reported
status.

Rollout order:

1. **Founder's own machine.** Planned to run on the founder's machine for friends
   and beta users, once it is wired up.
2. **Bring your own machine.** A Windows installer connects to the user's
   OverDrafter account. Decided December 7, 2026 (7:19 PM): OverDrafter pays
   for the model calls by default; "Connect your ChatGPT" is an optional path
   for power users who want to run on their own subscription.
3. **Hosted machines as a service.** Virtual machines with short-term CAD
   licenses, offered as a service.

Each stage needs a person to review the result before it is used, and the
existing export-control and disclosure rules apply to any file it produces.
Linear: epic OVD-1235 in the CAD & Design Lifecycle incubator, with stages
OVD-1236, OVD-1237 and OVD-1238.

*What changed:* the December 4 version of this document said OverDrafter "is not
a CAD authoring tool" (principle 6 and "What we are not doing"). Both lines are
revised in this document. OverDrafter is planned to drive native CAD from
text, based on the founder's prototype; it still does not replace the native
CAD system.

### Full engineering stack, from ideation to user reviews (December 7, 2026)

Direction: develop best-in-class services across the whole stack, from
ideation to user reviews: text-to-CAD, image-to-CAD, odd-format input to CAD
(for example point clouds), analysis such as FEA and Ansys-class tools, and
reviews such as design review, DFM, DFA and other DFx. The stack is
cross-platform, with any CAD format in and out: license seats of each CAD system
one at a time, until fully integrated plugins, helper apps and user harnesses
can be developed, so a user can import NX and export SolidWorks if they want,
and design in any CAD on our cloud fleet or on their own license. It also
covers assembly instructions, inspection aid software, CAM and CMM
programming.

This is direction, not 1.0 scope. It does not change a 1.0 gate. None of the new
pillars (rows 3 to 11 and 13) is built. Row 1, requirements capture, is already
part of the design lifecycle in 1.0 scope (December 4, 2026). Row 2, text-to-CAD,
is a prototype that needs wiring up.

| # | Lifecycle step | What it means | Linear |
|---|---|---|---|
| 1 | Ideation and requirements | Capture the idea and the requirements on the part version | Requirements capture in the roadmap above |
| 2 | Text-to-CAD | Create CAD from text. Prototyped and in daily use; needs wiring up | OVD-1235 (stages OVD-1236 to OVD-1238) |
| 3 | Image-to-CAD | Turn sketches, photos and screenshots into CAD | OVD-1240 |
| 4 | Point-cloud and odd-format input to CAD | Turn point clouds, scans and other unusual formats into CAD | OVD-1241 |
| 5 | Any-format CAD in and out | Cross-platform: import one CAD format and export another, for example NX in and SolidWorks out. License seats of the CAD systems one at a time, until fully integrated plugins, helper apps and user harnesses can be developed. Design in any CAD on our cloud fleet or on the user's own license | OVD-1242 |
| 6 | Analysis | FEA and other Ansys-class analysis, tied to load cases | OVD-1244 |
| 7 | Reviews | Design review, DFM, DFA. Suggestions for other DFx, to confirm: DFT (test), DFS (serviceability), DFC (cost), DFQ (quality), DFSC (supply chain), and tolerance stack-up analysis | OVD-1243 |
| 8 | Assembly instructions | Step-by-step instructions generated from an assembly | OVD-1245 |
| 9 | Inspection aid | Software that helps inspect parts against drawings and requirements | OVD-1246 |
| 10 | CAM | Toolpaths and machining setup from CAD | OVD-1247 |
| 11 | CMM programming | Inspection programs for coordinate measuring machines | OVD-1248 |
| 12 | Manufacturing via the shop network | Get the part made through the shop network above | OVD-1230 |
| 13 | User reviews | Feedback from end users of the finished product, tied to the version and fed into the next revision (interpretation to confirm) | OVD-1249 |

The text-to-CAD epic (OVD-1235) is one pillar of this stack, not a separate
direction. The umbrella epic is OVD-1239 in the CAD & Design Lifecycle
incubator. Pillars are recorded as Backlog items in incubator projects, as planned,
to capture the direction. The incubator rule against narrative parent issues
still applies to scheduling: these issues are not scheduled work and are not
admitted to a numbered release.

### ChatGPT integration: sign in with ChatGPT to power the OverDrafter agent (December 7, 2026)

Added December 7, 2026 (7:19 PM). Direction only, not 1.0 scope. The scope is
signing in with ChatGPT to power the OverDrafter agent: a user authorizes
OverDrafter to use their ChatGPT account so the OverDrafter agent can use it.

The repository already has a disabled local prototype of a ChatGPT plugin with
read-only MCP tools (`server/chatgpt/`, `docs/chatgpt-plugin-foundation.md`).
That is a different direction: it is intended to let ChatGPT read authorized
job and quote summaries once connected. The
plugin notes say own-site plan-funded inference needs partner approval and a
registered client, and that identity sign-in alone grants no inference budget.

It ties to the text-to-CAD rollout above: for bring-your-own-machine
"Connect your ChatGPT" is the optional path for power users who want to run on
their own subscription. Linear: OVD-1253 (Backlog, CAD & Design Lifecycle incubator),
linked to OVD-1235.

Open questions, not commitments: an OverDrafter app or connector inside
ChatGPT; using the user's ChatGPT for reviews (design review, DFM, DFA); which
plan and partner terms apply to plan-funded inference.

## What we are not doing

- Not a replacement for SOLIDWORKS or any other native CAD system. OverDrafter
  is planned to drive native CAD from text (see "Text-to-CAD"); the geometry
  is still made in the native system. *(Revised December 7, 2026. The December 4 text said
  "Not a CAD authoring tool".)*
- Not a shop, and not an order taker. The shop-network vision above is about
  listing, tracking and routing to shops; it places no orders in 1.0.
- Not placing manufacturing orders, taking payment for parts, or holding
  inventory. Quoting and handoff only. Billing is a separate 1.2 decision.
- Not claiming the lifecycle is finished. CAD import and PDM are in 1.0 scope
  (December 4, 2026), but the 1.0 beta stays controlled and free, and the
  acceptance gates in `ACCEPTANCE_CRITERIA.md` are the measure.
- Not claiming a partnership, integration or customer that does not exist,
  including with any factory operating system.
- Not shipping generative design before requirements and cost signals exist.
- Not sending files to a supplier without the export-control check and the
  disclosure permit.
- Not adding speculative work to incubators. Ideas go through the promotion gate.

## Message pillars

Use these for site copy, social posts and recruiting. Each pillar has a claim
that is true today and a claim that is a goal. Keep them apart in public text.

| Pillar | True today | Goal, not yet true |
|---|---|---|
| One record from requirement to release | Versions, revisions, release states and BOM snapshots are implemented in the repository, with version history on the part page | Requirements, load cases and cost targets in the same record |
| Cost while you design | A costed parts list from STEP assemblies; live quoting is built for a controlled beta that is not enabled | Cost range against a target on every released version |
| Honest about what is known | Quote outcomes are labeled live, manual or unsupported by design; no orders are placed | Same labeling on every priced line in an assembly |
| Hand off without re-typing | The import worker reads SOLIDWORKS and STEP packages (no upload screen yet) | One versioned handoff bundle accepted by a factory system; import from an Onshape export |
| From prototype to production | Revisions and released states exist | A stage on each version, with defaults, a release gate and a shared services catalog |
| Engineers keep the decision | A person releases; history of released versions is locked | Generated options that a person accepts or rejects |
| More shops, added quickly and safely | Six quote providers in the 1.0 launch set, with safety gates | Every shop in the world listed and quality tracked, onboarded in minutes, reached by voice and text, with jobs routed across them |
| Text to CAD | Prototyped and used daily by the founder (his statement); not wired to OverDrafter | Wired up in three stages: founder's machine, bring your own machine, hosted machines |

### Claims to avoid until they are true

- That the 1.0 beta is open or that customers are using it. It is controlled,
  invitation-only and not yet enabled.
- That OverDrafter works with, is endorsed by, or integrates with Hadrian,
  Opus or any other factory system.
- That it generates designs, optimizes for load cases, or hands off to factories.
  (Text-to-CAD is a prototype the founder uses; do not present it as available
  to customers until it is wired up and offered.)
- That every shop is listed, that shops are onboarded in minutes, or that
  voice and text agents talk to shops today. These are goals.
- Any customer, revenue, funding, speed or accuracy figure.

## For talent scouting

This describes the skills the work needs. It is not a list of open roles.

- **Geometry and CAD data.** STEP and B-rep processing, SOLIDWORKS file formats
  and automation, assembly structures and configurations.
- **Data modeling for PDM.** Versioning, release workflows and lock-down
  semantics in Postgres with row-level security.
- **Manufacturing process knowledge.** CNC and sheet-metal quoting, drawing
  conventions, design for manufacture.
- **Integration reliability.** Browser and API automation against supplier
  systems with strict failure handling and safety gates.
- **Applied optimization and ML.** For the later generative-design phase:
  load-case modeling, cost models, evaluation of generated candidates.
- **Product design for engineering tools.** Dense, trustworthy interfaces for
  people who read drawings all day.

The working style is documented in `AGENTS.md` and `CONTRIBUTING.md`: small
bounded changes, evidence for claims, and review before merge.

## Related documents

- `PRD.md`, `PLAN.md`, `ROADMAP.md`, `ACCEPTANCE_CRITERIA.md`
- `docs/pdm-versions-revisions.md`, `docs/cad-package-import.md`
- `docs/drawing-extraction.md`, `docs/engineering-control-plane.md`
- `docs/1-0-beta-runbook.md`, `docs/founding-beta-program.md`
