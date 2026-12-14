// In-page stand-in for the fixture Supabase origin. Pausing that origin with
// page.route deadlocks the upload: the file change waits on the paused fetch,
// and the route cannot answer until that change command returns. A fetch
// resolved inside the page does not pause.
// The export-control identity checks read supabase.auth.getSession() (local
// storage) and getUser() (the auth HTTP API). A blanket [] stub leaves no
// user, and the upload fails closed. These journeys use the client-quoted
// fixture, whose user is fixture-user-client.
const FIXTURE_AUTH_USER = {
  id: "fixture-user-client",
  aud: "authenticated",
  role: "authenticated",
  email: "client.fixture@example.com",
  user_metadata: {},
  app_metadata: { provider: "email", providers: ["email"] },
};

function fixtureAccessToken() {
  const encode = (value) => {
    const chars = btoa(JSON.stringify(value));
    return chars.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  };
  return [encode({ alg: "HS256", typ: "JWT" }), encode({
    sub: "fixture-user-client",
    role: "authenticated",
    aud: "authenticated",
    exp: 4_102_444_800,
  }), "sig"].join(".");
}

const FIXTURE_AUTH_SESSION = {
  refresh_token: "fixture-refresh",
  token_type: "bearer",
  expires_in: 3600,
  expires_at: 4_102_444_800,
  user: FIXTURE_AUTH_USER,
};
FIXTURE_AUTH_SESSION.access_token = fixtureAccessToken();
try {
  window.localStorage.setItem("sb-127-auth-token", JSON.stringify(FIXTURE_AUTH_SESSION));
} catch {
  // Storage may be unavailable in some init-script contexts; the auth HTTP
  // stubs below still answer getUser() if a later call reaches the network.
}

const stepJourney = window.__stepStructureJourney === true;
const fixtureRows = stepJourney ? JSON.parse(sessionStorage.getItem("step-structure-rows") || "[]") : [];
const saveRows = () => sessionStorage.setItem("step-structure-rows", JSON.stringify(fixtureRows));
window.__stepStructureCalls = [];
const drafts = [];
window.__assemblyUploadDrafts = drafts;
window.__assemblyFilePickerOpens = 0;

const originalClick = HTMLInputElement.prototype.click;
HTMLInputElement.prototype.click = function () {
  if (this.type === "file") {
    window.__assemblyFilePickerOpens += 1;
    return;
  }
  return originalClick.call(this);
};

const originalFetch = window.fetch.bind(window);
window.fetch = async (input, init) => {
  try {
    const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const base = window.location.origin && window.location.origin !== "null"
      ? window.location.origin
      : "http://127.0.0.1:4173";
    const url = new URL(rawUrl, base);
    if (url.port !== "9") return originalFetch(input, init);

    const json = (status, body) => new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
    const rpcMatch = /^\/rest\/v1\/rpc\/(\w+)$/.exec(url.pathname);
    const rpc = rpcMatch ? rpcMatch[1] : null;
    if (!rpc) {
      if (url.pathname.startsWith("/auth/v1/user")) return json(200, FIXTURE_AUTH_USER);
      if (url.pathname.startsWith("/auth/v1/token") || url.pathname.startsWith("/auth/v1/session")) {
        return json(200, FIXTURE_AUTH_SESSION);
      }
      return json(200, url.pathname.startsWith("/storage/") ? { Key: url.pathname } : []);
    }

    let body = null;
    try {
      const raw = init?.body ?? (input instanceof Request ? await input.clone().text() : "");
      body = typeof raw === "string" && raw.startsWith("{") ? JSON.parse(raw) : null;
    } catch {
      body = null;
    }

    if (rpc === "api_get_founding_beta_access_state") {
      return json(200, {
        state: "eligible",
        policyRevision: "founding-beta-2026-08-15",
        termsPath: "/legal/beta-terms",
        privacyPath: "/legal/privacy",
      });
    }
    if (rpc === "api_create_client_draft") {
      // A journey can stall the next draft so a reload lands after N finished groups.
      const holdAfter = Number(window.__assemblyUploadHoldAfter || 0);
      if (holdAfter > 0 && drafts.length >= holdAfter) {
        await new Promise(() => {});
      }
      const id = "00000000-0000-4000-8000-" + String(drafts.length + 1).padStart(12, "0");
      if (stepJourney) { fixtureRows.push({ id, title: body?.p_title, files: [] }); saveRows(); }
      drafts.push({
        id,
        title: typeof body?.p_title === "string" ? body.p_title : "",
        projectId: typeof body?.p_project_id === "string" ? body.p_project_id : null,
      });
      return json(200, id);
    }
    // Assembly files are ordered first, so the second draft is the part that
    // fails. A later retry creates new draft ids and is not this one.
    // A reload journey sets __assemblyUploadHoldAfter and needs every group
    // to succeed until that hold.
    const holdAfter = Number(window.__assemblyUploadHoldAfter || 0);
    if (!stepJourney && holdAfter === 0 && rpc === "api_prepare_job_file_upload" && drafts[1] && body?.p_job_id === drafts[1].id) {
      return json(400, {
        code: "P0001",
        message: "synthetic_mid_batch_failure",
        details: null,
        hint: null,
      });
    }
    if (rpc === "api_declare_job_export_status") {
      return json(200, {
        declarationId: "declaration-1",
        answer: "not_controlled",
        termsVersion: "ovd-beta-export-control.v1",
        uploadAllowed: true,
        reasonCode: null,
      });
    }
    if (rpc === "api_prepare_job_file_upload") {
      return json(200, {
        status: "upload_required",
        storageBucket: "job-files",
        storagePath: "org/" + String(body?.p_original_name ?? "file"),
      });
    }
    if (rpc === "api_finalize_job_file_upload") {
      if (!stepJourney) return json(200, "file-1");
      const row = fixtureRows.find((item) => item.id === body?.p_job_id);
      const id = "file-" + body.p_job_id;
      row.files.push({ id, name: body.p_original_name, structure: null });
      saveRows();
      return json(200, id);
    }
    if (rpc === "api_record_step_structure" && stepJourney) {
      const file = fixtureRows.flatMap((row) => row.files).find((item) => item.id === body?.p_job_file_id);
      if (!file) return json(404, { message: "fixture file not found" });
      file.structure = body.p_structure;
      window.__stepStructureCalls.push({ fileId: file.id, structure: body.p_structure });
      saveRows();
      return json(200, null);
    }
    if (rpc === "api_prepare_part_intake" || rpc === "api_reconcile_job_parts") return json(200, {});
    if (rpc === "api_request_extraction") return json(200, 1);
    return json(200, null);
  } catch (error) {
    console.error("fixture fetch stub", error);
    return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
  }
};
