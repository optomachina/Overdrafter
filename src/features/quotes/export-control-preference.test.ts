import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  announceExportControlPreference,
  EXPORT_CONTROL_PREFERENCE_METADATA_KEY,
  exportControlAnswerToPreference,
  exportControlPreferenceToAnswer,
  fetchExportControlPreference,
  openExportControlSettings,
  parseExportControlPreference,
  readExportControlPreferenceOrAsk,
  saveExportControlPreference,
  EXPORT_CONTROL_PREFERENCE_SAVE_TIMEOUT_MS,
} from "./export-control-preference";
import { ACCOUNT_SETTINGS_REQUEST_EVENT } from "@/components/chat/account-settings-request";

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  getSession: vi.fn(),
  updateUser: vi.fn(),
  toast: { info: vi.fn(), error: vi.fn() },
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { getUser: mocks.getUser, getSession: mocks.getSession, updateUser: mocks.updateUser } },
}));
vi.mock("sonner", () => ({ toast: mocks.toast }));

describe("export-control preference", () => {
  beforeEach(() => {
    mocks.getUser.mockResolvedValue({ data: { user: { user_metadata: {} } }, error: null });
    mocks.updateUser.mockResolvedValue({ data: {}, error: null });
    mocks.getSession.mockResolvedValue({ data: { session: { user: { id: "user-1" } } } });
  });

  it("maps each state to exactly the popup answer it stands for", () => {
    expect(exportControlPreferenceToAnswer("ask")).toBeNull();
    expect(exportControlPreferenceToAnswer("itar")).toBe("controlled");
    expect(exportControlPreferenceToAnswer("not_itar")).toBe("not_controlled");
    expect(exportControlAnswerToPreference("controlled")).toBe("itar");
    expect(exportControlAnswerToPreference("not_controlled")).toBe("not_itar");
    expect(exportControlAnswerToPreference("unsure")).toBeNull();
    expect(exportControlAnswerToPreference(null)).toBeNull();
  });

  it.each([
    ["itar", "itar"],
    ["not_itar", "not_itar"],
    ["ask", "ask"],
    [undefined, "ask"],
    [null, "ask"],
    ["ITAR", "ask"],
    [true, "ask"],
    [{}, "ask"],
  ])("parses %s as %s", (value, expected) => {
    expect(parseExportControlPreference(value)).toBe(expected);
  });

  it("reads the stored value from the auth server", async () => {
    mocks.getUser.mockResolvedValue({
      data: { user: { user_metadata: { [EXPORT_CONTROL_PREFERENCE_METADATA_KEY]: "not_itar" } } },
      error: null,
    });
    await expect(fetchExportControlPreference()).resolves.toBe("not_itar");
  });

  it("throws when the setting cannot be read, and the safe reader falls back to ask", async () => {
    mocks.getUser.mockResolvedValue({ data: { user: null }, error: new Error("offline") });
    await expect(fetchExportControlPreference()).rejects.toThrow("offline");
    await expect(readExportControlPreferenceOrAsk()).resolves.toEqual({ preference: "ask", userId: null });
  });

  it("falls back to ask when the read hangs", async () => {
    vi.useFakeTimers();
    try {
      mocks.getUser.mockReturnValue(new Promise(() => undefined));
      const result = readExportControlPreferenceOrAsk();
      await vi.advanceTimersByTimeAsync(5_001);
      await expect(result).resolves.toEqual({ preference: "ask", userId: null });
    } finally {
      vi.useRealTimers();
    }
  });

  it("saves only the signed-in user's own metadata key, with no user id in the call", async () => {
    await saveExportControlPreference("itar");
    expect(mocks.updateUser).toHaveBeenCalledTimes(1);
    expect(mocks.updateUser).toHaveBeenCalledWith({ data: { [EXPORT_CONTROL_PREFERENCE_METADATA_KEY]: "itar" } });
  });

  it("returns the user the setting belongs to along with it", async () => {
    mocks.getUser.mockResolvedValue({
      data: { user: { id: "user-9", user_metadata: { [EXPORT_CONTROL_PREFERENCE_METADATA_KEY]: "itar" } } },
      error: null,
    });
    await expect(readExportControlPreferenceOrAsk()).resolves.toEqual({ preference: "itar", userId: "user-9" });
  });

  it("refuses to save when the session now belongs to someone else", async () => {
    mocks.getSession.mockResolvedValue({ data: { session: { user: { id: "user-2" } } } });
    await expect(saveExportControlPreference("not_itar", "user-1")).rejects.toThrow("signed-in user changed");
    expect(mocks.updateUser).not.toHaveBeenCalled();

    mocks.getSession.mockResolvedValue({ data: { session: { user: { id: "user-1" } } } });
    await saveExportControlPreference("not_itar", "user-1");
    expect(mocks.updateUser).toHaveBeenCalledTimes(1);
  });

  it("runs saves one at a time in the order asked, so a slow earlier save cannot land after a later one", async () => {
    const order: string[] = [];
    let releaseFirst!: () => void;
    mocks.updateUser
      .mockImplementationOnce(() => new Promise((resolve) => { releaseFirst = () => { order.push("first"); resolve({ data: {}, error: null }); }; }))
      .mockImplementationOnce(async () => { order.push("second"); return { data: {}, error: null }; });

    const first = saveExportControlPreference("not_itar");
    const second = saveExportControlPreference("itar");
    await vi.waitFor(() => expect(mocks.updateUser).toHaveBeenCalledTimes(1));
    await Promise.resolve();
    expect(mocks.updateUser).toHaveBeenCalledTimes(1);
    releaseFirst();
    await Promise.all([first, second]);

    expect(order).toEqual(["first", "second"]);
    expect(mocks.updateUser.mock.calls.map(([arg]) => arg.data.export_control_preference)).toEqual(["not_itar", "itar"]);
  });

  it("keeps the queue going after a failed save", async () => {
    mocks.updateUser.mockResolvedValueOnce({ data: null, error: new Error("nope") });
    await expect(saveExportControlPreference("itar")).rejects.toThrow("nope");
    await expect(saveExportControlPreference("ask")).resolves.toBeUndefined();
  });

  it("times out a hung save and lets a later Settings save go through", async () => {
    vi.useFakeTimers();
    try {
      mocks.updateUser.mockReturnValueOnce(new Promise(() => undefined));
      const first = saveExportControlPreference("not_itar");
      const second = saveExportControlPreference("itar");
      const firstRejected = expect(first).rejects.toThrow("timed out");
      await vi.advanceTimersByTimeAsync(EXPORT_CONTROL_PREFERENCE_SAVE_TIMEOUT_MS + 1);
      await firstRejected;
      await expect(second).resolves.toBeUndefined();
      expect(mocks.updateUser).toHaveBeenCalledTimes(2);
      expect(mocks.updateUser.mock.calls[1][0].data.export_control_preference).toBe("itar");
    } finally {
      vi.useRealTimers();
    }
  });

  it("re-applies the latest setting if a timed-out save completes late", async () => {
    vi.useFakeTimers();
    try {
      let finishFirst!: (value: unknown) => void;
      mocks.updateUser
        .mockImplementationOnce(() => new Promise((resolve) => { finishFirst = resolve; }))
        .mockResolvedValue({ data: {}, error: null });
      const first = saveExportControlPreference("not_itar");
      const second = saveExportControlPreference("itar");
      const firstRejected = expect(first).rejects.toThrow("timed out");
      await vi.advanceTimersByTimeAsync(EXPORT_CONTROL_PREFERENCE_SAVE_TIMEOUT_MS + 1);
      await firstRejected;
      await expect(second).resolves.toBeUndefined();
      finishFirst({ data: {}, error: null });
      await vi.waitFor(() => expect(mocks.updateUser).toHaveBeenCalledTimes(3));
      expect(mocks.updateUser.mock.calls[2][0].data.export_control_preference).toBe("itar");
    } finally {
      vi.useRealTimers();
    }
  });

  it("surfaces a save failure", async () => {
    mocks.updateUser.mockResolvedValue({ data: null, error: new Error("nope") });
    await expect(saveExportControlPreference("not_itar")).rejects.toThrow("nope");
  });

  it("shows an indicator with a Settings action only for a saved not_itar setting (itar stops with its own message)", () => {
    announceExportControlPreference("ask");
    expect(mocks.toast.info).not.toHaveBeenCalled();

    announceExportControlPreference("itar");
    expect(mocks.toast.info).not.toHaveBeenCalled();

    announceExportControlPreference("not_itar");
    expect(mocks.toast.info).toHaveBeenCalledWith(
      "Treated as non-ITAR.",
      expect.objectContaining({ action: expect.objectContaining({ label: "Change in Settings" }) }),
    );
  });

  it("asks the account menu for the ITAR section and reports when nobody handled it", () => {
    openExportControlSettings();
    expect(mocks.toast.error).toHaveBeenCalledTimes(1);

    const listener = vi.fn((event: Event) => {
      (event as CustomEvent).detail.markHandled();
    });
    window.addEventListener(ACCOUNT_SETTINGS_REQUEST_EVENT, listener);
    try {
      openExportControlSettings();
    } finally {
      window.removeEventListener(ACCOUNT_SETTINGS_REQUEST_EVENT, listener);
    }
    expect(mocks.toast.error).toHaveBeenCalledTimes(1);
    expect((listener.mock.calls[0][0] as CustomEvent).detail.section).toBe("export-control");
  });
});
