# Project Model and Navigation (proposed)

Last updated: December 8, 2026

Status: proposed direction from Blaine's December 8, 2026 working session. It
does not change a 1.0 gate. `PRD.md`, `PLAN.md`, `ROADMAP.md`,
`ACCEPTANCE_CRITERIA.md` and `docs/DESIGN.md` keep their precedence until a
slice of this document is promoted through the gate in `ROADMAP.md` and its
DESIGN.md decision entry is written. Where this document describes today's
product, it is checked against the repository on the date above.

It builds on `docs/MISSION.md` (pending in PR #1114): one record from
requirement to factory-ready part, and the Prototype/Production stage model.

## Why

Today a project is a quoting basket created as a side effect of an upload
("Upload a group of parts to start a project automatically",
`src/pages/ClientProjects.tsx`). Parts and Assemblies are separate rail
destinations. Classification uses the part's latest succeeded or partial CAD
import that has a root item (`loadLatestFinishedImports` in
`src/features/quotes/api/imported-part-collection-api.ts`), so an older rooted
import is used when the newest finished one has no root. The part lists under
Assemblies when that root is an assembly (`isAssemblyPart` in
`src/features/quotes/part-structure.ts`, fixed by OVD-1257). Only a part with no
such rooted import falls back to its file names, where a `.SLDASM` or `.ASM`
file makes it an assembly. The project still reflects how files arrived, not how
engineering work is organized.

The target customer runs a product from idea to prototype to production. The
product should organize the work that way and, over time, teach good
engineering practice by showing what has and has not been done.

## Navigation

```
[ Search ]
Inbox       what needs me: decisions, quotes in, requirements to confirm, stale checks
Projects    engineering programs
Library     every item: Parts | Assemblies | Purchased (COTS)
—
(later) Shops, and other destinations only once they work
—
Account · Settings · Trash
```

- The Library half is already adopted: the 2026-12-08 DESIGN.md decision made
  the rail `PROJECTS | LIBRARY`, and `/parts` and `/assemblies` stay unchanged
  as Library's Parts and Assemblies views. What remains proposed here is the
  `INBOX` destination.
- Assembly vs part is decided by structure (an imported root of kind assembly),
  with file extension only as a fallback when no finished import has a root,
  as OVD-1257 already does today.
- Lifecycle pillars (text-to-CAD, DFM, FEA, CAM and so on) are actions on an
  item version, never rail entries.
- Inbox matches the iOS `INBOX` tab, so web and iOS share one model.

## What a project is

A project is an engineering program. It starts from a prompt, uploaded files
or an integration (ClickUp first), and the agent drafts requirements for the
user to confirm.

A project contains items, each with a **role in that project**:

| Role | Example |
|---|---|
| Deliverable | The wireless power transmitter; a project may have several (transmitter and receiver) |
| Tooling and fixtures | A custom assembly fixture needed to build the deliverable |
| Test equipment | A load rig for qualification |
| Purchased (COTS) | Fasteners, connectors, bought assemblies |

The role is per project, not per item: the same bolt lives once in the
Library and can be used by several projects. The role sets default rigor (see
"Process matrix").

A client engagement is not a separate level yet. A client field on the
project is enough until one firm runs several products for one client.

### Project tabs

| Tab | Holds |
|---|---|
| Overview | The process matrix, decisions, open blockers, next steps |
| Requirements | Functions, constraints, load cases, cost and lead-time targets |
| Design | Mockup images, the item tree, 3D, concepts |
| Analysis | Computed checks: FEA, tolerance stacks, automated DFM |
| Review | Judgment: design reviews of the whole project or of one feature; findings become to-dos |
| Manufacturing | Cost and lead time for every item rolled up, builds, quotes, shops |
| Documents | Drawings, specs, client documents, integration imports |

A tab appears only when it works (DESIGN.md forbids roadmap entries in
navigation). Order of arrival: Overview, Design, Manufacturing and Documents
from today's surfaces; Requirements next; Review and Analysis later.

The agent is a side panel available on every tab, not a tab.

## Concepts (design alternatives)

Concepts live on parts and assemblies, not on the project. Design rarely goes
straight; it wanders before it settles (the "design squiggle").

- A slot in an assembly (for example "Frame") can have several concepts:
  80/20 extrusion, weldment, sheet metal.
- Concept status: **Exploring**, **Selected** (fills the slot in its parent),
  **Rejected** (requires a reason; kept, never deleted).
- Concepts nest: a concept that is an assembly has slots with their own
  concepts.
- Each item page shows a concept tree: what was tried, what was dropped, why.
- Roll-ups (cost, lead time, weight, requirement status) use the Selected
  concept. A compare view swaps alternatives in for "what if".

Vocabulary, fixed:

| Word | Meaning |
|---|---|
| Concept | A design alternative for a part or assembly; one is eventually selected |
| Version | Every saved change, automatic, never edited (`docs/pdm-versions-revisions.md`) |
| Revision | A released label: 01, 02 for Prototype; A, B for Production |
| Configuration | A SOLIDWORKS-style variant that also ships (sizes, hands). Not a concept |
| Thread | An agent conversation; a concept may have its own |

An imported CAD assembly becomes one concept per assembly; the user branches
from there. Configurations (OVD-1189) stay variants inside a concept version.

## Process matrix (the coaching surface)

The Overview tab shows a matrix:

- **Rows:** the project's items, grouped by role; large assemblies collapse to
  subassembly rows, and a problem in a child is shown on its parent.
- **Columns:** Requirements, Concept, Design, Drawing, DFM, Analysis, Review,
  Quote, Release.
- **Cells:** done, in progress, not started, **N/A (with a reason)**,
  **stale** (done on an older version and invalidated by a later change).

Rules:

- Which cells are expected comes from the stage policy (OVD-1218, OVD-1221:
  Required, Suggested, Optional) and the item's role.
- It never blocks. It shows.
- Marking N/A requires a short reason. The reason is a Decision record.
- Each empty cell explains in one line why the step exists, so users learn the
  process by using the product.
- The agent asks for missing context (quantity, environment, sign-off owner)
  instead of waiting for it.

Coaching depth follows the stage policy and the item role. There is no
separate "process depth" setting. One per-user switch hides the one-line
explanations for experienced users; the matrix itself always shows.

### What makes a check stale

A dependency map decides which change invalidates which step:

| Change | Invalidates |
|---|---|
| Geometry | DFM, Analysis, Drawing, Quote |
| Material or process | Analysis, DFM, Quote |
| Quantity | Quote |
| Requirement or load case | Analysis, Review |
| Title-block or metadata text | nothing |

A user can override: "geometry changed, the FEA is still valid", with a
required reason. The override is a Decision record and shows in the cell.

## Decision cards

Questions and decisions use stacked cards:

- A question, 2 to 4 options with the recommended one first and labeled, one
  line on why, what each choice changes, and a free-text Other.
- Stacked and ranked by what each blocks; about three visible at once.
- Defer (moves to Inbox) and Skip ("decided not to decide") are answers.
- Every answer becomes a **Decision record**: who, when, options, the
  recommendation, the choice, the reason, and the items and versions it
  applies to. Concept rejections, N/A reasons and stale overrides are all
  Decision records.
- Reopening a decision shows what depended on it.

## Recommendations and vendor ranking

Revises the DESIGN.md quote-comparison rule ("No winner badge,
recommendation, or default emphasis"):

- Engineering choices (material, process, concept, next step) may carry a
  recommendation.
- **Domestic first by default.** The default sourcing view prefers domestic
  manufacturers. It is a visible, user-changeable default, not a hidden
  ranking.
- **Promoted vendors (future, possible monetization).** Any paid or
  partner placement is labeled as such where it appears, and never changes the
  order of the Cheapest or Fastest sorts or the plotted values. Advertising
  disclosure rules apply; legal review before launch.
- Quote values are never altered by promotion.

## Agent autonomy (tailorable guardrails)

Three levels, each action assigned to one:

| Level | Examples |
|---|---|
| Acts and tells you | Draft requirements, generate concepts, run automated checks, estimate cost |
| Asks with a decision card | Select a concept, mark N/A, change a requirement, request quotes |
| Never | Release a version, send files to a supplier without the export-control gate and permit, place an order, spend past the usage cap |

Users and organizations tailor the middle level: an aggressive user can move
"request quotes on upload" to "acts and tells you" (see OVD-1225 auto-quote
toggle); a careful one keeps it behind a card. The "never" row is not
tailorable; it carries the mission's release-authority and export-control
principles.

## Who sees what

A project has a team view and a client view. The client view shows the
selected concepts, confirmed requirements, status and the outcomes the team
chooses to share. Rejected concepts, internal estimates, review findings and
agent threads stay in the team view unless shared explicitly. Approver roles
follow OVD-1216.

## Cost and lead-time estimates

Every part and assembly shows a cost and lead-time estimate before any quote
exists. Each number carries one label: **Estimate**, **Quoted** or
**Verified** (paid or received). Roll-ups show the share that is real, for
example "$4,200 est. · 60% quoted".

The estimator starts with a model call (Claude or GPT) given geometry
summaries, material, process and quantity, returning a range and its basis.
An internal estimator replaces it over time, calibrated against stored live
quotes. Estimates are never shown as quotes.

## Requirements

Each requirement is a short statement with an optional verification method:
Analysis, Test, Inspection or Review. The method links the requirement to the
Analysis and Review tabs and to the matrix. Requirements are stored per
version and frozen at release (`docs/MISSION.md`, roadmap item 2).

## Integrations

ClickUp, staged so data is never corrupted:

1. One-way live sync from ClickUp: tasks and documents linked to the project.
2. Status write-back: a matrix cell marked done updates the linked task.
3. Field-level two-way sync, only for fields with a single owner.

ClickUp owns schedule and tasks; OverDrafter owns the engineering record.

## First five minutes

Prompt or files → drafted requirements → first decision cards → first
concept → first estimate. This is the storyboard for the explainer video and
the onboarding flow, and it is designed before the surfaces it touches.

## Open questions

- Whether requirements are owned by OverDrafter or ClickUp when both hold them.
- How Superseded and stale interact on released versions.
- Which slice reaches the beta customer first. Proposal: rail and Library,
  item roles, read-only matrix, decision cards, the estimator.

## Linear

Epic OVD-1256. Children:

| Issue | Slice |
|---|---|
| OVD-1257 | Bug: STEP assemblies list under Parts (file-extension classification). Fixed in #1136: the imported root decides, extension is a fallback |
| OVD-1258 | Rail becomes Inbox · Projects · Library (Library adopted 2026-12-08 in #1138; Inbox pending) |
| OVD-1259 | Item roles in a project |
| OVD-1260 | Concepts on parts and assemblies |
| OVD-1261 | Process matrix on the project Overview |
| OVD-1262 | Staleness dependency map with override |
| OVD-1263 | Decision cards and Decision records |
| OVD-1264 | Domestic-first defaults and labeled promoted vendors |
| OVD-1265 | Tailorable agent autonomy |
| OVD-1266 | Client view vs team view |
| OVD-1267 | Cost and lead-time estimator |
| OVD-1268 | Structured requirements with a verification method |
| OVD-1269 | Review tab |
| OVD-1270 | Start a project from a prompt, files or ClickUp; ClickUp sync stage 1 |
