# Billing Workflow

Use this for Stripe checkout, subscriptions, invoicing, entitlements, plan state, and billing-related access.

Use the [Commercial Account Administration Guide](./commercial-account-administration.md)
for the billing administrator's account-search, access-review, grant, revocation,
and audit procedures.

Use [Commercial Rollout Controls](./commercial-rollout-controls.md) for the
independent default-off switches, audited enablement, and rollback sequence.

## Implementation workflow (Solo + Free Linear)

1. Create issue from `billing-feature-template.md`.
2. Route as high-risk using `linear-triage-router`.
3. Scope using `linear-feature-scoper` + `billing-implementation-guardrails`.
4. Confirm Stripe objects and org/customer mapping.
5. Confirm webhook events required for state sync.
6. Define entitlement source-of-truth (server-side).
7. Implement minimal slice and verify idempotency/replay handling.
8. Validate failure states and logging/audit trail.
9. Run targeted and broader regression checks.
10. Open PR with explicit risk + rollback notes; update Linear manually.

## Stripe event synchronization

- Deploy `stripe-events` without Supabase JWT verification; Stripe signature verification is the only public request credential.
- Configure `STRIPE_SECRET_KEY` and the endpoint-specific `STRIPE_SUBSCRIPTION_WEBHOOK_SECRET` as server-only secrets.
- Register the environment's single monthly Pro Price ID and test/live mode
  through the service-role-only `api_configure_stripe_pro_price` function
  before accepting subscription events. Checkout and webhook configuration
  must reference that same Price ID.
- Pin the Stripe endpoint to API version `2024-11-20.acacia`.
- Subscribe the endpoint to `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.finalized`, `invoice.paid`, `invoice.payment_failed`, `invoice.marked_uncollectible`, and `invoice.voided`.
- Inspect a stored event through the service-role-only `api_get_stripe_event_status` function.
- Replay one repaired event with `api_replay_stripe_event`; reconcile a bounded pending/failed batch with `api_reconcile_stripe_events`.
- Never replay by changing inbox or subscription/invoice projection rows directly.

## Dormant hosted Checkout and existing-subscription Billing Portal

- Deploy `billing-sessions` with Supabase JWT verification enabled.
- Keep `BILLING_SELF_SERVICE_ENABLED=false` throughout the Founding Beta. The
  switch gates new Checkout only; it must not disable an existing subscriber's
  verified Billing Portal cancellation path.
- Configure these server-only values whenever the existing-subscription Billing
  Portal must remain available:
  - `OVERDRAFTER_APP_URL`
  - `STRIPE_EXPECTED_LIVEMODE`
  - `STRIPE_SECRET_KEY`
- Checkout stays refused unless both `BILLING_SELF_SERVICE_ENABLED` and
  `BILLING_TIER_CATALOG_ENABLED` are exactly the string `true` (server side;
  the browser mirrors them with `VITE_BILLING_SELF_SERVICE_ENABLED` and
  `VITE_BILLING_TIER_CATALOG_ENABLED`). Both default off. Any other value,
  including `TRUE` or a padded value, keeps Checkout refused.
- Configure the Checkout-only `STRIPE_PRO_MONTHLY_PRICE_ID` only when new
  subscriptions are explicitly resumed. The configured Price must be an active
  USD monthly recurring price on an active Product in the expected Stripe mode,
  at the current catalog amount for its lookup key. These amounts are
  provisional: final prices are TBD pending a council rerun
  (`docs/business/business-model.md`), so confirm them with Blaine before any
  paid pilot. Current amounts: Pro $99.00
  (`od_pro_month_v1`), Team $349.00 (`od_team_month_v1`), Team extra seat
  $40.00 (`od_team_seat_month_v1`), Founding Team $199.00
  (`od_founding_team_month_v1`, capped at 8 teams), and Jarvis $0.00
  (`od_jarvis_seat_month_v1`). Amounts come from
  `supabase/functions/_shared/billingCatalogPrices.json`. The function
  validates the Price before creating every Checkout Session. It enables
  exactly one Checkout Price per Stripe mode while retaining historical Price
  IDs in the webhook allowlist so existing subscriptions continue to
  synchronize after rotation.
- The current browser exposes only the Billing Portal action. The dormant
  Checkout action remains server-disabled until a later approved release.
  Customer IDs, Price IDs, amounts, intervals, modes, and return URLs are
  server-owned.
- The oldest active organization member is the launch billing owner; internal
  organization administrators are also allowed. Complex billing-role
  administration is deferred.
- Checkout success means “webhook confirmation pending.” Never grant Pro from a
  URL parameter or Checkout redirect.
- Before creating Checkout, the billing boundary rejects any non-terminal
  Stripe subscription for the organization Customer and reuses a matching open
  Checkout Session. A durable, organization-scoped reservation serializes new
  session creation; its token is also the Stripe idempotency key. Reservations
  expire after two minutes so a failed pre-session request cannot strand the
  organization. Non-terminal subscriptions and open Stripe Sessions remain the
  duplicate-subscription authority.
- Show Billing Portal access only when a synchronized Stripe subscription
  exists. The server independently requires a bound, same-mode Stripe Customer
  with a nonterminal subscription before creating the session. Trial and
  complimentary grants do not present a broken Stripe management action.
- `billing.upgrade_started` and `billing.subscription_activated` are recorded
  in the existing server-side audit event stream. Guard triggers prevent
  authenticated internal roles from forging, updating, or deleting those
  billing event types.
- If Checkout or Stripe is unavailable, provider recommendations and official
  RFQ links remain usable.
