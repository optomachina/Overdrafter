export const ACCOUNT_SETTINGS_REQUEST_EVENT = "overdrafter:open-account-settings";

/** A part of the Settings panel that can be scrolled to and highlighted when it opens. */
export type AccountSettingsSection = "export-control";

export type AccountSettingsRequestDetail = {
  section?: AccountSettingsSection;
  /** Called by the mounted account menu so the sender knows someone opened Settings. */
  markHandled: () => void;
};

/**
 * Asks the mounted WorkspaceAccountMenu to open its Settings panel, optionally
 * scrolled to and highlighting one section. Returns false when no menu is
 * mounted to handle it.
 */
export function requestAccountSettingsPanel(options: { section?: AccountSettingsSection } = {}): boolean {
  let handled = false;
  window.dispatchEvent(
    new CustomEvent<AccountSettingsRequestDetail>(ACCOUNT_SETTINGS_REQUEST_EVENT, {
      detail: { section: options.section, markHandled: () => { handled = true; } },
    }),
  );
  return handled;
}
