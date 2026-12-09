# Design System — OverDrafter

Last updated: 2026-08-22

> Pretty good design follows pretty good rules. This is the canonical source of truth for OverDrafter's visual system. Read this before any UI or visual decision. If you change anything here, log a row in the Decisions section at the bottom and explain why.

---

## Product context

- **What this is:** OverDrafter currently turns a supported CAD package into a trustworthy quote decision for an invited buyer. Its broader manufacturing co-pilot direction is described in `PRD.md`, “Long-term product direction”; deferred capability detail lives in Linear.
- **Who it's for:** The first release serves individual tinkerers, students, freelance engineers, and very small companies. Later releases may serve engineers with purchasing authority and procurement professionals.
- **Project type:** Workflow-dense web app — file upload, 3D STEP viewing, drawing review, dense quote comparison, project ledgers, internal estimator surfaces. Not marketing-led.
- **Reference class:** Modern defense-tech and engineering tooling (Hadrian, Anduril, Hermeus, professional CAD UIs) — NOT mainstream B2B SaaS (Xometry, Fictiv, Onshape marketing).

The memorable thing for a first-time user: *"the most elegant way to get great parts fast."*

---

## Visual thesis

**Drafting-paper precision meets workshop calm.** Warm bone backgrounds, hairline rules, monospaced filenames as the largest type on the page, a single oxidized-red accent used like an engineer's red pencil mark. *Daylight rigor* — the inside of a precision shop, not a war room and not a SaaS dashboard.

This rejects the two convergence traps in the category:
- **Cheerful SaaS blue** (Xometry, Fictiv) reads as untrustworthy with a CAD file.
- **Defense-tech black** (Anduril, SpaceX) is the obvious "go premium" move and would itself be a cliché.

The third path — bone background, hairline title-block grid, single oxidized-red accent — is unclaimed in the category and aligns with the artifact-first principle from `PRD.md`, “Client workspace surface.”

---

## Aesthetic direction

- **Direction:** Drafting-paper precision (industrial/utilitarian + editorial/technical hybrid).
- **Decoration level:** Minimal. Typography and hairline rules do all the work. No illustrations, no decorative blobs, no patterns.
- **Mood:** Quiet authority. The user opens the workspace and exhales: *"oh — these people have actually held a caliper."*
- **Reference signals:** Engineering title blocks, McMaster-Carr catalog typography, ASME drawing conventions, mid-century technical print.
- **Anti-references:** anything that reads as "AI assistant," "onboarding cheerfulness," "defense tech war room," or "Y Combinator demo day."

---

## Typography

Three faces, each with one role.

### Display

**Default — Suisse Int'l Condensed** (Swiss Typefaces). Used for filename heroes, section titles, key workflow state. Condensed sans creates mechanical pressure and reads with brand presence.

**Alternate — GT America Mono** (Grilli Type). Approved as an opt-in alternative for surfaces where the part number is the literal protagonist (e.g., the part workspace filename hero). Both fonts are sanctioned by this system; the choice is per-surface, with Suisse Int'l Condensed as the default.

Either font is set at 44–48px on the part workspace filename hero — the largest type on the page, bigger than headings, bigger than prices, bigger than the OverDrafter logo. *Your part is the subject of this product, not our brand.*

### Body

**Söhne Buch** (Klim Type Foundry). Humanist sans with technical-document warmth. Reads like a well-printed engineering manual, not friendly SaaS copy. Used for body copy, descriptions, notes, button labels, secondary UI text.

### Mono / Data

**Lab Mono** (Indian Type Foundry, free on Fontshare). A modern Letter Gothic homage. Used for **every** number, dimension, tolerance, price, lead time, file size, part number, status label, and table cell. Tabular-nums on by default (`font-feature-settings: "tnum" 1, "lnum" 1;`).

> **Roadmap note.** When budget allows, **license Letter Gothic Mono** (IBM, 1956 — the actual ASME/NASA drafting-room font) and replace Lab Mono. Lab Mono preserves the shape; Letter Gothic adds three decades of authentic mechanical-engineering heritage. This swap should be a coordinated cross-codebase change with a single PR. Track as a roadmap item.

### Loading

Production should self-host or load via a licensed foundry CDN. During preview/prototype phases, free analogs may stand in (Space Mono for the display monos, IBM Plex Sans for Söhne Buch, Lab Mono via Fontshare for Lab Mono). Free analogs preserve shape but should not ship.

### Scale

| Use | Size | Weight | Tracking |
|---|---|---|---|
| Filename hero | 44–48px | display 700 | -0.01em |
| Section title | 28px | display 700 | -0.005em |
| Subsection | 18px | display 700 | -0.005em |
| Body large | 16px | body 400 | normal |
| Body | 14px | body 400 | normal |
| Body small | 13px | body 400 | normal |
| Data large (prices) | 22px | mono 400 | normal |
| Data | 13px | mono 400 | normal |
| Data small (rows, labels) | 11–12px | mono 400 | normal |
| Mono micro label (uppercase) | 10–11px | mono 500 | 0.1em |

---

## Color

Single accent. No multi-color systems. Colors are tokens, not values.

