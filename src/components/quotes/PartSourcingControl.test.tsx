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

function renderControl(value: "custom" | "cots" = "custom") {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0 }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <PartSourcingControl target={{ itemId: "item-1" }} value={value} />
    </QueryClientProvider>,
  );
}

describe("PartSourcingControl", () => {
  it("shows a compact Custom / COTS control and saves a change", async () => {
    setCustomOrCots.mockResolvedValue({ selection: "cots", itemId: "item-1" });
    renderControl("custom");
    expect(screen.getByRole("group", { name: "Custom or COTS" })).toBeTruthy();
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
});
