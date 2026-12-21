import { supabase } from "@/integrations/supabase/client";
import { hasVerifiedAuth } from "@/lib/auth-status";
import { buildAuthRedirectUrl } from "@/lib/auth-redirect";
import { recordWorkspaceSessionDiagnostic } from "@/lib/workspace-session-diagnostics";
import type { AppMembership, AppSessionData } from "@/features/quotes/types";
import { getActiveClientWorkspaceGateway } from "@/features/quotes/client-workspace-fixtures";
import type { PostgrestError, PostgrestResponse } from "@supabase/supabase-js";
import { callRpc } from "./shared/rpc";
import {
  getStartupBootstrapAgeMs,
  getStoredSupabaseAccessToken,
  isStartupBootstrapPending,
  readLiveSupabaseBootstrap,
  readStartupSupabaseBootstrap,
} from "./shared/startup-auth";

type MembershipJoinRow = {
  id: string;
  organization_id: string;
  role: AppMembership["role"];
  organizations: {
    id: string;
    name: string;
    slug: string;
  } | null;
};

type PlatformAdminRpcAvailability = "unknown" | "available" | "unavailable";
type PlatformAdminRpcResult = {
  data: boolean;
  error: PostgrestError | null;
};

let platformAdminRpcAvailability: PlatformAdminRpcAvailability = "unknown";
let platformAdminRpcRequest: Promise<PlatformAdminRpcResult> | null = null;

function markPlatformAdminRpcAvailability(next: Exclude<PlatformAdminRpcAvailability, "unknown">): void {
  platformAdminRpcAvailability = next;
}

export function resetPlatformAdminRpcAvailabilityForTests(): void {
  platformAdminRpcAvailability = "unknown";
  platformAdminRpcRequest = null;
}

async function fetchPlatformAdminAvailability(): Promise<PlatformAdminRpcResult> {
  if (platformAdminRpcAvailability === "unavailable") {
    return { data: false, error: null };
  }

  if (platformAdminRpcRequest) {
    return platformAdminRpcRequest;
  }

  platformAdminRpcRequest = callRpc("api_get_is_platform_admin")
    .then((result) => {
      if (result.error) {
        if (isPlatformAdminRpcPermissionDenied(result.status, result.error)) {
          // A denial describes this call's credentials, not the RPC. An anon
          // request (for example a stored session whose refresh failed) gets
          // 42501, and caching that would hide admin mode from the next signed
          // in fetch, so availability stays as it was and the next fetch asks again.
          recordWorkspaceSessionDiagnostic(
            "warn",
            "session-api.fetch.platform-admin-permission-denied",
            "Platform-admin RPC denied for this request's credentials; defaulting to non-admin mode for this request.",
            {
              code: result.error.code,
              error: result.error.message,
              status: result.status ?? null,
            },
          );
        } else if (isNonRetriablePlatformAdminRpcError(result.status, result.error)) {
          markPlatformAdminRpcAvailability("unavailable");
          recordWorkspaceSessionDiagnostic(
            "warn",
            "session-api.fetch.platform-admin-unavailable",
            "Platform-admin RPC unavailable; defaulting to non-admin mode for this browser session.",
            {
              code: result.error.code,
              error: result.error.message,
              status: result.status ?? null,
            },
          );
        } else {
          recordWorkspaceSessionDiagnostic(
            "warn",
            "session-api.fetch.platform-admin-transient-error",
            "Platform-admin RPC failed transiently; defaulting to non-admin mode for this request.",
            {
              code: result.error.code,
              error: result.error.message,
              status: result.status ?? null,
            },
          );
        }
        return { data: false, error: result.error };
      }

      if (platformAdminRpcAvailability === "unknown") {
        markPlatformAdminRpcAvailability("available");
      }

      return { data: result.data === true, error: null };
    })
    .finally(() => {
      platformAdminRpcRequest = null;
    });

  return platformAdminRpcRequest;
}

function isPlatformAdminRpcPermissionDenied(status: number, error: PostgrestError): boolean {
  return error.code === "42501" || status === 401 || status === 403;
}

function isNonRetriablePlatformAdminRpcError(status: number, error: PostgrestError): boolean {
  return status === 404 || error.code === "PGRST202";
}

function emitSessionPayloadDiagnostic(session: AppSessionData, source: string): void {
  recordWorkspaceSessionDiagnostic("info", source, "Fetched app-session payload.", {
    authState: session.authState ?? "anonymous",
    isVerifiedAuth: session.isVerifiedAuth,
    isPlatformAdmin: session.isPlatformAdmin ?? false,
    userId: session.user?.id ?? null,
    membershipCount: session.memberships.length,
    memberships: session.memberships.map((membership) => ({
      organizationId: membership.organizationId,
      role: membership.role,
    })),
    hasDerivedActiveMembership: session.memberships.length > 0,
  });
}