```css
:root {
  --bg:          #F2EFE8;  /* bone / unbleached drafting paper — never white, never black */
  --surface:     #FBF9F4;  /* half-shade lighter, primary card / inset surface */
  --surface-2:   #E7E0D4;  /* deeper inset, selected row, secondary fill */
  --text:        #1C1B19;  /* warm black, NOT pure black */
  --muted:       #686359;  /* graphite pencil — secondary text, labels, micro nav */
  --hairline:    #D8D2C4;  /* 1px borders, dividers, used liberally */
  --accent-red:  #C2410C;  /* oxidized red — engineer's pencil mark */
  --ink-data:    #1F2E3A;  /* dark teal-black for the densest data tables (use sparingly) */
}
```

### Accent rules

The accent is reserved for:
- Selected state (the chosen quote column, the active row, the in-focus part)
- Decision moments (primary CTA on a confirmation surface)
- Urgency / exception indicators (a `REVIEW` flag, a DFM warning)
- Active filename / current artifact in lists

Never use the accent for:
- Decoration
- Brand display (the OverDrafter wordmark is `--text`, not `--accent-red`)
- Multiple simultaneous emphases on one screen
- Hover states (use `--surface-2` for hover)

### Semantic colors

Deferred. State is communicated through plain words (`REVIEW`, `READY`, `HOLD`, `SENT`, `QUEUE`, `DRAFT`, `OK`, `FAIL`) rendered in `--mono`, not through color-coded badges. The accent does the work for the *current* selection or exception only. If a true semantic palette becomes necessary later, propose it via a Decisions row and keep it muted (no bright greens, no Twitter blues).

### Dark mode

**Interim toggle shipped.** Daylight remains the default visual thesis, but the pre-redesign black palette is available as a user-selectable account-menu toggle. A future dark mode should still:
- Redesign surfaces, not invert colors
- Reduce accent saturation 10–20%
- Keep the same hairline rule rhythm
- Be designed deliberately, not auto-derived

---

## Spacing

- **Base unit:** 4px (everything is a multiple).
- **Density:** compact (this is a workflow tool, not a marketing page).
- **Scale:** `4 / 8 / 12 / 16 / 24 / 32 / 48 / 64`.
- **Gutter rule:** 8px between siblings in a dense table or rail; 16px between sections in the workspace; 24px between top-level page regions.
- **Padding rule:** cells use 12–14px vertical, 16px horizontal. Hero regions use 28px+.

---

## Layout — "Quoting Cockpit"

Composition-first, not component-first. The application is laid out like an engineering title block, not a SaaS dashboard.

### Standard part-workspace layout

```
┌─────────────────────────────────────────────────────────────┐
│ COMMAND STRIP (mono 11px uppercase) — 44px tall              │
├──────────┬─────────────────────────────────────┬────────────┤
│          │ FILE HERO (44–48px display mono)     │            │
│  LEDGER  │ ─── meta row ───                     │  DECISION  │
│  LEFT    ├──────────┬──────────┬────────────────┤   LEDGER   │
│          │ MATERIAL │ TOLERANCE│ FINISH         │   RIGHT    │
│  Parts   ├──────────┴──────────┴────────────────┤            │
│  list    │ QTY      │ LEAD     │ CERTS          │  Margin Δ  │
│  (mono)  ├──────────┴──────────┴────────────────┤  Lead Δ    │
│          │ 3D STEP VIEWER     │ DRAWING PDF    │  Confidence│
│          │ (inset, hairline)  │ (inset, hairline)│  DFM flags │
│          ├────────────────────────────────────── │  Exceptions│
│          │ QUOTE SCATTER + COMPACT VENDOR TABLE  │            │
└──────────┴─────────────────────────────────────┴────────────┘
```

### Layout rules

- **Persistent left ledger** (220px). Mono filenames as a parts list, not as nav links. State pills are plain words in mono uppercase.
- **Top command strip** (44px). Project breadcrumb, customer, due date, current state. Mono uppercase 11px. This is a status bar, not a navbar.
- **Center workspace** divided into hairline-bordered cells. Each cell has a mono uppercase corner label (`MATERIAL`, `TOLERANCE`, `FINISH`, `LEAD TIME`, `QUANTITY`, `CERTIFICATIONS`).
- **3D viewer and drawing preview** live inset within the grid, hairline border, never full-bleed. Visualizations collapse back to the clean view when not needed.
- **Quote comparison** renders as a dominant delivered-date-versus-expected-delivered-cost scatter with a compact vendor table directly below it (`OVD-571`). Chart, table, selected summary, and source facts share one selection state; only that active option uses `--accent-red`.
- **Right decision ledger** (240px) shows margin delta, lead time delta, supplier confidence, DFM flags, exceptions. Lives only on quote-construction surfaces.

### Quote Intelligence launch shell

The July 28, 2026 launch direction supersedes the persistent left ledger as the default client entry shell while preserving it on legacy/internal construction surfaces.

