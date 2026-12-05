import { VendorAutomationError, type WorkerConfig } from "../types.js";

export const OSHCUT_PORTAL_DISABLED_MESSAGE =
  "OSH Cut portal automation is disabled for operations without a row-bound quote path (OVD-1022, OVD-1055)";

/** Removal, session bootstrap and unbound portal definitions remain refused. */
export function refuseOshcutPortalAutomation(): void {
  throw new VendorAutomationError(OSHCUT_PORTAL_DISABLED_MESSAGE, "unexpected_ui_state", {
    vendor: "oshcut",
    reason: "oshcut_portal_automation_disabled",
    terminalState: "unsupported",
    providerInteractionAttempted: false,
    providerMutationPossible: false,
  });
}

/** Check before file/session access, including direct adapter/kernel entry points. */
export function assertOshcutWorkerGates(config: WorkerConfig): void {
  const reason = config.workerMode !== "live" ? "oshcut_live_worker_required"
    : !config.workerLiveAdapters?.includes("oshcut") ? "oshcut_live_adapter_required" : null;
  if (reason) throw new VendorAutomationError("OSH Cut live worker gates are not satisfied.", "unexpected_ui_state", {
    vendor: "oshcut", reason, terminalState: "unsupported", providerInteractionAttempted: false, providerMutationPossible: false,
  });
}