export async function fetchAppSessionData(): Promise<AppSessionData> {
  const fixtureGateway = getActiveClientWorkspaceGateway();

  if (fixtureGateway) {
    const session = await fixtureGateway.getSessionData();
    emitSessionPayloadDiagnostic(session, "session-api.fetch.fixture");
    return session;
  }

  // Reuse the memoized startup result while it is in flight or resolved recently.
  // supabase-js serialises auth calls under one lock, so a second getUser()
  // queues behind the startup read and doubles the restore latency.
  const STARTUP_REUSE_WINDOW_MS = 2_000;
  const startupPending = isStartupBootstrapPending();
  const startupAge = getStartupBootstrapAgeMs();
  const reuseStartup = startupPending || (startupAge !== null && startupAge < STARTUP_REUSE_WINDOW_MS);
  let bootstrap = await (
    reuseStartup
      ? readStartupSupabaseBootstrap()
      : readLiveSupabaseBootstrap()
  );
  // The reuse window must not carry a previous account across sign-in/out, and
  // an earlier failed startup read must not answer a later (Retry) fetch.
  if (reuseStartup && (
    (bootstrap.session?.access_token ?? null) !== getStoredSupabaseAccessToken() ||
    (!startupPending && bootstrap.authState === "session_error")
  )) {
    bootstrap = await readLiveSupabaseBootstrap();
  }
  const hasLocalSession = bootstrap.session !== null;
  recordWorkspaceSessionDiagnostic(
    "info",
    "session-api.fetch.local-session-check",
    "Checked browser-persisted Supabase session before network auth fetch.",
    {
      hasLocalSession,
      userId: bootstrap.session?.user?.id ?? null,
      authState: bootstrap.authState,
    },
  );

  if (bootstrap.authState === "anonymous") {
    const session: AppSessionData = {
      user: null,
      memberships: [],
      isVerifiedAuth: false,
      authState: "anonymous",
    };
    emitSessionPayloadDiagnostic(session, "session-api.fetch.anonymous");
    return session;
  }

  if (bootstrap.authState === "invalid_session") {
    const session: AppSessionData = {
      user: null,
      memberships: [],
      isVerifiedAuth: false,
      authState: "invalid_session",
    };
    emitSessionPayloadDiagnostic(session, "session-api.fetch.invalid-session");
    return session;
  }

  if (bootstrap.authState === "session_error") {
    recordWorkspaceSessionDiagnostic(
      "warn",
      "session-api.fetch.session-error",
      "Auth bootstrap returned a transient or ambiguous session state.",
      {
        hadStoredAccessToken: bootstrap.hadStoredAccessToken,
        hasBootstrapSession: Boolean(bootstrap.session),
        bootstrapUserId: bootstrap.session?.user?.id ?? null,
      },
    );
  }

  const user = bootstrap.user ?? bootstrap.session?.user ?? null;

  if (!user) {
    const session: AppSessionData = {
      user: null,
      memberships: [],
      isVerifiedAuth: false,
      authState: "session_error",
    };
    emitSessionPayloadDiagnostic(session, "session-api.fetch.session-error");
    return session;
  }

  const membershipQuery = supabase
    .from("organization_memberships")
    .select("id, organization_id, role, organizations(id, name, slug)")
    .eq("user_id", user.id)
    .order("created_at", { ascending: true });

  const [membershipResult, platformAdminResult] = await Promise.all([
    membershipQuery as unknown as Promise<PostgrestResponse<MembershipJoinRow>>,
    fetchPlatformAdminAvailability(),
  ]);
  const { data, error } = membershipResult;
  const isPlatformAdmin = platformAdminResult.data === true;

  const memberships: AppMembership[] = (data ?? []).map((row) => ({
    id: row.id,
    role: row.role,
    organizationId: row.organization_id,
    organizationName: row.organizations?.name ?? "Unassigned organization",
    organizationSlug: row.organizations?.slug ?? "unassigned",
  }));

  const session: AppSessionData = {
    user,
    memberships: error ? [] : memberships,
    isVerifiedAuth: hasVerifiedAuth(user),
    isPlatformAdmin,
    authState: "authenticated",
    membershipError: error?.message ?? undefined,
  };
  emitSessionPayloadDiagnostic(session, error ? "session-api.fetch.membership-error" : "session-api.fetch.authenticated");
  return session;
}

export async function requestPasswordReset(email: string, app?: "ios"): Promise<void> {
  const { error } = await supabase.auth.resetPasswordForEmail(email, {
    redirectTo: buildAuthRedirectUrl(app === "ios" ? "/signin?mode=recovery&app=ios" : "/signin?mode=recovery"),
  });

  if (error) {
    throw error;
  }
}

export async function resendSignupConfirmation(email: string): Promise<void> {
  const { error } = await supabase.auth.resend({
    type: "signup",
    email,
    options: {
      emailRedirectTo: buildAuthRedirectUrl("/"),
    },
  });

  if (error) {
    throw error;
  }
}

export async function updateCurrentUserPassword(password: string): Promise<void> {
  const { error } = await supabase.auth.updateUser({
    password,
  });

  if (error) {
    throw error;
  }
}