- Responsive web navigation is `PROJECTS | LIBRARY`, with a search box at the top of the rail; quotes live on the part, assembly, and project they belong to. `INBOX` joins the rail only once it has working sources (decision cards, arrivals), per `docs/project-model.md`.
- Proposed, not adopted: the rest of `docs/project-model.md` (OVD-1256), including the `INBOX` destination and a revised quote no-recommendation rule that allows a domestic-first default. The Library slice (OVD-1258) is adopted above; the other rules here stay binding until each slice's own decision entry lands.
- Authenticated web uses one stable application frame: a 52px collapsed / 224px expanded left rail at tablet width and above, and a 224px navigation drawer on narrower screens. Collapsing changes rail width and label opacity only; navigation icon nodes remain mounted and position-stable.
- The launch client routes—Projects, Library (`/parts`, `/assemblies`), Search, part detail, and quote detail—use one 56px page header and one primary workspace scroll container. Document-level scrolling and route-specific shell variants are not permitted within those launch surfaces; legacy project and review construction shells remain out of scope.
- The launch web workspace uses one primary content column. Requirements and contextual controls render inline with the artifact and decision surface; a persistent right inspector is not part of the launch shell.
- The approved iPhone shell is `INBOX | PARTS | QUOTES | MORE`, with a
  separate `ASK` action adjacent to the bottom destination bar. iPad may adapt
  the same destinations to a native sidebar.
- `MORE` shows only working destinations; unavailable services, PDM, suppliers,
  and marketplace entries remain hidden.
- `ASK` is capability-gated and opens a full-screen contextual composer. It is
  anchored in the same safe-area layout row as navigation, never floats over
  artifact content, and uses the same flat hairline treatment with no glass,
  shadow, avatar, or bubble.
- Ask results prefer native tables, metric rows, entity links, warnings, and
  quote scatter specifications over chat prose. The conversation controls a
  structured workspace; it does not replace one.
- The Library is one destination over one part collection, headed `Library`, with a square hairline `PARTS | ASSEMBLIES` type switch (mono uppercase 11px, 44px tap height, ink fill on the current type) at `/parts` and `/assemblies`. A part lists only under Assemblies when its structure says it is an assembly, and Parts lists everything else. Structure comes from the part's latest finished CAD import (a Pack and Go zip or a multi-product STEP imports with an assembly root; a single-product STEP stays a part). Only a part with no finished import falls back to its file names, where a native assembly file (`.SLDASM`, `.ASM`) makes it an assembly. Trash labels parts and assemblies the same way (`isAssemblyPart` in `src/features/quotes/part-structure.ts`).
- A part row leads with its isometric thumbnail and artifact identity. The 3D viewer appears only on request.
- Quote detail uses progressive hierarchy: estimate/request context leads before responses; actual offers lead after responses arrive.
- Buyer quote scatter uses independent fixed-size points: projected delivered calendar date on X, expected delivered cost (parts, shipping, tax and fees; "out-the-door") on Y; buyer-facing copy says "Expected delivered cost", never "OTD", which buyers read as on-time delivery (`OVD-571`, from the `OVD-569` projection). Never draw a connecting, trend, or Pareto line. Fill color encodes provider only; solid points are fully quoted, hollow dashed points are lower bounds (ship date without transit, or a subtotal without shipping, tax, or fees). Unknown values are listed beneath the chart, never plotted at zero or jittered. Overlapping options stay separate points and table rows.
- The deadline is a vertical line seeded from the persisted part deadline (`OVD-570`). It is a slider: drag or touch its dated grip (at least 24px, in the margin above the plot), or use arrow/Page/Home/End keys, to adjust it for the current view, with the date always shown. The line itself passes pointer input through, so points under it stay hoverable and selectable. Options that miss it stay visible and selectable but de-emphasized with a `Misses deadline` label.
- The table has exactly two orders: **Cheapest** (default; with a deadline, on-time options first by expected delivered cost, then options that may miss the deadline, then late) and **Fastest** (by delivered date), shown as a square hairline segmented control (radius 2px, no pill) with roving focus. No winner badge, recommendation, or default emphasis. New arrivals preserve selection, focus, table order, deadline, and the viewport; a reorder the buyer asks for (table order, deadline) never scrolls the page.
- A single in-panel status notice appears only when the active request reaches its terminal outcome (request received or failed and every requested provider terminal on that run). Its counts use only the options the current sourcing view shows, so concealed overseas or unverified-origin results are never counted. It is not a notifications system.
- Chart and table are two views of one selection state.
- Validity, source URL, and response timing live in the selected-response details when the source data exists; they do not permanently widen the core decision table on small screens.
- In the first beta, `?app=ios` may suppress redundant web navigation because
  the native shell owns Parts/Quotes/Search. In the approved target it may
  suppress Inbox/Parts/Quotes/More and Search-under-More navigation. Both
  versions retain account, upload, and page actions.
- Because the first-beta native tabs predate Projects and the Library, `?app=ios` shows a compact `PROJECTS | LIBRARY` row directly below the 56px header (mono uppercase 11px labels, 2px radius, 44px tap height, inset fill on the active item, no shadow). Remains: the native Quotes tab should become Assemblies in a later iOS change, after which this row can go.
- PDM, marketplace, estimate, and supplier-benchmark controls remain hidden until their data contracts are approved and available.
- Future estimates show a range and ranked approximate cost drivers for the uploaded design as-is. Sparse evidence widens the range; no customer-facing confidence score is shown.
- Future supplier outcome comparisons are post-event and anonymized, with minimum-cohort, privacy, data-purpose, and competition-review gates before price, lead-time, or response-latency placement is exposed.

