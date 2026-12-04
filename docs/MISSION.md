# OverDrafter Mission

Last updated: December 4, 2026

Status: direction document, proposed by Blaine's December 4, 2026 request and
awaiting his review. It states where the product is going and why. It does not
change the 1.0 release contract. `PRD.md`, `PLAN.md`, `ROADMAP.md` and
`ACCEPTANCE_CRITERIA.md` keep their precedence (see the order in `README.md`).
Where this document describes the current product, it is checked against the
repository and Linear as of the date above. Where it describes the future, it
says so.

## Mission, in one line

From requirement to factory-ready part, in one record.

## Elevator pitch

OverDrafter is being built as the system of record for hardware design before
the part reaches a factory. The goal is one place that holds each part's
requirements, versions, release state and bill of materials, shows what the part
would cost to make as the design changes, and hands a released part to
production as one versioned bundle. The repository already has the groundwork:
readers for SOLIDWORKS and STEP files, a version and release model, requirement
extraction from drawings, a costed parts list, and quoting integrations being
prepared for a controlled beta with four manufacturers. The requirements,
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

This is a working hypothesis, not a settled decision. The 1.0 documents name the
first customer as a hands-on buyer: an individual, student, freelance engineer or
very small company who needs a price for a manufacturable part. The wider
direction points at engineers and small hardware teams who both design parts and
have to get them made. Whether the target customer changes is an open question
for Blaine (see the pull request that introduced this document). No customer
names, counts or usage figures belong in this document until they are recorded
with evidence.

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
   overwriting. A released or obsolete version cannot be changed or deleted; a
   change is a new version and the next revision. (`docs/pdm-versions-revisions.md`.)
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
   SOLIDWORKS and STEP data. It is not a CAD authoring tool.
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

The sequence below is the one sent to Blaine on December 4, 2026. "Finish first"
items are already in flight. Phases 1 and 2 run together. Statuses are as of
December 4, 2026; `PLAN.md` carries the live detail.

### Finish first

**A. Pack and Go and assembly-STEP import (OVD-1205).** The reader, the STEP
splitter, the import schema and the worker are merged. The upload screen (S5) is
not started. Review follow-ups are filed: OVD-1211 (the STEP reader's child process
already has memory and time limits; it still needs file and network access
denied, and must be done before imports are queued from the screen), OVD-1209, OVD-1212, OVD-1213
and OVD-1206.
*Exit:* a signed-in user uploads a real SOLIDWORKS Pack and Go or an assembly
STEP and gets items, versions, BOM lines and a readable report, checked
end to end with a real assembly from the Workstation.

**B. Beta vendor work.** Open pull requests #1073 (RMFG stock), #1074
(SendCutSend sheet lane), #1076 (OSH Cut cart configuration) and draft #1075
(vendor set with parent-bound permits), under OVD-199, OVD-1177, OVD-1178 and
OVD-1179, plus OVD-520. All are overdue against the October launch plan.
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
product; a user can submit, approve and release a version, and mark a
pre-release version obsolete (retiring a released version needs a model change
and is a design question for Blaine); an assembly shows the configuration it was built from; purchased parts are
excluded from machining quotes and never shown as unused.

**2. Requirements capture (now, alongside 1).**
Structured requirements on each part version, including new load-case and
cost-target fields. Drawing title-block extraction already feeds the base. No
issue exists yet for the new fields; the first step is a schema proposal.
*Exit:* requirements are stored per version, frozen when the version is
released, and a change creates a new version. A part can carry at least one
load case and one cost target, entered by a person or read from a drawing.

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

## What we are not doing

- Not a CAD authoring tool, and not a replacement for SOLIDWORKS or any native
  CAD.
- Not placing manufacturing orders, taking payment for parts, or holding
  inventory. Quoting and handoff only. Billing is a separate 1.2 decision.
- Not widening the 1.0 beta promise. 1.0 remains the narrow part-to-quote
  journey in `PRD.md`.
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
| Hand off without re-typing | The import worker reads SOLIDWORKS and STEP packages (no upload screen yet) | One versioned handoff bundle accepted by a factory system |
| Engineers keep the decision | A person releases; history of released versions is locked | Generated options that a person accepts or rejects |

### Claims to avoid until they are true

- That the 1.0 beta is open or that customers are using it. It is controlled,
  invitation-only and not yet enabled.
- That OverDrafter works with, is endorsed by, or integrates with Hadrian,
  Opus or any other factory system.
- That it generates designs, optimizes for load cases, or hands off to factories.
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
