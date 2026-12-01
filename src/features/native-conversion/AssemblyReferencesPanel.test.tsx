import "@testing-library/jest-dom/vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChangeEvent } from "react";
import {
  CASTER, DECK, DOLLY, DOLLY_SUBASSEMBLY, FRAME, FRAME_1515, HANDLE, MCMASTER_47065T245, PAD, RIVET_CASTER, RX_PAD, SHEET_METAL_RIVET, TRAY, WHEEL,
  dollyCadFile, dollyConversion, renderWithProviders, sheetMetalRivetConversion,
} from "./dolly-assembly.fixture";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  createJobs: vi.fn(),
  toastError: vi.fn(),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: mocks.rpc } }));
vi.mock("@/features/quotes/api/uploads-api", () => ({ createJobsFromUploadFiles: mocks.createJobs }));
vi.mock("sonner", () => ({ toast: { error: mocks.toastError } }));
// The real picker checks auth and founding-beta access first; here it hands the picked files straight over.
vi.mock("@/features/quotes/use-client-job-file-picker", () => ({
  useClientJobFilePicker: ({ onFilesSelected }: { onFilesSelected: (files: File[]) => Promise<void> }) => ({
    inputRef: { current: null },
    openFilePicker: vi.fn(),
    handleFileInputChange: (event: ChangeEvent<HTMLInputElement>) => onFilesSelected(Array.from(event.target.files ?? [])),
  }),
}));

import { AssemblyReferencesPanel, type AssemblyReferenceActions } from "./AssemblyReferencesPanel";
import { buildAssemblyReferenceReport, type ConversionStatus } from "./reference-report";

const editor: AssemblyReferenceActions = { canEdit: true, projectId: "project-1", inProject: true, isSignedIn: true, isVerifiedAuth: true, onUploaded: vi.fn(() => Promise.resolve()) };

function renderPanel(status: ConversionStatus = "succeeded", actions?: AssemblyReferenceActions, overrides: Record<string, unknown> = {}) {
  return renderWithProviders(
    <AssemblyReferencesPanel
      sourceJobFileId={dollyCadFile.id}
      status={status}
      report={buildAssemblyReferenceReport(dollyConversion(status, overrides))}
      actions={actions}
    />,
  );
}
const pick = (...names: string[]) =>
  fireEvent.change(screen.getByTestId("assembly-reference-file-input"), { target: { files: names.map((name) => new File(["x"], name)) } });