### Other layouts

- **Project ledger:** dense parts table, full-width, hairline rows, mono numeric columns right-aligned, plain-word status, hover = `--surface-2`, selected row = inset accent border. Selecting a part reveals the canonical quote scatter and compact vendor table in the primary workspace; metadata and controls remain inline. No card grids. No zebra striping.
- **Marketing surfaces:** if any exist, follow the same system. The bone background, hairline rules, and mono filenames hold up at landing-page scale.
- **Settings / admin:** form fields use hairline borders, mono labels, no rounded inputs above 2px radius.
- **Empty states:** plain mono text with one labelled action. No illustrations.

### Forbidden layouts

- 3-column SaaS feature grids with icons in colored circles
- Centered-everything hero pages
- Card stacks with drop shadows
- Bubbly badges or pill UI
- Floating action buttons
- Decorative illustration layers
- AI assistant chat widgets as the primary information surface; the approved
  anchored Ask control is command entry, while artifacts and structured
  results remain the workspace

---

## Border, radius, and elevation

- **Borders:** 1px hairlines (`--hairline`) used liberally.
- **Border radius:** scale = `0 / 2 / 4`. **Never above 4px** anywhere in the system. No rounded buttons. No bubble badges.
- **Shadows:** none. No drop shadows. No box-shadow elevations. Depth comes from hairlines and surface tint, not blur.
- **Gradients:** none. Anywhere. Ever.

---

## Motion

- **Approach:** minimal-functional. Motion exists only when it aids comprehension.
- **Easing:** `enter: ease-out`, `exit: ease-in`, `move: ease-in-out`.
- **Duration:** `micro: 50–100ms`, `short: 150–250ms`, `medium: 250–400ms`. Avoid `long` durations.
- **Forbidden:** entrance animations, scroll choreography, parallax, "wow moment" transitions, anything that delays the user from seeing data.
- **Permitted:** state transitions (selected ⇄ unselected), drawer open/close, accordion toggle, focus ring fade.

---

## Iconography

- **Default:** plain mono words instead of icons (`ORBIT`, `PAN`, `SECTION`, `X-RAY`, `FIT` rather than icon glyphs).
- **When icons are unavoidable:** use a single thin-stroke outline set (1.5px stroke, 16/20/24 sizes). Never filled, never colored. Inherit `currentColor`.
- **Forbidden:** colored icon circles, gradient icons, illustration-style icons, emoji as UI.

---

## Voice (for UI copy)

- Plain, technical, direct. Match the spec-sheet register, not the onboarding register.
- Status as plain words: `REVIEW`, `READY`, `HOLD`, `SENT`. Never `🟢 Looking good!` or similar.
- Errors as engineering exceptions: `MIN RAD: REVIEW · 0.3mm < spec 0.5mm`. Specific, actionable, not apologetic.
- No emoji in product UI. No exclamation marks in default copy. No "let's" or "we'll" — speak in the imperative or declarative.

---

## Anti-slop checklist

Reject any UI work that includes:

- [ ] Purple or violet anywhere
- [ ] Blue accent (the category convergence trap)
- [ ] Gradient backgrounds, gradient buttons, gradient text
- [ ] Drop shadows, soft shadows, glass blur
- [ ] Border radius > 4px (no pills, no bubbles, no rounded everything)
- [ ] 3-column feature grid with icons in colored circles
- [ ] Centered-everything hero
- [ ] System UI font as the primary display or body face
- [ ] Inter, Roboto, Arial, Helvetica, Open Sans, Lato, Montserrat, Poppins, Space Grotesk anywhere in the production stack
- [ ] Decorative illustration layer
- [ ] AI assistant character / personified chatbot avatar
- [ ] Bubbly status badges with background fills
- [ ] More than one accent color simultaneously on a single surface
- [ ] Color used to encode status (use plain mono words instead)

---

## Implementation notes

- All colors live as CSS custom properties on `:root` per the snippet above.
- All numbers use `font-variant-numeric: tabular-nums lining-nums` (set globally on `<body>`).
- Tailwind users: extend the theme tokens to map exactly to the CSS variables above. Do not introduce parallel color values.
- Component library (shadcn/Radix in this repo) should be re-themed against these tokens. Do not accept defaults.
- Loading screens, error pages, and 404s follow the same system (bone background, hairline rules, plain mono text). No friendly cartoons.

---

## Decisions log

