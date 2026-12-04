import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ExportControlDeclarationDialogHost } from "./ExportControlDeclarationDialog";
import { requestExportControlAnswer } from "@/features/quotes/export-control";

const preferenceMocks = vi.hoisted(() => ({
  save: vi.fn(),
  sessionUserId: vi.fn(),
  openSettings: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: { error: preferenceMocks.toastError, info: vi.fn() } }));
vi.mock("@/features/quotes/export-control-preference", async () => {
  const actual = await vi.importActual<typeof import("@/features/quotes/export-control-preference")>(
    "@/features/quotes/export-control-preference",
  );
  return {
    ...actual,
    saveExportControlPreference: preferenceMocks.save,
    getSessionUserId: preferenceMocks.sessionUserId,
    openExportControlSettings: preferenceMocks.openSettings,
  };
});

function openPrompt() {
  let pending!: Promise<unknown>;
  act(() => {
    pending = requestExportControlAnswer();
  });
  return pending;
}

describe("ExportControlDeclarationDialogHost", () => {
  it("has no default answer and resolves the chosen not_controlled answer", async () => {
    render(<ExportControlDeclarationDialogHost />);
    const pending = openPrompt();

    const continueButton = await screen.findByRole("button", { name: "Continue upload" });
    expect((continueButton as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getAllByRole("radio").every((radio) => !(radio as HTMLInputElement).checked)).toBe(true);

    fireEvent.click(screen.getByRole("radio", { name: /Not export-controlled/ }));
    fireEvent.click(screen.getByRole("button", { name: "Continue upload" }));

    await expect(pending).resolves.toBe("not_controlled");
  });

  it.each([
    [/^Export-controlled/, "controlled"],
    [/I'm not sure/, "unsure"],
  ])("explains the block for %s and resolves %s", async (label, answer) => {
    render(<ExportControlDeclarationDialogHost />);
    const pending = openPrompt();

    fireEvent.click(await screen.findByRole("radio", { name: label }));
    expect(screen.getByRole("alert").textContent).toContain("Nothing was uploaded");
    fireEvent.click(screen.getByRole("button", { name: "Stop upload" }));

    await expect(pending).resolves.toBe(answer);
  });

  it("says the answer covers every file on the part", async () => {
    render(<ExportControlDeclarationDialogHost />);
    openPrompt();

    expect(await screen.findByText("Are any files on this part export-controlled?")).toBeTruthy();
    expect(screen.getByText(/covers every file on this part: files already uploaded and any you add later/)).toBeTruthy();
  });

  it("declares an existing part without uploading and records every answer", async () => {
    render(<ExportControlDeclarationDialogHost />);
    let pending!: Promise<unknown>;
    act(() => {
      pending = requestExportControlAnswer("declare");
    });

    const save = await screen.findByRole("button", { name: "Save answer" });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Continue upload" })).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: /I'm not sure/ }));
    expect(screen.getByRole("alert").textContent).toContain("will not be sent to any supplier");
    fireEvent.click(save);

    await expect(pending).resolves.toBe("unsure");
  });

  it("names the files and counts the parts when one answer covers more than one file set", async () => {
    render(<ExportControlDeclarationDialogHost />);
    act(() => {
      void requestExportControlAnswer("upload", {
        fileNames: ["alpha.step", "alpha.pdf", "beta.step", "gamma.step", "delta.step"],
        fileSetCount: 4,
      });
    });

    expect(await screen.findByText("Are any of these files export-controlled?")).toBeTruthy();
    expect(screen.queryByText("Are any files on this part export-controlled?")).toBeNull();
    expect(
      screen.getByText(/This answer applies to all 5 files on 4 parts: alpha\.step, alpha\.pdf, beta\.step, gamma\.step and 1 more\./),
    ).toBeTruthy();
    expect(screen.getByText(/recorded for each of those parts/)).toBeTruthy();
  });

  it("names the files of a single part when more than one file is uploaded", async () => {
    render(<ExportControlDeclarationDialogHost />);
    act(() => {
      void requestExportControlAnswer("upload", { fileNames: ["bracket.step", "bracket.pdf"], fileSetCount: 1 });
    });

    expect(await screen.findByText("Are any files on this part export-controlled?")).toBeTruthy();
    expect(screen.getByText(/This answer applies to all 2 files: bracket\.step, bracket\.pdf\./)).toBeTruthy();
  });

  it("resolves null when cancelled", async () => {
    render(<ExportControlDeclarationDialogHost />);
    const pending = openPrompt();

    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));

    await expect(pending).resolves.toBeNull();
  });

  it("stops answering after unmount", async () => {
    const { unmount } = render(<ExportControlDeclarationDialogHost />);
    unmount();

    await expect(requestExportControlAnswer()).resolves.toBeNull();
  });

  describe("remember my answer", () => {
    beforeEach(() => {
      preferenceMocks.save.mockResolvedValue(undefined);
      preferenceMocks.sessionUserId.mockResolvedValue("user-1");
    });

    it("is off by default and does not save anything when left off", async () => {
      render(<ExportControlDeclarationDialogHost />);
      const pending = openPrompt();

      const checkbox = (await screen.findByRole("checkbox", { name: /Remember my answer/ })) as HTMLInputElement;
      expect(checkbox.checked).toBe(false);
      fireEvent.click(screen.getByRole("radio", { name: /Not export-controlled/ }));
      fireEvent.click(screen.getByRole("button", { name: "Continue upload" }));

      await expect(pending).resolves.toBe("not_controlled");
      expect(preferenceMocks.save).not.toHaveBeenCalled();
    });

    it.each([
      [/Not export-controlled/, "Continue upload", "not_controlled", "not_itar"],
      [/^Export-controlled/, "Stop upload", "controlled", "itar"],
    ] as const)("saves %s as the setting and still answers this upload", async (radio, button, answer, saved) => {
      render(<ExportControlDeclarationDialogHost />);
      const pending = openPrompt();

      fireEvent.click(await screen.findByRole("radio", { name: radio }));
      fireEvent.click(screen.getByRole("checkbox", { name: /Remember my answer/ }));
      fireEvent.click(screen.getByRole("button", { name: button }));

      await expect(pending).resolves.toBe(answer);
      expect(preferenceMocks.save).toHaveBeenCalledWith(saved, "user-1");
    });

    it("cannot remember I'm not sure, and saves nothing for it", async () => {
      render(<ExportControlDeclarationDialogHost />);
      const pending = openPrompt();

      fireEvent.click(await screen.findByRole("radio", { name: /Not export-controlled/ }));
      fireEvent.click(screen.getByRole("checkbox", { name: /Remember my answer/ }));
      fireEvent.click(screen.getByRole("radio", { name: /I'm not sure/ }));
      const checkbox = screen.getByRole("checkbox", { name: /Remember my answer/ }) as HTMLInputElement;
      expect(checkbox.disabled).toBe(true);
      expect(checkbox.checked).toBe(false);
      fireEvent.click(screen.getByRole("button", { name: "Stop upload" }));

      await expect(pending).resolves.toBe("unsure");
      expect(preferenceMocks.save).not.toHaveBeenCalled();
    });

    it("saves nothing when the dialog is cancelled with the box checked", async () => {
      render(<ExportControlDeclarationDialogHost />);
      const pending = openPrompt();

      fireEvent.click(await screen.findByRole("radio", { name: /Not export-controlled/ }));
      fireEvent.click(screen.getByRole("checkbox", { name: /Remember my answer/ }));
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

      await expect(pending).resolves.toBeNull();
      expect(preferenceMocks.save).not.toHaveBeenCalled();
    });

    it("still answers the upload and tells the user when the setting could not be saved", async () => {
      preferenceMocks.save.mockRejectedValue(new Error("offline"));
      render(<ExportControlDeclarationDialogHost />);
      const pending = openPrompt();

      fireEvent.click(await screen.findByRole("radio", { name: /Not export-controlled/ }));
      fireEvent.click(screen.getByRole("checkbox", { name: /Remember my answer/ }));
      fireEvent.click(screen.getByRole("button", { name: "Continue upload" }));

      await expect(pending).resolves.toBe("not_controlled");
      await waitFor(() => expect(preferenceMocks.toastError).toHaveBeenCalled());
    });

    it("waits for the save to finish before the upload goes on, so it cannot land after a later change", async () => {
      let finishSave!: () => void;
      preferenceMocks.save.mockReturnValue(new Promise<void>((resolve) => { finishSave = resolve; }));
      render(<ExportControlDeclarationDialogHost />);
      const pending = openPrompt();
      let settled = false;
      void pending.then(() => { settled = true; });

      fireEvent.click(await screen.findByRole("radio", { name: /Not export-controlled/ }));
      fireEvent.click(screen.getByRole("checkbox", { name: /Remember my answer/ }));
      fireEvent.click(screen.getByRole("button", { name: "Continue upload" }));

      expect(((await screen.findByRole("button", { name: "Saving…" })) as HTMLButtonElement).disabled).toBe(true);
      await act(async () => { await Promise.resolve(); });
      expect(settled).toBe(false);
      finishSave();
      await expect(pending).resolves.toBe("not_controlled");
    });

    it("stops waiting for a save that hangs and still answers", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        preferenceMocks.save.mockReturnValue(new Promise<void>(() => undefined));
        render(<ExportControlDeclarationDialogHost />);
        const pending = openPrompt();

        fireEvent.click(await screen.findByRole("radio", { name: /Not export-controlled/ }));
        fireEvent.click(screen.getByRole("checkbox", { name: /Remember my answer/ }));
        fireEvent.click(screen.getByRole("button", { name: "Continue upload" }));
        await act(async () => {
          await vi.advanceTimersByTimeAsync(5_100);
        });

        await expect(pending).resolves.toBe("not_controlled");
        expect(preferenceMocks.toastError).toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it("does not hand the first answer to a second question that opened while the save was running", async () => {
      let finishSave!: () => void;
      preferenceMocks.save.mockReturnValue(new Promise<void>((resolve) => { finishSave = resolve; }));
      render(<ExportControlDeclarationDialogHost />);
      const first = openPrompt();
      let firstAnswer: unknown = "unset";
      void first.then((value) => { firstAnswer = value; });

      fireEvent.click(await screen.findByRole("radio", { name: /Not export-controlled/ }));
      fireEvent.click(screen.getByRole("checkbox", { name: /Remember my answer/ }));
      fireEvent.click(screen.getByRole("button", { name: "Continue upload" }));
      await screen.findByRole("button", { name: "Saving…" });

      let second!: Promise<unknown>;
      let secondAnswer: unknown = "unset";
      act(() => {
        second = requestExportControlAnswer("upload", { fileNames: ["other.step"], fileSetCount: 1 });
      });
      void second.then((value) => { secondAnswer = value; });
      await act(async () => { finishSave(); await Promise.resolve(); });

      await expect(first).resolves.toBeNull();
      await act(async () => { await Promise.resolve(); });
      expect(secondAnswer).toBe("unset");
      expect(firstAnswer).toBeNull();
      // The second question is still open and must be answered on its own.
      expect(screen.getByRole("radio", { name: /Not export-controlled/ })).toBeTruthy();
      expect((screen.getByRole("radio", { name: /Not export-controlled/ }) as HTMLInputElement).checked).toBe(false);
      fireEvent.click(screen.getByRole("radio", { name: /Not export-controlled/ }));
      fireEvent.click(screen.getByRole("button", { name: "Continue upload" }));
      await expect(second).resolves.toBe("not_controlled");
    });

    it("does not start a remember-save for a prompt that was replaced while its user id was still loading", async () => {
      let resolveAskedAs!: (id: string | null) => void;
      preferenceMocks.sessionUserId.mockReturnValueOnce(new Promise((resolve) => { resolveAskedAs = resolve; }));
      preferenceMocks.sessionUserId.mockResolvedValue("user-1");
      render(<ExportControlDeclarationDialogHost />);
      const first = openPrompt();

      fireEvent.click(await screen.findByRole("radio", { name: /Not export-controlled/ }));
      fireEvent.click(screen.getByRole("checkbox", { name: /Remember my answer/ }));
      fireEvent.click(screen.getByRole("button", { name: "Continue upload" }));
      expect(await screen.findByRole("button", { name: "Saving…" })).toBeTruthy();

      let second!: Promise<unknown>;
      act(() => {
        second = requestExportControlAnswer("upload", { fileNames: ["other.step"], fileSetCount: 1 });
      });
      await act(async () => {
        resolveAskedAs("user-1");
        await Promise.resolve();
        await Promise.resolve();
      });

      await expect(first).resolves.toBeNull();
      expect(preferenceMocks.save).not.toHaveBeenCalled();
      expect(screen.getByRole("radio", { name: /Not export-controlled/ })).toBeTruthy();
      fireEvent.click(screen.getByRole("radio", { name: /Not export-controlled/ }));
      fireEvent.click(screen.getByRole("button", { name: "Continue upload" }));
      await expect(second).resolves.toBe("not_controlled");
    });

    it("does not save when the signed-in user changed since the question opened", async () => {
      preferenceMocks.save.mockImplementation(async (_pref: string, expected: string | null) => {
        if (expected !== "user-2") throw new Error("The signed-in user changed, so the setting was not saved.");
      });
      render(<ExportControlDeclarationDialogHost />);
      const pending = openPrompt();

      fireEvent.click(await screen.findByRole("radio", { name: /Not export-controlled/ }));
      fireEvent.click(screen.getByRole("checkbox", { name: /Remember my answer/ }));
      fireEvent.click(screen.getByRole("button", { name: "Continue upload" }));

      await expect(pending).resolves.toBe("not_controlled");
      await waitFor(() => expect(preferenceMocks.toastError).toHaveBeenCalled());
    });

    it("resets the box for the next question", async () => {
      render(<ExportControlDeclarationDialogHost />);
      const first = openPrompt();
      fireEvent.click(await screen.findByRole("radio", { name: /Not export-controlled/ }));
      fireEvent.click(screen.getByRole("checkbox", { name: /Remember my answer/ }));
      fireEvent.click(screen.getByRole("button", { name: "Continue upload" }));
      await first;

      openPrompt();
      const checkbox = (await screen.findByRole("checkbox", { name: /Remember my answer/ })) as HTMLInputElement;
      expect(checkbox.checked).toBe(false);
    });

    it("is not offered when declaring an existing part", async () => {
      render(<ExportControlDeclarationDialogHost />);
      act(() => {
        void requestExportControlAnswer("declare");
      });

      await screen.findByRole("button", { name: "Save answer" });
      expect(screen.queryByRole("checkbox", { name: /Remember my answer/ })).toBeNull();
      expect(screen.queryByRole("button", { name: /Settings/ })).toBeNull();
    });

    it("opens Settings from the link, cancelling this upload and saving nothing", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        render(<ExportControlDeclarationDialogHost />);
        const pending = openPrompt();

        fireEvent.click(await screen.findByRole("radio", { name: /Not export-controlled/ }));
        fireEvent.click(screen.getByRole("checkbox", { name: /Remember my answer/ }));
        fireEvent.click(screen.getByRole("button", { name: /Set this once in Settings/ }));

        await expect(pending).resolves.toBeNull();
        await act(async () => {
          await vi.advanceTimersByTimeAsync(10);
        });
        expect(preferenceMocks.openSettings).toHaveBeenCalledTimes(1);
        expect(preferenceMocks.save).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