describe("AssemblyReferencesPanel", () => {
  beforeEach(() => {
    mocks.rpc.mockReset();
    mocks.createJobs.mockReset();
    mocks.toastError.mockReset();
  });

  it("lists what the assembly needs, what is missing, what is ambiguous and what was found", () => {
    renderPanel();
    expect(screen.getByRole("heading", { name: "This assembly needs these 6 files" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(/^2 found · 2 missing · 2 not sure$/);
    expect(screen.queryByRole("heading", { name: "Not in the 3D view" })).not.toBeInTheDocument();
    expect(screen.queryByText(/^Configuration:/)).not.toBeInTheDocument();
    expect(screen.getByText(CASTER)).toBeInTheDocument();
    expect(screen.getByText(HANDLE)).toBeInTheDocument();
    expect(screen.getAllByText(`referenced by ${DOLLY}`).length).toBeGreaterThan(0);
    expect(screen.getAllByText(`referenced by ${DOLLY_SUBASSEMBLY}`)[0]).toBeInTheDocument();
    expect(screen.getAllByText(/More than one file named/)[0]).toHaveTextContent(`More than one file named ${PAD} in your projects — not used`);
    expect(screen.getAllByRole("link", { name: PAD }).map((link) => link.getAttribute("href"))).toEqual(["/parts/job-pad-a", "/parts/job-pad-b"]);
    expect(screen.getByText(/Remove or rename the duplicates/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: DECK })).not.toBeInTheDocument();
    const toggle = screen.getByRole("button", { name: "Show found files (2)" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    const found = within(document.getElementById(toggle.getAttribute("aria-controls")!)!);
    expect(found.getByRole("link", { name: DECK })).toHaveAttribute("href", "/parts/job-deck");
    expect(found.getByText(FRAME).tagName).toBe("SPAN");
    expect(screen.getAllByText(WHEEL).length).toBeGreaterThan(0);
    expect(screen.queryByRole("link", { name: WHEEL })).not.toBeInTheDocument();
    expect(document.querySelector('a[href="/parts/null"], a[href="/parts/undefined"]')).toBeNull();
    expect(found.getByText(/this project/)).toBeInTheDocument();
    expect(found.getByText(/your other project/)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Upload missing files" })).not.toBeInTheDocument();
  });

  it("lists the parts SheetMetal-Rivet suppresses under Not in the 3D view, with the configuration and a hint", () => {
    renderWithProviders(
      <AssemblyReferencesPanel
        sourceJobFileId={dollyCadFile.id}
        status="succeeded"
        report={buildAssemblyReferenceReport(sheetMetalRivetConversion())}
        exportedConfiguration={SHEET_METAL_RIVET}
      />,
    );
    expect(screen.getByRole("heading", { name: "This assembly needs these 8 files" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(/^2 found · 4 missing · 0 not sure · 2 not in 3D view$/);
    expect(screen.getByText(`Configuration: ${SHEET_METAL_RIVET}`)).toBeInTheDocument();
    const heading = screen.getByRole("heading", { name: "Not in the 3D view" });
    const dropped = within(heading.parentElement!);
    expect(dropped.getByRole("link", { name: DECK })).toHaveAttribute("href", "/parts/job-deck");
    // Owner-tier entries carry no ids, so the weldment is listed without a link.
    expect(dropped.queryByRole("link", { name: FRAME })).not.toBeInTheDocument();
    expect(dropped.getByText(FRAME)).toBeInTheDocument();
    expect(dropped.getAllByText(`suppressed in configuration ${SHEET_METAL_RIVET}`)).toHaveLength(2);
    expect(dropped.getByText("Change the configuration or unsuppress these parts in SOLIDWORKS, save, then upload the assembly again.")).toBeInTheDocument();
    for (const name of [RIVET_CASTER, RX_PAD, FRAME_1515, MCMASTER_47065T245]) expect(dropped.queryByText(name)).not.toBeInTheDocument();
    expect(screen.getByText(RX_PAD)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show found files (2)" }));
    expect(screen.getByRole("link", { name: TRAY })).toHaveAttribute("href", "/parts/job-tray");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getAllByRole("status")).toHaveLength(1);
  });

  it("names each drop reason in text, and the saved configuration when its name is unknown", () => {
    renderWithProviders(
      <AssemblyReferencesPanel
        sourceJobFileId={dollyCadFile.id}
        status="succeeded"
        report={buildAssemblyReferenceReport({
          status: "succeeded",
          reference_resolutions: [
            { name: DECK, status: "dropped", reason: "suppressed", instances: 1 },
            { name: "Keepout.SLDPRT", status: "dropped", reason: "excluded", instances: 2 },
            { name: "Bracket.SLDPRT", status: "dropped", reason: "failed_load", instances: 1 },
          ],
        })}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent(/^0 found · 0 missing · 0 not sure · 3 not in 3D view$/);
    expect(screen.getByText("suppressed in the saved configuration")).toBeInTheDocument();
    expect(screen.getByText("envelope, not exported")).toBeInTheDocument();
    expect(screen.getByText("SOLIDWORKS couldn't load it")).toBeInTheDocument();
    expect(screen.queryByText(/^Configuration:/)).not.toBeInTheDocument();
  });

  it("says it is checking while a run is queued and nothing is recorded yet", () => {
    renderPanel("queued", editor, { missing_references: [], reference_resolutions: [] });
    expect(screen.getByRole("status")).toHaveTextContent("Checking references…");
  });

  it("offers uploads only to editors, and explains why when the part has no project", () => {
    const { unmount } = renderPanel("succeeded", { ...editor, canEdit: false });
    expect(screen.queryByRole("button", { name: "Upload missing files" })).not.toBeInTheDocument();
    unmount();
    renderPanel("succeeded", { ...editor, projectId: null, inProject: false });
    const button = screen.getByRole("button", { name: "Upload missing files" });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(/Add this part to a project first/);
  });

  it("disables uploads for a job creator who can only view the project but permits reconversion", () => {
    renderPanel("succeeded", { ...editor, projectId: null, inProject: true });
    expect(screen.getByRole("button", { name: "Upload missing files" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Upload missing files" })).toHaveAccessibleDescription(/owner or editor/);
    expect(screen.getByRole("button", { name: "Reconvert assembly" })).toBeEnabled();
  });

  it("uploads picked files into the assembly's project and waits for a running conversion", async () => {
    mocks.createJobs.mockResolvedValue({ jobIds: ["job-caster", "job-extra"], projectId: "project-1", failed: [], warnings: [] });
    renderPanel("claimed", editor);
    pick(CASTER, "Extra.SLDPRT", "notes.pdf");
    expect(await screen.findByText(/Uploaded 2 files\./)).toHaveTextContent("Reconvert when it finishes");
    const files = mocks.createJobs.mock.calls[0][0].files as File[];
    expect(files.map((file) => file.name)).toEqual([CASTER, "Extra.SLDPRT"]);
    expect(mocks.createJobs.mock.calls[0][0].projectId).toBe("project-1");
    expect(editor.onUploaded).toHaveBeenCalled();
    expect(screen.getByText("Not in the missing list, uploaded anyway: Extra.SLDPRT")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reconvert assembly" })).not.toBeInTheDocument();
  });

  it("reconverts through the RPC and refreshes the conversion", async () => {
    mocks.rpc.mockResolvedValue({ data: "queued", error: null });
    const { queryClient } = renderPanel("succeeded", editor);
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    fireEvent.click(screen.getByRole("button", { name: "Reconvert assembly" }));
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ["native-conversion", dollyCadFile.id] }));
    expect(mocks.rpc).toHaveBeenCalledWith("native_conversion_requeue", { p_source_job_file_id: dollyCadFile.id });
  });

  it("explains when the cooldown prevents reconversion", async () => {
    mocks.rpc.mockResolvedValue({ data: "succeeded", error: null });
    renderPanel("succeeded", editor);
    fireEvent.click(screen.getByRole("button", { name: "Reconvert assembly" }));
    expect(await screen.findByText(/wait two minutes/)).toBeInTheDocument();
  });

  it("says reconvert is not available yet when the RPC is missing", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "PGRST202", message: "not found" } });
    renderPanel("failed", editor);
    fireEvent.click(screen.getByRole("button", { name: "Reconvert assembly" }));
    expect(await screen.findByText("Reconvert isn't available yet.")).toBeInTheDocument();
    expect(mocks.toastError).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