| Date | Decision | Rationale |
|---|---|---|
| 2026-12-08 | Web navigation becomes `PROJECTS \| LIBRARY`; Parts and Assemblies become the Library's type switch (`OVD-1258`) | Owner decision in the December 8 project-model session (`docs/project-model.md`). Parts and assemblies are both items in one collection, so one destination with a type switch replaces two rail entries; the rail keeps room for Inbox and, later, Shops. Routes `/parts` and `/assemblies` are unchanged. Supersedes the 2026-12-01 rail. |
| 2026-12-08 | A part is an assembly by structure, not by file extension | A multi-product STEP was listed under Parts even though the 3D viewer and the part page treated it as an assembly. The latest finished CAD import's root kind now decides, with the `.SLDASM`/`.ASM` name check only as a fallback, so Parts, Assemblies and Trash agree. |
| 2026-12-01 | Web navigation becomes `PROJECTS \| ASSEMBLIES \| PARTS` with a search box at the top of the rail; Quotes leaves the nav and `/quotes` redirects to Parts | Owner-approved IA mockups. A project is the job you share and deliver; assemblies and parts live inside it, and each quote belongs to the part, assembly, or project it prices, so a separate Quotes list duplicated those pages. Search moves from a destination to an always-present box. The `All \| Parts \| Assemblies` filter is retired because the rail now separates them. |
| 2026-08-13 | Design context follows the narrow 1.0 customer and routes deferred capability detail to Linear | Keeps the design system aligned with the active product contract without making it another roadmap. |
| 2026-04-25 | Initial design system created | `/design-consultation` ran with Codex + Claude subagent + competitive research (Xometry, Fictiv, Anduril, SpaceX, Hermeus, Onshape, Linear). All three voices independently converged on warm-bone-on-paper with single oxidized-red accent and mono filename hero. Memorable thing: "the most elegant way to get great parts fast." Reference class: Hadrian / Anduril / SpaceX, NOT Xometry / Fictiv. |
| 2026-04-25 | Mono = Lab Mono (free) with Letter Gothic Mono on the future-license roadmap | Berkeley Mono rejected (no real ASME heritage). Courier Prime considered (real heritage, free, but slightly looser feel). Lab Mono picked as the modern Letter Gothic homage — same shape, free, ships now. Letter Gothic Mono is the eventual upgrade for authentic mechanical-drafting heritage. |
| 2026-04-25 | Display = Suisse Int'l Condensed (default) + GT America Mono (alternate) | Both sanctioned. Codex argued for Suisse Condensed (mechanical pressure, brand presence); subagent argued for GT America Mono (part number as protagonist). Default is Suisse; mono allowed where artifact-as-protagonist needs to dominate. |
| 2026-04-25 | Bone background `#F2EFE8`, oxidized-red accent `#C2410C` | Rejects both category convergence traps (cheerful SaaS blue and defense-tech black). Daylight rigor reads as an actual precision shop. |
| 2026-04-25 | Filename is the largest type on the workspace | Aligns with the artifact-first principle in `PRD.md`, “Client workspace surface.” The user's part number is the subject of the product, not the brand. |
| 2026-05-05 | MVP locked via `/design-shotgun` (9 rounds, 30 mockups, 3 stakeholders) | Drafting-paper aesthetic survives stakeholder review. Locked surfaces: Part Workspace, Project Workspace (with assemblies + flat-parts modes), Editable Specs interaction, Order Confirmation. See `## MVP locked patterns` below. |
| 2026-05-05 | Default to **imperial**, with per-panel `METRIC / IMPERIAL` toggle on editable-specs panels | Engineer/PM stakeholders converged: imperial-first for the US market. The chrome-level metric/imperial toggle (round-5 design) is removed — too noisy at the page-level. Replaced with a per-panel toggle pill at the bottom of any editable-specs panel (Part Info, Project Info), defaulting to IMPERIAL. Lets users see their parts in either system on the panels where it matters, without cluttering the global chrome. |
| 2026-05-05 | Theme toggle = **single sun/moon icon**, not labeled pill | Round-5 had a `BONE / DARK` pill; round-6 simplified to one click-to-swap icon. Cleaner, follows ChatGPT/Linear/Notion convention. |
| 2026-05-05 | Selection indicator = **vendor wordmark in oxidized-red text**, never row-level vertical bars | Round-6 feedback rejected the vertical red bars between part rows and vendor cells — too visually noisy. The selection signal is the wordmark color alone. |
| 2026-05-05 | Override indicator = **deeper-surface tint + italic value**, NOT bold, NOT colored dots | Researched against Figma / Linear / GitHub PR diff / Material. Red dots were too loud. Bold was too loud. Italic + tint is the quietest signal that still says "this is different." The `REVERT TO DEFAULTS` link in panel header carries the bulk-restore affordance; per-row WAS: annotations dropped as redundant. |
| 2026-05-05 | Edit affordance = **hover-only** (no static pencil icons) | Per-row pencil icons were rejected as visually cluttered. Edit reveals on row hover via subtle deeper-surface tint + small mono `EDIT` label in oxidized-red at the right edge. |
| 2026-05-05 | Quote table = **Vendor / Price / Lead / Quality / Origin** ONLY (drop Certs, Margin, Capabilities, Process) | Stakeholders converged: buyers care about price, lead, quality, and origin. Margins are internal-only. Certs and capabilities clutter the buying decision; route them to a roadmap drill-down. |
| 2026-05-05 | Quote table headers are **sortable**, active sort caret in oxidized-red | Click the column header to sort ascending/descending. Active sort shows a filled oxidized-red caret; inactive columns show outlined hairline carets in graphite muted. |
| 2026-05-05 | Vendors **stack multiple quotes** under a single provider header | Xometry alone offers 5+ quotes (varying lead, expedite, region). The table must scale to dozens of quotes via expand/collapse per vendor. Each sub-row is independently selectable; selection signal carries to the sub-row only. |
| 2026-05-05 | Both rails are **collapsible sliders**, not fixed columns | Drag handles on inner edges (vertical hairline strip + 6 dot pattern + chevron). Tested in round 1 ("Decision Ledger Forward") and round 2 ("Collapsed Rails"); locked in round 8. |
| 2026-05-05 | Left rail has **OverDrafter logo (top) + NEW + SEARCH (below) + user account footer (bottom)** | Logo is the heavy condensed sans wordmark in oxidized-red with `MFG CO-PILOT` tagline beneath. NEW (with `+` icon) and SEARCH (magnifying glass) sit in a row below the logo. User footer is ChatGPT-style: 32px circular avatar with initials, name, org tagline, popup chevron. |
| 2026-05-05 | Breadcrumbs live **above the filename hero in the center column**, not in the top command strip | Top strip stays slim (32px) carrying only SHARE + theme toggle. Breadcrumb context belongs to the artifact, not the page chrome. |
| 2026-05-05 | Project view ships in **two modes: assemblies + flat-parts** | Some projects are assemblies of related parts; some are unrelated batch-prototyping bags. Both modes share the same chrome — assemblies show grouped headers + qty/assy multipliers; flat shows `NO ASSEMBLIES — N INDEPENDENT PARTS` and per-row iso thumbnails. |
| 2026-05-05 | Project view has **bulk-action filter chips** (Cheapest / Fastest / By Due Date) + **`[X] US Origin Only` checkbox** | One-click bulk-select across all parts in a project. Origin filter as a hard filter, not a soft sort. |
| 2026-05-05 | Project totals use **`EST. LEAD`**, not `WEIGHTED LEAD`; **`TARIFFS*`** with asterisk footnote replaces `CERT FEES` | "Weighted" was confusing; "estimated" is honest. Tariffs are roadmap auto-calc; the asterisk + footnote conditions stakeholder expectations. |
| 2026-05-05 | Status timeline ships as **4 steps**: RFQ Sent → Quotes Received → Quote Selection → Parts Ordered (Confirm Order is the action surface, not a discrete state) | "Approval gate" was redundant. Confirm Order is the action surface where the user reviews and commits, not a separate state to track. |
| 2026-05-05 | **Order Confirmation page** is the surface that bridges Quote Selection → Parts Ordered | Full page (not modal). High-value B2B orders ($5k–$50k+) need a dense scannable canvas, not a popup. Sections: Order Summary / Line Items / Costs / Ship To / Payment Method / Terms. Single primary CTA `PLACE ORDER ($24,820)` in oxidized-red filled. Right rail shows vertical status timeline with `CONFIRM ORDER` as the current step. |
| 2026-05-05 | Files extension `.STEP` shown **only on the Part Workspace**, dropped in Project / Assembly contexts | The file IS the artifact in Part Workspace (`BRACKET-A07.STEP` is the hero). In Project/Assembly contexts the extension is noise — show `BRACKET-A07` not `BRACKET-A07.STEP`. |
| 2026-05-05 | Roadmap items rendered as **muted mono uppercase chips** in info-panel footers | DFM Flags, Ask OverDrafter, Tariff Auto-Calc, Hover Part > Highlight in Assembly, Multi-page PDF Nav, etc. Visible-but-parked: signals "we know this is needed, not in MVP." |
| 2026-05-14 | Dark mode revived as an account-menu toggle using the pre-redesign palette verbatim | Interim revival for users who want the prior clean black look while keeping bone as the default. This does not replace the future deliberate dark redesign described in `### Dark mode`. |
| 2026-05-14 | GuestAppShell keeps a fixed dark pre-auth marketing shell | Intentional exception to theme-tokenized app surfaces: the signed-out prompt shell keeps the legacy dark gradient (`#1f2024` to `#17181c`, plus the white radial highlight) and white text for brand contrast. AuthPanel remains theme-driven. |
| 2026-07-28 | Initial client launch shell is `Parts \| Quotes \| Search` on responsive web and the first iOS beta | Project remains backend collaboration scope, but quoting is the universal job. Capabilities attach contextually instead of becoming top-level tabs. The shell supersedes the persistent left ledger for client entry surfaces. |
| 2026-07-28 | Buyer scatter uses fixed independent dots, X = working-day lead, Y = quoted total | Supplier offers do not form a curve. Bubble-size, connecting-line, trend-line, and Pareto-line metaphors distort the decision. |
| 2026-10-11 | Buyer scatter axes become delivered date × expected delivered cost with an accessible deadline line (`OVD-571`) | Buyers decide on when parts arrive and what they cost out the door. Unknown and lower-bound values must look different from quoted values; Cheapest/Fastest replace preset badges so the surface never names a winner. Supersedes the 2026-07-28 working-day axes for the comparison surface; the illustrative homepage chart keeps them. |
| 2026-08-12 | Parts, Projects, and Quotes share one scatter-first comparison surface | The fixed-dot price-versus-working-days chart is the primary decision surface, its compact vendor table shares selection and hover state, and provider recommendations remain collapsed behind actual quote comparison. |
| 2026-08-22 | Multi-offer sourcing uses **US only / All sourcing**, with **Unknown** preserved | A provider may return domestic, global, and origin-unknown variants together. US only is a hard filter over explicit domestic evidence. All sourcing includes every origin class and must not be labeled “international.” Missing or ambiguous provenance stays Unknown. `OVD-408` uses a typed geographic-origin field separate from descriptive sourcing text; `OVD-394` connectivity proof is not this completed experience. |
| 2026-07-29 | Commercial account and manual-order UX require a new parity design exploration | The 2026-05-05 `Order Confirmation` concept is retained below as historical exploration, but its payment-method and `PLACE ORDER` contract is superseded. `OVD-232` must compare matching board and Figma directions for Free/Pro gating, upgrade prompts, account administration, subscription billing, promotions, and a manual procurement/order-record flow before production implementation. |
| 2026-07-28 | iOS grows to `Inbox \| Parts \| Quotes \| More` plus an anchored, separate Ask action | Inbox makes unresolved quote work visible; More absorbs low-frequency destinations; Ask stays available without becoming the information architecture. Responsive web retains `Parts \| Quotes \| Search`. |
| 2026-07-28 | Mobile sign-in begins on a native welcome surface and continues through the OverDrafter website | System-browser authentication reuses trusted web identity flows and provider state. The app receives opaque one-time material and bootstraps its shared web session without token-bearing URLs. |
| 2026-10-16 | Jarvis phone app (`OVD-799`) uses a dark theme with `#FF7A1A` as its single accent, allows a chat thread as its primary surface, and shows inches by default (mm secondary) | Approved by Blaine. Chat as the primary surface is allowed only in the Jarvis phone app; the ban on AI assistant chat widgets as the primary information surface in the customer quote workspace still stands. Rest of the design system unchanged. Spec: `docs/design/jarvis-pwa/SPEC.md`. |
| 2026-12-01 | Delete = Trash for 30 days | Deleted workspace items can be restored during retention; permanent deletion and eventual purge are explicit. |
| 2026-10-21 | Graphite muted ink darkened from `#6B665C` to `#686359` (OVD-1040) | Secondary text measured 4.35:1 on the `--surface-2` inset. The smallest equal step down on every RGB channel keeps the hue and clears WCAG AA: 5.20:1 on `--bg`, 5.67:1 on `--surface`, 4.55:1 on `--surface-2`. The dark toggle is unchanged. |

