import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ClientProjectReview from "./ClientProjectReview";

const api = vi.hoisted(() => ({
  fetchProject: vi.fn(),
  fetchJobsByProject: vi.fn(),
  fetchClientQuoteWorkspaceByJobIds: vi.fn(),
}));

vi.mock("@/features/quotes/api/workspace-access", () => api);
vi.mock("@/hooks/use-app-session", () => ({
  useAppSession: () => ({ user: { id: "client" }, isAuthInitializing: false }),
}));

describe("project review shared sidebar", () => {
  beforeEach(() => {
    api.fetchProject.mockResolvedValue({ id: "project-1", name: "Project one" });
    api.fetchJobsByProject.mockResolvedValue([]);
    api.fetchClientQuoteWorkspaceByJobIds.mockResolvedValue([]);
  });

  it("renders the shared Projects, Assemblies, Parts sidebar with Projects active", async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={["/projects/project-1/review"]}>
          <Routes>
            <Route path="/projects/:projectId/review" element={<ClientProjectReview />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const navigation = await screen.findByRole("navigation", { name: "Primary" });
    expect(navigation).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Projects" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Assemblies" })).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("link", { name: "Parts" })).not.toHaveAttribute("aria-current");
  });
});
