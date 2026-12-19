import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { PartSourcingControl } from "./PartSourcingControl";

vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));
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

  it.each([{ itemId: "item-1" }, { jobId: "job-1" }])(
    "reports an unconfirmed save for %o and lets the buyer retry",
    async (target) => {
      const onSuccess = vi.fn();
      const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
      setCustomOrCots.mockRejectedValueOnce(new Error("internal detail")).mockResolvedValueOnce({ selection: "cots", ...target });
      render(
        <QueryClientProvider client={client}>
          <PartSourcingControl target={target} value="custom" onSuccess={onSuccess} />
        </QueryClientProvider>,
      );
      const cots = screen.getByRole("button", { name: "COTS" });
      fireEvent.click(cots);
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith(
        "We couldn't confirm the part type change. Refresh to check it, then try again.",
      ));
      expect(onSuccess).not.toHaveBeenCalled();
      expect(screen.getByRole("button", { name: "Custom" }).getAttribute("aria-pressed")).toBe("true");
      await waitFor(() => expect((cots as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(cots);
      await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
      expect(setCustomOrCots).toHaveBeenCalledTimes(2);
      expect(toast.error).toHaveBeenCalledTimes(1);
    },
  );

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