---

## MVP locked patterns

The following patterns are the locked outcomes of the 2026-05-05 design-shotgun MVP exploration. They sit on top of the visual thesis, palette, typography, spacing, and layout sections above and refine specific interactions. The `Order Confirmation` material is preserved as historical design evidence only; its payment and direct-placement semantics are superseded by the July 29 commercial boundary and must not be implemented without the `OVD-232` exploration.

### Legacy construction slider rails

This contract applies only to legacy construction surfaces that still use paired rails. Launch client Part, Project, Quote, Parts, and Search routes use the single-column shell contract above and do not add a right rail.

### Left rail composition

```text
HEADER
  OVERDRAFTER (logo, heavy condensed sans, --accent-red)
  MFG CO-PILOT (mono uppercase, --muted, 10px)
  [+ NEW]  [⌕ SEARCH]    (compact button row, hairline border, mono uppercase 11px)
  ─── hairline ───
BODY
  PROJECT / PARTS LIST
  (per row: 40px iso wireframe thumbnail · mono filename · price · lead, active row 3px --accent-red left border)
FOOTER
  (●) BLAINE WILSON  ⌃        (32px circular avatar with mono initials, name in body, org tagline in mono uppercase --muted, popup chevron)
```

The user-account footer mirrors ChatGPT / Linear / Notion patterns. Click anywhere on the footer to open a popup with Options / Archive / Log Out.

