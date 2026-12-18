import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { anonymousHomeDefaultQuote } from "./anonymous-home-example";
import { AnonymousQuoteChartShowcase } from "./AnonymousQuoteChartShowcase";

function Comparison({ onGetStarted }: { onGetStarted: () => void }) {
  const [selection, setSelection] = useState(anonymousHomeDefaultQuote);
  return <AnonymousQuoteChartShowcase selection={selection} onSelect={setSelection} onGetStarted={onGetStarted} />;
}

const chartState = vi.hoisted(() => ({ shouldThrow: false }));

vi.mock("@/components/quotes/ClientQuoteComparisonChart", () => ({
  ClientQuoteComparisonChart: ({ hoveredKey }: { readonly hoveredKey: string | null }) => {
    if (chartState.shouldThrow) {
      throw new Error("chart chunk unavailable");
    }
    return <div data-testid="example-scatter-chart" data-preview={hoveredKey} />;
  },
}));

describe("AnonymousQuoteChartShowcase", () => {
  beforeEach(() => {
    chartState.shouldThrow = false;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("demonstrates the balanced selection and lets visitors inspect other examples", async () => {
    const onGetStarted = vi.fn();
    render(<Comparison onGetStarted={onGetStarted} />);

    expect(screen.getByRole("heading", { name: "Multiple quotes. One obvious tradeoff." })).toBeInTheDocument();
    expect(screen.getByText("Illustrative beta comparison · sample data")).toBeInTheDocument();
    expect(screen.getByText("Sample prices · not live quotes")).toBeInTheDocument();
    expect(screen.getByText("$165.00 less than the fastest option")).toBeInTheDocument();
    expect(screen.getByText("7 working days faster than the lowest price option")).toBeInTheDocument();
    expect(await screen.findByTestId("example-scatter-chart")).toBeInTheDocument();

    const summit = screen.getByRole("button", { name: "Select Summit Prototype example" });
    fireEvent.mouseEnter(summit);
    expect(screen.getByText("Previewing example")).toBeInTheDocument();
    expect(screen.getAllByText("$690.00").length).toBeGreaterThan(0);

    fireEvent.click(summit);
    fireEvent.mouseLeave(summit);
    expect(screen.getByText("Selected example")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Summit Prototype" })).toBeInTheDocument();
    expect(screen.getByText("5 working days")).toBeInTheDocument();
    expect(screen.getByText("Fastest example")).toBeInTheDocument();
    expect(screen.getByText("11 working days faster than the lowest price option")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Select Northline Manufacturing example" }));
    expect(screen.getByText("Lowest price")).toBeInTheDocument();
    expect(screen.getByText("$245.00 less than the fastest option")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Compare your quotes" }));
    expect(onGetStarted).toHaveBeenCalledOnce();
  });

  it("restores the keyboard preview after the pointer leaves another offer", async () => {
    render(<Comparison onGetStarted={vi.fn()} />);
    const chart = await screen.findByTestId("example-scatter-chart");
    const apex = screen.getByRole("button", { name: "Select Apex CNC example" });
    const northline = screen.getByRole("button", { name: "Select Northline Manufacturing example" });
    fireEvent.focus(apex);
    fireEvent.mouseEnter(northline);
    expect(screen.getByRole("heading", { name: "Northline Manufacturing" })).toBeVisible();
    fireEvent.mouseLeave(northline);
    expect(chart).toHaveAttribute("data-preview", "apex-standard");
    expect(screen.getByRole("heading", { name: "Apex CNC" })).toBeVisible();
    fireEvent.mouseEnter(northline);
    fireEvent.blur(apex);
    expect(chart).toHaveAttribute("data-preview", "northline-value");
    fireEvent.mouseLeave(northline);
    expect(chart).not.toHaveAttribute("data-preview");
    expect(screen.getByRole("heading", { name: "Mesa Precision" })).toBeVisible();
  });

  it("keeps the landing call to action usable when the interactive chart fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    chartState.shouldThrow = true;
    const onGetStarted = vi.fn();

    render(<Comparison onGetStarted={onGetStarted} />);

    expect(
      await screen.findByText(/interactive chart is temporarily unavailable/i),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Compare your quotes" }));
    expect(onGetStarted).toHaveBeenCalledOnce();
  });
});
