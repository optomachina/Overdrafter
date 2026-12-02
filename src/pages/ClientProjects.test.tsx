import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ClientProjects from "./ClientProjects";

const useClientHomeControllerMock = vi.fn();
const refetchProjects = vi.fn();
const refetchJobs = vi.fn();
const openFilePicker = vi.fn();

vi.mock("@/features/quotes/use-client-home-controller", () => ({
  useClientHomeController: (...args: unknown[]) => useClientHomeControllerMock(...args),
}));

vi.mock("@/features/notifications/use-client-workspace-notifications", () => ({
  useClientWorkspaceNotifications: () => null,
}));

vi.mock("@/components/quote-intelligence/QuoteIntelligenceShell", () => ({
  QuoteIntelligenceShell: ({ title, children }: { title: string; children: ReactNode }) => (
    <>
      <h1>{title}</h1>
      {children}
    </>
  ),
}));

vi.mock("@/components/chat/WorkspaceAccountMenu", () => ({
  WorkspaceAccountMenu: () => null,
}));

type ProjectsQuery = { isLoading: boolean; isError: boolean };

function mockController({
  projects = [] as Array<{ id: string; name: string; partCount: number; updatedAt?: string | null }>,
  projectsQuery = { isLoading: false, isError: false } as ProjectsQuery,
  jobsQuery = { isLoading: false, isError: false } as ProjectsQuery,
} = {}) {
  useClientHomeControllerMock.mockReturnValue({
    user: { id: "user-1", email: "client@example.com" },
    activeMembership: { organizationId: "org-1", role: "client" },
    isAuthInitializing: false,
    isVerifiedAuth: true,
    accessibleJobs: [],
    accessibleJobsQuery: { ...jobsQuery, refetch: refetchJobs },
    accessibleProjectsQuery: { ...projectsQuery, refetch: refetchProjects },
    sidebarProjects: projects,
    newJobFilePicker: { accept: "", handleFileInputChange: vi.fn(), inputRef: { current: null }, openFilePicker },
    signOut: vi.fn(),
  });
}

function renderProjects(path = "/projects") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <ClientProjects />
    </MemoryRouter>,
  );
}

describe("ClientProjects", () => {
  beforeEach(() => {
    refetchProjects.mockReset();
    refetchJobs.mockReset();
    openFilePicker.mockReset();
  });

  it("lists projects with part count and last update, linking to each project", () => {
    mockController({
      projects: [
        { id: "project-1", name: "WPT2 Dolly", partCount: 9, updatedAt: "2026-12-01T12:00:00Z" },
        { id: "project-2", name: "Dolly Configs r6g", partCount: 1, updatedAt: null },
      ],
    });

    renderProjects();

    expect(useClientHomeControllerMock).toHaveBeenCalledWith({ warmWorkspaceNavigation: false });
    expect(screen.getByRole("heading", { name: "Projects", level: 1 })).toBeInTheDocument();
    expect(
      screen.getByText("A project is a job you share and deliver. Assemblies and parts live inside it."),
    ).toBeInTheDocument();
    const first = screen.getByText("WPT2 Dolly").closest("a");
    expect(first).toHaveAttribute("href", "/projects/project-1");
    expect(first).toHaveTextContent("9 parts");
    expect(first).toHaveTextContent(/Updated Dec 1, 2026/);
    expect(screen.getByText("Dolly Configs r6g").closest("a")).toHaveTextContent("1 part");
    expect(screen.getByText("Dolly Configs r6g").closest("a")).toHaveAttribute("href", "/projects/project-2");
  });

  it("keeps the native app mode on project links", () => {
    mockController({ projects: [{ id: "project-1", name: "WPT2 Dolly", partCount: 2 }] });

    renderProjects("/projects?app=ios");

    expect(screen.getByText("WPT2 Dolly").closest("a")).toHaveAttribute("href", "/projects/project-1?app=ios");
  });

  it("shows an empty state whose upload action starts a project", () => {
    mockController();

    renderProjects();

    expect(screen.getByText("No projects yet")).toBeInTheDocument();
    expect(screen.getByText("Upload a group of parts to start a project automatically.")).toBeInTheDocument();
    expect(screen.queryByText(/from the Parts list/)).not.toBeInTheDocument();
    expect(screen.queryAllByRole("link")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Upload parts" }));
    expect(openFilePicker).toHaveBeenCalledTimes(1);
  });

  it("shows a loading state", () => {
    mockController({ projectsQuery: { isLoading: true, isError: false } });

    renderProjects();

    expect(screen.getByRole("status")).toHaveTextContent("Loading projects…");
  });

  it("shows an error with retry", () => {
    mockController({ projectsQuery: { isLoading: false, isError: true } });

    renderProjects();

    expect(screen.getByRole("alert")).toHaveTextContent("Projects could not be loaded.");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(refetchProjects).toHaveBeenCalledTimes(1);
    expect(refetchJobs).not.toHaveBeenCalled();
  });

  it("shows the same error with retry when the parts behind the projects fail to load", () => {
    mockController({
      projects: [{ id: "project-1", name: "WPT2 Dolly", partCount: 2 }],
      jobsQuery: { isLoading: false, isError: true },
    });

    renderProjects();

    expect(screen.getByRole("alert")).toHaveTextContent("Projects could not be loaded.");
    expect(screen.queryByText("WPT2 Dolly")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(refetchJobs).toHaveBeenCalledTimes(1);
    expect(refetchProjects).not.toHaveBeenCalled();
  });
});
