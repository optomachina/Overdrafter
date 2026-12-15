# Journey tests (OVD-825)

Component tests passed while Jarvis had no user-facing front door. These tests
start where a user starts.

- `capability-manifest.ts`: one entry per user-facing surface and the entry
  points it claims. `knownMissing` marks a surface that has no public front
  door yet, with the issue that will add one.
- `reachability.ts`: resolves each entry point against the code (app router,
  `vercel.json`, `api/`, `supabase/functions/`) as a non-admin user with no
  build flags set. Flag-gated, admin-only and demo-only paths do not count.
- `src/journeys/reachability.test.ts` (under `src/` so `npm test` collects it):
  fails on any surface with no reachable entry point. A `knownMissing` surface
  must stay unreachable; once it is reachable the test fails with
  `surface X is now reachable; remove knownMissing`. Prints a per-surface table.
- `jarvis-front-door.spec.ts` (`@fixture`, runs in `npm run e2e:fixture`): phone
  viewport, `/` -> Jarvis link -> "design a 4 inch square plate" -> status,
  result card, PNG, GLB/USDZ and AR link. The dev server still serves the
  OVD-805 sample. A production build omits `/jarvis` unless
  `JARVIS_PWA_ENABLED=1` (OVD-803). A boot guard keeps a broken fixture red
  on its own.
- `jarvis-pwa-gate.spec.ts` (`@fixture`): flag off leaves the route and the
  Jarvis chunks out of the production build; flag on keeps the shell lazy and
  admits only the server allowlist at AAL2.

```bash
npx vitest run src/journeys --maxWorkers=2
PLAYWRIGHT_SKIP_AUTH_SETUP=1 npx playwright test e2e/journeys/jarvis-front-door.spec.ts --workers=1
```

## Follow-up PRs

1. Channel parity: the same request from each enabled channel adapter (stubbed
   transport) lands in one shared thread with the same result (OVD-807, OVD-808, OVD-809).
2. Job control: start, pause, steer, resume and cancel from the phone; assert
   state changes and preserved partial work (OVD-810, OVD-812).
3. Access: the PWA shell gate is OVD-803 (`jarvis-pwa-gate.spec.ts`). Beta-crew
   tiers and a cross-user decision denial remain OVD-806.
4. Skip/best-guess: skip every decision card; the job completes with recorded guesses.
5. Acceptance gate: every Linear issue with user-facing scope links at least one
   journey test; fold into the OVD-788 proof check.

Also open: run the front-door spec against preview and nightly against the
production domain, and decide whether the ChatGPT app (`server/chatgpt`, local
demo only today) belongs in the manifest.

## Friends release (OVD-1011)

| Journey | Mode / config | Coverage |
| --- | --- | --- |
| `friends-release-golden.spec.ts` | Authenticated local Supabase / `playwright.config.ts` | STEP + PDF upload and CAD canvas; extracted-property edits across reload; quantity; display-only Need by; US/INTL filter; price/delivery chart; quote details; absence of purchasing controls |

Run after `npm run db:start`, `npm run db:reset`, and `npm run seed:dev`:

```bash
npx playwright test e2e/journeys/friends-release-golden.spec.ts --config playwright.config.ts
```

The journey uses the scrubbed repository STEP/PDF only. `friends-release-seed.mjs`
reuses seed-dev's psql discovery and copies its synthetic extraction, requirements,
and published quote package onto the newly uploaded part in the standard loopback
database. IDs and timestamps are fresh; offers are marked simulate and given explicit
domestic/foreign origins. No worker, live vendor, remote backend, or quote dispatch
is allowed. The browser uses real Supabase auth, storage, reads, and saves. Run-owned
records remain in the disposable database until its next reset; no existing seed rows
are changed. No screenshots are written to tracked source.

Friends-release accounts quote inside the controlled envelope, where quote access is
eligible and the Need by filter is view state (OVD-991). Seed-dev's organization has
Founding Beta but no quote source, so the helper adds a ten-minute trial entitlement
for the run and the spec revokes it afterwards. Outside the envelope (blocked quote
access) Need by is a saved request field by design, so the default seed alone cannot
show the display-only behaviour.

There are no skipped steps. The no-order assertions include disabled and hidden
controls and the account menu. The legacy `Review order` handoff is off in the default
build (`VITE_ENABLE_ORDER_REVIEW` unset; owner decision for the friends release, OVD-968
step 7). The chart presents expected delivered cost against delivered date, derived from
the seeded lead time (OVD-571). Quote detail must show the quoted total and ready-to-ship
lead time, no provider notes (OVD-996), and no buttons or links; its other summary facts
are read-only context. The offers are simulated, so this does not prove a live quote.

## Library rail (OVD-1258)

| Journey | Mode / config | Coverage |
| --- | --- | --- |
| `library-type-switch.spec.ts` | `@fixture` / `npm run e2e:fixture` | Rail Library link from Projects; PARTS \| ASSEMBLIES switch changes the route, current state, search label and list; reload keeps the type; Back returns to Parts; iOS Collections row keeps Library current and `app=ios` across both types |

## Control map

`control-map.json` registers the initial library row and review controls with their
fixture, action, expected outcome and executable journey. The Vitest check under
`src/journeys/` checks source IDs and registered test titles, including skips.

```bash
node scripts/capture-ui-evidence.mjs --help
node scripts/capture-ui-evidence.mjs made-part-row
node scripts/capture-ui-evidence.mjs --all
```

The optional second argument selects an evidence parent directory. Each run writes
fixture identity and Git revision along with Playwright traces and before/after
screenshots under `output/playwright/ui-control-map` by default. The fixture lane
uses local synthetic data; it does not verify a deployed build.
