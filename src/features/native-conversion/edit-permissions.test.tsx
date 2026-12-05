import "@testing-library/jest-dom/vitest";
import { screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { dollyCadFile, dollyConversion, renderWithProviders } from "./dolly-assembly.fixture";

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), fixture: vi.fn(() => false) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: mocks.rpc } }));
vi.mock("@/features/quotes/client-workspace-fixtures", () => ({ isFixtureModeEnabled: mocks.fixture }));
vi.mock("@/features/quotes/api/uploads-api", () => ({ createJobsFromUploadFiles: vi.fn() }));
vi.mock("@/features/quotes/use-client-job-file-picker", () => ({
  useClientJobFilePicker: () => ({ inputRef: { current: null }, openFilePicker: vi.fn(), handleFileInputChange: vi.fn() }),
}));

import { fetchEditPermissions, useEditPermissions } from "./edit-permissions";
import { AssemblyReferencesPanel } from "./AssemblyReferencesPanel";
import { buildAssemblyReferenceReport } from "./reference-report";

describe("effective assembly edit permissions", () => {
  beforeEach(() => { mocks.rpc.mockReset(); mocks.fixture.mockReturnValue(false); });

  it("uses database rights for an internal user with viewer membership, in stable project order", async () => {
    mocks.rpc.mockResolvedValue({ data: true, error: null });
    expect(await fetchEditPermissions("job", ["project-b", "project-a"])).toEqual({ canEditJob: true, editableProjectId: "project-a" });
    expect(mocks.rpc).toHaveBeenCalledTimes(3);
    expect(mocks.rpc).toHaveBeenCalledWith("user_can_edit_job", { p_job_id: "job" });
    expect(mocks.rpc).toHaveBeenCalledWith("user_can_edit_project", { p_project_id: "project-a" });
  });

  it("denies a non-editor and fails closed for errors and non-boolean results", async () => {
    mocks.rpc.mockResolvedValue({ data: false, error: null });
    expect(await fetchEditPermissions("job", ["project"])).toEqual({ canEditJob: false, editableProjectId: null });
    mocks.rpc.mockResolvedValueOnce({ data: true, error: { message: "failed" } }).mockResolvedValueOnce({ data: "true", error: null });
    expect(await fetchEditPermissions("job", ["project"])).toEqual({ canEditJob: false, editableProjectId: null });
  });

  it.each([[true, "internal viewer"], [false, "non-editor"]])("shows controls according to RPC results for %s (%s)", async (allowed) => {
    mocks.rpc.mockResolvedValue({ data: allowed, error: null });
    function Panel() {
      const permissions = useEditPermissions("user", "job", ["project"]);
      return <AssemblyReferencesPanel sourceJobFileId={dollyCadFile.id} status="succeeded"
        report={buildAssemblyReferenceReport(dollyConversion("succeeded"))}
        actions={{ canEdit: permissions.canEditJob, projectId: permissions.editableProjectId, inProject: true, isSignedIn: true, isVerifiedAuth: true }} />;
    }
    renderWithProviders(<Panel />);
    await waitFor(() => expect(mocks.rpc).toHaveBeenCalledTimes(2));
    if (allowed) {
      expect(await screen.findByRole("button", { name: "Upload missing files" })).toBeEnabled();
      expect(screen.getByRole("button", { name: "Reconvert assembly" })).toBeEnabled();
    } else {
      await waitFor(() => expect(screen.queryByRole("button", { name: "Reconvert assembly" })).not.toBeInTheDocument());
      expect(screen.queryByRole("button", { name: "Upload missing files" })).not.toBeInTheDocument();
    }
  });

  it("does not call RPCs in fixture mode", async () => {
    mocks.fixture.mockReturnValue(true);
    function Panel() {
      const permissions = useEditPermissions("user", "job", ["project"]);
      return <span>{String(permissions.canEditJob)}</span>;
    }
    renderWithProviders(<Panel />);
    expect(screen.getByText("false")).toBeInTheDocument();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});