### Sortable quote tables

Every vendor / quote table on every surface has sortable column headers. Caret indicators sit immediately to the right of the column label:

- Inactive sort: outlined hairline caret in `--muted`
- Active sort ascending: filled `--accent-red` caret pointing up
- Active sort descending: filled `--accent-red` caret pointing down

Sortable columns: PRICE, LEAD, QUALITY, TOTAL. Non-sortable columns (VENDOR, ORIGIN) show no caret.

### Vendor multi-quote stacking

A single vendor (e.g. Xometry) can return multiple quote variants with different
lead times, tiers, or regions. Since `OVD-571` the vendor table orders every
variant as its own row by the active Cheapest/Fastest order, with the provider
name, color swatch, and lane label on each row. Every variant stays visible and
selectable; the active variant carries the selection treatment. The scatter
comparison renders the same visible variant set as independent points.

Every purchasable sub-row preserves total and unit price, lead or provider-stated
arrival time, manufacturing tier, provider identifiers, and geographic sourcing
classification. The sourcing control is `US only / All sourcing`: US only is a
hard filter containing only explicitly domestic rows; All sourcing contains
domestic, foreign/global, and unknown rows. Unknown is rendered as `Unknown`,
not inferred from absence and not described as international. The classification
comes from typed `geographic_origin` provenance, never the legacy descriptive
`sourcing` text or provider identity. `OVD-408` implements this locked pattern;
`OVD-394` remains connectivity proof only.

