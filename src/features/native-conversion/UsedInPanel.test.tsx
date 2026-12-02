import "@testing-library/jest-dom/vitest";
import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const supabaseMock = vi.hoisted(() => {
  const state = {
    rows: [] as unknown[],
    /** Columns PostgREST rejects, as it does before a migration is applied. */
    unknownColumns: new Set<string>(),
    missingCode: "42703",
    failure: null as { code: string; message: string } | null,
  };
  const select = vi.fn();
  const contains = vi.fn();
  const from = vi.fn((table: string) => ({
    select: (columns: string) => {
      select(table, columns);
      const unknown = columns.split(",").map((column) => column.trim()).find((column) => state.unknownColumns.has(column));
      const response = state.failure ? { data: null, error: state.failure }
        : unknown ? { data: null, error: { code: state.missingCode, message: `column ${unknown} does not exist` } }
        : { data: state.rows, error: null };
      return {
        contains: (column: string, value: unknown) => {
          contains(column, value);
          return { limit: () => Promise.resolve(response) };
        },
      };
    },
  }));
  return { state, select, contains, from };
});
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: supabaseMock.from } }));

import { UsedInPanel } from "./UsedInPanel";
import { LEGACY_USED_IN_COLUMNS, USED_IN_COLUMNS } from "./use-used-in";

const PART = "job-caster";
const NAMES = new Map([
  ["job-dolly", "Dolly Configs r3"],
  ["job-cart", "Cart Frame"],
  [PART, "Cardinal Caster"],
]);

const resolved = (jobId: string) => ({ name: "caster.sldprt", status: "resolved", tier: "project", jobFileId: "file-caster", jobId });
const dropped = (jobId: string, instances: number) => ({ ...resolved(jobId), status: "dropped", reason: "suppressed", instances });

function renderPanel(names: ReadonlyMap<string, string> = NAMES) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <UsedInPanel jobId={PART} namesByJobId={names} enabled />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("UsedInPanel", () => {
  beforeEach(() => {
    supabaseMock.select.mockClear();
    supabaseMock.contains.mockClear();
    supabaseMock.state.rows = [];
    supabaseMock.state.unknownColumns.clear();
    supabaseMock.state.missingCode = "42703";
    supabaseMock.state.failure = null;
  });

  it("lists every referencing assembly with its configuration, instances and Not in 3D view", async () => {
    supabaseMock.state.rows = [
      { job_id: "job-dolly", exported_configuration: "Weldment", reference_resolutions: [dropped(PART, 4)] },
      { job_id: "job-cart", exported_configuration: null, reference_resolutions: [resolved(PART)] },
    ];

    renderPanel();

    const dolly = await screen.findByRole("link", { name: "Dolly Configs r3" });
    expect(dolly).toHaveAttribute("href", "/assemblies/job-dolly");
    const dollyRow = dolly.closest("li") as HTMLElement;
    expect(dollyRow).toHaveTextContent("Configuration · Weldment");
    expect(dollyRow).toHaveTextContent("×4");
    expect(dollyRow).toHaveTextContent("Not in 3D view");
    const cartRow = screen.getByRole("link", { name: "Cart Frame" }).closest("li") as HTMLElement;
    expect(cartRow).not.toHaveTextContent("Configuration");
    expect(cartRow).not.toHaveTextContent("×");
    expect(cartRow).not.toHaveTextContent("Not in 3D view");
    expect(screen.getByText("A part exists once. Every assembly that uses it shares these quotes.")).toBeInTheDocument();
    expect(supabaseMock.select).toHaveBeenCalledWith("native_cad_conversions", USED_IN_COLUMNS);
    expect(supabaseMock.contains).toHaveBeenCalledWith("reference_resolutions", JSON.stringify([{ jobId: PART }]));
  });

  it("leaves out the part's own conversion and assemblies the viewer cannot read", async () => {
    supabaseMock.state.rows = [
      { job_id: PART, exported_configuration: "Default", reference_resolutions: [resolved(PART)] },
      { job_id: "job-hidden", exported_configuration: "Default", reference_resolutions: [resolved(PART)] },
      { job_id: "job-dolly", exported_configuration: "Default", reference_resolutions: [resolved(PART)] },
    ];

    renderPanel();

    expect(await screen.findByRole("link", { name: "Dolly Configs r3" })).toBeInTheDocument();
    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(screen.queryByText("Cardinal Caster")).not.toBeInTheDocument();
    expect(screen.queryByText(/job-hidden/)).not.toBeInTheDocument();
  });

  it("says the part is not used when no readable assembly references it", async () => {
    supabaseMock.state.rows = [{ job_id: "job-hidden", exported_configuration: null, reference_resolutions: [resolved(PART)] }];

    renderPanel();

    expect(await screen.findByText("Not used in any assembly yet.")).toBeInTheDocument();
  });

  it("shows a loading state, then an error when the read fails", async () => {
    supabaseMock.state.failure = { code: "42501", message: "permission denied" };

    renderPanel();

    expect(screen.getByRole("status")).toHaveTextContent("Checking assemblies…");
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load the assemblies that use this part.");
  });

  it.each(["42703", "PGRST204"])("retries without exported_configuration on %s", async (code) => {
    supabaseMock.state.missingCode = code;
    supabaseMock.state.unknownColumns.add("exported_configuration");
    supabaseMock.state.rows = [{ job_id: "job-dolly", reference_resolutions: [resolved(PART)] }];

    renderPanel();

    const row = (await screen.findByRole("link", { name: "Dolly Configs r3" })).closest("li") as HTMLElement;
    expect(row).not.toHaveTextContent("Configuration");
    expect(supabaseMock.select.mock.calls.map(([, columns]) => columns)).toEqual([USED_IN_COLUMNS, LEGACY_USED_IN_COLUMNS]);
  });

  it.each(["42703", "PGRST204"])("treats a database without reference_resolutions as no usage on %s", async (code) => {
    supabaseMock.state.missingCode = code;
    supabaseMock.state.unknownColumns.add("reference_resolutions");

    renderPanel();

    expect(await screen.findByText("Not used in any assembly yet.")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
