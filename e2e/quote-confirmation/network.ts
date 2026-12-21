import type { BrowserContext, Route } from "@playwright/test";
import { access, ID, POLICY, queued, scope, SHIPPING } from "./data";

export const ORIGIN = "http://127.0.0.1:4175";
export type RpcCall = { name: string; input: Record<string, unknown> };
type ReplyMode = "success" | "lost-after-commit" | "lost-before-commit" | "denied";
type Address = { street: string | null; city: string | null; region: string | null; postalCode: string | null; country: string | null };
const cors = { "access-control-allow-origin": ORIGIN };

/** This ledger models only HTTP responses, NOT real SQL admission or worker execution. */
export class QuoteBrowserBackend {
  readonly calls: RpcCall[] = [];
  selection: { id: string; hold?: Promise<void>; reject?: boolean; failRead?: boolean } | null = null;
  reset: { done: boolean; captured: string | null; hold: Promise<void> } | null = null;
  readonly forbidden: string[] = [];
  readonly pageErrors: string[] = [];
  readonly committed = new Map<string, Record<string, unknown>>();
  accessMode: "eligible" | "blocked" | "error" | "malformed" = "eligible";
  scopeMode: "ready" | "error" | "malformed" = "ready";
  changed = false;
  nextReply: ReplyMode = "success";
  denialCode = "xometry_beta_scope_changed";
  /** OVD-1068: the organization's effective quote shipping destination. Confirmed by default. */
  destination: { address: Address; confirmed: boolean } = { address: { ...SHIPPING }, confirmed: true };
  /**
   * OVD-1163: the part carries a drawing finish the scope check refuses until the customer
   * chooses "Quote as machined" (api_set_client_part_quote_as_machined).
   */
  drawingFinish = false;
  quoteAsMachined = false;
  /** Optional status and PostgREST body for every failing RPC reply; null keeps the default P0001 400. */
  failureReply: { status: number; body: Record<string, unknown> } | null = null;
  private pendingGate: Promise<void> | null = null;

  get dispatches() { return this.calls.filter(call => call.name === "api_request_xometry_beta_dispatch"); }
  get scopes() { return this.calls.filter(call => call.name === "api_get_xometry_beta_dispatch_scope"); }

  holdNextDispatch() {
    if (this.pendingGate) throw new Error("A fixture response is already held");
    let release!: () => void;
    this.pendingGate = new Promise<void>(resolve => { release = resolve; });
    return release;
  }

  async install(context: BrowserContext) {
    // Installed before page creation/navigation; popups inherit containment. Service workers
    // are blocked in config and no WebSocket can reach a server (including Vite HMR).
    context.on("page", page => page.on("pageerror", error => this.pageErrors.push(error.message)));
    await context.routeWebSocket("**/*", socket => {
      this.forbidden.push(`websocket:${new URL(socket.url()).origin}`);
      socket.close();
    });
    await context.route("**/*", async route => {
      const request = route.request();
      const url = new URL(request.url());
      // Exact origin is stricter than hostname-only loopback: no arbitrary local services.
      if (url.origin !== ORIGIN) {
        this.forbidden.push(`off-origin:${url.origin}`);
        return route.abort("blockedbyclient");
      }
      if (this.reset && this.selection && request.method() === "GET" && url.pathname === "/synthetic/reset-snapshot") {
        if (!this.reset.done || this.reset.captured !== null) return this.denyUnexpected(route);
        const id = this.selection.id;
        this.reset.captured = id;
        await this.reset.hold;
        return this.json(route, { id, description: "Extracted bracket" });
      }
      if (this.selection && request.method() === "GET" && url.pathname === "/synthetic/selection") {
        if (this.selection.failRead) return this.json(route, null, 503);
        if (this.reset) return this.json(route, {
          id: this.selection.id, description: this.reset.done ? "Extracted bracket" : "Old override",
        });
        return this.json(route, this.selection.id);
      }
      if (url.pathname.startsWith("/rest/v1/rpc/")) {
        if (request.method() !== "POST") return this.denyUnexpected(route);
        const name = url.pathname.slice("/rest/v1/rpc/".length);
        const input = request.postDataJSON() as Record<string, unknown>;
        this.calls.push({ name, input });
        return this.respond(route, name, input);
      }
      // Used in (slice 3) reads conversions that reference this part; this fixture has none.
      if (request.method() === "GET" && url.pathname === "/rest/v1/native_cad_conversions") {
        return this.json(route, []);
      }
      // The dialog tries to read the STEP header for a default unit. The fixture has no file, so the
      // one synthetic path answers not found and the prompt stays unanswered.
      if (request.method() === "POST" && url.pathname === "/storage/v1/object/sign/synthetic-unused/no-file-exists") {
        return this.json(route, { statusCode: "404", error: "not_found", message: "Object not found" }, 404);
      }
      // Every app API, object read, upload, auth call and mutation outside the allowlist
      // is aborted before network send. Only the built entry and hashed assets go to preview.
      const isEntry = url.pathname === "/e2e/quote-confirmation/index.html";
      const isAsset = /^\/assets\/[a-zA-Z0-9_.-]+\.(?:js|css|wasm|svg|png|woff2)$/.test(url.pathname);
      if (request.method() !== "GET" || (!isEntry && !isAsset)) return this.denyUnexpected(route);
      return route.continue();
    });
  }

