import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { QuoteIntelligenceLanding } from "./QuoteIntelligenceLanding";

describe("QuoteIntelligenceLanding", () => {
  it("uses the homepage example on signed-out workspace links while retaining upload intent", () => {
    const onUpload = vi.fn();
    const onSignIn = vi.fn();
    const onCreateAccount = vi.fn();
    render(<QuoteIntelligenceLanding {...{ onUpload, onSignIn, onCreateAccount }} />);

    expect(screen.getByText("Machined aluminum sourcing")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "CAD In Parts Out" })).toBeInTheDocument();
    expect(screen.getByText("Parts Out")).toHaveClass("text-paper-muted");
    expect(screen.getByText(/free, invitation-only Founding Beta/i)).toBeInTheDocument();
    expect(screen.getByText("Sample prices · not live quotes")).toBeInTheDocument();
    expect(screen.queryByText(/launch scope/i)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Select Apex CNC example" }))
      .toHaveAccessibleDescription(/12 working days,\s*\$487.00/);
    expect(screen.getByRole("button", { name: "Select Mesa Precision example" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("© 2026 OverDrafter")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Upload a part package" }));
    expect(onUpload).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(onCreateAccount).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(onSignIn).toHaveBeenCalledOnce();
  });
});
