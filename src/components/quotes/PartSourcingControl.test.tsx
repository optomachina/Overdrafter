import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PartSourcingControl } from "./PartSourcingControl";

const setCustomOrCots = vi.hoisted(() => vi.fn());
vi.mock("@/features/quotes/api/part-sourcing-api", () => ({ setCustomOrCots }));
vi.mock("@/features/quotes/use-client-workspace-data", () => ({
  invalidateClientWorkspaceQueries: vi.fn(async () => undefined),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderControl(value: "custom" | "cots" = "custom", target: { itemId: string } | { jobId: string } = { itemId: "item-1" }, client = new QueryClient({ defaultOptions: { queries: { gcTime: 0 }, mutations: { retry: false } } })) {
  return render(
    <QueryClientProvider client={client}>
      <PartSourcingControl target={target} value={value} />
    </QueryClientProvider>,
  );
}

describe("PartSourcingControl", () => {
  it("shows a compact Custom / COTS control and saves a change", async () => {
    setCustomOrCots.mockResolvedValue({ selection: "cots", itemId: "item-1" });
    renderControl("custom");
    expect(screen.getByRole("group", { name: "Part type" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Custom" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "COTS" }));
    await waitFor(() => expect((screen.getByRole("button", { name: "COTS" }) as HTMLButtonElement).disabled).toBe(false));
    expect(setCustomOrCots).toHaveBeenCalledWith({ selection: "cots", itemId: "item-1", jobId: null });
  });

  it("does not rewrite the current selection", () => {
    renderControl("cots");
    fireEvent.click(screen.getByRole("button", { name: "COTS" }));
    expect(setCustomOrCots).not.toHaveBeenCalled();
  });

  it("shows a job-level save in the cached part detail at once", async () => {
    setCustomOrCots.mockResolvedValue({ selection: "reference", jobId: "job-1" });
    const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity }, mutations: { retry: false } } });
    client.setQueryData(["part-detail", "job-1"], { job: { id: "job-1", custom_or_cots_override: null } });
    renderControl("custom", { jobId: "job-1" }, client);
    fireEvent.click(screen.getByRole("button", { name: "Reference" }));
    await waitFor(() => expect(setCustomOrCots).toHaveBeenCalledWith({ selection: "reference", itemId: null, jobId: "job-1" }));
    await waitFor(() => expect((client.getQueryData(["part-detail", "job-1"]) as { job: { custom_or_cots_override: string } }).job.custom_or_cots_override).toBe("reference"));
  });

  it("follows the page value once the save has landed, even while the refetch after it is still running", async () => {
    setCustomOrCots.mockResolvedValue({ selection: "reference", itemId: "item-1" });
    const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity }, mutations: { retry: false } } });
    const view = (value: "custom" | "cots" | "reference") => (
      <QueryClientProvider client={client}><PartSourcingControl target={{ itemId: "item-1" }} value={value} /></QueryClientProvider>
    );
    client.setQueryData(["part-detail", "x"], {});
    const slow = vi.fn(() => new Promise(() => undefined));
    client.invalidateQueries = slow as never;
    const { rerender } = render(view("custom"));
    fireEvent.click(screen.getByRole("button", { name: "Reference" }));
    await waitFor(() => expect(slow).toHaveBeenCalled());
    rerender(view("cots"));
    expect(screen.getByRole("button", { name: "COTS" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Reference" }).getAttribute("aria-pressed")).toBe("false");
  });
});