  private denyUnexpected(route: Route) {
    const url = new URL(route.request().url());
    this.forbidden.push(`${route.request().method()}:${url.pathname}`);
    return route.abort("blockedbyclient");
  }
  private json(route: Route, json: unknown, status = 200) {
    return route.fulfill({ status, json, headers: { ...cors, "cache-control": "no-store" } });
  }
  private denial(route: Route, message: string) {
    if (this.failureReply) return this.json(route, this.failureReply.body, this.failureReply.status);
    return this.json(route, { code: "P0001", message, details: null, hint: null }, 400);
  }
  private async respond(route: Route, name: string, input: Record<string, unknown>) {
    switch (name) {
      case "api_reset_client_part_property_overrides": {
        if (!this.reset || this.reset.done || input.p_job_id !== ID.job || Object.keys(input).length !== 2 ||
          !Array.isArray(input.p_fields) || input.p_fields.length !== 1 || input.p_fields[0] !== "description") {
          return this.denyUnexpected(route);
        }
        this.reset.done = true;
        return this.json(route, ID.job);
      }
      case "api_set_job_selected_vendor_quote_offer": {
        const id = input.p_vendor_quote_offer_id;
        if (!this.selection || input.p_job_id !== ID.job || typeof id !== "string" ||
            !["economy", "standard", "expedite"].includes(id)) return this.denyUnexpected(route);
        const hold = this.selection.hold;
        this.selection.hold = undefined;
        await hold;
        if (this.selection.reject) return this.denial(route, "Quote choice was rejected");
        this.selection.id = id;
        return this.json(route, ID.job);
      }
      case "user_can_edit_job":
        if (input.p_job_id !== ID.job) return this.denyUnexpected(route);
        // The signed-in synthetic customer created this job.
        return this.json(route, true);
      case "user_can_edit_project":
        // This fixture has no project, so no project ID is expected.
        return this.denyUnexpected(route);
      case "api_get_quote_access":
        if (this.accessMode === "error") return this.denial(route, "Synthetic quote-access lookup unavailable");
        return this.json(route, this.accessMode === "malformed" ? { schema: "quote-access.v1" } : access(this.accessMode === "eligible"));
      case "api_get_founding_beta_access_state":
        return this.json(route, { state: "eligible", policyRevision: POLICY, termsPath: "/terms", privacyPath: "/privacy" });
      case "api_get_job_vendor_preferences":
        return this.json(route, { jobId: ID.job, organizationId: ID.organization, projectId: null,
          availableVendors: ["xometry"], projectVendorPreferences: { includedVendors: [], excludedVendors: [] },
          jobVendorPreferences: { includedVendors: ["xometry"], excludedVendors: [] } });
      case "api_get_job_export_control_status":
        // OVD-723: a declared, unblocked part, so no export-control notice renders.
        return this.json(route, { jobId: ID.job, latestAnswer: "not_controlled",
          latestDeclaredAt: "2026-10-01T00:00:00.000Z", termsVersion: "ovd-beta-export-control.v1",
          exportReviewState: "clear" });
      case "api_get_part_deadline":
        // OVD-571 comparison reads the persisted OVD-570 deadline intent; this part has none confirmed.
        if (input.p_part_id !== ID.part) return this.denyUnexpected(route);
        return this.json(route, { partId: ID.part, revision: null, recordedDate: null, activeDate: null, state: "inferred" });
      case "api_get_quote_lane_eligibility":
        return this.json(route, [{ vendor: "xometry", partId: ID.part, requestedQuantity: 1,
          state: "requestable", currentOfferId: null, validUntil: null, retryAt: null }]);
      case "api_get_sourcing_destination":
        if (input.p_organization_id !== ID.organization) return this.denyUnexpected(route);
        return this.json(route, { address: this.destination.address, state: this.destination.confirmed ? "confirmed" : "inferred" });
      case "api_update_organization_addresses": {
        // Models the SQL contract: changing the effective address revokes its confirmation.
        const patch = input.p_patch as Record<string, string | null | boolean>;
        if (input.p_organization_id !== ID.organization || patch.shippingSameAsBilling !== false) return this.denyUnexpected(route);
        const address = { street: patch.shippingStreet, city: patch.shippingCity, region: patch.shippingState,
          postalCode: patch.shippingZip, country: patch.shippingCountry } as Address;
        if (JSON.stringify(address) !== JSON.stringify(this.destination.address)) this.destination = { address, confirmed: false };
        return route.fulfill({ status: 204, headers: { ...cors, "cache-control": "no-store" } });
      }
      case "api_confirm_sourcing_destination":
        if (input.p_organization_id !== ID.organization) return this.denyUnexpected(route);
        if (JSON.stringify(input.p_expected_address) !== JSON.stringify(this.destination.address)) {
          return this.denial(route, "sourcing_destination_changed");
        }
        this.destination.confirmed = true;
        return this.json(route, 2);
      case "api_get_xometry_beta_dispatch_scope": {
        if (this.scopeMode === "error") return this.denial(route, "Synthetic scope lookup unavailable");
        if (!this.destination.confirmed) return this.denial(route, "xometry_beta_confirmed_sourcing_address_required");
        if (this.drawingFinish && !this.quoteAsMachined) return this.denial(route, "xometry_beta_as_machined_required");
        const value = scope(input.p_declared_model_units === "millimeter" ? "millimeter" : "inch", this.changed,
          this.destination.address as typeof SHIPPING);
        return this.json(route, this.scopeMode === "malformed" ? { ...value, scopeFingerprint: "invalid" } : value);
      }
      case "api_set_client_part_quote_as_machined":
        if (input.p_job_id !== ID.job || input.p_quote_as_machined !== true || !this.drawingFinish) return this.denyUnexpected(route);
        this.quoteAsMachined = true;
        return this.json(route, { jobId: ID.job, quoteAsMachined: true });
      case "api_request_xometry_beta_dispatch": {
        const gate = this.pendingGate;
        this.pendingGate = null;
        const reply = this.nextReply;
        this.nextReply = "success";
        if (gate) await gate;
        if (reply === "denied") return this.denial(route, this.denialCode);
        if (input.p_job_id !== ID.job || input.p_policy_revision !== POLICY
          || !["inch", "millimeter"].includes(String(input.p_declared_model_units))
          || typeof input.p_approval_reference !== "string" || !/^[0-9a-f-]{36}$/.test(input.p_approval_reference)
          || input.p_authority_to_share !== true || input.p_non_export_controlled !== true || input.p_quote_only !== true) {
          return this.denial(route, "xometry_beta_invalid_confirmation");
        }
        if (reply === "lost-before-commit") return route.abort("connectionfailed");
        const reference = String(input.p_approval_reference);
        const previous = this.committed.get(reference);
        const current = scope(input.p_declared_model_units === "millimeter" ? "millimeter" : "inch", this.changed);
        if (previous ? JSON.stringify(previous) !== JSON.stringify(input)
          : input.p_expected_scope_fingerprint !== current.scopeFingerprint || this.accessMode !== "eligible") {
          return this.denial(route, "xometry_beta_scope_changed");
        }
        if (!previous) this.committed.set(reference, structuredClone(input));
        if (reply === "lost-after-commit") return route.abort("connectionfailed");
        return this.json(route, queued(!previous, String(input.p_expected_scope_fingerprint)));
      }
      default: return this.denyUnexpected(route);
    }
  }
}