### Editable specs

Field-level overrides on metadata panels (Part Info, Project Info). Three states:

1. **Default** — plain mono values, right-aligned. No edit indicators visible. Hover reveals a subtle deeper-surface row tint and a mono uppercase `EDIT` label in `--accent-red` at the right edge.
2. **Editing** — clicked field renders as a hairline-bordered input cell with a thin `--accent-red` focus ring. Hint below the field: `ESC to cancel · ENTER to apply` in `--muted`. Panel header shows `EDITED N FIELDS` chip in `--muted`.
3. **Has pending edits** — overridden value renders with deeper-surface (`--surface-2`) background tint on the value cell AND italic value text. The panel header shows a `REVERT TO DEFAULTS` link right-aligned in `--accent-red` mono uppercase. No per-row WAS: annotation; the link carries the bulk-restore affordance.

The override indicator deliberately rejects: red dots (too loud), bold value text (too loud), per-row WAS: annotations (clutter). The combination of `--surface-2` tint + italic is the quietest signal that still communicates "this is different."

### Units toggle

A `METRIC / IMPERIAL` pill (radius 4 max) lives at the bottom of every editable-specs panel (Part Info, Project Info). Default is `IMPERIAL`, active in `--accent-red`. The toggle is per-panel, not global — switching units on the Part Info panel does not switch the Project Info panel, by design (each panel reflects the artifact it describes).

The chrome-level metric/imperial toggle (round-5 design) was deliberately removed. It cluttered the global command strip and forced a single units choice across the whole product. The per-panel pill keeps the affordance close to where users actually read dimensions, without polluting the chrome.

### Bulk filter strip (Project workspace)

A horizontal hairline-bordered row above the assembly hierarchy or flat-parts table containing:

- `ORDER QTY` field (label above carries the unit context: `(assemblies)` or `(per part)`; value shown alone, no `× N` duplication)
- `PROJECT DUE DATE` field
- Filter chips: `CHEAPEST` / `FASTEST` / `BY DUE DATE` — clicking a chip auto-selects the corresponding quote across all parts in the project
- `[X] US ORIGIN ONLY` checkbox with a small US flag icon

### Status timeline

Four steps, horizontal, mono uppercase labels, hairline connectors:

`RFQ SENT` → `QUOTES RECEIVED` → `QUOTE SELECTION` → `PARTS ORDERED`

Step indicators:
- Completed: filled `--accent-red` dot
- Current: `--accent-red` ring (outline)
- Pending: hairline ring in `--hairline`

The Order Confirmation page renders this timeline vertically in its right rail with `CONFIRM ORDER` inserted as the current step between `QUOTE SELECTION` and `PARTS ORDERED`.

### Order Confirmation surface

> Historical, superseded concept. Preserve the dense review-page lessons, but do not implement payment-method capture or native `PLACE ORDER`. The replacement must model manual procurement handoff and an explicit order record while keeping organization subscription billing separate.

Full page, not modal. Layout:

```text
[← BACK TO PROJECT]
PROJECTS / SUSPENSION-RIG-2024 / ORDER CONFIRMATION
ORDER CONFIRMATION                                    (heavy condensed sans 48px)

ORDER SUMMARY    LINE ITEMS    COSTS    SHIP TO    PAYMENT METHOD    TERMS

[SAVE AS DRAFT]  [PLACE ORDER ($24,820)]   ← only filled-color button on the page
                                               --accent-red fill, white mono uppercase text
```

Right rail = vertical status timeline. The PLACE ORDER button is the **only** button on any OverDrafter page that uses a filled `--accent-red` background; everywhere else, primary actions are mono uppercase text in `--accent-red` with hairline outline.

### Project workspace modes

The Project Workspace renders gracefully in two modes:

- **With assemblies** — grouped table with assembly headers (small iso wireframe thumbnails), parts indented under each, `QTY/ASSY × ORDER QTY = TOTAL` columns
- **Flat parts** — no assembly grouping, parts listed flat with their own iso thumbnails and a small mono uppercase header `NO ASSEMBLIES — N INDEPENDENT PARTS`

The mode is data-driven (`assemblies > 0` switches to grouped view). Promotion from flat to grouped is a roadmap chip: `GROUP INTO ASSEMBLY`.

### Roadmap chips

Visible-but-parked features may render as small mono uppercase chips only on
internal construction surfaces or explicit concept previews. Chips have
hairline borders, no fill, and no interaction. Examples:
`TARIFF AUTO-CALC`, `HOVER PART > HIGHLIGHT IN ASSEMBLY`,
`MULTI-PAGE PDF NAV`, `EXPORT QUOTE`, `METRIC SWAP`, and `BOM EXPORT`.
Client navigation and action chrome never uses roadmap chips; Ask OverDrafter,
PDM, marketplace, supplier, and service actions remain hidden until functional.

---

## See also

- `PRD.md` → `Long-term product direction`
- `PRD.md` → `Client workspace surface` and `Product principles`
- `.context/design-preview/overdrafter-preview.html` (live HTML preview of the system on three real screens)
- `.context/design-preview/overdrafter-mono-comparison.html` (mono A/B/C comparison from the consultation session)
